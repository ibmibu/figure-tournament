import { createClient } from '@supabase/supabase-js';

export function createAdminAuthClients() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceKey) {
    throw new Error('Supabase server environment variables are missing.');
  }
  return {
    auth: createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } }),
    admin: createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }),
  };
}

export async function authorizeAdminRequest(request) {
  const token = (request.headers.get('authorization') || '').match(/^Bearer\\s+(.+)$/i)?.[1];
  if (!token) return null;
  const { auth, admin } = createAdminAuthClients();
  const { data: { user }, error } = await auth.auth.getUser(token);
  if (error || !user || !process.env.FIGURE_STATS_ADMIN_USER_ID ||
      String(user.id) !== String(process.env.FIGURE_STATS_ADMIN_USER_ID)) return null;
  return admin;
}
