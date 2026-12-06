import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { saveTournamentRevision } from '../../../../lib/tournament-save';
import { drawRandomTeamRoster, isTeamMember, isTeamTournament } from '../../../../lib/team-tournament';

export const dynamic = 'force-dynamic';
const fail = (error, status = 400) => NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
const client = (key) => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function getUser(request) {
  const token = (request.headers.get('authorization') || '').match(/^Bearer\\s+(.+)$/i)?.[1];
  if (!token) return null;
  const { data: { user }, error } = await client(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).auth.getUser(token);
  return error ? null : user;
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
    const players = Array.isArray(tournament.joinedPlayers) ? tournament.joinedPlayers : [];
    const checkIns = Array.isArray(tournament.teamCheckIns) ? tournament.teamCheckIns.map(String) : [];

    if (action === 'start') {
      if (!isOwner) return fail('主催者のみチェックインを開始できます。', 403);
      if (tournament.bracket || tournament.teamCheckInStartedAt || tournament.status !== '募集中')
        return fail('チェックインを開始できる状態ではありません。', 409);
      const plan = drawRandomTeamRoster({ ...tournament, joinedPlayers: [] });
      void plan;
      const registeredTeams = players.filter(player => player?.teamMate || player?.soloTeam === true).length +
        Math.floor(players.filter(player => player && !player.teamMate && player.soloTeam !== true).length / 2);
      if (registeredTeams < 2) return fail('大会開始には参加可能なチームが2チーム以上必要です。', 409);
      const next = {
        ...tournament,
        status: 'チェックイン中',
        teamCheckIns: [],
        teamCheckInStartedAt: new Date().toISOString(),
        teamCheckInCompletedAt: null,
      };
      const { data: saved, error } = await saveTournamentRevision(supabase, id, tournament, next);
      if (error) throw error;
      if (!saved?.length) return fail('他の操作が先に保存されました。更新してやり直してください。', 409);
      return NextResponse.json({ ok: true, tournament: next });
    }

    if (!tournament.teamCheckInStartedAt || tournament.teamCheckInCompletedAt || tournament.status !== 'チェックイン中')
      return fail('現在チェックインを受け付けていません。', 409);

    if (action === 'check-in') {
      if (isOwner) return fail('主催者アカウントは参加者としてチェックインできません。', 403);
      const registered = players.some(player => !player.isDemo && isTeamMember(player, user.id));
      if (!registered) return fail('この大会の参加登録がありません。', 403);
      if (checkIns.includes(String(user.id))) return NextResponse.json({ ok: true, checkedIn: true });
      const next = { ...tournament, teamCheckIns: [...checkIns, String(user.id)] };
      const { data: saved, error } = await saveTournamentRevision(supabase, id, tournament, next);
      if (error) throw error;
      if (!saved?.length) return fail('他の操作が先に保存されました。再読み込みしてやり直してください。', 409);
      return NextResponse.json({ ok: true, checkedIn: true, tournament: next });
    }

    if (!isOwner) return fail('主催者のみチームを結成できます。', 403);

    const checked = new Set(checkIns);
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
          if (captainPresent) checkedPlayers.push(({ teamMate, ...captain }) => captain)(player);
          if (matePresent) checkedPlayers.push(standaloneMember(player, player.teamMate));
        }
        continue;
      }
      if (checked.has(captainId)) checkedPlayers.push(player);
    }

    const draw = drawRandomTeamRoster({ ...tournament, joinedPlayers: checkedPlayers });
    if (draw.teams.length < 2) return fail('チェックイン済みの参加者が不足しています。2チーム以上必要です。', 409);
    const next = {
      ...tournament,
      joinedPlayers: draw.teams,
      teamProvisionalPlayers: draw.provisionalPlayers,
      teamCheckInCompletedAt: new Date().toISOString(),
      teamCheckInCount: checkIns.length,
      status: 'チーム結成済み',
      characterDeclarations: {},
      declarationPhase: tournament.characterDeclaration ? 'pending' : tournament.declarationPhase,
    };
    const { data: saved, error } = await saveTournamentRevision(supabase, id, tournament, next);
    if (error) throw error;
    if (!saved?.length) return fail('他の操作が先に保存されました。更新してやり直してください。', 409);
    return NextResponse.json({ ok: true, tournament: next });
  } catch (error) {
    console.error('POST /api/tournaments/team-checkin failed:', error);
    return fail('チェックインまたはチーム結成を保存できませんでした。', 500);
  }
}
