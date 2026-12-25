/**
 * Component: Admin Filesystem Browse API
 * Documentation: documentation/features/manual-import.md
 *
 * Lets admins browse server directories for manual import: audio files for an
 * audiobook import, ebook files for an ebook import (`type=ebook`).
 * Restricted to the import roots (download_dir, media_dir, shelf folders, /bookdrop).
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireAdmin, AuthenticatedRequest } from '@/lib/middleware/auth';
import { RMABLogger } from '@/lib/utils/logger';
import { getImportRoots, isInImportRoots, normalizeImportPath } from '@/lib/utils/import-roots';
import { AUDIO_EXTENSIONS } from '@/lib/constants/audio-formats';
import { resolveDiscBook } from '@/lib/utils/disc-layout-fs';
import { isEbookFile } from '@/lib/utils/import-inventory';

const logger = RMABLogger.create('API.Admin.Filesystem.Browse');

interface DirectoryEntry {
  name: string;
  type: 'directory';
}

const ROOT_TILES = {
  download: { name: 'Downloads', icon: 'download' },
  media: { name: 'Media Library', icon: 'library' },
  bookdrop: { name: 'Book Drop', icon: 'bookdrop' },
} as const;

export async function GET(request: NextRequest) {
  return requireAuth(request, async (req: AuthenticatedRequest) => {
    return requireAdmin(req, async () => {
      try {
        const pathModule = await import('path');
        const fs = await import('fs/promises');

        const importRoots = await getImportRoots();
        const requestedPath = request.nextUrl.searchParams.get('path');
        const type = request.nextUrl.searchParams.get('type') ?? 'audiobook';
        if (type !== 'audiobook' && type !== 'ebook') {
          return NextResponse.json({ error: 'type must be "audiobook" or "ebook"' }, { status: 400 });
        }

        // No path param: return root directories
        if (!requestedPath) {
          // A shelf's folder gets a tile of its own when no other root leads to it
          const roots = importRoots
            .filter((root) => root.kind !== 'shelf' || !isInImportRoots(root.resolved, importRoots.filter((other) => other !== root)))
            .map((root) => root.kind === 'shelf'
              ? { name: pathModule.basename(root.resolved), path: root.path, icon: 'library' }
              : { ...ROOT_TILES[root.kind], path: root.path });

          if (roots.length === 0) {
            return NextResponse.json(
              { error: 'No browsable directories available' },
              { status: 400 }
            );
          }

          return NextResponse.json({ roots });
        }

        // Path param provided: browse that directory
        // Normalize to forward slashes and resolve
        const normalizedPath = normalizeImportPath(requestedPath);
        const allowedRoots = importRoots.map((root) => root.resolved);

        if (!isInImportRoots(normalizedPath, importRoots)) {
          logger.warn(`Access denied: ${normalizedPath} is outside allowed directories`);
          return NextResponse.json(
            { error: 'Access denied: path outside allowed directories' },
            { status: 403 }
          );
        }

        // Read directory entries
        const dirEntries = await fs.readdir(normalizedPath, { withFileTypes: true });

        // List subdirectories (no nested stat calls — keeps browsing fast)
        const entries: DirectoryEntry[] = dirEntries
          .filter((e) => e.isDirectory())
          .map((entry) => ({ name: entry.name, type: 'directory' as const }))
          .sort((a, b) => a.name.localeCompare(b.name));

        // An ebook import lists the ebook files directly in this folder (no disc folders)
        if (type === 'ebook') {
          const ebookFiles = await Promise.all(
            dirEntries
              .filter((e) => e.isFile() && isEbookFile(e.name))
              .map(async (e) => ({
                name: e.name,
                size: await fs.stat(pathModule.join(normalizedPath, e.name)).then((st) => st.size, () => 0),
              }))
          );
          ebookFiles.sort((a, b) => a.name.localeCompare(b.name));
          return NextResponse.json({ path: normalizedPath, entries, ebookFiles });
        }

        // Gather audio files in the current directory
        const audioFiles: Array<{ name: string; size: number }> = [];
        for (const entry of dirEntries) {
          if (entry.isFile()) {
            const ext = pathModule.extname(entry.name).toLowerCase();
            if ((AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
              try {
                const stat = await fs.stat(pathModule.join(normalizedPath, entry.name));
                audioFiles.push({ name: entry.name, size: stat.size });
              } catch {
                audioFiles.push({ name: entry.name, size: 0 });
              }
            }
          }
        }
        audioFiles.sort((a, b) => a.name.localeCompare(b.name));

        // A multi-disc book folder also lists its disc folders' audio (`Disc 1/01.m4a`), disc by disc
        // (file names inside a disc: the import may reorder them by track tags)
        const discBook = await resolveDiscBook(normalizedPath, allowedRoots, dirEntries);
        if (discBook) {
          const sizes = new Map(audioFiles.map((f) => [f.name, f.size]));
          const bookFiles = await Promise.all(
            discBook.files.map(async (name) => ({
              name,
              size: sizes.get(name) ?? (await fs.stat(pathModule.join(normalizedPath, name)).then((s) => s.size, () => 0)),
            }))
          );
          return NextResponse.json({ path: normalizedPath, entries, audioFiles: bookFiles });
        }

        return NextResponse.json({ path: normalizedPath, entries, audioFiles });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;

        if (code === 'ENOENT') {
          return NextResponse.json({ error: 'Directory not found' }, { status: 404 });
        }
        if (code === 'EACCES' || code === 'EPERM') {
          return NextResponse.json({ error: 'Permission denied' }, { status: 403 });
        }

        logger.error('Failed to browse directory', {
          error: error instanceof Error ? error.message : String(error),
        });
        return NextResponse.json(
          { error: 'Failed to browse directory' },
          { status: 500 }
        );
      }
    });
  });
}
