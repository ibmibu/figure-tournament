'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { readTournamentCache, writeTournamentCache } from '../lib/tournament-cache';
import { readTabSnapshot, writeTabSnapshot } from '../lib/tab-snapshot';

function formatStartDate(value) {
  if (!value) return '';
  const [datePart, timePart = ''] = value.split('T');
  if (!datePart) return '';
  const [year, month, day] = datePart.split('-');
  const weekday = ['日', '月', '火', '水', '木', '金', '土'][new Date(`${datePart}T12:00:00`).getDay()];
  const time = timePart.slice(0, 5);
  return `${year}/${month}/${day}(${weekday})${time ? ` ${time}` : ''}`;
}


function isFinished(t) { return t.bracket?.complete === true || ['終了','終了済み','大会終了'].includes(t.status); }
function finishedAt(t) { const n = Date.parse(t.completedAt || t.date || ''); return Number.isFinite(n) ? n : 0; }
function startAt(t) { const n = Date.parse(t.date || ''); return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER; }
function isOngoing(t) { return ['対戦中', '開催中', '進行中'].includes(t.status); }
function sortActiveTournaments(a, b, now) {
  if (isOngoing(a) !== isOngoing(b)) return isOngoing(a) ? -1 : 1;
  const aStart = startAt(a), bStart = startAt(b);
  // Old, uncompleted events should not appear ahead of upcoming events.
  const aPast = aStart < now, bPast = bStart < now;
  if (aPast !== bPast) return aPast ? 1 : -1;
  return aPast ? bStart - aStart : aStart - bStart;
}
function TournamentTable({items}) {
 return <div className="home-tournament-table-wrap"><table className="home-tournament-table">
 <thead><tr><th scope="col">大会名</th><th scope="col">開催日時</th><th scope="col">参加人数</th><th scope="col">主催者</th></tr></thead>
 <tbody>{items.map(t=><tr key={t.id} className="home-tournament-row" onClick={()=>{window.location.href='/tournaments/'+encodeURIComponent(t.id)}}>
 <td><span className="home-tournament-name-cell">{['BO3','BO5'].includes(String(t.format||'').toUpperCase())&&<span className={`home-format-badge ${String(t.format).toUpperCase()==='BO5'?'home-format-bo5':'home-format-bo3'}`}>{String(t.format).toUpperCase()}</span>}<Link href={'/tournaments/'+encodeURIComponent(t.id)} className="home-tournament-name">{t.name}</Link></span></td>
 <td className="home-tournament-date">{formatStartDate(t.date)||'—'}</td><td>{(t.joinedPlayers||[]).length} / {t.participants||8}</td><td>{t.organizerName || '未設定'}</td>
 </tr>)}</tbody></table></div>;
}

export default function Home() {
  const [tournaments, setTournaments] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const refreshRef = useRef(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const snapshot = readTabSnapshot('home');
    if (snapshot) { setTournaments(snapshot); setLoading(false); }
    else {
      const cached = readTournamentCache();
      if (cached) { setTournaments(cached); setLoading(false); }
    }

    const refresh = async (manual = false) => {
      if (!active || inFlight) return;
      inFlight = true;
      setRefreshing(true);
      try {
        const url = manual ? '/api/tournaments?view=summary&refresh=' + Date.now() : '/api/tournaments?view=summary';
        const response = await fetch(url, { cache: 'no-store' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '大会データを読み込めませんでした。');
        const latest = result.tournaments || [];
        writeTabSnapshot('home', latest);
        try { sessionStorage.setItem('figure-home-summary-updated', String(Date.now())); } catch {}
        if (active) {
          setTournaments(previous => JSON.stringify(previous) === JSON.stringify(latest) ? previous : latest);
          setLoadError('');
        }
      } catch (error) {
        console.error(error);
        if (active) setLoadError(error.message || '大会データを読み込めませんでした。');
      } finally {
        inFlight = false;
        if (active) { setLoading(false); setRefreshing(false); }
      }
    };

    refreshRef.current = () => refresh(true);
    // A visible cached homepage is sufficient for a short period. A manual
    // refresh always bypasses this check; active events remain available by
    // opening their page directly and keep their own live sync.
    let updatedAt = 0;
    try { updatedAt = Number(sessionStorage.getItem('figure-home-summary-updated') || 0); } catch {}
    if (!(snapshot && updatedAt > 0 && Date.now() - updatedAt < 60000))
      void refresh();
    return () => {
      active = false;
      refreshRef.current = null;
    };
  }, []);

  const now = Date.now();
  const active = tournaments.filter(t=>!isFinished(t)).sort((a,b)=>sortActiveTournaments(a,b,now));
  const cutoff = Date.now()-14*24*60*60*1000;
  const finished = tournaments.filter(t=>isFinished(t)&&finishedAt(t)>=cutoff).sort((a,b)=>finishedAt(b)-finishedAt(a));
  return <main className="page">
    
    <section className="tournaments home-announcements">
      <div className="section-title"><h2>お知らせ</h2></div>
      <article className="home-announcement-item">
        <time dateTime="2026-12-07">2026/12/07</time>
        <h3>チーム大会の進行方法について</h3>
        <p>チーム大会は「大会開始 → チェックイン → チーム結成」の順で進行します。チェックイン済みの参加者を対象にチームを結成し、奇数で余った参加者は仮参加として待機します。</p>
      </article>
    </section>
    <section className="tournaments">
      <div className="section-title">
        <h2>大会一覧</h2>
        <div style={{display:"flex",alignItems:"center",gap:8,marginLeft:"auto"}}>
          <button type="button" className="button-link" onClick={() => refreshRef.current?.()} disabled={refreshing} aria-label="大会一覧を更新">{refreshing ? "更新中…" : "↻ 更新"}</button>
          <a className="button-link" href="/tournaments/new">＋ 大会を作成</a>
        </div>
      </div>
      {loading ? <div className="empty"><p>大会を読み込み中…</p></div> : loadError ? <div className="empty"><p role="alert">{loadError}</p></div> : active.length===0?<div className="empty"><p>開催予定・進行中の大会はありません。</p></div>:<TournamentTable items={active}/>}
    </section>
    <section className="tournaments home-finished-tournaments">
      <div className="section-title"><h2>終了した大会</h2></div>
      {loading ? <div className="empty"><p>大会を読み込み中…</p></div> : loadError ? <div className="empty"><p role="alert">{loadError}</p></div> : finished.length===0?<div className="empty"><p>過去2週間に終了した大会はありません。</p></div>:<TournamentTable items={finished}/>}
    </section>
    <footer className="home-legal-footer">
      <p>本サイトは非公式の大会管理サービスです。任天堂株式会社および『大乱闘スマッシュブラザーズ』公式とは関係ありません。</p>
      <nav className="home-legal-links" aria-label="サイト情報">
        <Link href="/help">使い方ガイド</Link>
        <Link href="/terms">利用規約</Link>
        <Link href="/privacy">プライバシーポリシー</Link>
        <Link href="/disclaimer">免責事項</Link>
        <Link href="/contact">お問い合わせ</Link>
      </nav>
    </footer>
  </main>;
}
