const PREFIX = 'figure-announcements-v1-';
export const ANNOUNCEMENT_CACHE_TTL = 24 * 60 * 60 * 1000;

export function readAnnouncementCache(scope) {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PREFIX + scope);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!Array.isArray(value.announcements) || !Number.isFinite(value.updatedAt)) return null;
    return {
      announcements: value.announcements,
      updatedAt: value.updatedAt,
      fresh: Date.now() - value.updatedAt < ANNOUNCEMENT_CACHE_TTL,
    };
  } catch {
    return null;
  }
}

export function writeAnnouncementCache(scope, announcements) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFIX + scope, JSON.stringify({
      announcements,
      updatedAt: Date.now(),
    }));
  } catch {}
}

function sortAnnouncements(items) {
  return [...items].sort((a, b) =>
    String(b.date).localeCompare(String(a.date)) ||
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );
}

// Keep already-cached pages in sync immediately after an administrator edit.
export function updateAnnouncementCaches({ announcement = null, deletedId = null }) {
  if (typeof window === 'undefined') return;
  for (const scope of ['home', 'all']) {
    const cached = readAnnouncementCache(scope);
    if (!cached) continue;
    let items = cached.announcements.filter(item => item.id !== deletedId);
    if (announcement) {
      items = [announcement, ...items.filter(item => item.id !== announcement.id)];
    }
    items = sortAnnouncements(items);
    writeAnnouncementCache(scope, scope === 'home' ? items.slice(0, 3) : items);
  }
}
