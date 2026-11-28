import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

/**
 * Start Instagram Direct Login OAuth (Instagram API with Instagram Login).
 * Connects any Instagram Business or Creator account WITHOUT needing a Facebook Page!
 */
export async function GET(request: Request) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  const igAppId = process.env.NEXT_PUBLIC_INSTAGRAM_APP_ID || process.env.INSTAGRAM_APP_ID;
  if (!igAppId) {
    return NextResponse.redirect(
      new URL('/settings?error=instagram_not_configured', request.url)
    );
  }

  const appBase = (process.env.NEXT_PUBLIC_APP_URL || 'https://post2post.vercel.app').replace(/\/$/, '');
  const redirectUri = `${appBase}/api/auth/instagram/callback`;
  const state = user.id;
  const scope = [
    'instagram_business_basic',
    'instagram_business_content_publish',
  ].join(',');

  const authUrl =
    `https://www.instagram.com/oauth/authorize` +
    `?enable_fb_login=0` +
    `&force_authentication=1` +
    `&client_id=${encodeURIComponent(igAppId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&response_type=code` +
    `&scope=${encodeURIComponent(scope)}` +
    `&state=${encodeURIComponent(state)}`;

  return NextResponse.redirect(authUrl);
}
