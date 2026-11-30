'use client';
import { readTabSnapshot, writeTabSnapshot } from '../../lib/tab-snapshot';
import { loadHistoryRevision, rankingHistoryRevision } from '../../lib/history-revision-client';

import { useEffect, useMemo, useRef, useState } from 'react';
import './stats.css';
import { getFighterPortrait } from '../../lib/fighter-portraits';
import { CHARACTER_ALIASES } from './data/characterAliases';
import { MANUAL_CHARACTER_REPORTS } from './data/manualCharacterReports';
import { ELO_INITIAL_RATING, calculateElo, calculateTournamentTierScores } from '../../lib/ratings';
import { getPlayerAchievements } from '../../lib/stats-data';

const STORAGE_KEY = 'ningyogeki-stats-v4';

const ACCOUNT_ALIASES = {
  '99450': '145071',
  '118591': '149650',
  '148400': '164481',
  '80108': '142959',
  '100389': '167992',
  '159344': '167992',
  '156108': '156414',
};

function canonicalAccountId(id) {
  let value = String(id);
  const visited = new Set();
  while (ACCOUNT_ALIASES[value] && !visited.has(value)) {
    visited.add(value);
    value = ACCOUNT_ALIASES[value];
  }
  return value;
}

function normalizeTournamentName(value) {
  return String(value || '').normalize('NFKC').replace(/[\s#＃]/gu, '');
}

function normalizePlayerName(value) {
  return String(value || '').normalize('NFKC').replace(/\s+/gu, '').trim();
}

function rate(stat) {
  return stat ? `${stat.rate}%` : '—';
}

// ファイター名は、一覧にある正式表記との一致だけを集計する。表記ゆれ対応は後で追加する。
const knownCharacters = [
  'マリオ', 'ドンキーコング', 'リンク', 'サムス', 'ダークサムス', 'ヨッシー',
  'カービィ', 'フォックス', 'ピカチュウ', 'ルイージ', 'ネス', 'キャプテン・ファルコン',
  'プリン', 'ピーチ', 'デイジー', 'クッパ', 'アイスクライマー', 'シーク', 'ゼルダ',
  'ドクターマリオ', 'ピチュー', 'ファルコ', 'マルス', 'ルキナ', 'こどもリンク',
  'ガノンドロフ', 'ミュウツー', 'ロイ', 'クロム', 'Mr.ゲーム＆ウォッチ', 'メタナイト',
  'ピット', 'ブラックピット', 'ゼロスーツサムス', 'ワリオ', 'スネーク', 'アイク',
  'ポケモントレーナー', 'ディディーコング', 'リュカ', 'ソニック', 'デデデ',
  'ピクミン＆オリマー', 'ルカリオ', 'ロボット', 'トゥーンリンク', 'ウルフ', 'むらびと',
  'ロックマン', 'Wii Fit トレーナー', 'ロゼッタ＆チコ', 'リトル・マック', 'ゲッコウガ',
  'Mii 格闘タイプ', 'Mii 剣術タイプ', 'Mii 射撃タイプ', 'パルテナ', 'パックマン',
  'ルフレ', 'シュルク', 'クッパJr.', 'ダックハント', 'リュウ', 'ケン', 'クラウド',
  'カムイ', 'ベヨネッタ', 'インクリング', 'リドリー', 'シモン', 'リヒター',
  'キングクルール', 'しずえ', 'ガオガエン', 'パックンフラワー', 'ジョーカー', '勇者',
  'バンジョー＆カズーイ', 'テリー', 'ベレト／ベレス', 'ミェンミェン', 'スティーブ',
  'セフィロス', 'ホムラ／ヒカリ', 'カズヤ', 'ソラ'
];
const normalizedKnownCharacters = new Set(knownCharacters.map((name) => name.normalize('NFKC')));
const aliasEntries = Object.entries(CHARACTER_ALIASES)
  .map(([alias, officialName]) => [String(alias).normalize('NFKC'), String(officialName)])
  .filter(([alias, officialName]) => alias && normalizedKnownCharacters.has(officialName.normalize('NFKC')));
const characterPatterns = [
  ...knownCharacters.map((name) => ({ match: name.normalize('NFKC'), officialName: name })),
  ...aliasEntries.map(([match, officialName]) => ({ match, officialName })),
].sort((a, b) => b.match.length - a.match.length);
// キャラ名の直後が文字列の続きなら誤認識を避ける。
// 単独名・空白・数字・記号の後に続く表記を認識し、「ソラニン」などは除外する。
const isJapaneseWordChar = (char) => Boolean(char && /[ぁ-んァ-ヶ一-龯々ー]/u.test(char));
const isNameContinuation = (char) => Boolean(char && /[A-Za-zぁ-んァ-ヶ一-龯々ー]/u.test(char));
const findExactName = (text, name) => {
  let fromIndex = 0;
  while (fromIndex <= text.length - name.length) {
    const index = text.indexOf(name, fromIndex);
    if (index === -1) return -1;
    const nextChar = text[index + name.length];
    if (!isJapaneseWordChar(nextChar) && !(nextChar && /[A-Za-z]/u.test(nextChar))) return index;
    // 数字・空白・記号は区切りとして認める。日本語や英字が続く場合だけ除外。
    fromIndex = index + name.length;
  }
  return -1;
};
const removeExactName = (text, name) => {
  let result = '';
  let fromIndex = 0;
  while (fromIndex < text.length) {
    const index = text.indexOf(name, fromIndex);
    if (index === -1) return result + text.slice(fromIndex);
    const nextChar = text[index + name.length];
    if (isNameContinuation(nextChar)) {
      result += text.slice(fromIndex, index + name.length);
      fromIndex = index + name.length;
    } else {
      result += text.slice(fromIndex, index) + ' ';
      fromIndex = index + name.length;
    }
  }
  return result;
};


export default function StatsPage() {
  const [archiveData, setData] = useState(null);
  const [seriesTag, setSeriesTag] = useState('人形劇');
  const [createdTournaments, setCreatedTournaments] = useState([]);
  const [newDataError, setNewDataError] = useState('');
  useEffect(() => {
    let active = true;
    const snapshot = readTabSnapshot('stats-created');
    if (snapshot) setCreatedTournaments(snapshot);
    let persisted = null;
    try {
      const old = JSON.parse(localStorage.getItem('amiconne-created-stats-v2') || 'null');
      if (old?.version === 2 && Array.isArray(old.tournaments)) {
        persisted = old;
        setCreatedTournaments(old.tournaments);
      } else {
        // Use the earlier 30-minute cache as a display-only migration fallback.
        const previous = JSON.parse(localStorage.getItem('amiconne-created-stats-v1') || 'null');
        if (previous?.version === 1 && Array.isArray(previous.tournaments)) {
          setCreatedTournaments(previous.tournaments);
        }
      }
    } catch {}

    (async () => {
      try {
        let manifest = null;
        try { manifest = await loadHistoryRevision(); }
        catch (error) { console.warn('Ranking revision unavailable:', error); }
        const version = manifest?.verified ? rankingHistoryRevision(manifest) : '';
        // There is no time-based expiry on the calculated ranking. The tiny
        // manifest is checked periodically; matching data stays local forever.
        if (persisted && (!version || persisted.revision === version)) return;
        const response = await fetch('/api/stats/identity-links' +
          (version ? '?revision=' + encodeURIComponent(version) : ''), {
          cache: 'no-store',
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '大会情報を取得できませんでした。');
        const actual = result.archiveRevision && (result.archiveRevision + ':' +
          (result.identityRevision || 'unversioned'));
        // A CDN or server cache can lag the just-updated manifest by seconds.
        // Never save the older aggregate under the NEW revision forever.
        if (version && actual !== version) {
          if (persisted || snapshot) return;
          console.warn('ランキング更新がまだ反映されていません。');
        }
        if (!active) return;
        const tournaments = result.tournaments || [];
        setCreatedTournaments(tournaments);
        writeTabSnapshot('stats-created', tournaments);
        if (version && actual === version) {
          try {
            localStorage.setItem('amiconne-created-stats-v2', JSON.stringify({
              version: 2, revision: version, tournaments,
            }));
            localStorage.removeItem('amiconne-created-stats-v1');
          } catch {}
        }
      } catch (error) {
        if (active) setNewDataError(error.message);
      }
    })();
    return () => { active = false; };
  }, []);
  const availableTags = [...new Set(['人形劇', ...createdTournaments.flatMap(t => t.seriesTags || []).map(tag => String(tag).trim()).filter(Boolean)])].sort((a,b) => a.localeCompare(b, 'ja'));
  const data = useMemo(() => {
    if (!archiveData) return null;
    const includeArchive = seriesTag === 'all' || seriesTag === '人形劇';
    const archiveTournaments = includeArchive ? (archiveData.tournaments || []) : [];
    const archiveRecords = includeArchive ? (archiveData.records || []) : [];
    const archivePlayers = includeArchive ? (archiveData.players || []) : [];
    // The server is the source of truth for new tournaments; never append browser snapshots.
    const uniqueNew = [...new Map(createdTournaments.filter(t => t.id != null).map(t => [String(t.id), t])).values()];
    const selectedNew = uniqueNew.filter(t => seriesTag === 'all' || (t.seriesTags || []).some(tag => String(tag).trim() === seriesTag));
    const maxArchiveNumber = archiveTournaments.reduce((max, t) => Math.max(max, Number(t.number) || 0), 0);
    const players = new Map(archivePlayers.map(p => [canonicalAccountId(p.id), { ...p, id: canonicalAccountId(p.id) }]));
    const records = archiveRecords.map(r => ({ ...r, winnerId: canonicalAccountId(r.winnerId), loserId: canonicalAccountId(r.loserId) }));
    const tournaments = [...archiveTournaments];
    // Within each tag the tournament sequence is independent: unrelated tags
    // must not create gaps or advance the season / inactivity counter.
    selectedNew.forEach((t, index) => {
      const number = maxArchiveNumber + index + 1;
      tournaments.push({ number, name: t.name, date: t.date || t.createdAt || '', players: t.players.length, participantIds: [...new Set([...t.players.map(p => canonicalAccountId(p.id)), ...(t.demoTierIds || [])])], id: t.id, seriesTags: t.seriesTags, championId: t.championId, runnerUpId: t.runnerUpId, thirdPlaceIds: t.thirdPlaceIds || [], characterRestriction: t.characterRestriction === true, characterDeclaration: t.characterDeclaration === true, isNewTournament: true });
      for (const player of t.players) {
        const id = canonicalAccountId(player.id);
        if (!players.has(id)) players.set(id, { id, name: player.name });
      }
      const eventPlayerNames = new Map(t.players.map(p => [canonicalAccountId(p.id), p.name]));
      for (const match of t.matches) {
        const winnerId = canonicalAccountId(match.winnerId);
        const loserId = canonicalAccountId(match.loserId);
        if (winnerId === loserId) continue;
        records.push({ tournamentNumber: number, winnerId, loserId,
          winner: eventPlayerNames.get(winnerId) || players.get(winnerId)?.name || '',
          loser: eventPlayerNames.get(loserId) || players.get(loserId)?.name || '' });
      }
    });
    const stats = {};
    for (const record of records) {
      const winner = String(record.winnerId), loser = String(record.loserId);
      if (!stats[winner]) stats[winner] = {};
      if (!stats[loser]) stats[loser] = {};
      if (!stats[winner][loser]) stats[winner][loser] = { wins: 0, losses: 0 };
      if (!stats[loser][winner]) stats[loser][winner] = { wins: 0, losses: 0 };
      stats[winner][loser].wins++;
      stats[loser][winner].losses++;
    }
    for (const opponents of Object.values(stats)) for (const stat of Object.values(opponents)) {
      stat.rate = Math.round(1000 * stat.wins / (stat.wins + stat.losses)) / 10;
    }
    return { ...archiveData, tournaments, records, players: [...players.values()], stats, matches: records.length };
  }, [archiveData, createdTournaments, seriesTag]);
  const archiveInputRef = useRef(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [overlaySyncStatus, setOverlaySyncStatus] = useState('ローカル連携は未確認です。');
  const [selected, setSelected] = useState(() => {
    if (typeof window === 'undefined') return 'all';
    return localStorage.getItem('ningyogeki-selected-player') || 'all';
  });
  const [playerSearch, setPlayerSearch] = useState('');
  const [playerSearchOpen, setPlayerSearchOpen] = useState(false);
  const [show, setShow] = useState(false);
  const [showAllTitles, setShowAllTitles] = useState(false);
  const [sortKey, setSortKey] = useState('opponent');
  const [sortDir, setSortDir] = useState('asc');
  const [season, setSeason] = useState('current');
  const [matrixSeason, setMatrixSeason] = useState('current');
  const [rateChartPlayers, setRateChartPlayers] = useState([]);
  const [characterComments, setCharacterComments] = useState(null);
  const [characterError, setCharacterError] = useState('');
  const [expandedSoloCharacters, setExpandedSoloCharacters] = useState([]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('ningyogeki-character-comments-v7');
      if (saved) setCharacterComments(JSON.parse(saved));
    } catch {}
  }, []);

  // キャラクターコメントはバックアップに保存されたキャッシュのみを使用する。
  // Smashmateへの自動アクセスは行わない。



  useEffect(() => {
    // Client-side tab navigation reuses the in-session snapshot.
    localStorage.setItem('ningyogeki-offline-mode', 'true');
    const snapshot = readTabSnapshot('stats-archive');
    if (snapshot?.tournaments && snapshot?.records) { setData(snapshot); return; }
    try {
      const saved = JSON.parse(localStorage.getItem('ningyogeki-archive-cache-v1') || 'null');
      if (saved?.data?.tournaments && saved?.data?.records) {
        setData(saved.data);
        // 人形劇の旧データは確定済み。再表示のたびに大容量の
        // GitHubバックアップを取り直さず、明示的な更新時だけ取得する。
        return;
      }
    } catch (e) {
      console.warn('保存済み大会バックアップを読み込めませんでした', e);
    }
    loadGitHubArchive(false);

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('ningyogeki-selected-player', selected);
    } catch (e) {
      console.error('選択中の選手の保存に失敗しました', e);
    }
  }, [selected]);

  async function syncToOverlay(payload = data) {
    if (!payload) return;
    setOverlaySyncStatus('ローカル連携へ同期中…');
    try {
      const response = await fetch('http://127.0.0.1:4173/api/sync-stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) {
        throw new Error(result.error || `HTTP ${response.status}`);
      }
      setOverlaySyncStatus(`ローカル連携へ同期済み（${result.tournaments}大会）`);
    } catch (e) {
      console.warn('ローカル連携への同期に失敗しました', e);
      setOverlaySyncStatus('ローカル連携サーバーに接続できません。起動後に再試行してください。');
    }
  }

  useEffect(() => {
    if (!data) return;

    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(data)
      );
    } catch (e) {
      console.error(
        'データ保存に失敗しました',
        e
      );
    }

  }, [data]);

  function toggleSort(key) {
    if (sortKey === key) {
      setSortDir((dir) =>
        dir === 'desc' ? 'asc' : 'desc'
      );
    } else {
      setSortKey(key);
      setSortDir(
        key === 'opponent' ? 'asc' : 'desc'
      );
    }
  }

  function sortMark(key) {
    return sortKey === key
      ? sortDir === 'asc'
        ? ' ▲'
        : ' ▼'
      : '';
  }

  function exportArchive() {
    if (!data) return;

    let savedData = data;
    let savedCharacterComments = Array.isArray(characterComments) ? characterComments : [];

    try {
      const storedData =
        localStorage.getItem(STORAGE_KEY) ||
        localStorage.getItem('ningyogeki-stats-v3');
      if (storedData) savedData = JSON.parse(storedData);
    } catch (e) {
      console.warn('保存済み戦績の読み取りに失敗しました。画面上のデータを出力します。', e);
    }

    try {
      const storedComments = localStorage.getItem('ningyogeki-character-comments-v7');
      if (storedComments) savedCharacterComments = JSON.parse(storedComments);
    } catch (e) {
      console.warn('保存済みコメントの読み取りに失敗しました。画面上のデータを出力します。', e);
    }

    const archive = {
      archiveFormat: 'ningyogeki-stats-archive',
      archiveVersion: 1,
      exportedAt: new Date().toISOString(),
      source: 'https://ningyogeki-stats.vercel.app/',
      description: '人形劇戦績サイトのローカル保存用アーカイブ。元データを保持し、再集計できるようにする。',
      data: savedData,
      characterComments: savedCharacterComments,
      manualCharacterReports: MANUAL_CHARACTER_REPORTS,
      characterAliases: CHARACTER_ALIASES,
      notes: [
        'dataにはエクスポート時点でブラウザに保存されていた大会・選手・対戦記録が含まれます。',
        'characterCommentsは取得済みコメントのキャッシュです。未取得大会のコメントは含まれません。',
        '手動登録キャラ報告と表記ゆれ辞書は、当時の集計結果を再現するために含めています。',
      ],
    };

    const blob = new Blob([JSON.stringify(archive, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const date = new Date().toLocaleDateString('sv-SE');
    link.href = url;
    link.download = `ningyogeki-archive-${date}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function importArchive(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const archive = JSON.parse(await file.text());
      if (archive?.archiveFormat !== 'ningyogeki-stats-archive' ||
          !archive?.data?.players || !archive?.data?.tournaments ||
          !archive?.data?.records) {
        throw new Error('人形劇戦績サイトのバックアップJSONではありません。');
      }
      const importedData = archive.data;
      const message = 'バックアップを読み込みます。大会：' +
        importedData.tournaments.length + '件、対戦記録：' +
        importedData.records.length + '件。現在の保存データを置き換えます。よろしいですか？';
      if (!window.confirm(message)) return;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(importedData));
      if (Array.isArray(archive.characterComments)) {
        localStorage.setItem('ningyogeki-character-comments-v7', JSON.stringify(archive.characterComments));
        setCharacterComments(archive.characterComments);
      }
      localStorage.setItem('ningyogeki-offline-mode', 'true');
      setData(importedData);
      // Keep the last selected player when refreshing the archive.
      setSeason('current');
      setMatrixSeason('current');
      setError('');
      setCharacterError('');
      setOverlaySyncStatus('バックアップを読み込みました。オフラインモード中はSmashmateへ接続しません。');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'バックアップを読み込めませんでした。');
    }
  }

  async function loadGitHubArchive(confirmReplace = true) {
    try {
      // Do not hide previously cached stats while refreshing in the background.
      setLoading(!archiveData);
      setLoadProgress(0);
      setError('');
      const response = await fetch('/api/ningyogeki-archive', { cache: 'no-store' });
      if (!response.ok) throw new Error('GitHubに保存したバックアップを取得できませんでした。');

      let archive;
      const totalBytes = Number(response.headers.get('content-length')) || 0;
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        const chunks = [];
        let receivedBytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          receivedBytes += value.length;
          if (totalBytes > 0) {
            setLoadProgress(Math.min(99, Math.floor((receivedBytes / totalBytes) * 100)));
          } else {
            setLoadProgress((current) => Math.min(90, current + 5));
          }
        }
        const bytes = new Uint8Array(receivedBytes);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        archive = JSON.parse(new TextDecoder().decode(bytes));
      } else {
        archive = await response.json();
      }
      setLoadProgress(100);
      if (archive?.archiveFormat !== 'ningyogeki-stats-archive' ||
          !archive?.data?.players || !archive?.data?.tournaments ||
          !archive?.data?.records) {
        throw new Error('GitHub上のJSONが人形劇戦績サイトのバックアップ形式ではありません。');
      }
      const importedData = archive.data;
      // GitHub archive is authoritative. Never merge local tournaments or matches.
      const mergedData = importedData;
      const mergedRecords = importedData.records || [];
      try { localStorage.setItem('ningyogeki-archive-cache-v1', JSON.stringify({ data: mergedData })); } catch {}
      localStorage.setItem(STORAGE_KEY, JSON.stringify(mergedData));

      // キャラクターコメントもバックアップとブラウザ保存分を統合する。
      try {
        const existingComments = JSON.parse(localStorage.getItem('ningyogeki-character-comments-v7') || '[]');
        const commentMap = new Map();
        for (const comment of [...(Array.isArray(existingComments) ? existingComments : []), ...(Array.isArray(archive.characterComments) ? archive.characterComments : [])]) {
          commentMap.set(JSON.stringify(comment), comment);
        }
        const mergedComments = [...commentMap.values()];
        localStorage.setItem('ningyogeki-character-comments-v7', JSON.stringify(mergedComments));
        setCharacterComments(mergedComments);
      } catch (e) {
        console.warn('キャラクターコメントの統合に失敗しました。', e);
      }

      localStorage.setItem('ningyogeki-offline-mode', 'true');
      setData(mergedData);
      writeTabSnapshot('stats-archive', mergedData);
      // Keep the last selected player when refreshing the archive.
      setSeason('current');
      setMatrixSeason('current');
      setError('');
      setCharacterError('');
      setOverlaySyncStatus(`共通バックアップを読み込みました（${mergedData.tournaments.length}大会・${mergedRecords.length}対戦記録）。Smashmateには接続しません。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'GitHubのバックアップを読み込めませんでした。');
    } finally {
      setLoading(false);
      setLoadProgress(0);
    }
  }

  const playerTournamentStats = useMemo(() => {
    const appearances = new Map();
    const wins = new Map();
    const champions = new Map();
    const recordsByTournament = new Map();

    for (const record of data?.records || []) {
      const number = Number(record.tournamentNumber);
      if (!Number.isFinite(number)) continue;
      if (!recordsByTournament.has(number)) recordsByTournament.set(number, []);
      recordsByTournament.get(number).push(record);

      for (const id of [record.winnerId, record.loserId]) {
        const key = String(id);
        if (!appearances.has(key)) appearances.set(key, new Set());
        appearances.get(key).add(number);
      }
    }

    for (const [number, records] of recordsByTournament) {
      const losers = new Set(records.map((record) => String(record.loserId)));
      const participants = new Set(records.flatMap((record) => [
        String(record.winnerId),
        String(record.loserId),
      ]));
      const unbeaten = [...participants].filter((id) => !losers.has(id));
      if (unbeaten.length === 1) {
        const key = unbeaten[0];
        champions.set(number, key);
        wins.set(key, (wins.get(key) || 0) + 1);
      }
    }

    // A completed tournament's official final result is authoritative.
    // Inferring an undefeated player from match records is unreliable for byes.
    for (const tournament of data?.tournaments || []) {
      if (!tournament.isNewTournament || !tournament.championId) continue;
      const number = Number(tournament.number);
      if (!Number.isFinite(number)) continue;
      const championId = canonicalAccountId(tournament.championId);
      const previous = champions.get(number);
      if (previous === championId) continue;
      if (previous) wins.set(previous, Math.max(0, (wins.get(previous) || 0) - 1));
      champions.set(number, championId);
      wins.set(championId, (wins.get(championId) || 0) + 1);
    }

    return { appearances, wins, champions, recordsByTournament };
  }, [data]);

  const sortedPlayers = useMemo(
    () =>
      data
        ? [...data.players].sort((a, b) => {
            const appearancesA = playerTournamentStats.appearances.get(String(a.id))?.size || 0;
            const appearancesB = playerTournamentStats.appearances.get(String(b.id))?.size || 0;
            const winsA = playerTournamentStats.wins.get(String(a.id)) || 0;
            const winsB = playerTournamentStats.wins.get(String(b.id)) || 0;
            return appearancesB - appearancesA ||
              winsB - winsA ||
              String(a.name).localeCompare(String(b.name), 'ja');
          })
        : [],
    [data, playerTournamentStats]
  );

  const filteredPlayers = useMemo(() => {
    const query = playerSearch.trim().toLocaleLowerCase('ja');
    if (!query) return sortedPlayers;
    return sortedPlayers.filter((player) =>
      String(player.name).toLocaleLowerCase('ja').includes(query) ||
      String(player.id).includes(query)
    );
  }, [sortedPlayers, playerSearch]);

  const seasons = useMemo(() => {
    if (seriesTag !== '人形劇' || !data?.tournaments?.length) return [];

    const max = Math.max(
      ...data.tournaments.map(
        (t) => Number(t.number) || 0
      )
    );

    const completed = Math.floor(max / 25);

    return Array.from(
      {
        length: completed,
      },
      (_, i) => ({
        key: String(i + 1),
        label: `シーズン${i + 1}`,
        from: i * 25 + 1,
        to: (i + 1) * 25,
      })
    );
  }, [data, seriesTag]);

  // 同じデータに対するシーズン別Elo計算を共有し、重複計算を避ける。
  const getEloResult = useMemo(() => {
    const cache = new Map();
    return (targetSeason) => {
      const key = String(targetSeason);
      if (!cache.has(key)) {
        cache.set(key, calculateElo(data, key));
      }
      return cache.get(key);
    };
  }, [data]);

  // Tier labels are specific to 人形劇; rating results still apply to every tag.
  const tournamentTierScores = useMemo(
    () => seriesTag === '人形劇' ? calculateTournamentTierScores(data, getEloResult) : {},
    [data, getEloResult, seriesTag]
  );

  const tournamentChampions = useMemo(() => {
    const playerNames = new Map(
      (data?.players || []).map((player) => [String(player.id), player.name])
    );
    const champions = new Map();

    for (const [number, records] of playerTournamentStats.recordsByTournament) {
      const losers = new Set(records.map((record) => String(record.loserId)));
      const participants = new Set(
        records.flatMap((record) => [
          String(record.winnerId),
          String(record.loserId),
        ])
      );
      const unbeaten = [...participants].filter((id) => !losers.has(id));

      if (unbeaten.length === 1) {
        champions.set(number, playerNames.get(unbeaten[0]) || '');
      }
    }

    return champions;
  }, [data, playerTournamentStats]);

  const maxTournament = data?.tournaments?.length
    ? Math.max(
        ...data.tournaments.map(
          (t) => Number(t.number) || 0
        )
      )
    : 0;

  const currentSeason = maxTournament > 0
    ? String(Math.floor((maxTournament - 1) / 25) + 1)
    : '1';

  // 人形劇だけ25大会ごとに区切る。他のタグは全期間の通算レートを使用。
  const selectedSeason = seriesTag === '人形劇'
    ? (season === 'current' ? currentSeason : season)
    : 'all';

  const eloResult = useMemo(
    () => getEloResult(selectedSeason),
    [getEloResult, selectedSeason]
  );

  // Eloはここで1回だけ計算し、
  // ランキングはその最終結果を並べるだけにする。
  const ranking = eloResult.ranking;
  const matchHistory = eloResult.history;

  const matrixSelectedSeason = seriesTag === '人形劇'
    ? (matrixSeason === 'current' ? currentSeason : matrixSeason)
    : 'all';

  const matrixStats = useMemo(() => {
    if (matrixSelectedSeason === 'all') return data?.stats || {};
    const firstTournament = (Number(matrixSelectedSeason) - 1) * 25 + 1;
    const lastTournament = Number(matrixSelectedSeason) * 25;
    const stats = {};

    for (const record of data?.records || []) {
      const tournamentNumber = Number(record.tournamentNumber) || 0;
      if (tournamentNumber < firstTournament || tournamentNumber > lastTournament) continue;

      const winnerId = String(record.winnerId);
      const loserId = String(record.loserId);
      if (!stats[winnerId]) stats[winnerId] = {};
      if (!stats[loserId]) stats[loserId] = {};
      if (!stats[winnerId][loserId]) stats[winnerId][loserId] = { wins: 0, losses: 0 };
      if (!stats[loserId][winnerId]) stats[loserId][winnerId] = { wins: 0, losses: 0 };
      stats[winnerId][loserId].wins += 1;
      stats[loserId][winnerId].losses += 1;
    }

    for (const playerStats of Object.values(stats)) {
      for (const stat of Object.values(playerStats)) {
        const total = stat.wins + stat.losses;
        stat.rate = total ? Math.round((stat.wins / total) * 1000) / 10 : 0;
      }
    }
    return stats;
  }, [data, matrixSelectedSeason]);

  const matrixPlayers = useMemo(() => {
    const participantIds = matrixSelectedSeason === 'all'
      ? new Set(playerTournamentStats.appearances.keys())
      : new Set(Object.keys(matrixStats));
    return sortedPlayers.filter((player) => participantIds.has(String(player.id)));
  }, [matrixSelectedSeason, sortedPlayers, playerTournamentStats, matrixStats]);


  useEffect(() => {
    const requestedName = new URLSearchParams(window.location.search).get('player');
    if (!requestedName || !data?.players?.length) return;
    const player = data.players.find(p => String(p.name).trim() === requestedName.trim());
    if (player) setSelected(String(player.id));
  }, [data]);

  const selectedPlayer = data?.players.find(
    (player) =>
      String(player.id) === String(selected)
  );

  const selectedAchievements = useMemo(
    () => getPlayerAchievements(data, selected, playerTournamentStats.champions),
    [data, selected, playerTournamentStats]
  );

  const selectedCharacterStats = useMemo(() => {
    const characterTargetPlayer = data?.players?.find((player) => String(player.id) === String(selected));
    if (!characterTargetPlayer) return { counts: [], total: 0, tournaments: 0 };
    const counts = new Map();
    const seenTournaments = new Set();
    const reportedByTournament = new Map();
    let matchedComments = 0;
    let parsedComments = 0;
    const targetCanonicalId = canonicalAccountId(characterTargetPlayer.id);
    const targetNormalizedName = normalizePlayerName(characterTargetPlayer.name);
    // いぶ選手の過去大会は手動登録を優先し、同じ大会のコメント集計と二重計上しない。
    const manualReportsByTournament = new Map();
    const tournamentsByNormalizedName = new Map();
    const tournamentsByNumber = new Map();
    for (const tournament of data.tournaments || []) {
      const normalizedName = normalizeTournamentName(tournament.name);
      if (!tournamentsByNormalizedName.has(normalizedName)) {
        tournamentsByNormalizedName.set(normalizedName, tournament);
      }
      const number = Number(tournament.number);
      if (Number.isFinite(number) && !tournamentsByNumber.has(number)) {
        tournamentsByNumber.set(number, tournament);
      }
    }
    if (seriesTag === '人形劇' || seriesTag === 'all') {
      for (const report of MANUAL_CHARACTER_REPORTS) {
        // playerId なしの既存手動データは「いぶ」専用。playerId ありは指定選手だけに適用。
        if (report.playerId
          ? canonicalAccountId(report.playerId) !== targetCanonicalId
          : targetCanonicalId !== '81727') continue;
        const reportName = String(report.tournamentName || '');
        let tournament = tournamentsByNormalizedName.get(normalizeTournamentName(reportName));
        if (!tournament) {
          const numberMatch = reportName.match(/人形劇\s*#?\s*(\d+)/u);
          if (numberMatch) {
            tournament = tournamentsByNumber.get(Number(numberMatch[1]));
          }
        }
        const number = Number(tournament?.number);
        if (!Number.isFinite(number)) continue;
        const characters = [...new Set(
          (Array.isArray(report.characters) ? report.characters : [])
            .map((name) => String(name || '').trim())
            .filter(Boolean)
        )];
        // 空欄のテンプレート行はコメント集計を止めない。キャラが入力済みの大会だけ手動登録を優先する。
        if (characters.length > 0) manualReportsByTournament.set(number, characters);
      }
    }
    for (const tournament of ((seriesTag === '人形劇' || seriesTag === 'all') ? (characterComments || []) : [])) {
      // 過去大会を手動登録している場合、その大会のコメントは集計対象から外す。
      if (manualReportsByTournament.has(Number(tournament.number))) continue;
      const usedInTournament = new Set();
      for (const comment of tournament.comments || []) {
        const commentUserId = String(comment.userId || '').trim();
        const matchesById =
          Boolean(commentUserId) &&
          canonicalAccountId(commentUserId) === targetCanonicalId;
        // コメントHTMLの形式によって投稿者IDが取得できない場合に限り、名前の完全一致で補完する。
        // IDが取得できているコメントは、従来どおりIDを優先して誤判定を避ける。
        // IDが一致しない場合も、投稿者名が正規化後に完全一致するなら同一選手として扱う。
        // 旧アカウントIDなどで登録IDとコメントIDが異なるケースを取りこぼさない。
        const matchesByName =
          normalizePlayerName(comment.name) === targetNormalizedName;
        if (!matchesById && !matchesByName) continue;
        matchedComments += 1;
        let remainingText = String(comment.text || '').normalize('NFKC');
        // 正式名と辞書の別表記を同じ正式名に統一してから、大会ごとに重複を除く。
        for (const pattern of characterPatterns) {
          const foundAt = findExactName(remainingText, pattern.match);
          if (foundAt !== -1) {
            if (!usedInTournament.has(pattern.officialName)) {
              counts.set(pattern.officialName, (counts.get(pattern.officialName) || 0) + 1);
              parsedComments += 1;
              usedInTournament.add(pattern.officialName);
              seenTournaments.add(Number(tournament.number));
            }
            remainingText = removeExactName(remainingText, pattern.match);
          }
        }
      }
      if (usedInTournament.size) reportedByTournament.set(Number(tournament.number), new Set([...(reportedByTournament.get(Number(tournament.number)) || []), ...usedInTournament]));
    }
    for (const [number, characters] of manualReportsByTournament) {
      const used = new Set();
      for (const character of characters) {
        used.add(character);
        counts.set(character, (counts.get(character) || 0) + 1);
      }
      if (used.size) {
        seenTournaments.add(number);
        reportedByTournament.set(number, used);
      }
    }
    // New events use the submitted post-tournament reports, never comment parsing.
    // Recompute from the current server snapshot so a later ID link or report update
    // cannot double-count the same tournament.
    // Reuse the exact tag-local tournament numbers from the rating dataset.
    const tournamentNumbersById = new Map((data.tournaments || [])
      .filter(t => t.isNewTournament)
      .map(t => [String(t.id), Number(t.number)]));
    const allNew = [...new Map(createdTournaments.filter(t => t.id != null).map(t => [String(t.id), t])).values()];
    for (const tournament of allNew) {
      const number = tournamentNumbersById.get(String(tournament.id));
      if (number == null) continue;
      const report = (tournament.characterReports || []).find(r => canonicalAccountId(r.playerId) === targetCanonicalId);
      if (!report) continue;
      const used = new Set((report.characters || []).map(name => String(name || '').trim()).filter(Boolean));
      if (!used.size) continue;
      // One fighter is counted once per event regardless of repeated copies or colors.
      for (const character of used) counts.set(character, (counts.get(character) || 0) + 1);
      seenTournaments.add(number);
      reportedByTournament.set(number, used);
    }
    // 参加大会・優勝集計で作成した大会別記録を再利用する。
    // キャラクター単騎判定では、各記録のIDを canonical 化してから判定する。
    const champions = new Map();
    for (const [number, records] of playerTournamentStats.recordsByTournament) {
      // 同一選手の旧IDと統合後IDが混在していても、同一選手として優勝判定する。
      const losers = new Set(records.map((record) => canonicalAccountId(record.loserId)));
      const participants = new Set(
        records.flatMap((record) => [
          canonicalAccountId(record.winnerId),
          canonicalAccountId(record.loserId),
        ])
      );
      const unbeaten = [...participants].filter((id) => !losers.has(id));
      if (unbeaten.length === 1) champions.set(number, unbeaten[0]);
    }
    for (const tournament of data.tournaments || []) {
      if (tournament.isNewTournament && tournament.championId != null) {
        champions.set(Number(tournament.number), canonicalAccountId(tournament.championId));
      }
    }
    const playerId = targetCanonicalId;
    // Character-restricted cups don't qualify for single-character titles.
    // Character use and championship history remain fully counted.
    const restrictedTournamentNumbers = new Set((data.tournaments || [])
      .filter(t => t.characterRestriction === true || t.characterDeclaration === true)
      .map(t => Number(t.number)));
    const soloAchievements = [...reportedByTournament.entries()]
      .filter(([number, characters]) => champions.get(number) === playerId && characters.size === 1 && !restrictedTournamentNumbers.has(number))
      .map(([number, characters]) => ({ number, character: [...characters][0] }))
      .sort((a, b) => {
        // The UI groups achievements by fighter, preserving the order of the
        // first entry. Chronological events therefore put the earliest first
        // solo title for each fighter first, even after later repeat wins.
        const aDate = tournamentsByNumber.get(a.number)?.date;
        const bDate = tournamentsByNumber.get(b.number)?.date;
        const toTime = (value) => {
          if (!value) return NaN;
          const text = String(value).trim().replace(' ', 'T');
          const japanLocal = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.test(text);
          return Date.parse(japanLocal ? (text.includes('T') ? text : text + 'T00:00:00') + '+09:00' : text);
        };
        const timeA = toTime(aDate);
        const timeB = toTime(bDate);
        if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
          return timeA - timeB;
        }
        // Old records without reliable dates still have chronological numbers.
        return a.number - b.number;
      });
    return { counts: [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ja')), total: [...counts.values()].reduce((sum, value) => sum + value, 0), tournaments: seenTournaments.size, soloAchievements, matchedComments, parsedComments, targetId: String(characterTargetPlayer.id), fetchedComments: (characterComments || []).reduce((sum, item) => sum + (item.comments?.length || 0), 0), fetchErrors: (characterComments || []).filter((item) => item.error).length };
  }, [data, selected, characterComments, playerTournamentStats, createdTournaments, archiveData, seriesTag]);

  const recentResultsByOpponent = useMemo(() => {
    const results = new Map();
    if (!data?.records || !selectedPlayer) return results;

    const playerId = String(selectedPlayer.id);
    for (const record of data.records) {
      if (record?.winnerId == null || record?.loserId == null) continue;
      const winnerId = String(record.winnerId);
      const loserId = String(record.loserId);
      let opponentId;
      let result;

      if (winnerId === playerId) {
        opponentId = loserId;
        result = 'W';
      } else if (loserId === playerId) {
        opponentId = winnerId;
        result = 'L';
      } else {
        continue;
      }

      if (!results.has(opponentId)) results.set(opponentId, []);
      results.get(opponentId).push({
        result,
        tournamentNumber: Number(record.tournamentNumber) || 0,
      });
    }

    for (const [opponentId, matches] of results) {
      results.set(
        opponentId,
        matches
          .sort((a, b) => b.tournamentNumber - a.tournamentNumber)
          .slice(0, 5)
      );
    }

    return results;
  }, [data, selectedPlayer]);

  const opponentRows = useMemo(() => {
    if (!data || !selectedPlayer) return [];

    return data.players
      .filter(
        (player) =>
          String(player.id) !==
            String(selectedPlayer.id) &&
          data.stats?.[selectedPlayer.id]?.[player.id]
      )
      .map((player) => ({
        player,
        stat: data.stats[
          selectedPlayer.id
        ][player.id],
      }))
      .sort((a, b) => {
        if (sortKey === 'opponent') {
          const result =
            a.player.name.localeCompare(
              b.player.name,
              'ja'
            );

          return sortDir === 'asc'
            ? result
            : -result;
        }

        const av =
          sortKey === 'rate'
            ? a.stat.rate || 0
            : (a.stat.wins || 0) +
              (a.stat.losses || 0);

        const bv =
          sortKey === 'rate'
            ? b.stat.rate || 0
            : (b.stat.wins || 0) +
              (b.stat.losses || 0);

        return sortDir === 'asc'
          ? av - bv ||
              b.stat.wins - a.stat.wins
          : bv - av ||
              b.stat.wins - a.stat.wins;
      });
  }, [
    data,
    selectedPlayer,
    sortKey,
    sortDir,
  ]);

  const chartPlayerIds = selectedSeason === 'all' ? rateChartPlayers : rateChartPlayers.slice(0, 1);

  const ratingTrends = useMemo(() => {
    if (!chartPlayerIds.length) return [];

    // 選択中の選手に関係する試合だけを1回の走査でまとめる。
    // 選手ごとに全履歴を再検索しない。履歴の順序と採用条件は従来どおり。
    const selectedIds = new Set(chartPlayerIds.map((id) => String(id)));
    const matchesByPlayer = new Map();
    const seasonMatchCounts = new Map();

    for (const match of matchHistory) {
      const tournamentNumber = Number(match.tournamentNumber) || 0;
      const isInSeason =
        selectedSeason !== 'all' &&
        tournamentNumber >= (Number(selectedSeason) - 1) * 25 + 1 &&
        tournamentNumber < (Number(selectedSeason) - 1) * 25 + 26;

      const winnerId = String(match.winnerId);
      if (selectedIds.has(winnerId)) {
        if (isInSeason) {
          seasonMatchCounts.set(winnerId, (seasonMatchCounts.get(winnerId) || 0) + 1);
        } else if (!seasonMatchCounts.has(winnerId)) {
          seasonMatchCounts.set(winnerId, 0);
        }
        if (match.winnerAfter != null) {
          if (!matchesByPlayer.has(winnerId)) matchesByPlayer.set(winnerId, []);
          matchesByPlayer.get(winnerId).push({
            tournamentNumber,
            rating: match.winnerAfter,
            match,
          });
        }
      }

      const loserId = String(match.loserId);
      if (selectedIds.has(loserId) && loserId !== winnerId) {
        if (isInSeason) {
          seasonMatchCounts.set(loserId, (seasonMatchCounts.get(loserId) || 0) + 1);
        } else if (!seasonMatchCounts.has(loserId)) {
          seasonMatchCounts.set(loserId, 0);
        }
        if (match.loserAfter != null) {
          if (!matchesByPlayer.has(loserId)) matchesByPlayer.set(loserId, []);
          matchesByPlayer.get(loserId).push({
            tournamentNumber,
            rating: match.loserAfter,
            match,
          });
        }
      }
    }

    return chartPlayerIds.map((rateChartPlayer, playerIndex) => {

    const playerId = String(rateChartPlayer);
    const playerMatches = matchesByPlayer.get(playerId) || [];

    const xMin = selectedSeason === 'all'
      ? 1
      : (Number(selectedSeason) - 1) * 25 + 1;
    const seasonRatings = playerMatches.filter(
      (point) =>
        selectedSeason === 'all' ||
        (point.tournamentNumber >= xMin && point.tournamentNumber < xMin + 25)
    );
    const hasSeasonParticipation = selectedSeason === 'all' || seasonRatings.length > 0;
    const previousRating = playerMatches
      .filter((point) => point.tournamentNumber < xMin)
      .at(-1)?.rating;
    const seasonEndTournament = selectedSeason === 'all'
      ? Math.max(xMin + 1, seasonRatings.at(-1)?.tournamentNumber ?? xMin)
      : xMin + 24;
    const points = [];
    let currentRating = previousRating ?? ELO_INITIAL_RATING;
    let matchCount = 0;

    const matchesInSeason = selectedSeason === 'all'
      ? playerMatches
      : seasonRatings;

    if (selectedSeason === 'all') {
      // 「すべて」は大会ごとの最終レートを描く。
      // 初参加大会から大会番号を横軸にし、不参加大会ではレートを維持する。
      const finalRatingByTournament = new Map();
      for (const point of playerMatches) {
        finalRatingByTournament.set(point.tournamentNumber, point.rating);
      }

      if (finalRatingByTournament.size > 0) {
        const firstPlayedTournament = Math.min(...finalRatingByTournament.keys());
        const lastTournament = Math.max(
          ...((data?.tournaments || []).map((t) => Number(t.number) || 0)),
          ...finalRatingByTournament.keys()
        );

        // 初参加の1大会前はレート1500。#1参加の場合は横軸0.5に仮の始点を置く。
        points.push({
          tournamentNumber: firstPlayedTournament - 1,
          xMatch: Math.max(0.5, firstPlayedTournament - 1),
          rating: ELO_INITIAL_RATING,
        });

        currentRating = ELO_INITIAL_RATING;
        for (
          let tournamentNumber = firstPlayedTournament;
          tournamentNumber <= lastTournament;
          tournamentNumber += 1
        ) {
          if (finalRatingByTournament.has(tournamentNumber)) {
            currentRating = finalRatingByTournament.get(tournamentNumber);
          }
          points.push({
            tournamentNumber,
            xMatch: tournamentNumber,
            rating: currentRating,
          });
        }
      }
    } else {
      // シーズン別は、シーズン開始時点から1試合ごとのレート推移を描く。
      points.push({ tournamentNumber: xMin, xMatch: 0, rating: currentRating });
      if (hasSeasonParticipation) {
        for (const point of matchesInSeason) {
          matchCount += 1;
          currentRating = point.rating;
          points.push({
            tournamentNumber: point.tournamentNumber,
            xMatch: matchCount,
            rating: currentRating,
          });
        }

        points.push({
          tournamentNumber: seasonEndTournament,
          xMatch: matchCount,
          rating: currentRating,
        });
      }
    }

    // 「すべて」は大会番号、「シーズン別」は対戦数を横軸の内部値にする。
    const yMin = 1100;
    const yMax = 2100;
    const xDomainMin = selectedSeason === 'all' ? 0.5 : 0;
    const sharedSeasonMatchCount = selectedSeason === 'all'
      ? 0
      : Math.max(0, ...chartPlayerIds.map((id) =>
          seasonMatchCounts.get(String(id)) || 0
        ));
    const xMax = selectedSeason === 'all'
      ? Math.max(2, ...points.map((point) => point.xMatch))
      : Math.max(1, sharedSeasonMatchCount);
    const width = 700;
    const height = 260;
    const margin = { top: 18, right: 18, bottom: 38, left: 58 };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const plottedPoints = points.map((point) => ({
      ...point,
      x: margin.left + ((point.xMatch - xDomainMin) / (xMax - xDomainMin)) * plotWidth,
      y: margin.top + ((yMax - point.rating) / (yMax - yMin)) * plotHeight,
    }));

    return {
      points: plottedPoints,
      hasSeasonParticipation,
      width,
      height,
      margin,
      plotWidth,
      plotHeight,
      yMin,
      yMax,
      xMin,
      xDomainMin,
      xMax,
      matchCount,
      matchesInSeason,
      tickStep: selectedSeason === 'all' ? 25 : 5,
      color: ['#b76bf0', '#35c9a5', '#ffb547', '#5da9ff', '#ff6b81'][playerIndex],
      player: data?.players.find(
        (player) => String(player.id) === String(rateChartPlayer)
      ),
    };
    });
  }, [matchHistory, chartPlayerIds, selectedSeason, data]);

  const ratingTrend = ratingTrends[0] || null;

  function toggleRateChartPlayer(playerId) {
    const id = String(playerId);
    if (selectedSeason !== 'all') {
      setRateChartPlayers((current) => current.slice(-1)[0] === id ? [] : [id]);
      return;
    }
    setRateChartPlayers((current) => {
      if (current.includes(id)) return current.filter((value) => value !== id);
      if (current.length >= 5) return current;
      return [...current, id];
    });
  }

  if (!data) {
    return (
      <main className="site stats-shell">
        <div className="content">
          <section className="empty card">
            <div className="spinner" />
            <h2>大会情報読み込み中</h2>
            <p>{loading ? loadProgress : 0}% 完了</p>
            <div
              role="progressbar"
              aria-label="大会情報読み込み進捗"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={loading ? loadProgress : 0}
              style={{ width: '100%', maxWidth: '320px', height: '8px', margin: '12px auto 0', background: 'var(--border, #e5e7eb)', borderRadius: '999px', overflow: 'hidden' }}
            >
              <div style={{ width: `${loading ? loadProgress : 0}%`, height: '100%', background: 'var(--accent, #4f8cff)', transition: 'width 160ms ease' }} />
            </div>
            {error && <p className="error">⚠ {error}</p>}
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="site stats-shell">
      <div className="content">

        {error && (
          <div className="error card">
            ⚠ {error}
          </div>
        )}

        {newDataError && <p className="error">新しい大会の取得に失敗しました：{newDataError}</p>}
        <section className="statsGrid">
          <div className="stat card">
            <span>取得大会</span>
            <strong>
              {data.tournaments.length}
            </strong>
            <small>tournaments</small>
          </div>

          <div className="stat card">
            <span>参加人数</span>
            <strong>
              {data.players.length}
            </strong>
            <small>players</small>
          </div>

          <div className="stat card">
            <span>総対戦数</span>
            <strong>{data.matches}</strong>
            <small>matches</small>
          </div>
        </section>

        <section className="seriesTagSelector"><label htmlFor="seriesTagSelect">大会タグ</label><select id="seriesTagSelect" value={seriesTag} onChange={e => {setSeriesTag(e.target.value);setSeason('current');setMatrixSeason('current');setRateChartPlayers([]);}}><option value="all">すべて</option>{availableTags.map(tag => <option key={tag} value={tag}>{tag}</option>)}</select></section>

        <section className="card matrixCard">
          <div className="sectionHead">
            <div>

              <h2>対戦表</h2>
            </div>
          </div>

          <div className="playerSelectWrap">
            <label htmlFor="playerSelect">
              表示する選手
            </label>
            <button
              type="button"
              className={`playerSearchToggle ${playerSearchOpen ? 'isActive' : ''}`}
              aria-label={playerSearchOpen ? '選手検索を閉じる' : '選手を検索'}
              aria-expanded={playerSearchOpen}
              onClick={() => {
                setPlayerSearchOpen((open) => {
                  if (open) setPlayerSearch('');
                  return !open;
                });
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10.8" cy="10.8" r="6.5" />
                <path d="m16 16 4.2 4.2" />
              </svg>
            </button>
            {playerSearchOpen ? (
              <input
                id="playerSearch"
                className="playerSearchInput playerSearchInline"
                type="search"
                value={playerSearch}
                onChange={(e) => {
                  const nextQuery = e.target.value;
                  setPlayerSearch(nextQuery);
                  const query = nextQuery.trim().toLocaleLowerCase('ja');
                  if (!query) return;
                  const matches = sortedPlayers.filter((player) =>
                    String(player.name).toLocaleLowerCase('ja').includes(query) ||
                    String(player.id).includes(query)
                  );
                  const exactMatch = sortedPlayers.find(
                    (player) => String(player.name).toLocaleLowerCase('ja') === query
                  );
                  if (exactMatch) {
                    setSelected(String(exactMatch.id));
                  } else if (matches.length === 1) {
                    setSelected(String(matches[0].id));
                  }
                }}
                placeholder="選手名を入力…"
                autoComplete="off"
                autoFocus
              />
            ) : (
              <select
                id="playerSelect"
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="all">全体（全選手）</option>
                {sortedPlayers.map((player) => (
                  <option key={player.id} value={player.id}>
                    {player.name}
                  </option>
                ))}
              </select>
            )}
            {playerSearchOpen && playerSearch.trim() && (
              <div className="playerSearchCount">
                {filteredPlayers.length}人が一致
              </div>
            )}
          </div>


          {selected !== 'all' && selectedPlayer && (
            <div className="achievementPanel">
              <div className="achievementItem characterUsageItem">
                {(characterComments || createdTournaments.length > 0) && <>
                  {selectedCharacterStats.counts.length > 0 ? <>
                    <div className="characterUsageGrid">
                      <section className="characterUsageSection">
                        <span className="characterSectionTitle">メインファイター</span>
                        <div className="characterTopList">
                          {selectedCharacterStats.counts.slice(0, 5).map((item) => (
                            <div className="characterTopCard" key={item.name} title={item.name}>
                              {getFighterPortrait(item.name) && (
                                <img className="fighterSquarePortrait" src={getFighterPortrait(item.name)} alt={item.name} width="128" height="128" loading="lazy" decoding="async" />
                              )}
                            </div>
                          ))}
                        </div>
                      </section>
                      {selectedCharacterStats.soloAchievements?.length > 0 && <section className="characterUsageSection characterSoloSection"><span className="characterSectionTitle">単騎達成</span><div className="characterSoloList">{[...selectedCharacterStats.soloAchievements.reduce((grouped, item) => { if (!grouped.has(item.character)) grouped.set(item.character, []); grouped.get(item.character).push(item.number); return grouped; }, new Map())].map(([character, numbers]) => <div className="characterSoloEntry" key={character}><div className="characterSoloEntryHead"><button type="button" className="characterSoloCard" title={character} aria-label={character + (seriesTag === '人形劇' ? "の単騎達成大会番号を表示" : "の単騎達成")} aria-expanded={seriesTag === '人形劇' && expandedSoloCharacters.includes(character)} onClick={() => { if (seriesTag !== '人形劇') return; setExpandedSoloCharacters((current) => current.includes(character) ? current.filter((item) => item !== character) : [...current, character]); }}>{getFighterPortrait(character) && <img className="fighterSquarePortrait" src={getFighterPortrait(character)} alt="" width="128" height="128" loading="lazy" decoding="async" />}</button>{numbers.length > 1 && <span className="characterSoloCount">×{numbers.length}</span>}</div>{seriesTag === '人形劇' && expandedSoloCharacters.includes(character) && <div className="characterSoloNumbers" aria-label={character + 'の達成大会'}>{numbers.map((number) => <span key={number}>#{number}</span>)}</div>}</div>)}</div></section>}
                    </div>
                  </> : <p>この選手のキャラ報告はまだありません。</p>}
                </>}
                {characterError && <p className="error">{characterError}</p>}
              </div>

              <div className="achievementItem titleItem">
                <span>優勝した大会（全期間）</span>
                {selectedAchievements.titleNumbers.length ? (
                  <>
                  <div className={"achievementTournaments " + (selectedAchievements.titleNumbers.length > 6 && !showAllTitles ? "achievementTournamentsCollapsed" : "")}>
                    {selectedAchievements.titleNumbers.map((number) => {
                      const score = Number(tournamentTierScores[Number(number)] || 0);
                      const tier = score >= 24000 ? 'S' : score >= 20000 ? 'A' : score >= 16000 ? 'B' : score >= 12000 ? 'C' : 'D';
                      return (
                        <span className="achievementTournament" key={number}>
                          {seriesTag === '人形劇' && (
                            <b className={`achievementTier tier${tier}`}><span className="tierLetter">{tier}</span></b>
                          )}
                          <span>{data?.tournaments?.find(t => Number(t.number) === Number(number))?.name || `大会#${number}`}</span>
                        </span>
                      );
                    })}
                  </div>
                  {selectedAchievements.titleNumbers.length > 6 && (
                    <button type="button" className="achievementTournamentsToggle" onClick={() => setShowAllTitles(!showAllTitles)} aria-expanded={showAllTitles}>
                      {showAllTitles ? '閉じる ▲' : 'すべて表示 ▼'}
                    </button>
                  )}
                  {seriesTag === '人形劇' && <div className="achievementTierCounts">
                    {['S', 'A', 'B', 'C', 'D'].map((tier) => {
                      const count = selectedAchievements.titleNumbers.filter((number) => {
                        const score = Number(tournamentTierScores[Number(number)] || 0);
                        const wonTier = score >= 24000 ? 'S' : score >= 20000 ? 'A' : score >= 16000 ? 'B' : score >= 12000 ? 'C' : 'D';
                        return wonTier === tier;
                      }).length;
                      return (
                        <span key={tier}>
                          <b className={`achievementTier tier${tier}`}>{tier}</b>
                          ×{count}
                        </span>
                      );
                    })}
                  </div>}
                  </>
                ) : (
                  <strong>優勝記録なし</strong>
                )}
              </div>
              <div className="achievementItem">
                <span>勝率</span>
                <strong>{selectedAchievements.matchWinRate}%</strong>
                <small>{selectedAchievements.matchWins}勝 / {selectedAchievements.matchCount}戦</small>
              </div>
              <div className="achievementItem">
                <span>大会優勝率</span>
                <strong>{selectedAchievements.tournamentWinRate}%</strong>
                <small>{selectedAchievements.tournamentWins}優勝 / {selectedAchievements.tournamentCount}大会</small>
              </div>
              <div className="achievementItem streakItem">
                <span>最大連覇</span>
                <strong>{selectedAchievements.streak}連覇</strong>
                <small>出場大会：{selectedAchievements.playedStreak}連覇</small>
              </div>
            </div>
          )}

          {selected === 'all' && seriesTag === '人形劇' && (
            <div className="matrixSeasonControl">
              <div className="seasonTabs" aria-label="対戦表のシーズン">
                <button className={matrixSeason === 'current' ? 'active' : ''} onClick={() => setMatrixSeason('current')}>現在</button>
                <button className={matrixSeason === 'all' ? 'active' : ''} onClick={() => setMatrixSeason('all')}>すべて</button>
                {seasons.map((s) => (
                  <button key={s.key} className={matrixSeason === s.key ? 'active' : ''} onClick={() => setMatrixSeason(s.key)}>
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {selected === 'all' ? (
            <div className="matrixWrap">
              <table className="matrix">
                <thead>
                  <tr>
                    <th>PLAYER</th>

                    {matrixPlayers.map(
                      (player) => (
                        <th key={player.id}>
                          {player.name}
                        </th>
                      )
                    )}
                  </tr>
                </thead>

                <tbody>
                  {matrixPlayers.map((row) => (
                    <tr key={row.id}>
                      <th>{row.name}</th>

                      {matrixPlayers.map(
                        (col) => {
                          const stat =
                            matrixStats?.[
                              row.id
                            ]?.[col.id];

                          return (
                            <td
                              key={col.id}
                              className={
                                row.id === col.id
                                  ? 'self'
                                  : stat
                                  ? 'hasData'
                                  : ''
                              }
                            >
                              {row.id ===
                              col.id ? (
                                '—'
                              ) : stat ? (
                                <>
                                  <strong>
                                    {rate(stat)}
                                  </strong>

                                  <small>
                                    {stat.wins}-
                                    {stat.losses}
                                  </small>
                                </>
                              ) : (
                                '—'
                              )}
                            </td>
                          );
                        }
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="playerTableWrap">
              <table className="playerTable">
                <colgroup>
                  <col className="opponentCol" />
                  <col className="rateCol" />
                  <col className="recordCol" />
                  <col className="matchesCol" />
                </colgroup>

                <thead>
                  <tr>
                    <th>
                      <button
                        className="sortButton"
                        onClick={() =>
                          toggleSort('opponent')
                        }
                      >
                        対戦相手
                        {sortMark('opponent')}
                      </button>
                    </th>

                    <th>
                      <button
                        className="sortButton"
                        onClick={() =>
                          toggleSort('rate')
                        }
                      >
                        勝率
                        {sortMark('rate')}
                      </button>
                    </th>

                    <th>戦績</th>

                    <th>
                      <button
                        className="sortButton"
                        onClick={() =>
                          toggleSort('matches')
                        }
                      >
                        対戦数
                        {sortMark('matches')}
                      </button>
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {opponentRows.map(
                    ({ player, stat }) => (
                      <tr key={player.id}>
                        <td className="opponentName">
                          {player.name}
                        </td>

                        <td>
                          <strong>
                            {stat.rate}%
                          </strong>
                        </td>

                        <td className="recordCell">
                          <div className="recordSummary">
                            <span className="recordWin">
                              {stat.wins}勝
                            </span>{' '}
                            <span className="recordLoss">
                              {stat.losses}敗
                            </span>
                          </div>

                          <div className="recentResults">
                            {(recentResultsByOpponent.get(String(player.id)) || []).map((result, index) => (
                              <div
                                key={`${player.id}-${result.tournamentNumber}-${index}`}
                                className={`recentResult ${
                                  result.result === 'W'
                                    ? 'win'
                                    : 'loss'
                                } ${
                                  index === 0 ? 'latest' : ''
                                }`}
                              >
                                {result.result}
                              </div>
                            ))}
                          </div>
                        </td>

                        <td>
                          {stat.wins +
                            stat.losses}
                        </td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {seriesTag !== 'all' && (
        <section className="card">
          <div className="sectionHead">
            <div>

              <h2>
                レートランキング
              </h2>
            </div>

          </div>

          {seriesTag === '人形劇' && <div className="seasonTabs">
            <button
              className={
                season === 'current' ? 'active' : ''
              }
              onClick={() =>
                setSeason('current')
              }
            >
              現在
            </button>

            <button
              className={
                season === 'all' ? 'active' : ''
              }
              onClick={() =>
                setSeason('all')
              }
            >
              すべて
            </button>

            {seasons.map((s) => (
              <button
                key={s.key}
                className={
                  season === s.key
                    ? 'active'
                    : ''
                }
                onClick={() =>
                  setSeason(s.key)
                }
              >
                {s.label}
              </button>
            ))}
          </div>}

          {ratingTrends.length > 0 && (
            <section className="ratingTrend" aria-label="選手のレート推移">
              <div className="ratingTrendHead">
                <div>
                  <div className="sectionLabel">RATING HISTORY</div>
                  <h3>{selectedSeason === 'all' ? `選手のレート推移（${ratingTrends.length}/5人）` : `${ratingTrend.player?.name || '選手'}のレート推移`}</h3>
                  <p>
                    {selectedSeason === 'all' ? '全期間' : `シーズン${selectedSeason}`}
                    {' '}・{selectedSeason === 'all' ? '大会ごとの最終レート' : '対戦ごとのレート推移'}
                  </p>
                </div>
                <button
                  type="button"
                  className="trendClose"
                  onClick={() => setRateChartPlayers([])}
                  aria-label="レート推移を閉じる"
                >
                  グラフを閉じる ×
                </button>
              </div>
              {selectedSeason === 'all' && <div className="trendLegend">
                {ratingTrends.map((trend) => (
                  <span key={trend.player?.id} className="trendLegendItem" style={{ color: trend.color }}>
                    <i style={{ backgroundColor: trend.color }} />
                    {trend.player?.name || '選手'}
                    <button type="button" onClick={() => toggleRateChartPlayer(trend.player?.id)} aria-label={`${trend.player?.name}をグラフから外す`}>×</button>
                  </span>
                ))}
              </div>}
              <div className="ratingTrendChart">
                <svg
                  viewBox={`0 0 ${ratingTrend.width} ${ratingTrend.height}`}
                  role="img"
                  aria-label={`選択した${ratingTrends.length}人のレート推移グラフ`}
                >
                  {[0, 1, 2, 3, 4, 5].map((tick) => {
                    const rating = ratingTrend.yMax -
                      ((ratingTrend.yMax - ratingTrend.yMin) * tick) / 5;
                    const y = ratingTrend.margin.top +
                      (ratingTrend.plotHeight * tick) / 5;
                    return (
                      <g key={tick}>
                        <line
                          x1={ratingTrend.margin.left}
                          x2={ratingTrend.width - ratingTrend.margin.right}
                          y1={y}
                          y2={y}
                          className="trendGridLine"
                        />
                        <text
                          x={ratingTrend.margin.left - 10}
                          y={y + 4}
                          textAnchor="end"
                          className="trendAxisLabel"
                        >
                          {Math.round(rating)}
                        </text>
                      </g>
                    );
                  })}
                  <line
                    x1={ratingTrend.margin.left}
                    x2={ratingTrend.width - ratingTrend.margin.right}
                    y1={ratingTrend.height - ratingTrend.margin.bottom}
                    y2={ratingTrend.height - ratingTrend.margin.bottom}
                    className="trendAxisLine"
                  />
                  {ratingTrends.map((trend) => trend.hasSeasonParticipation && (
                    <polyline
                      key={trend.player?.id}
                      points={trend.points.map((point) => `${point.x},${point.y}`).join(' ')}
                      fill="none"
                      stroke={trend.color}
                      strokeWidth="3"
                      strokeLinejoin="round"
                    />
                  ))}
                  {(() => {
                    const ticks = [];
                    const tickStep = ratingTrend.tickStep;
                    const lastTournament = selectedSeason === 'all'
                      ? ratingTrend.xMax
                      : ratingTrend.xMin + 24;
                    for (
                      let tournamentNumber = selectedSeason === 'all' ? 1 : ratingTrend.xMin;
                      tournamentNumber <= lastTournament;
                      tournamentNumber += tickStep
                    ) {
                      const matchesBeforeTick = ratingTrend.matchesInSeason.filter(
                        (point) => point.tournamentNumber < tournamentNumber
                      ).length;
                      ticks.push({
                        tournamentNumber,
                        xMatch: selectedSeason === 'all'
                          ? tournamentNumber
                          : ratingTrend.hasSeasonParticipation
                            ? matchesBeforeTick
                            : ((tournamentNumber - ratingTrend.xMin) / Math.max(1, lastTournament - ratingTrend.xMin)) * ratingTrend.xMax,
                      });
                    }
                    if (selectedSeason !== 'all') {
                      ticks.push({
                        tournamentNumber: ratingTrend.xMin + 24,
                        xMatch: ratingTrend.xMax,
                      });
                    }
                    const distinctTicks = new Map();
                    for (const tick of ticks) distinctTicks.set(tick.xMatch, tick);
                    return [...distinctTicks.values()].map(({ tournamentNumber, xMatch }) => {
                      const x = ratingTrend.margin.left +
                        ((xMatch - ratingTrend.xDomainMin) / (ratingTrend.xMax - ratingTrend.xDomainMin)) *
                        ratingTrend.plotWidth;
                      return (
                        <text
                          key={tournamentNumber}
                          x={x}
                          y={ratingTrend.height - 12}
                          textAnchor={xMatch === 0 ? 'start' : 'middle'}
                          className="trendAxisLabel"
                        >
                          {tournamentNumber}
                        </text>
                      );
                    });
                  })()}
                </svg>
              </div>
            </section>
          )}

          {selectedSeason === 'all' && <p className="chartSelectHint">ランキングの選手名をタップしてグラフに追加（最大5人）。もう一度タップすると解除できます。</p>}
          <div className="rankingList">
            {ranking.map(
              (player, index) => (
                <div
                  className="rankRow"
                  key={player.id}
                >
                  <div className="rankNo">
                    {String(index + 1).padStart(
                      2,
                      '0'
                    )}
                  </div>

                  <button
                    type="button"
                    className={`rankName rankNameButton ${chartPlayerIds.includes(String(player.id)) ? 'selected' : ''}`}
                    onClick={() => toggleRateChartPlayer(player.id)}
                    aria-pressed={rateChartPlayers.includes(String(player.id))}
                    title={rateChartPlayers.includes(String(player.id)) ? `${player.name}をグラフから外す` : rateChartPlayers.length >= 5 ? '最大5人まで選択できます' : `${player.name}のレート推移を追加`}
                  >
                    {player.name}
                  </button>

                  <div className="bar">
                    <i
                      style={{
                        width: `${Math.max(
                          0,
                          Math.min(
                            100,
                            ((player.rating - 1000) / 1000) * 100
                          )
                        )}%`,
                      }}
                    />
                  </div>

                  <div className="rankRate">
                    {player.rating}
                  </div>

                  <div className="record">
                    {player.wins}勝 {player.losses}敗 / {player.total}戦
                  </div>
                </div>
              )
            )}
          </div>
        </section>
        )}

        {seriesTag !== 'all' && (
        <section className="card matchesCard">
          <button
            className="collapse"
            onClick={() =>
              setShow(!show)
            }
          >
            {show ? '▼' : '▶'} 全対戦履歴{' '}
            <span>
              {matchHistory.length} MATCHES
            </span>
          </button>

          {show && (
            <div className="matchList">
              {matchHistory.slice().reverse().map(
                (match, index) => (
                  <div
                    className="match"
                    key={`${match.tournamentNumber}-${match.winnerId}-${match.loserId}-${index}`}
                  >
                    <span className="round">
                      #{match.tournamentNumber}
                    </span>

                    <span className="winner">
                      <strong>{match.winner}</strong>
                      {match.winnerBefore != null && (
                        <small className="matchMeta">
                          <span className="matchRd">
                            RD {match.winnerRd}
                          </span>
                          <span className="ratingChange">
                            {match.winnerBefore} → {match.winnerAfter}{' '}
                            <i className={match.winnerDelta >= 0 ? 'up' : 'down'}>
                              ({match.winnerDelta >= 0 ? '+' : ''}{match.winnerDelta})
                            </i>
                          </span>
                        </small>
                      )}
                    </span>

                    <b>WIN</b>

                    <span className="loser">
                      <strong>{match.loser}</strong>
                      {match.loserBefore != null && (
                        <small className="matchMeta">
                          <span className="matchRd">
                            RD {match.loserRd}
                          </span>
                          <span className="ratingChange">
                            {match.loserBefore} → {match.loserAfter}{' '}
                            <i className={match.loserDelta >= 0 ? 'up' : 'down'}>
                              ({match.loserDelta >= 0 ? '+' : ''}{match.loserDelta})
                            </i>
                          </span>
                        </small>
                      )}
                    </span>
                  </div>
                )
              )}
            </div>
          )}
        </section>
        )}

        {(seriesTag === 'all' || availableTags.includes(seriesTag)) && (
        <section className="card">
          <div className="sectionHead">
            <div>

              <h2>取得した大会</h2>

            </div>

          </div>

          <div className="tournamentList">
            {data.tournaments
              .slice()
              .reverse()
              .map((tournament) => (
                <div className="tournamentRow" key={tournament.number}>
                  <div className={`tournamentTitle${seriesTag === '人形劇' ? '' : ' noTier'}`}>
                    <b>{tournament.name || `人形劇#${tournament.number}`}</b>
                    {seriesTag === '人形劇' && (<small className="tournamentTier">
                      {(() => {
                        const score = Number(tournamentTierScores[Number(tournament.number)] || 0);
                        const tier = score >= 24000 ? 'S' : score >= 20000 ? 'A' : score >= 16000 ? 'B' : score >= 12000 ? 'C' : 'D';
                        return (
                          <>
                            <span className={`tierBadge tier${tier}`}><span className="tierLetter">{tier}</span></span>
                            <span>{score.toLocaleString('ja-JP')}</span>
                          </>
                        );
                      })()}
                    </small>)}
                    {tournamentChampions.get(Number(tournament.number)) && (
                      <small className="tournamentChampion">
                        {tournamentChampions.get(Number(tournament.number))}
                      </small>
                    )}
                  </div>

                  <span className="tournamentMeta">
                    {tournament.players}人
                  </span>
                </div>
              ))}
          </div>
        </section>
        )}
      </div>
    </main>
  );
}
