'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { readAnnouncementCache, writeAnnouncementCache } from '../../lib/announcement-cache';

export default function AnnouncementsPage() {
  const [announcements, setAnnouncements] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const cached = readAnnouncementCache('all');
    if (cached) {
      setAnnouncements(cached.announcements);
      setLoading(false);
    }
    const browserReload = typeof window !== 'undefined'
      && window.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'reload';
    if (!cached?.fresh || browserReload) {
      fetch('/api/announcements?all=1')
        .then(async response => {
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || 'お知らせを読み込めませんでした。');
          const latest = result.announcements || [];
          writeAnnouncementCache('all', latest);
          if (active) {
            setAnnouncements(latest);
            setError('');
          }
        })
        .catch(err => {
          if (active && !cached) setError(err.message || 'お知らせを読み込めませんでした。');
        })
        .finally(() => { if (active) setLoading(false); });
    }
    return () => { active = false; };
  }, []);

  return <main className="page announcements-page">
    <section className="tournaments">
      <div className="section-title">
        <h2>お知らせ一覧</h2>
        <Link className="button-link" href="/">トップページへ戻る</Link>
      </div>
      {loading ? <p className="announcement-empty">お知らせを読み込み中…</p>
        : error ? <p className="form-error" role="alert">{error}</p>
        : announcements.length ? <div className="home-announcement-list">
          {announcements.map(item => <article className="home-announcement-item" key={item.id}>
            <button type="button" className="home-announcement-title" onClick={() => setSelected(item)}>
              <time dateTime={String(item.date).slice(0, 10)}>{String(item.date).slice(0, 10).replaceAll('-', '/')}</time>
              {item.title}
            </button>
          </article>)}
        </div> : <p className="announcement-empty">現在お知らせはありません。</p>}
    </section>
    {selected && <div className="announcement-detail-backdrop" onClick={() => setSelected(null)}>
      <section className="announcement-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="announcement-detail-title" onClick={event => event.stopPropagation()}>
        <button type="button" className="announcement-detail-close" onClick={() => setSelected(null)} aria-label="閉じる">×</button>
        <time dateTime={String(selected.date).slice(0, 10)}>{String(selected.date).slice(0, 10).replaceAll('-', '/')}</time>
        <h3 id="announcement-detail-title">{selected.title}</h3>
        <p>{selected.body}</p>
        <div className="announcement-detail-actions">
          <button type="button" className="submit" onClick={() => setSelected(null)}>閉じる</button>
        </div>
      </section>
    </div>}
  </main>;
}
