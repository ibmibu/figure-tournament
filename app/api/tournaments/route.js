import { saveTournamentRevision } from '../../../lib/tournament-save';
import { repairPrematureAdvances } from '../../../lib/tournament-bracket-admin';
import { teamRegistrationPlan, rebuildDrawnTeamRoster, teamDisplayName } from '../../../lib/team-tournament';
import { getEffectiveStreamMatchId } from '../../../lib/tournament-set-result';
import { NextResponse } from 'next/server';
import { unstable_cache } from 'next/cache';
import { createClient } from '@supabase/supabase-js';
import { randomUUID, createHash } from 'crypto';

export const dynamic = 'force-dynamic';

// Reuse the existing server-only admin allowlist. Never trust client claims.
function isSiteAdministrator(user) {
  return Boolean(user?.id && process.env.FIGURE_STATS_ADMIN_USER_ID &&
    String(user.id) === String(process.env.FIGURE_STATS_ADMIN_USER_ID));
}

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase server environment variables are missing.');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function getAuthClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Supabase authentication environment variables are missing.');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const readOnlyAuthCache = new Map();

async function getUser(request, required = true) {
  const authorization = request.headers.get('authorization') || '';
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) {
    if (required) throw Object.assign(new Error('大会の管理にはログインが必要です。'), { status: 401 });
    return null;
  }
  // Read-only requests can reuse a recently validated identity. Never cache
  // authorization decisions for writes, which still validate with Supabase.
  const cacheKey = !required ? createHash('sha256').update(token).digest('hex') : '';
  const cached = cacheKey ? readOnlyAuthCache.get(cacheKey) : null;
  if (cached && cached.expires > Date.now()) return cached.user;
  const { data, error } = await getAuthClient().auth.getUser(token);
  if (cacheKey) {
    if (readOnlyAuthCache.size > 500) readOnlyAuthCache.clear();
    readOnlyAuthCache.set(cacheKey, { user: error ? null : data?.user || null, expires: Date.now() + (error ? 5000 : 30000) });
  }
  if (error || !data?.user) {
    if (required) throw Object.assign(new Error('ログインの有効期限が切れています。再度ログインしてください。'), { status: 401 });
    return null;
  }
  return data.user;
}

function publicTournament(row, user, legacyOwnerToken = '') {
  const data = repairPrematureAdvances(row.data || {});
  const { ownerId, ownerUserId, ownerToken, owner_token, teamInvites, ...publicData } = data;
  const isOwner = Boolean(user && (
    ownerUserId === user.id ||
    (!ownerUserId && legacyOwnerToken && row.owner_token === legacyOwnerToken)
  ));
  const siteAdmin = isSiteAdministrator(user);
  const activeMatches = (data.bracket?.rounds || []).flat();
  // Reuse the exact server-side assignment policy used by score-write
  // permissions: no automatic broadcast without a configured stream URL.
  const effectiveStreamMatchId = getEffectiveStreamMatchId(data);
  const visibleReports = isOwner ? (data.characterReports || {}) : Object.fromEntries(
    Object.entries(data.characterReports || {}).filter(([playerId]) =>
      user && (data.joinedPlayers || []).some(player =>
        String(player.id) === String(playerId) &&
        !player.isDemo && String(player.userId || player.id) === String(user.id)
      )
    )
  );
  // Keep declarations hidden until the organizer publishes them.
  if (data.characterDeclaration && data.declarationPhase === 'collecting' && !isOwner) {
    const ownPlayer = (data.joinedPlayers || []).find(p => !p.isDemo && user && String(p.userId || p.id) === String(user.id));
    publicData.characterDeclarations = ownPlayer && data.characterDeclarations?.[String(ownPlayer.id)]
      ? { [String(ownPlayer.id)]: data.characterDeclarations[String(ownPlayer.id)] }
      : {};
    publicData.declarationSubmittedCount = Object.keys(data.characterDeclarations || {}).length;
  }
  // Never expose stored contact codes to anonymous visitors or unrelated users.
  // Only the organizer and the two players in a live match need the relevant code.
  const visibleCodeIds = new Set();
  if (user) {
    for (const match of activeMatches) {
      if (match.winnerId || !match.player1 || !match.player2) continue;
      const pair = [match.player1, match.player2];
      if (pair.some(p => String(p.userId || p.id) === String(user.id))) {
        pair.forEach(p => visibleCodeIds.add(String(p.userId || p.id)));
      }
    }
  }
  const canSeeCode = p => isOwner || siteAdmin || (user && (String(p.userId || p.id) === String(user.id) || visibleCodeIds.has(String(p.userId || p.id))));
  const redactPlayer = p => {
    if (!p || typeof p !== 'object') return p;
    const { friendCode, email, avatar_data, teamMate, ...safe } = p;
    const safeMate = teamMate ? { teamMate: redactPlayer(teamMate) } : {};
    return { ...safe, ...safeMate, ...(canSeeCode(p) && friendCode ? { friendCode } : {}) };
  };
  publicData.joinedPlayers = (data.joinedPlayers || []).map(redactPlayer);
  // Check-in user IDs are private; expose only the organizer's roster or
  // the requesting participant's own check-in state, plus a public count.
  const checkInIds = Array.isArray(data.teamCheckIns) ? data.teamCheckIns.map(String) : [];
  publicData.teamCheckInCount = checkInIds.length || Number(data.teamCheckInCount || 0);
  publicData.teamCheckIns = isOwner ? checkInIds : (user ? checkInIds.filter(id => id === String(user.id)) : []);
  publicData.teamProvisionalPlayers = (data.teamProvisionalPlayers || []).map(redactPlayer);
  if (data.bracket?.rounds) {
    publicData.bracket = {
      ...data.bracket,
      rounds: data.bracket.rounds.map(round => round.map(match => ({
        ...match,
        player1: redactPlayer(match.player1),
        player2: redactPlayer(match.player2),
      }))),
    };
  }
  const isStreamPlayer = Boolean(user && activeMatches.some(match =>
    String(match.id) === String(effectiveStreamMatchId) && !match.winnerId &&
    [match.player1, match.player2].some(p => p && String(p.userId || p.id) === String(user.id))
  ));
  if (!isOwner && !siteAdmin && !isStreamPlayer) delete publicData.streamFriendCode;
  // Result status and scores live in the bracket, not in operation logs.
  delete publicData.matchLogs;
  delete publicData.adminLog;
  delete publicData.adminHistory;
  delete publicData.participantAvatars;
  delete publicData.statsSnapshot;
  return { ...publicData, characterReports: visibleReports, isOwner,
    canEditSettings: siteAdmin || (isOwner && !data.bracket && !data.teamCheckInStartedAt),
    ...(isOwner ? { overlayOwnerId: ownerUserId } : {}), effectiveStreamMatchId };
}

function errorResponse(error, fallback) {
  const status = Number(error?.status) || 500;
  if (status >= 500) console.error(fallback, error);
  return NextResponse.json(
    { error: status === 500 ? fallback : error.message },
    { status }
  );
}

// Coalesce concurrent reads and briefly reuse the raw database row within
// one server instance. Redaction is still performed separately for each caller;
// never cache the user-specific response or authorization decision here.
const tournamentReads = new Map();
const TOURNAMENT_ROW_TTL_MS = 1500;
const FINISHED_TOURNAMENT_ROW_TTL_MS = 60000;
const MAX_TOURNAMENT_ROW_CACHE_ENTRIES = 200;
function isFinishedTournamentRow(row) {
  const tournament = row?.data || {};
  return tournament.bracket?.complete === true ||
    ['終了', '終了済み', '大会終了'].includes(tournament.status);
}
// Opt-in, compact read from the authoritative tournament JSON. Selecting
// individual JSON paths prevents large stats/log fields from crossing the
// Supabase -> Vercel boundary. Unlike the old SQL view, new public setting
// fields such as characterRestriction cannot silently be omitted.
const LIVE_TOURNAMENT_FIELDS = [
  'name', 'date', 'status', 'format', 'bestOf', 'tournamentType', 'participants',
  'joinedPlayers', 'bracket', 'stages', 'stageRejects', 'stageSettings',
  'teamCheckIns', 'teamCheckInStartedAt', 'teamCheckInCompletedAt', 'teamCheckInCount',
  'stageActionRevision', 'ownerUserId', 'characterDeclaration', 'characterDeclarationCount', 'teamTournament', 'teamAttack', 'teamProvisionalPlayers',
  'characterRestriction', 'declarationPhase', 'characterDeclarations',
  'characterReports', 'streamUrl', 'streamFriendCode', 'seriesTags',
  'organizerName', 'createdAt', 'completedAt', 'description',
  'streamMatchId', 'streamHoldMatchId', 'streamHoldUntil',
  'streamMatchManual', 'resultPlacements', 'autoSeed', 'overlaySettings',
];
const LIVE_TOURNAMENT_SELECT = [
  'id', 'created_at', 'owner_token', 'recordId:data->id',
  ...LIVE_TOURNAMENT_FIELDS.map(field => field + ':data->' + field),
].join(',');
async function readLiveTournamentProjection(supabase, id) {
  const { data, error } = await supabase.from('tournaments')
    .select(LIVE_TOURNAMENT_SELECT).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { id: rowId, created_at, owner_token, recordId, ...fields } = data;
  return { id: rowId, created_at, owner_token,
    data: { id: recordId || rowId, ...fields } };
}

async function readTournamentRow(supabase, id, bypassCache = false) {
  const now = Date.now();
  const cached = tournamentReads.get(id);
  if (!bypassCache && cached && (cached.pending || cached.expires > now)) {
    return cached.pending || cached.result;
  }
  const entry = { pending: null, result: null, expires: 0 };
  const pending = Promise.resolve(supabase.from('tournaments')
    .select('id,data,owner_token,created_at').eq('id', id).maybeSingle());
  entry.pending = pending;
  tournamentReads.set(id, entry);
  try {
    const result = await pending;
    if (tournamentReads.get(id) === entry) {
      entry.pending = null;
      if (!result.error) {
        entry.result = result;
        entry.expires = Date.now() + (isFinishedTournamentRow(result.data)
          ? FINISHED_TOURNAMENT_ROW_TTL_MS : TOURNAMENT_ROW_TTL_MS);
        // Bound memory usage in long-lived server instances.
        if (tournamentReads.size > MAX_TOURNAMENT_ROW_CACHE_ENTRIES) {
          for (const [key, value] of tournamentReads) {
            if (!value.pending && value.expires <= Date.now()) tournamentReads.delete(key);
          }
          while (tournamentReads.size > MAX_TOURNAMENT_ROW_CACHE_ENTRIES) {
            const oldestKey = tournamentReads.keys().next().value;
            if (oldestKey === undefined) break;
            tournamentReads.delete(oldestKey);
          }
        }
      } else {
        tournamentReads.delete(id);
      }
    }
    return result;
  } catch (error) {
    if (tournamentReads.get(id) === entry) tournamentReads.delete(id);
    throw error;
  }
}


// Home only needs compact public fields. Fetching full bracket JSON (including
// all prior games and organizer logs) for every historical tournament makes the
// homepage increasingly expensive as tournaments accumulate.
async function readTournamentSummaries(db) {
  const select = [
    'id', 'created_at', 'record_id:data->>id', 'name:data->>name',
    'format:data->>format', 'date:data->>date',
    'participants:data->>participants', 'joined_players:data->joinedPlayers',
    'team_tournament:data->teamTournament',
    'status:data->>status', 'completed_at:data->>completedAt',
    'complete:data->bracket->>complete',
    'owner_user_id:data->>ownerUserId', 'organizer_name:data->>organizerName',
  ].join(',');
  const rows = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await db.from('tournaments').select(select)
      .order('created_at', { ascending: false }).range(from, from + 499);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 500) return rows;
  }
}

// Cache only the public tournament-list projection. Live tournament details,
// authenticated views, and all writes continue to read Supabase directly.
const cachedTournamentSummaries = unstable_cache(
  async () => readTournamentSummaries(getAdminClient()),
  ['public-tournament-summaries-v1'],
  { revalidate: 20 }
);

// Live responses are user-specific (owner flags, declarations and friend codes).
// Scope a compact revision check to the same caller as the last complete
// response; do not use a shared ETag or skip authentication.
function liveVersionToken(id, revision, user, legacyOwnerToken) {
  if (revision == null || revision === '' || !Number.isSafeInteger(Number(revision)) || Number(revision) < 0) return '';
  return createHash('sha256').update(JSON.stringify([
    String(id), String(revision), String(user?.id || ''), String(legacyOwnerToken || ''),
  ])).digest('hex');
}

export async function GET(request) {
  try {
    const supabase = getAdminClient();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (id) {
      // Identity is only needed for private, per-tournament redaction.
      const user = await getUser(request, false);
      const legacyOwnerToken = searchParams.get('ownerToken') || '';
      const requestedView = searchParams.get('view');
      if (requestedView === 'access') {
        // Finished public records are served from the GitHub archive. Only
        // validate that the event is still complete and whether this caller
        // needs the editable organizer view. No bracket JSON is read here.
        const { data: access, error: accessError } = await supabase.from('tournaments')
          .select('complete:data->bracket->>complete,ownerUserId:data->>ownerUserId,description:data->>description,streamUrl:data->>streamUrl,characterRestriction:data->characterRestriction,owner_token')
          .eq('id', id).maybeSingle();
        if (accessError) throw accessError;
        if (!access) return NextResponse.json({ error: '大会が見つかりません。' }, { status: 404 });
        const isOwner = Boolean(
          (user && access.ownerUserId && String(access.ownerUserId) === String(user.id)) ||
          (!access.ownerUserId && legacyOwnerToken && access.owner_token === legacyOwnerToken)
        );
        return NextResponse.json({
          completed: access.complete === true || access.complete === 'true',
          isOwner,
          canEditSettings: isSiteAdministrator(user) || (isOwner && !(access.complete === true || access.complete === 'true')),
          description: String(access.description || ''),
          streamUrl: String(access.streamUrl || ''),
          characterRestriction: access.characterRestriction === true,
        }, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      const liveMode = requestedView === 'live';
      // The first page load needs participant avatars, but not the full
      // tournaments.data document. Reuse the live projection for its metadata.
      const compactPageMode = requestedView === 'page';
      // Live polling compares a compact revision first; an unchanged revision
      // does not transfer the full bracket JSON from PostgREST. Browser reloads
      // can obtain the full current tournament state if recovery is needed.
      const previousVersion = request.headers.get('x-tournament-version') || '';
      const previousEtag = request.headers.get('if-none-match') || '';
      if (liveMode && process.env.TOURNAMENT_LIVE_PROJECTION_ENABLED === 'true' &&
          previousVersion && previousEtag && !searchParams.has('fresh')) {
        try {
          const { data: latest, error: revisionError } = await supabase.from('tournaments')
            .select('revision:data->>stageActionRevision').eq('id', id).maybeSingle();
          if (revisionError) throw revisionError;
          if (latest && previousVersion === liveVersionToken(
            id, latest.revision, user, legacyOwnerToken
          )) {
            return new NextResponse(null, { status: 304, headers: {
              ETag: previousEtag,
              'X-Tournament-Version': previousVersion,
              'Cache-Control': 'private, no-cache',
            } });
          }
        } catch (revisionError) {
          // A failed preflight may never interrupt a match: use the existing
          // full live projection instead.
          console.warn('Tournament revision check unavailable:', revisionError.message);
        }
      }
      // Explicit server-side opt-in. On failure, fall back to the full row;
      // do not sacrifice live tournament availability for a compact read.
      let data;
      if ((liveMode || compactPageMode) && process.env.TOURNAMENT_LIVE_PROJECTION_ENABLED === 'true') {
        try {
          data = await readLiveTournamentProjection(supabase, id);
        } catch (projectionError) {
          console.warn('Live projection unavailable; falling back to full tournament row:', projectionError.message);
        }
      }
      if (data === undefined) {
        const result = await readTournamentRow(supabase, id, searchParams.has('fresh'));
        if (result.error) throw result.error;
        data = result.data;
      }
      if (!data) return NextResponse.json({ error: '大会が見つかりません。' }, { status: 404 });
      const tournament = publicTournament(data, user, legacyOwnerToken);
      // Realtime polls use view=live: avatars are large base64 payloads and
      // rarely change during a set. Fetch them only on full page loads.
      if (!liveMode) {
        const participantIds = [...new Set((tournament.joinedPlayers || [])
          .flatMap(player => [player, player?.teamMate].filter(member => member && !member.isDemo))
          .map(member => String(member.userId || member.id || ''))
          .filter(value => /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value)))];
        tournament.participantAvatars = {};
        if (participantIds.length) {
          // Only check which participants have an icon. Never transfer
          // megabytes of avatar base64 inside the tournament JSON.
          const { data: profiles, error: avatarError } = await supabase.from('profiles')
            .select('user_id').in('user_id', participantIds)
            .not('avatar_data', 'is', null).neq('avatar_data', '');
          if (avatarError) console.error('Tournament participant avatar list failed:', avatarError);
          else tournament.participantAvatars = Object.fromEntries(
            (profiles || []).map(profile => [
              profile.user_id,
              '/api/profile/avatar?userId=' + encodeURIComponent(profile.user_id),
            ])
          );
        }
        }
      const payload = JSON.stringify({ tournament });
      // ETag is derived from the caller-specific, redacted response.
      const etag = '"' + createHash('sha256').update(payload).digest('hex') + '"';
      const liveVersion = liveMode ? liveVersionToken(
        id, data.data?.stageActionRevision, user, legacyOwnerToken
      ) : '';
      const responseHeaders = {
        ETag: etag, 'Cache-Control': 'private, no-cache',
        ...(liveVersion ? { 'X-Tournament-Version': liveVersion } : {}),
      };
      if (request.headers.get('if-none-match') === etag) {
        return new NextResponse(null, { status: 304, headers: responseHeaders });
      }
      return new NextResponse(payload, { headers: {
        ...responseHeaders, 'Content-Type': 'application/json; charset=utf-8',
      } });
    }
    // An ID-less request may only fetch a lightweight public summary.
    // In particular, the legacy full-data enumeration route is forbidden:
    // it could transfer every tournament's bracket and private data from DB.
    if (searchParams.get('view') !== 'summary') {
      return NextResponse.json(
        { error: '大会一覧には view=summary を指定してください。' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // Even when older clients append ?refresh=..., honor the same shared
    // 20-second server cache. The refresh parameter can no longer force an
    // unbounded Supabase read on every anonymous request.
    // Do not fall back to a full tournaments.data scan if this fails.
    const rows = await cachedTournamentSummaries();
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
    const recent = rows.filter(row => {
      const finished = row.complete === true || row.complete === 'true' ||
        ['終了', '終了済み', '大会終了'].includes(row.status);
      const stamp = Date.parse(row.completed_at || row.date || '');
      return !finished || (Number.isFinite(stamp) && stamp >= cutoff);
    });
    const ownerIds = [...new Set(recent.map(row => row.owner_user_id).filter(Boolean))];
    let ownerNames = new Map();
    if (ownerIds.length) {
      const { data: profiles, error: profileError } = await supabase.from('profiles')
        .select('user_id,display_name').in('user_id', ownerIds);
      if (profileError) console.error('Tournament organizer names could not be loaded:', profileError);
      else ownerNames = new Map((profiles || []).map(profile => [profile.user_id, profile.display_name]));
    }
    const tournaments = recent.map(row => {
      const teamTournament = row.team_tournament === true || row.team_tournament === 'true';
      const entrantCount = Array.isArray(row.joined_players)
        ? (teamTournament
          ? teamRegistrationPlan({ teamTournament: true, joinedPlayers: row.joined_players }).teamCount
          : row.joined_players.length)
        : 0;
      return {
        id: row.record_id || row.id, name: row.name, format: row.format,
        date: row.date, participants: Number(row.participants) || 8,
        // Keep the existing list's count-only contract. No participant details.
        joinedPlayers: Array(entrantCount).fill(null),
        teamTournament,
        status: row.status, completedAt: row.completed_at,
        bracket: { complete: row.complete === 'true' || row.complete === true },
        organizerName: ownerNames.get(row.owner_user_id) || row.organizer_name || '',
      };
    });
    return NextResponse.json({ tournaments }, {
      headers: { 'Cache-Control': 'public, s-maxage=8, stale-while-revalidate=20' },
    });
  } catch (error) {
    return errorResponse(error, '大会データを読み込めませんでした。Supabaseの設定を確認してください。');
  }
}

export async function POST(request) {
  try {
    const user = await getUser(request);
    const body = await request.json();
    const input = body?.tournament;
    const id = String(input?.id || '');
    const name = String(input?.name || '').trim();
    if (!input || !id || !name) return NextResponse.json({ error: '大会情報が不足しています。' }, { status: 400 });
    if (id.length > 128 || name.length > 120 || !/^[a-zA-Z0-9_-]+$/.test(id)) return NextResponse.json({ error: '大会IDまたは大会名が正しくありません。' }, { status: 400 });

    // Explicit allowlist: client input must never initialize privileged or match-result fields.
    const allowed = ['id', 'description', 'streamUrl', 'streamFriendCode', 'name', 'seriesTags',
      'format', 'bestOf', 'tournamentType', 'participants', 'date', 'stages', 'stageRejects', 'teamTournament', 'teamAttack', 'autoSeed',
      'characterDeclaration', 'characterDeclarationCount', 'characterRestriction', 'stageSettings'];
    const safeTournament = Object.fromEntries(allowed.filter(key =>
      Object.prototype.hasOwnProperty.call(input, key)).map(key => [key, input[key]]));
    if (input.tournamentType !== undefined && !['single', 'double'].includes(input.tournamentType))
      return NextResponse.json({ error: 'トーナメント方式が不正です。' }, { status: 400 });
    if (input.teamTournament !== undefined && typeof input.teamTournament !== 'boolean')
      return NextResponse.json({ error: 'チーム大会の設定が不正です。' }, { status: 400 });
    if (input.teamAttack !== undefined && typeof input.teamAttack !== 'boolean')
      return NextResponse.json({ error: 'チームアタックの設定が不正です。' }, { status: 400 });
    if (input.teamAttack === true && input.teamTournament !== true)
      return NextResponse.json({ error: 'チームアタックはチーム大会でのみ設定できます。' }, { status: 400 });
    if (input.characterRestriction !== undefined && typeof input.characterRestriction !== 'boolean')
      return NextResponse.json({ error: 'キャラ制限の設定が不正です。' }, { status: 400 });
    if (input.characterDeclarationCount !== undefined &&
        (!Number.isInteger(input.characterDeclarationCount) || input.characterDeclarationCount < 1 ||
         input.characterDeclarationCount > 5))
      return NextResponse.json({ error: '宣言するキャラ数は1～5で指定してください。' }, { status: 400 });
    const tournament = { ...safeTournament, tournamentType: input.tournamentType === 'double' ? 'double' : 'single',
      characterDeclarationCount: input.characterDeclarationCount ?? 1, teamTournament: input.teamTournament === true, teamAttack: input.teamTournament === true && input.teamAttack === true, characterRestriction: input.characterRestriction === true,
      name, status: '募集中', createdAt: new Date().toISOString(), ownerUserId: user.id };
    const supabase = getAdminClient();
    // Preserve legacy tournament IDs, but reject matching existing records.
    const { data: existing, error: lookupError } = await supabase.from('tournaments')
      .select('id').contains('data', { ownerUserId: user.id, name, date: tournament.date }).limit(1);
    if (lookupError) throw lookupError;
    if (existing?.length) return NextResponse.json(
      { error: '同じ大会名・開催日時の大会がすでに作成されています。大会一覧を確認してください。' },
      { status: 409 }
    );
    // The deterministic primary key also prevents concurrent requests racing
    // past the lookup from creating two rows with the same owner/name/date.
    const uniqueId = 't-' + createHash('sha256')
      .update(JSON.stringify([user.id, name, tournament.date || ''])).digest('hex').slice(0, 32);
    tournament.id = uniqueId;
    const { error } = await supabase.from('tournaments').insert({
      id: uniqueId,
      data: tournament,
      owner_token: randomUUID(),
    });
    if (error?.code === '23505') return NextResponse.json(
      { error: 'この大会はすでに作成されています。大会一覧を確認してください。' },
      { status: 409 }
    );
    if (error) throw error;
    return NextResponse.json({ ok: true, id: uniqueId }, { status: 201 });
  } catch (error) {
    return errorResponse(error, '大会を保存できませんでした。Supabaseの設定を確認してください。');
  }
}

export async function PUT(request) {
  try {
    const user = await getUser(request);
    const body = await request.json();
    const input = body?.tournament;
    const id = String(input?.id || '');
    const legacyOwnerToken = String(body?.ownerToken || '');
    if (!input || !id) return NextResponse.json({ error: '更新情報が不足しています。' }, { status: 400 });

    const supabase = getAdminClient();
    const { data: row, error: readError } = await supabase.from('tournaments').select('data,owner_token').eq('id', id).maybeSingle();
    if (readError) throw readError;
    if (!row) return NextResponse.json({ error: '大会が見つかりません。' }, { status: 404 });

    const existing = row.data || {};
    const existingOwnerId = existing.ownerUserId;
    const isCurrentOwner = existingOwnerId
      ? existingOwnerId === user.id
      : Boolean(legacyOwnerToken && row.owner_token === legacyOwnerToken);
    const siteAdmin = isSiteAdministrator(user);
    const rosterIdentity = list => (Array.isArray(list) ? list : []).map(player => ({
      id: String(player?.id || ''),
      userId: String(player?.userId || player?.id || ''),
      name: String(player?.name || ''),
      soloTeam: player?.soloTeam === true,
      teamMate: player?.teamMate ? {
        id: String(player.teamMate.id || ''),
        userId: String(player.teamMate.userId || player.teamMate.id || ''),
        name: String(player.teamMate.name || ''),
      } : null,
    }));
    if (existing.teamCheckInStartedAt &&
        JSON.stringify(rosterIdentity(input.joinedPlayers ?? existing.joinedPlayers)) !==
        JSON.stringify(rosterIdentity(existing.joinedPlayers))) {
      return NextResponse.json({ error: 'チェックイン開始後は参加チームを変更できません。' }, { status: 409 });
    }

    // Settings editing is isolated from match updates. Only the owner before
    // starting, or the one server-verified site administrator for any event,
    // may edit these allowlisted fields. Never accept a client-supplied bracket.
    if (body?.editSettings === true) {
      if (!isCurrentOwner && !siteAdmin)
        return NextResponse.json({ error: '大会設定を編集する権限がありません。' }, { status: 403 });
      if (existing.teamCheckInStartedAt && !siteAdmin)
        return NextResponse.json({ error: 'チェックイン開始後は大会設定を編集できません。' }, { status: 409 });
      if (existing.bracket && !siteAdmin)
        return NextResponse.json({ error: '大会開始後は設定を編集できません。' }, { status: 409 });
      if (input.tournamentType !== undefined && !['single', 'double'].includes(input.tournamentType))
        return NextResponse.json({ error: 'トーナメント方式が不正です。' }, { status: 400 });
      // Once a bracket exists, changing its elimination rules would corrupt
      // historical results even when a site administrator edits metadata.
      if (existing.bracket && input.tournamentType !== undefined &&
          input.tournamentType !== (existing.bracket.type === 'double' ? 'double' : 'single'))
        return NextResponse.json({ error: '開始済みの大会ではトーナメント方式を変更できません。' }, { status: 409 });
      if (input.teamTournament !== undefined && typeof input.teamTournament !== 'boolean')
        return NextResponse.json({ error: 'チーム大会の設定が不正です。' }, { status: 400 });
      if (input.teamAttack !== undefined && typeof input.teamAttack !== 'boolean')
        return NextResponse.json({ error: 'チームアタックの設定が不正です。' }, { status: 400 });
      if (input.teamAttack === true && (input.teamTournament ?? existing.teamTournament) !== true)
        return NextResponse.json({ error: 'チームアタックはチーム大会でのみ設定できます。' }, { status: 400 });
      if ((existing.joinedPlayers || []).length && input.teamTournament !== undefined &&
          input.teamTournament !== (existing.teamTournament === true))
        return NextResponse.json({ error: '参加者がいる大会ではチーム大会の設定を変更できません。' }, { status: 409 });
      if (input.characterRestriction !== undefined && typeof input.characterRestriction !== 'boolean')
        return NextResponse.json({ error: 'キャラ制限の設定が不正です。' }, { status: 400 });
      // Preserve an already stored 6–10 character setting when editing an
      // older tournament, but never allow creating or switching to one.
      const preservedLegacyCount = input.characterDeclarationCount !== undefined &&
        input.characterDeclarationCount === existing.characterDeclarationCount &&
        Number.isInteger(existing.characterDeclarationCount) &&
        existing.characterDeclarationCount >= 6 && existing.characterDeclarationCount <= 10;
      if (input.characterDeclarationCount !== undefined && !preservedLegacyCount &&
          (!Number.isInteger(input.characterDeclarationCount) ||
           input.characterDeclarationCount < 1 || input.characterDeclarationCount > 5))
        return NextResponse.json({ error: '宣言するキャラ数は1～5で指定してください。' }, { status: 400 });
      // Declaration requirements are frozen once collecting starts. Otherwise
      // participants who already submitted would have an invalid entry.
      if (existing.declarationPhase && (existing.declarationPhase === 'collecting' ||
          existing.declarationPhase === 'published') &&
          ((input.characterDeclarationCount !== undefined &&
            input.characterDeclarationCount !== (existing.characterDeclarationCount ?? 1)) ||
           (input.characterDeclaration !== undefined &&
            input.characterDeclaration !== existing.characterDeclaration)))
        return NextResponse.json({ error: 'キャラ宣言開始後は宣言数や設定を変更できません。' }, { status: 409 });

      const allSettings = [
        'name', 'description', 'streamUrl', 'streamFriendCode', 'seriesTags',
        'format', 'bestOf', 'tournamentType', 'participants', 'date', 'stages', 'stageRejects', 'teamTournament', 'teamAttack',
        'autoSeed', 'characterDeclaration', 'characterDeclarationCount', 'characterRestriction', 'stageSettings',
      ];
      // Do not change a live event's rules, bracket size or seeding partway
      // through competition. Metadata and character-restriction labels are safe.
      const inProgress = Boolean(existing.bracket && !existing.bracket.complete);
      const editableFields = inProgress
        ? ['name', 'description', 'streamUrl', 'streamFriendCode', 'seriesTags', 'date', 'characterRestriction']
        : allSettings;
      const updatedSettings = { ...existing };
      for (const field of allSettings) {
        if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
        if (!editableFields.includes(field)) {
          if (JSON.stringify(input[field] ?? null) !== JSON.stringify(existing[field] ?? null))
            return NextResponse.json({ error: '進行中の大会では対戦ルールを変更できません。' }, { status: 409 });
          continue;
        }
        updatedSettings[field] = input[field];
      }
      if (typeof updatedSettings.name !== 'string' || !updatedSettings.name.trim() || updatedSettings.name.length > 120)
        return NextResponse.json({ error: '大会名が正しくありません。' }, { status: 400 });
      updatedSettings.name = updatedSettings.name.trim();
      const registeredCount = existing.teamTournament === true
        ? teamRegistrationPlan(existing).teamCount : (existing.joinedPlayers || []).length;
      if (Number(updatedSettings.participants) < registeredCount)
        return NextResponse.json({ error: '参加枠を現在の登録数より少なくできません。' }, { status: 400 });

      const { data: saved, error: saveError } = await saveTournamentRevision(supabase, id, existing, updatedSettings);
      if (saveError) throw saveError;
      if (!saved?.length)
        return NextResponse.json({ error: '他の操作が先に保存されました。画面を更新してやり直してください。' }, { status: 409 });
      return NextResponse.json({ ok: true });
    }

    const existingMatches = (existing.bracket?.rounds || []).flat();
    const inputMatches = (input.bracket?.rounds || []).flat();
    const isParticipant = (existing.joinedPlayers || []).some(player =>
      !player.isDemo && String(player.userId || player.id) === String(user.id)
    );
    const isInActiveMatch = existingMatches.some(match =>
      !match.winnerId && [match.player1, match.player2].some(player => String(player?.id) === String(user.id))
    ) && inputMatches.some(match =>
      [match.player1, match.player2].some(player => String(player?.id) === String(user.id))
    );
    if (!isCurrentOwner && !(isParticipant && isInActiveMatch && existing.bracket && input.bracket)) {
      return NextResponse.json({ error: '更新する権限がありません。' }, { status: 403 });
    }

    // All participant match mutations now use dedicated, server-validated APIs.
    // Never accept a complete client-supplied bracket through this generic route.
    if (!isCurrentOwner) {
      return NextResponse.json({ error: '対戦操作は専用APIから行ってください。' }, { status: 403 });
    }

    // Reject changes to the bracket's structural metadata from participants.
    // The server must never accept a forged completion flag or reordered rounds.
    if (!isCurrentOwner) {
      const oldBracket = existing.bracket || {};
      const newBracket = input.bracket || {};
      const { rounds: oldRounds, ...oldMetadata } = oldBracket;
      const { rounds: newRounds, ...newMetadata } = newBracket;
      if (JSON.stringify(oldMetadata) !== JSON.stringify(newMetadata) ||
          !Array.isArray(newRounds) ||
          newRounds.length !== (oldRounds || []).length ||
          newRounds.some((round, index) => !Array.isArray(round) || round.length !== oldRounds[index]?.length)) {
        return NextResponse.json({ error: 'トーナメントの構成は変更できません。' }, { status: 403 });
      }
    }

    // Stage selection is the only bracket mutation allowed through this endpoint.
    // Winners, scores, games and result votes are committed exclusively by match-result.
    if (!isCurrentOwner) {
      const byId = new Map(existingMatches.map(match => [String(match.id), match]));
      for (const next of inputMatches) {
        const before = byId.get(String(next.id));
        if (!before) return NextResponse.json({ error: '対戦カードが不正です。' }, { status: 403 });
        if (JSON.stringify(next.winnerId ?? null) !== JSON.stringify(before.winnerId ?? null) ||
            JSON.stringify(next.matchState?.score ?? null) !== JSON.stringify(before.matchState?.score ?? null) ||
            JSON.stringify(next.matchState?.games ?? null) !== JSON.stringify(before.matchState?.games ?? null) ||
            JSON.stringify(next.matchState?.currentGame?.results ?? null) !== JSON.stringify(before.matchState?.currentGame?.results ?? null) ||
            Boolean(next.matchState?.complete) !== Boolean(before.matchState?.complete) ||
            JSON.stringify(next.matchState?.winnerId ?? null) !== JSON.stringify(before.matchState?.winnerId ?? null) ||
            JSON.stringify(next.matchState?.gameNumber ?? null) !== JSON.stringify(before.matchState?.gameNumber ?? null)) {
          return NextResponse.json({ error: '勝敗は専用の報告APIから確定してください。' }, { status: 403 });
        }
      }
    }

    // Ordinary participants may update their own in-progress match, but must not
    // undo finished results or create organizer-only walkover decisions via PUT.
    if (!isCurrentOwner) {
      const activeIds = new Set(existingMatches.filter(match =>
        !match.winnerId && match.player1 && match.player2 &&
        [match.player1, match.player2].some(player =>
          String(player?.id) === String(user.id)
        )
      ).map(match => String(match.id)));
      const nextById = new Map(inputMatches.map(match => [String(match.id), match]));
      // A participant may not modify another match's score, winner, stage state,
      // or administrator flags, even when submitting their own result.
      const unchanged = value => JSON.stringify(value ?? null);
      if (existingMatches.some(match => {
        if (activeIds.has(String(match.id))) return false;
        const next = inputMatches.find(candidate => String(candidate.id) === String(match.id));
        if (!next) return true;
        const { player1: beforeP1, player2: beforeP2, ...before } = match;
        const { player1: afterP1, player2: afterP2, ...after } = next;
        if (unchanged(before) !== unchanged(after)) return true;
        // Advancement may populate an empty downstream slot, but never replace
        // an existing player or edit their details.
        for (const [oldPlayer, newPlayer] of [[beforeP1, afterP1], [beforeP2, afterP2]]) {
          if (oldPlayer && unchanged(oldPlayer) !== unchanged(newPlayer)) return true;
          if (!oldPlayer && newPlayer && !existingMatches.some(source =>
            activeIds.has(String(source.id)) && String(source.player1?.id) === String(newPlayer.id) ||
            activeIds.has(String(source.id)) && String(source.player2?.id) === String(newPlayer.id)
          )) return true;
        }
        return false;
      })) return NextResponse.json({ error: '自分の対戦以外は変更できません。' }, { status: 403 });
      if (existingMatches.some(match => activeIds.has(String(match.id)) && (() => {
        const next = inputMatches.find(candidate => String(candidate.id) === String(match.id));
        if (!next) return true;
        const { matchState: previousState, winnerId: previousWinner, ...previousRest } = match;
        const { matchState: nextState, winnerId: nextWinner, ...nextRest } = next;
        if (unchanged(previousRest) !== unchanged(nextRest)) return true;
        if (nextWinner && ![match.player1?.id, match.player2?.id].some(id => String(id) === String(nextWinner))) return true;
        return false;
      })())) return NextResponse.json({ error: '対戦データの変更内容が不正です。' }, { status: 403 });

      if (existingMatches.length !== inputMatches.length || existingMatches.some(match => {
        const next = nextById.get(String(match.id));
        if (!next) return true;
        if ((match.resultType || null) !== (next.resultType || null)) return true;
        if (match.winnerId != null && String(next.winnerId) !== String(match.winnerId)) return true;
        if (match.winnerId != null &&
          JSON.stringify(match.matchState ?? null) !== JSON.stringify(next.matchState ?? null)) return true;
        if (match.winnerId == null && next.winnerId != null && !activeIds.has(String(match.id))) return true;
        return false;
      })) {
        return NextResponse.json({ error: '確定結果の変更・不戦勝設定は主催者のみ行えます。' }, { status: 403 });
      }
    }

    // Participants can submit match progress only. All other tournament fields remain server-owned.
    if (!isCurrentOwner) {
      const stable = value => JSON.stringify(value ?? null);
      // Prevent changing tournament settings, participants, or other fields via a crafted request.
      const { bracket: ignoredBracket, ...restInput } = input;
      const { bracket: ignoredExistingBracket, ...restExisting } = existing;
      // UI may send stale top-level derived status/placements while completing a match.
      const allowedDerived = new Set(['status', 'resultPlacements', 'completedAt']);
      for (const key of new Set([...Object.keys(restInput), ...Object.keys(restExisting)])) {
        if (allowedDerived.has(key) || key === 'ownerId' || key === 'ownerUserId') continue;
        if (stable(restInput[key]) !== stable(restExisting[key])) {
          return NextResponse.json({ error: '大会設定や参加者情報は変更できません。' }, { status: 403 });
        }
      }
    }


    // The organizer triggers the lottery at Start. Validate that EVERY eligible
    // solo was used exactly once, prior invited pairs are unchanged, and the
    // final provisional entrant was excluded. Preserve private friend codes
    // by rebuilding the roster from the authoritative server copy.
    const startingTeamEvent = isCurrentOwner && existing.teamTournament === true &&
      input.bracket && !existing.bracket;
    let canonicalTeamRoster = null;
    let canonicalTeamBracket = null;
    if (startingTeamEvent) {
      const plan = teamRegistrationPlan(existing);
      canonicalTeamRoster = rebuildDrawnTeamRoster(existing, input.joinedPlayers);
      const expectedProvisional = existing.teamCheckInCompletedAt
        ? (existing.teamProvisionalPlayers || []) : plan.provisionalPlayers;
      const provisionalIds = list => (Array.isArray(list) ? list : []).map(player =>
        String(player?.id || ''));
      const requiredIds = canonicalTeamRoster?.map(player => String(player.id)).sort() || [];
      const firstRoundIds = (input.bracket.rounds?.[0] || []).flatMap(match =>
        [match.player1, match.player2].filter(Boolean).map(player => String(player.id))).sort();
      if (plan.teamCount < 2 || !canonicalTeamRoster ||
          JSON.stringify(provisionalIds(input.teamProvisionalPlayers)) !==
            JSON.stringify(provisionalIds(expectedProvisional)) ||
          JSON.stringify(firstRoundIds) !== JSON.stringify(requiredIds)) {
        return NextResponse.json({
          error: '参加チームの情報が更新されたか、ペア抽選結果が不正です。画面を再読み込みして大会を開始してください。',
        }, { status: 409 });
      }
      const canonicalEntrants = new Map(canonicalTeamRoster.map(player =>
        [String(player.id), { ...player, name: teamDisplayName(player) }]));
      // Bracket slots must reference the validated lottery teams only.
      const incomingRounds = input.bracket.rounds;
      if (!Array.isArray(incomingRounds) || incomingRounds.some(round =>
        !Array.isArray(round) || round.some(match => [match.player1, match.player2].some(
          player => player && !canonicalEntrants.has(String(player.id)))))) {
        return NextResponse.json({ error: '対戦カードの参加チームが不正です。' }, { status: 409 });
      }
      canonicalTeamBracket = {
        ...input.bracket,
        rounds: incomingRounds.map(round => round.map(match => ({
          ...match,
          player1: match.player1 ? canonicalEntrants.get(String(match.player1.id)) : null,
          player2: match.player2 ? canonicalEntrants.get(String(match.player2.id)) : null,
        }))),
      };
    }

    const { ownerId, ownerUserId, teamInvites: incomingInvites, ...safeInput } = input;
    const updated = isCurrentOwner
      ? { ...safeInput,
          ...(startingTeamEvent ? {
            joinedPlayers: canonicalTeamRoster,
            teamProvisionalPlayers: existing.teamCheckInCompletedAt
              ? (existing.teamProvisionalPlayers || [])
              : teamRegistrationPlan(existing).provisionalPlayers,
            bracket: canonicalTeamBracket,
          } : {}),
          teamTournament: existing.teamTournament === true,
          teamInvites: existing.teamInvites || {},
          ownerUserId: existingOwnerId || user.id }
      : {
          ...existing,
          bracket: safeInput.bracket,
          status: existing.status,
          resultPlacements: existing.resultPlacements,
          completedAt: existing.completedAt,
        };
    const { data: changed, error } = await saveTournamentRevision(supabase, id, existing, updated);
    if (error) throw error;
    if (!changed?.length) return NextResponse.json({ error: '他の操作が先に保存されました。画面を更新してやり直してください。' }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error, '大会情報を保存できませんでした。');
  }
}

export async function DELETE(request) {
  try {
    const user = await getUser(request);
    const body = await request.json();
    const id = String(body?.id || '');
    const legacyOwnerToken = String(body?.ownerToken || '');
    if (!id) return NextResponse.json({ error: '削除情報が不足しています。' }, { status: 400 });

    const supabase = getAdminClient();
    const { data: row, error: readError } = await supabase.from('tournaments').select('data,owner_token').eq('id', id).maybeSingle();
    if (readError) throw readError;
    if (!row) return NextResponse.json({ error: '大会が見つかりません。' }, { status: 404 });

    const existingOwnerId = row.data?.ownerUserId;
    const isCurrentOwner = existingOwnerId
      ? existingOwnerId === user.id
      : Boolean(legacyOwnerToken && row.owner_token === legacyOwnerToken);
    if (!isCurrentOwner) return NextResponse.json({ error: '削除する権限がありません。' }, { status: 403 });

    const { error } = await supabase.from('tournaments').delete().eq('id', id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error, '大会を削除できませんでした。');
  }
}
