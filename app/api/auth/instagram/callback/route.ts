import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase-server';
import { createClient as createServiceClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

function getServiceClient() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

/**
 * OAuth Callback for Instagram Direct Login (No Facebook Page required).
 * Exchanges auth code -> short-lived IG token -> 60-day long-lived IG token,
 * fetches IG Business/Creator profile, and saves to `social_accounts`.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawCode = searchParams.get('code');
  const state = searchParams.get('state');
  const errorParam = searchParams.get('error');

  if (errorParam || !rawCode) {
    const desc = searchParams.get('error_description') || errorParam || 'ig_auth_failed';
    console.error('[IG Direct Callback] OAuth error:', desc);
    return NextResponse.redirect(
      new URL(`/settings?error=${encodeURIComponent(desc)}`, request.url)
    );
  }

  // Instagram sometimes appends `#_` to the code parameter
  const code = rawCode.replace(/#_$/, '').trim();

  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  let userId = user?.id ?? state;

  if (!userId) {
    return NextResponse.redirect(new URL('/login', request.url));
  }
  if (user && user.id !== state) {
    userId = user.id;
  }

  const serviceSupabase = getServiceClient();
  const { data: authUser, error: authUserError } = await serviceSupabase.auth.admin.getUserById(userId);
  if (authUserError || !authUser?.user) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  const igAppId = process.env.NEXT_PUBLIC_INSTAGRAM_APP_ID || process.env.INSTAGRAM_APP_ID;
  const igAppSecret = process.env.INSTAGRAM_APP_SECRET;
  if (!igAppId || !igAppSecret) {
    return NextResponse.redirect(new URL('/settings?error=instagram_not_configured', request.url));
  }

  const appBase = (process.env.NEXT_PUBLIC_APP_URL || 'https://post2post.vercel.app').replace(/\/$/, '');
  const redirectUri = `${appBase}/api/auth/instagram/callback`;

  try {
    // 1. Exchange code for short-lived Instagram User Access Token
    const tokenRes = await fetch('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: igAppId,
        client_secret: igAppSecret,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code,
      }),
    });
    const tokenData = await tokenRes.json();
    console.log('[IG Direct Callback] Short-lived token:', { hasToken: !!tokenData?.access_token, user_id: tokenData?.user_id });

    if (!tokenData?.access_token) {
      throw new Error(tokenData?.error_message || `Short-lived token exchange failed: ${JSON.stringify(tokenData)}`);
    }

    const shortLivedToken: string = tokenData.access_token;

    // 2. Exchange for 60-day long-lived Instagram access token
    const longRes = await fetch(
      `https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=${encodeURIComponent(igAppSecret)}&access_token=${encodeURIComponent(shortLivedToken)}`
    );
    const longData = await longRes.json();
    const accessToken: string = longData?.access_token || shortLivedToken;
    const expiresIn: number = longData?.expires_in ?? 5184000; // ~60 days
    const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

    // 3. Fetch Instagram Professional account profile (user_id is required for publishing!)
    const meRes = await fetch(
      `https://graph.instagram.com/v21.0/me?fields=user_id,username,name,profile_picture_url,account_type&access_token=${encodeURIComponent(accessToken)}`
    );
    const meData = await meRes.json();
    console.log('[IG Direct Callback] /me profile:', JSON.stringify(meData));

    if (meData?.error) {
      throw new Error(meData.error.message || JSON.stringify(meData.error));
    }

    const igAccountId = String(meData.user_id || tokenData.user_id || meData.id || '');
    if (!igAccountId) {
      throw new Error('Could not resolve Instagram account user_id.');
    }

    const username = meData.username || meData.name || `ig_${igAccountId}`;

    // 4. Upsert into social_accounts (platform='instagram'; token starts with 'IG' so publisher routes to graph.instagram.com)
    const { error: upsertErr } = await serviceSupabase
      .from('social_accounts')
      .upsert(
        {
          user_id: userId,
          platform: 'instagram',
          platform_account_id: igAccountId,
          account_name: username,
          account_username: username,
          profile_picture_url: meData.profile_picture_url || null,
          access_token: accessToken,
          token_expires_at: tokenExpiresAt,
        },
        { onConflict: 'user_id,platform,platform_account_id' }
      );

    if (upsertErr) {
      throw new Error(`Database save failed: ${upsertErr.message}`);
    }

    return NextResponse.redirect(new URL('/settings?success=accounts_connected', request.url));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[IG Direct Callback] Error:', msg);
    return NextResponse.redirect(
      new URL(`/settings?error=${encodeURIComponent(msg.slice(0, 180))}`, request.url)
    );
  }
}
