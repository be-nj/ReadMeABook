/**
 * OIDC Login Initiation Endpoint
 * Documentation: documentation/features/audiobookshelf-integration.md
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthProvider } from '@/lib/services/auth';
import { oidcLoginAddress, setOidcStateCookie } from '@/lib/services/auth/oidc-state-cookie';
import { getBaseUrl } from '@/lib/utils/url';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('API.Auth.OIDC.Login');

export async function GET(request: NextRequest) {
  try {
    const moveTo = oidcLoginAddress(request, getBaseUrl());
    if (moveTo) return NextResponse.redirect(moveTo);

    // Get OIDC auth provider
    const authProvider = await getAuthProvider('oidc');

    // Initiate login flow
    const { redirectUrl, state } = await authProvider.initiateLogin();

    if (!redirectUrl || !state) {
      return NextResponse.json(
        { error: 'Failed to generate authorization URL' },
        { status: 500 }
      );
    }

    // Redirect to OIDC provider
    const response = NextResponse.redirect(redirectUrl);
    setOidcStateCookie(response, request, state);
    return response;
  } catch (error) {
    logger.error('Failed to initiate login', { error: error instanceof Error ? error.message : String(error) });

    // Redirect to login page with error
    const baseUrl = getBaseUrl();
    const errorMessage = error instanceof Error ? error.message : 'Failed to initiate login';
    return NextResponse.redirect(`${baseUrl}/login?error=${encodeURIComponent(errorMessage)}`);
  }
}
