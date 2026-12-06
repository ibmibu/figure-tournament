import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { saveTournamentRevision } from '../../../../lib/tournament-save';
import { drawRandomTeamRoster, isTeamMember, isTeamTournament, teamRegistrationPlan } from '../../../../lib/team-tournament';

export const dynamic = 'force-dynamic';
const fail = (error, status = 400) => NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
const client = key => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function getUser(request) {
  const token = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return null;
  const { data: { user }, error } = await client(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).auth.getUser(token);
  return error ? null : user;
}

async function readTournament(supabase, id) {
  const { data, error } = await supabase.from('tournaments').select('data').eq('id', id).maybeSingle();
  if (error) throw error;
  return data?.data || null;
}

function standaloneMember(player, member) {
  return {
    id: String(member.userId || member.id),
    userId: String(member.userId || member.id),
    name: String(member.name || ''),
    friendCode: String(member.friendCode || ''),
    joinedAt: member.joinedAt || player.joinedAt || '',
  };
}

function drawCheckedInTeams(tournament, checkIns) {
  const checked = new Set(checkIns.map(String));
  const players = Array.isArray(tournament.joinedPlayers) ? tournament.joinedPlayers : [];
  const checkedPlayers = [];
  for (const player of players) {
    if (!player || player.isDemo) continue;
    const captainId = String(player.userId || player.id);
    const mateId = String(player.teamMate?.userId || player.teamMate?.id || '');
    if (player.soloTeam === true) {
      if (checked.has(captainId)) checkedPlayers.push(player);
      continue;
    }
    if (player.teamMate) {
      const captainPresent = checked.has(captainId);
      const matePresent = Boolean(mateId && checked.has(mateId));
      if (captainPresent && matePresent) checkedPlayers.push(player);
      else {
        // A member of an invited pair who checks in alone becomes an
        // individual entrant, so an absent partner never blocks them.
        if (captainPresent) {
          const captain = { ...player };
          delete captain.teamMate;
          checkedPlayers.push(captain);
        }
        if (matePresent) checkedPlayers.push(standaloneMember(player, player.teamMate));
      }
      continue;
    }
    if (checked.has(captainId)) checkedPlayers.push(player);
  }
  return drawRandomTeamRoster({ ...tournament, joinedPlayers: checkedPlayers });
}

export async function POST(request) {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !anonKey || !serviceKey) throw new Error('Supabase server environment variables are missing.');
    const user = await getUser(request);
    if (!user) return fail('ログインしてください。', 401);

    const body = await request.json();
    const id = String(body?.id || '');
    const action = String(body?.action || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return fail('大会IDが正しくありません。');
    if (!['start', 'check-in', 'complete'].includes(action)) return fail('操作が正しくありません。');

    const supabase = client(serviceKey);
    const { data: row, error: readError } = await supabase.from('tournaments')
      .select('data,owner_token').eq('id', id).maybeSingle();
    if (readError) throw readError;
    if (!row) return fail('大会が見つかりません。', 404);
    const tournament = row.data || {};
    if (!isTeamTournament(tournament)) return fail('チーム大会ではありません。', 409);
    const ownerToken = String(body?.ownerToken || '');
    const isOwner = String(tournament.ownerUserId || '') === String(user.id) ||
      (!tournament.ownerUserId && ownerToken && ownerToken === String(row.owner_token || ''));

    if (action === 'start') {
      if (!isOwner) return fail('主催者のみチェックインを開始できます。', 403);
      if (tournament.bracket || tournament.teamCheckInStartedAt || tournament.status !== '募集中')
        return fail('チェックインを開始できる状態ではありません。', 409);
      if (teamRegistrationPlan(tournament).teamCount < 2)
        return fail('大会開始には参加可能なチームが2チーム以上必要です。', 409);
      const next = {
        ...tournament,
        status: 'チェックイン中',
        teamCheckIns: [],
        teamCheckInCount: 0,
        teamCheckInStartedAt: new Date().toISOString(),
        teamCheckInCompletedAt: null,
      };
      const { data: saved, error } = await saveTournamentRevision(supabase, id, tournament, next);
      if (error) throw error;
      if (!saved?.length) return fail('他の操作が先に保存されました。更新してやり直してください。', 409);
      return NextResponse.json({ ok: true });
    }

    if (action === 'check-in') {
      // Check-in is a shared roster write. Re-read and retry on revision
      // conflicts so several participants checking in together do not lose
      // one another's check-in records.
      for (let attempt = 0; attempt < 10; attempt++) {
        const latest = await readTournament(supabase, id);
        if (!latest || !isTeamTournament(latest)) return fail('大会が見つかりません。', 404);
        if (!latest.teamCheckInStartedAt || latest.teamCheckInCompletedAt || latest.status !== 'チェックイン中')
          return fail('現在チェックインを受け付けていません。', 409);
        const players = Array.isArray(latest.joinedPlayers) ? latest.joinedPlayers : [];
        if (!players.some(player => !player.isDemo && isTeamMember(player, user.id)))
          return fail('この大会の参加登録がありません。', 403);
        const checkIns = Array.isArray(latest.teamCheckIns) ? latest.teamCheckIns.map(String) : [];
        if (checkIns.includes(String(user.id))) return NextResponse.json({ ok: true, checkedIn: true });
        const next = { ...latest, teamCheckIns: [...checkIns, String(user.id)] };
        const { data: saved, error } = await saveTournamentRevision(supabase, id, latest, next);
        if (error) throw error;
        if (saved?.length) return NextResponse.json({ ok: true, checkedIn: true });
      }
      return fail('チェックインが集中しています。画面を更新してもう一度お試しください。', 409);
    }

    if (!isOwner) return fail('主催者のみチームを結成できます。', 403);
    // The organizer may close check-in while participants are still submitting.
    // Re-read after every optimistic conflict so the final draw includes every
    // check-in committed before the close operation wins its revision.
    for (let attempt = 0; attempt < 10; attempt++) {
      const latest = await readTournament(supabase, id);
      if (!latest || !isTeamTournament(latest)) return fail('大会が見つかりません。', 404);
      if (!latest.teamCheckInStartedAt || latest.teamCheckInCompletedAt || latest.status !== 'チェックイン中')
        return fail('現在チームを結成できる状態ではありません。', 409);
      const checkIns = Array.isArray(latest.teamCheckIns) ? latest.teamCheckIns.map(String) : [];
      const draw = drawCheckedInTeams(latest, checkIns);
      if (draw.teams.length < 2)
        return fail('チェックイン済みの参加者が不足しています。2チーム以上必要です。', 409);
      const next = {
        ...latest,
        joinedPlayers: draw.teams,
        teamProvisionalPlayers: draw.provisionalPlayers,
        teamCheckInCompletedAt: new Date().toISOString(),
        teamCheckInCount: checkIns.length,
        teamCheckIns: [],
        status: 'チーム結成済み',
        characterDeclarations: {},
        declarationPhase: latest.characterDeclaration ? 'pending' : latest.declarationPhase,
      };
      const { data: saved, error } = await saveTournamentRevision(supabase, id, latest, next);
      if (error) throw error;
      if (saved?.length) return NextResponse.json({ ok: true });
    }
    return fail('チェックインの更新が集中しています。画面を更新してもう一度お試しください。', 409);
  } catch (error) {
    console.error('POST /api/tournaments/team-checkin failed:', error);
    return fail('チェックインまたはチーム結成を保存できませんでした。', 500);
  }
}
