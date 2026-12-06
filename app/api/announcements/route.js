import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

function clients() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceKey) throw new Error('Supabase server environment variables are missing.');
  return {
    auth: createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } }),
    admin: createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }),
  };
}

async function authorize(request) {
  const token = (request.headers.get('authorization') || '').match(/^Bearer\\s+(.+)$/i)?.[1];
  if (!token) return null;
  const { auth, admin } = clients();
  const { data: { user }, error } = await auth.auth.getUser(token);
  if (error || !user || !process.env.FIGURE_STATS_ADMIN_USER_ID ||
      String(user.id) !== String(process.env.FIGURE_STATS_ADMIN_USER_ID)) return null;
  return admin;
}

function cleanAnnouncement(input) {
  const title = typeof input?.title === 'string' ? input.title.trim() : '';
  const body = typeof input?.body === 'string' ? input.body.trim() : '';
  const date = typeof input?.date === 'string' ? input.date.trim() : '';
  if (!title || title.length > 100) return { error: 'タイトルは1〜100文字で入力してください。' };
  if (!body || body.length > 2000) return { error: '本文は1〜2000文字で入力してください。' };
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z')))
    return { error: '日付を正しく入力してください。' };
  return { value: { title, body, date } };
}

const json = (data, status = 200) => NextResponse.json(data, {
  status,
  headers: { 'Cache-Control': 'no-store' },
});

export async function GET(request) {
  try {
    const url = new URL(request.url);
    const manage = url.searchParams.get('manage') === '1';
    let admin;
    if (manage) {
      admin = await authorize(request);
      if (!admin) return json({ error: '管理者権限が必要です。' }, 403);
    } else {
      const { admin: service } = clients();
      admin = service;
    }
    const { data, error } = await admin.from('site_announcements')
      .select('id,title,body,date,created_at,updated_at')
      .order('date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) throw error;
    return json({ announcements: data || [], ...(manage ? { isAdmin: true } : {}) });
  } catch (error) {
    console.error('GET /api/announcements failed:', error);
    return json({ error: 'お知らせを読み込めませんでした。' }, 500);
  }
}

export async function POST(request) {
  try {
    const admin = await authorize(request);
    if (!admin) return json({ error: '管理者権限が必要です。' }, 403);
    const parsed = cleanAnnouncement(await request.json());
    if (parsed.error) return json({ error: parsed.error }, 400);
    const { data, error } = await admin.from('site_announcements')
      .insert(parsed.value)
      .select('id,title,body,date,created_at,updated_at')
      .single();
    if (error) throw error;
    return json({ ok: true, announcement: data });
  } catch (error) {
    console.error('POST /api/announcements failed:', error);
    return json({ error: 'お知らせを投稿できませんでした。' }, 500);
  }
}

export async function PUT(request) {
  try {
    const admin = await authorize(request);
    if (!admin) return json({ error: '管理者権限が必要です。' }, 403);
    const input = await request.json();
    const id = String(input?.id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
      return json({ error: 'お知らせIDが正しくありません。' }, 400);
    const parsed = cleanAnnouncement(input);
    if (parsed.error) return json({ error: parsed.error }, 400);
    const { data, error } = await admin.from('site_announcements')
      .update({ ...parsed.value, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id,title,body,date,created_at,updated_at')
      .maybeSingle();
    if (error) throw error;
    if (!data) return json({ error: 'お知らせが見つかりません。' }, 404);
    return json({ ok: true, announcement: data });
  } catch (error) {
    console.error('PUT /api/announcements failed:', error);
    return json({ error: 'お知らせを更新できませんでした。' }, 500);
  }
}

export async function DELETE(request) {
  try {
    const admin = await authorize(request);
    if (!admin) return json({ error: '管理者権限が必要です。' }, 403);
    const input = await request.json();
    const id = String(input?.id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
      return json({ error: 'お知らせIDが正しくありません。' }, 400);
    const { data, error } = await admin.from('site_announcements').delete().eq('id', id).select('id').maybeSingle();
    if (error) throw error;
    if (!data) return json({ error: 'お知らせが見つかりません。' }, 404);
    return json({ ok: true });
  } catch (error) {
    console.error('DELETE /api/announcements failed:', error);
    return json({ error: 'お知らせを削除できませんでした。' }, 500);
  }
}
