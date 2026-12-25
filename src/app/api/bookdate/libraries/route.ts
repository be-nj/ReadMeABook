/**
 * Component: BookDate Library List API
 * Documentation: documentation/features/bookdate.md
 *
 * Returns the libraries a user can scope BookDate recommendations to. For
 * Audiobookshelf this is the configured shelves (with their ABS display names);
 * for Plex it's the single configured audiobook library.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, AuthenticatedRequest } from '@/lib/middleware/auth';
import { getConfigService } from '@/lib/services/config.service';
import { fetchLibraryNames } from '@/lib/services/shelf-labels';
import { RMABLogger } from '@/lib/utils/logger';

const logger = RMABLogger.create('API.BookDate.Libraries');

async function getLibraries(_req: AuthenticatedRequest) {
  try {
    const config = getConfigService();
    const backendMode = await config.getBackendMode();

    if (backendMode === 'audiobookshelf') {
      const ids = await config.getAudiobookshelfLibraryIds();
      const names = await fetchLibraryNames();
      return NextResponse.json({
        libraries: ids.map((id) => ({ libraryId: id, name: names[id] || id })),
      });
    }

    const plexConfig = await config.getPlexConfig();
    return NextResponse.json({
      libraries: plexConfig.libraryId ? [{ libraryId: plexConfig.libraryId, name: 'Audiobooks' }] : [],
    });
  } catch (error) {
    logger.error('Failed to list BookDate libraries', { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ libraries: [] });
  }
}

export async function GET(req: NextRequest) {
  return requireAuth(req, getLibraries);
}
