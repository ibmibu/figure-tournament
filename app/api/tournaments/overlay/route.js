import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { findParticipantOverlay, findParticipantBracketOverlay, ownOverlayMatch } from '../../../../lib/overlay-participant-match';
import { editableSetScores } from '../../../../lib/tournament-set-result';
import { playableLoserRoundIndices } from '../../../../lib/tournament-double-elim';

export const dynamic = 'force-dynamic';

// JSON-path selection is performed by PostgREST before data crosses the
// Supabase -> Vercel boundary. Never select the entire tournaments.data JSON
// (historical results, avatars, logs, reports) for OBS score reads.
const OVERLAY_SELECT = [
  'id', 'created_at', 'name:data->>name', 'createdAt:data->>createdAt',
  'ownerUserId:data->>ownerUserId', 'status:data->>status',
  'bracket:data->bracket', 'joinedPlayers:data->joinedPlayers',
  'streamMatchId:data->streamMatchId', 'streamHoldMatchId:data->streamHoldMatchId',
  'streamHoldUntil:data->>streamHoldUntil', 'bestOf:data->bestOf',
  'stageRejects:data->stageRejects', 'teamTournament:data->teamTournament', 'stageActionRevision:data->stageActionRevision',
].join(',');
// Full-bracket OBS does not need registration lists, historical metadata,
// scoreboard hold settings or other unrelated tournament fields. Keep the
// stream match ID server-side solely for accurate provisional score selection.
const BRACKET_OVERLAY_SELECT = [
  'id', 'created_at', 'createdAt:data->>createdAt',
  'name:data->>name', 'ownerUserId:data->>ownerUserId',
  'bracket:data->bracket', 'bestOf:data->bestOf',
  'stageRejects:data->stageRejects', 'streamMatchId:data->streamMatchId',
  'stageActionRevision:data->stageActionRevision',
].join(',');
const BRACKET_PARTICIPANT_SELECT = BRACKET_OVERLAY_SELECT +
  ',status:data->>status,joinedPlayers:data->joinedPlayers';
const OVERLAY_INDEX_SELECT = [
  'id', 'created_at', 'createdAt:data->>createdAt', 'status:data->>status',
  'complete:data->bracket->>complete',
].join(',');
const CANDIDATE_BATCH_SIZE = 4;

function expandOverlayRow(raw) {
  if (!raw) return null;
  const { id, created_at, ...data } = raw;
  // Only the fields required to render the chosen overlay are loaded.
  return { id, created_at, data };
}
function overlayAt(row) {
  return Date.parse(row?.data?.createdAt || row?.createdAt || row?.created_at || '') || 0;
}
async function readOverlayRow(db, id, bracketView = false, participant = false) {
  const select = bracketView
    ? (participant ? BRACKET_PARTICIPANT_SELECT : BRACKET_OVERLAY_SELECT)
    : OVERLAY_SELECT;
  const { data, error } = await db.from('tournaments')
    .select(select).eq('id', id).maybeSingle();
  if (error) throw error;
  return expandOverlayRow(data);
}
async function readOverlayIndex(db, contains) {
  const { data, error } = await db.from('tournaments')
    .select(OVERLAY_INDEX_SELECT).contains('data', contains)
    .order('created_at', { ascending: false }).limit(100);
  if (error) throw error;
  return (data || []).sort((a, b) => overlayAt(b) - overlayAt(a));
}
// Return exact match detail for only the few candidate tournaments that might
// actually be shown. Preserve the previous 100-row cap and selection priority.
async function readCandidateBatch(db, indexRows, select = OVERLAY_SELECT) {
  if (!indexRows.length) return [];
  const { data, error } = await db.from('tournaments')
    .select(select).in('id', indexRows.map(row => row.id));
  if (error) throw error;
  const byId = new Map((data || []).map(row => [String(row.id), expandOverlayRow(row)]));
  return indexRows.map(row => byId.get(String(row.id))).filter(Boolean);
}
async function firstOrganizer(db, indexRows, select = OVERLAY_SELECT) {
  for (let offset = 0; offset < indexRows.length; offset += CANDIDATE_BATCH_SIZE) {
    const rows = await readCandidateBatch(db, indexRows.slice(offset, offset + CANDIDATE_BATCH_SIZE), select);
    const found = rows.find(row => row.data?.bracket?.rounds?.length);
    if (found) return found;
  }
  return null;
}
function activeParticipantIndex(row) {
  return row.complete !== 'true' &&
    ['対戦中', 'キャラ宣言中', '開始'].includes(row.status);
}
async function bestParticipant(db, indexRows, userId, select = OVERLAY_SELECT, bracketView = false) {
  const findCandidate = bracketView ? findParticipantBracketOverlay : findParticipantOverlay;
  // Playing (priority 3) beats another live event already played (priority 2),
  // regardless of its date. Completed matches (priority 1) come last.
  const active = indexRows.filter(activeParticipantIndex);
  let waiting = null;
  for (let offset = 0; offset < active.length; offset += CANDIDATE_BATCH_SIZE) {
    const rows = await readCandidateBatch(db, active.slice(offset, offset + CANDIDATE_BATCH_SIZE), select);
    const found = findCandidate(rows, userId);
    if (found?.priority === 3) return found;
    if (!waiting && found?.priority === 2) waiting = found;
  }
  if (waiting) return waiting;
  const completed = indexRows.filter(row => !activeParticipantIndex(row));
  for (let offset = 0; offset < completed.length; offset += CANDIDATE_BATCH_SIZE) {
    const rows = await readCandidateBatch(db, completed.slice(offset, offset + CANDIDATE_BATCH_SIZE), select);
    const found = findCandidate(rows, userId);
    if (found) return found;
  }
  return null;
}
async function selectOverlay(db, owner, player, bracketView = false) {
  const organizerFields = bracketView ? BRACKET_OVERLAY_SELECT : OVERLAY_SELECT;
  const participantFields = bracketView ? BRACKET_PARTICIPANT_SELECT : OVERLAY_SELECT;
  if (player) {
    let rows = await readOverlayIndex(db, { joinedPlayers: [{ userId: player }] });
    let selected = await bestParticipant(db, rows, player, participantFields, bracketView);
    if (!selected) {
      // Team members are nested under the captain's registration entry.
      rows = await readOverlayIndex(db, { joinedPlayers: [{ teamMate: { userId: player } }] });
      selected = await bestParticipant(db, rows, player, participantFields, bracketView);
    }
    if (!selected) {
      rows = await readOverlayIndex(db, { joinedPlayers: [{ id: player }] });
      selected = await bestParticipant(db, rows, player, participantFields, bracketView);
    }
    if (!selected) {
      rows = await readOverlayIndex(db, { joinedPlayers: [{ teamMate: { id: player } }] });
      selected = await bestParticipant(db, rows, player, participantFields, bracketView);
    }
    return selected ? { row: selected.row, personalMatch: selected.item, role: 'participant' } : null;
  }
  const owned = await readOverlayIndex(db, { ownerUserId: owner });
  const running = owned.filter(row => row.status === '対戦中' && row.complete !== 'true');
  const currentOrganizer = await firstOrganizer(db, running, organizerFields);
  if (currentOrganizer && !bracketView)
    return { row: currentOrganizer, personalMatch: null, role: 'organizer' };

  let entered = await readOverlayIndex(db, { joinedPlayers: [{ userId: owner }] });
  let participant = await bestParticipant(db, entered, owner, participantFields, bracketView);
  if (!participant) {
    entered = await readOverlayIndex(db, { joinedPlayers: [{ teamMate: { userId: owner } }] });
    participant = await bestParticipant(db, entered, owner, participantFields, bracketView);
  }
  if (!participant) {
    entered = await readOverlayIndex(db, { joinedPlayers: [{ id: owner }] });
    participant = await bestParticipant(db, entered, owner, participantFields, bracketView);
  }
  if (!participant) {
    entered = await readOverlayIndex(db, { joinedPlayers: [{ teamMate: { id: owner } }] });
    participant = await bestParticipant(db, entered, owner, participantFields, bracketView);
  }
  if (participant?.priority > 1 && (!currentOrganizer ||
      (bracketView && overlayAt(participant.row) > overlayAt(currentOrganizer))))
    return { row: participant.row, personalMatch: participant.item, role: 'participant' };
  if (currentOrganizer)
    return { row: currentOrganizer, personalMatch: null, role: 'organizer' };
  const finished = owned.filter(row =>
    row.status === '対戦中' || row.status === '終了' || row.complete === 'true');
  const finishedOrganizer = await firstOrganizer(db, finished, organizerFields);
  if (participant && (!finishedOrganizer ||
      overlayAt(participant.row) > overlayAt(finishedOrganizer))) {
    return { row: participant.row, personalMatch: participant.item, role: 'participant' };
  }
  return finishedOrganizer
    ? { row: finishedOrganizer, personalMatch: null, role: 'organizer' } : null;
}

const MAX_BRACKET_WATCHES = 8;
// Only discover candidate tournament IDs when starting/reselecting the bracket
// overlay. Realtime listens to these IDs, not every tournament on the site.
async function pendingBracketWatchIds(db, userId) {
  if (!userId) return [];
  const [owned, entered, teamEntered] = await Promise.all([
    readOverlayIndex(db, { ownerUserId: userId }),
    readOverlayIndex(db, { joinedPlayers: [{ userId }] }),
    readOverlayIndex(db, { joinedPlayers: [{ teamMate: { userId } }] }),
  ]);
  const candidates = [...owned, ...entered, ...teamEntered]
    .filter(row => ['募集中', 'キャラ宣言中', '開始'].includes(row.status))
    .sort((a, b) => overlayAt(b) - overlayAt(a));
  return [...new Set(candidates.map(row => String(row.id)))].slice(0, MAX_BRACKET_WATCHES);
}

function versionToken(rowId, revision, selector, role) {
  if (revision == null || revision === '' || !Number.isSafeInteger(Number(revision)) || Number(revision) < 0)
    return '';
  return createHash('sha256').update(JSON.stringify([
    String(rowId), String(revision), String(selector || ''), String(role),
  ])).digest('hex');
}


export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const id = params.get('id');
    const owner = params.get('owner');
    const player = params.get('player');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if ((!id && !owner && !player) || (id && id.length > 128) ||
        (owner && !uuid.test(owner)) || (player && !uuid.test(player)) ||
        Number(Boolean(id)) + Number(Boolean(owner)) + Number(Boolean(player)) !== 1) {
      return NextResponse.json({ error: 'オーバーレイの指定が不正です。' }, { status: 400 });
    }
    const selectedId = params.get('selectedId');
    const selectedRole = params.get('selectedRole');
    const useSelection = Boolean(owner || player);
    if ((selectedId && (!useSelection || !/^[a-zA-Z0-9_-]{1,128}$/.test(selectedId))) ||
        (selectedRole && !['organizer', 'participant'].includes(selectedRole)) ||
        (selectedId && !selectedRole)) {
      return NextResponse.json({ error: 'オーバーレイの選択が不正です。' }, { status: 400 });
    }
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const bracketView = params.get('view') === 'bracket';
    const watchTournamentId = params.get('watchTournamentId');
    if (watchTournamentId) {
      if (!bracketView || !/^[a-zA-Z0-9_-]{1,128}$/.test(watchTournamentId))
        return NextResponse.json({ error: '監視対象の大会IDが不正です。' }, { status: 400 });
      // Realtime signals contain only a revision UUID; check a single
      // tournament's small status field before any expensive reselection.
      const { data: candidate, error: watchError } = await db.from('tournaments')
        .select('status:data->>status').eq('id', watchTournamentId).maybeSingle();
      if (watchError) throw watchError;
      return NextResponse.json({ started: candidate?.status === '対戦中' }, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    const watchTournamentIds = bracketView && !selectedId && !id
      ? await pendingBracketWatchIds(db, owner || player)
      : [];
    const targetId = selectedId || id;
    const role = selectedId ? selectedRole : id ? 'direct' : null;
    const selector = owner || player || '';
    const priorVersion = request.headers.get('x-overlay-version') || '';
    if (targetId && priorVersion && !params.has('fresh')) {
      try {
        const { data: record, error } = await db.from('tournaments')
          .select('revision:data->>stageActionRevision').eq('id', targetId).maybeSingle();
        if (error) throw error;
        if (record && priorVersion === versionToken(targetId, record.revision, selector, role)) {
          return new NextResponse(null, { status: 304, headers: {
            'X-Overlay-Version': priorVersion,
            'Cache-Control': 'no-store',
          } });
        }
      } catch (revisionError) {
        // OBS must continue showing scores if the compact check is unavailable.
        console.warn('Overlay revision preflight unavailable:', revisionError.message);
      }
    }

    let row = null;
    let personalMatch = null;
    let sourceRole = role;
    if (id) {
      row = await readOverlayRow(db, id, bracketView);
    } else if (selectedId) {
      row = await readOverlayRow(db, selectedId, bracketView,
        selectedRole === 'participant' || Boolean(player));
      if (row && (selectedRole === 'participant' || player)) {
        if (bracketView) {
          // Seeded participants may not have a playable match yet.
          const registered = (row.data?.joinedPlayers || []).some(p =>
            !p?.isDemo && (String(p.userId || p.id) === String(selector) ||
              (!p?.teamMate?.isDemo && String(p?.teamMate?.userId || p?.teamMate?.id || '') === String(selector))));
          if (!registered) row = null;
        } else {
          personalMatch = ownOverlayMatch(row.data, selector);
          if (!personalMatch) row = null;
        }
        sourceRole = 'participant';
      } else if (row && selectedRole === 'organizer') {
        if (String(row.data.ownerUserId || '') !== String(owner)) row = null;
        sourceRole = 'organizer';
      }
      // Keep the selected tournament fixed until OBS reloads. If the event
      // was removed or access no longer matches, show an unassigned overlay
      // instead of unexpectedly switching to another tournament.
      // Score and round changes in the same tournament remain live.
    } else {
      const selected = await selectOverlay(db, owner, player, bracketView);
      row = selected?.row || null;
      personalMatch = selected?.personalMatch || null;
      sourceRole = selected?.role || null;
    }
    const headers = { 'Cache-Control': 'no-store' };
    if (row) {
      const token = versionToken(row.id, row.data.stageActionRevision, selector, sourceRole);
      if (token) headers['X-Overlay-Version'] = token;
    }
    const reply = body => NextResponse.json({
      ...body,
      ...(bracketView && !selectedId && !id ? { watchTournamentIds } : {}),
      selectedTournamentId: row?.id || null,
      selectedRole: sourceRole || null,
    }, { headers });
    if (!row) return reply({ name: '', match: null, status: 'unassigned' });
    const t = row.data || {};
    const rounds = t.bracket?.rounds || [];
    if (bracketView) {
      // This browser source is view-only. Never expose the original bracket
      // JSON, which can contain player account and game-report metadata.
      const publicRounds = rounds.map(round => round.map(match => {
        const player = p => p ? {
          id: String(p.id || ''), name: String(p.name || ''),
          isDemo: p.isDemo === true,
        } : null;
        const scores = !t.stageRejects && !match.winnerId
          ? editableSetScores(t, match) : match.matchState?.score || {};
        const numeric = p => p ? Number(scores[p.id] ?? 0) || 0 : null;
        return {
          id: String(match.id || ''),
          player1: player(match.player1),
          player2: player(match.player2),
          score1: numeric(match.player1), score2: numeric(match.player2),
          winnerId: match.winnerId == null ? null : String(match.winnerId),
          resultType: match.resultType === 'forfeit' ? 'forfeit' : null,
        };
      }));
      return reply({
        name: t.name || '', bestOf: Number(t.bestOf) === 5 ? 5 : 3,
        bracketType: t.bracket?.type === 'double' ? 'double' : 'single',
        winnerRounds: t.bracket?.type === 'double' ? t.bracket.winnerRounds : null,
        loserRounds: t.bracket?.type === 'double' ? t.bracket.loserRounds : null,
        visibleLoserRoundIndices: t.bracket?.type === 'double' ? playableLoserRoundIndices(t.bracket) : [],
        rounds: publicRounds,
      });
    }
    const matches = rounds.flat();
    // Organizer broadcasts must always be assigned explicitly. The stream URL
    // is only metadata and cannot auto-assign the organizer's own match.
    const assigned = t.streamMatchId == null ? null : matches.find(m =>
      String(m.id) === String(t.streamMatchId) && m.player1 && m.player2);
    // Preserve a just-finished assigned match briefly, but never override a
    // newly assigned match or resurrect one after the organizer clears it.
    const holdUntil = Date.parse(t.streamHoldUntil || '') || 0;
    const held = assigned && holdUntil > Date.now() &&
      String(assigned.id) === String(t.streamHoldMatchId) && assigned.winnerId
      ? assigned : null;
    const selected = personalMatch ? personalMatch.match : held || assigned;
    if (!selected) return reply({ name: t.name || '', match: null, status: 'unassigned', ownerId: t.ownerUserId || null });
    const roundIndex = personalMatch
      ? personalMatch.roundIndex
      : rounds.findIndex(round => round.some(m => String(m.id) === String(selected.id)));
    // Display provisional edits for both regular and broadcast matches.
    // Bracket progression always uses matchState.score only after confirmation.
    const score = !t.stageRejects && !selected.winnerId
      ? editableSetScores(t, selected) : selected.matchState?.score || {};
    const match = {
      teamTournament: t.teamTournament === true,
      player1: selected.player1.name || '',
      player2: selected.player2.name || '',
      score1: Number(score[selected.player1.id] || 0),
      score2: Number(score[selected.player2.id] || 0),
      round: roundIndex === rounds.length - 1 ? 'GRAND FINAL' : roundIndex === rounds.length - 2 ? 'SEMI FINAL' : 'ROUND ' + (roundIndex + 1),
      bestOf: Number(t.bestOf) === 5 ? 5 : 3,
      finished: Boolean(selected.winnerId),
    };
    return reply({ name: t.name || '', match,
      holdUntil: personalMatch ? null : held ? t.streamHoldUntil : null,
      ownerId: t.ownerUserId || null });
  } catch (error) {
    console.error('Overlay score read failed', error);
    return NextResponse.json({ error: 'スコアを取得できませんでした。' }, { status: 500 });
  }
}
