/**
 * Component: Manual Import File Browser
 * Documentation: documentation/features/manual-import.md
 *
 * Two-phase modal for browsing server directories and importing a book's files: audio
 * for an audiobook import, ebook files for an ebook request's import (`requestType`).
 * Phase 1 (BrowsePhase): Directory navigation with audio (or ebook) file detection.
 * Phase 2 (ConfirmPhase): Review and start import.
 *
 * Sub-components: manual-import/BrowsePhase.tsx, manual-import/ConfirmPhase.tsx
 */

'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { fetchWithAuth } from '@/lib/utils/api';
import type { ShelfChoice } from '@/lib/hooks/useRequests';
import { FolderArrowDownIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { RootEntry, DirectoryEntry, AudioFileEntry, SlideDirection } from './manual-import/types';
import { BrowsePhase } from './manual-import/BrowsePhase';
import { useDialogFocus } from '@/components/ui/useDialogFocus';
import { ImportLibraryField, useImportLibrary } from './manual-import/ImportLibraryField';
import { ConfirmPhase } from './manual-import/ConfirmPhase';

interface ManualImportBrowserProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  audiobook: {
    asin: string;
    title: string;
    author: string;
    coverArtUrl?: string;
    /** Audible store the ASIN came from */
    region?: string;
  };
  /** Shelf chosen in the details modal (audiobook import, multi-library) */
  shelfChoice?: ShelfChoice;
  /** The library the details modal showed, picked or not */
  shownShelf?: string;
  /** 'ebook' when opened from an ebook request: lists and imports ebook files for that request. */
  requestType?: 'audiobook' | 'ebook';
  /** The ebook request being imported (sent with an ebook import; the server checks its type). */
  requestId?: string;
}

type Phase = 'browse' | 'confirm';

/** Refusals the admin may confirm, and what the repeated import then sends */
const CONFIRMABLE: Record<string, Record<string, true>> = {
  RuntimeMismatch: { acceptRuntime: true },
  UnsafeAudienceOverride: { forceShelfOverride: true },
};

/** Names and sizes of a folder's files, to notice files added, removed or still growing */
const listingKey = (files: AudioFileEntry[]) => files.map((f) => `${f.name}\0${f.size}`).sort().join('\n');

export function ManualImportBrowser({
  isOpen,
  onClose,
  onSuccess,
  audiobook,
  shelfChoice,
  shownShelf,
  requestType = 'audiobook',
  requestId,
}: ManualImportBrowserProps) {
  const isEbook = requestType === 'ebook';
  const fileKind = isEbook ? 'ebook' : 'audio';
  const [phase, setPhase] = useState<Phase>('browse');
  const [slideDirection, setSlideDirection] = useState<SlideDirection>('right');

  // Browse state
  const [roots, setRoots] = useState<RootEntry[]>([]);
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [selectedAudioFiles, setSelectedAudioFiles] = useState<AudioFileEntry[]>([]);
  const [currentAudioFiles, setCurrentAudioFiles] = useState<AudioFileEntry[]>([]);
  const [pathHistory, setPathHistory] = useState<string[]>([]);

  // Loading/error state
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  // What the admin confirmed so far, and the refusal shown now that "Import anyway" would confirm
  const [confirmed, setConfirmed] = useState<Record<string, true>>({});
  const [confirmable, setConfirmable] = useState<Record<string, true> | null>(null);
  // The choice was the whole folder (no individual ticks), so files added to it later belong to it too
  const [wholeFolder, setWholeFolder] = useState(false);

  // Cleanup source toggle
  const [cleanupSource, setCleanupSource] = useState(false);

  // File selection state (shared between BrowsePhase and ConfirmPhase)
  const [checkedFiles, setCheckedFiles] = useState<Set<string>>(new Set());

  // Where the files go (multi-library)
  const library = useImportLibrary({ enabled: phase === 'confirm' && !isEbook, audiobook, folderPath: selectedPath, shelfChoice, shownShelf });

  const panelRef = useDialogFocus({ open: isOpen, onClose });

  // Hover state for folder icon swap
  const [hoveredFolder, setHoveredFolder] = useState<string | null>(null);

  // Fetch roots on open
  useEffect(() => {
    if (!isOpen) return;
    setPhase('browse');
    setCurrentPath(null);
    setSelectedPath(null);
    setPathHistory([]);
    fetchRoots();
  }, [isOpen]);

  const fetchRoots = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetchWithAuth('/api/admin/filesystem/browse');
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: 'Failed to load' }));
        throw new Error(data.error || 'Failed to load directories');
      }
      const data = await res.json();
      setRoots(data.roots || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load directories');
    } finally {
      setIsLoading(false);
    }
  };

  const fetchListing = useCallback(async (dirPath: string) => {
    const res = await fetchWithAuth(
      `/api/admin/filesystem/browse?path=${encodeURIComponent(dirPath)}${isEbook ? '&type=ebook' : ''}`
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: 'Failed to load' }));
      throw new Error(data.error || 'Failed to browse directory');
    }
    const data = await res.json();
    const files: AudioFileEntry[] = (isEbook ? data.ebookFiles : data.audioFiles) || [];
    return { path: data.path as string | undefined, entries: (data.entries || []) as DirectoryEntry[], files };
  }, [isEbook]);

  const fetchDirectory = useCallback(async (dirPath: string) => {
    setIsLoading(true);
    setError(null);
    setCheckedFiles(new Set());
    try {
      const listing = await fetchListing(dirPath);
      setEntries(listing.entries);
      setCurrentAudioFiles(listing.files);
      setCurrentPath(listing.path || dirPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to browse directory');
    } finally {
      setIsLoading(false);
    }
  }, [fetchListing]);

  const navigateInto = (dirPath: string) => {
    setSlideDirection('right');
    if (currentPath) {
      setPathHistory((prev) => [...prev, currentPath]);
    }
    setSelectedPath(null);
    fetchDirectory(dirPath);
  };

  const navigateBack = () => {
    setSlideDirection('left');
    setSelectedPath(null);
    if (pathHistory.length > 0) {
      const prevPath = pathHistory[pathHistory.length - 1];
      setPathHistory((prev) => prev.slice(0, -1));
      fetchDirectory(prevPath);
    } else {
      setCurrentPath(null);
      setEntries([]);
    }
  };

  const navigateToRoot = () => {
    setSlideDirection('left');
    setSelectedPath(null);
    setCurrentPath(null);
    setEntries([]);
    setCurrentAudioFiles([]);
    setPathHistory([]);
  };

  const navigateToBreadcrumb = (index: number) => {
    if (!currentPath) return;
    setSlideDirection('left');
    setSelectedPath(null);
    const allPaths = [...pathHistory, currentPath];
    const targetPath = allPaths[index];
    if (targetPath) {
      setPathHistory(allPaths.slice(0, index));
      fetchDirectory(targetPath);
    } else {
      navigateToRoot();
    }
  };

  const handleFolderClick = (entry: DirectoryEntry) => {
    const fullPath = currentPath + '/' + entry.name;
    navigateInto(fullPath);
  };

  const handleToggleFile = (fileName: string) => {
    clearRefusal();
    setCheckedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(fileName)) {
        next.delete(fileName);
      } else {
        next.add(fileName);
      }
      return next;
    });
  };

  const handleToggleAll = () => {
    clearRefusal();
    // In confirm phase, toggle against selectedAudioFiles; in browse phase, against currentAudioFiles
    const files = phase === 'confirm' ? selectedAudioFiles : currentAudioFiles;
    if (checkedFiles.size === files.length) {
      setCheckedFiles(new Set());
    } else {
      setCheckedFiles(new Set(files.map((f) => f.name)));
    }
  };

  const handleSelectFiles = () => {
    if (!currentPath || currentAudioFiles.length === 0) return;
    // No individual selection = whole folder; otherwise only checked files
    const selected = checkedFiles.size > 0
      ? currentAudioFiles.filter((f) => checkedFiles.has(f.name))
      : currentAudioFiles;
    setSelectedPath(currentPath);
    setSelectedAudioFiles(selected);
    setWholeFolder(selected.length === currentAudioFiles.length);
    clearRefusal();
    // Ensure checkedFiles reflects what we're importing for ConfirmPhase
    setCheckedFiles(new Set(selected.map((f) => f.name)));
    setSlideDirection('right');
    setPhase('confirm');
  };

  /** A confirmation counts for the files it was given for: another selection is checked again */
  function clearRefusal() {
    setImportError(null);
    setConfirmable(null);
    setConfirmed({});
  }

  const handleBackToBrowse = () => {
    setSlideDirection('left');
    setPhase('browse');
  };

  const handleStartImport = async () => {
    if (!selectedPath) return;
    const accepted = { ...confirmed, ...confirmable };
    setConfirmed(accepted);
    setConfirmable(null);
    setIsImporting(true);
    setImportError(null);
    try {
      // Send only the files that are still checked in ConfirmPhase
      const fileNames = selectedAudioFiles
        .filter((f) => checkedFiles.has(f.name))
        .map((f) => f.name);
      if (fileNames.length === 0) return;

      // The listing is from when the folder was opened: files still being copied then would be left
      // out, or imported half. A changed folder is shown again instead of imported.
      const { files: filesNow } = await fetchListing(selectedPath);
      if (listingKey(filesNow) !== listingKey(currentAudioFiles)) {
        const keep = wholeFolder ? filesNow : filesNow.filter((f) => selectedAudioFiles.some((s) => s.name === f.name));
        setConfirmed({});
        setCurrentAudioFiles(filesNow);
        setSelectedAudioFiles(keep);
        setCheckedFiles(new Set(keep.filter((f) => wholeFolder || checkedFiles.has(f.name)).map((f) => f.name)));
        throw new Error(
          `The folder changed since it was listed (${currentAudioFiles.length} files then, ${filesNow.length} now). ` +
          'The list is up to date again; wait until all files are copied, then start the import.'
        );
      }

      const res = await fetchWithAuth('/api/admin/manual-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asin: audiobook.asin,
          folderPath: selectedPath,
          selectedFiles: fileNames,
          cleanupSource,
          ...(audiobook.region ? { region: audiobook.region } : {}),
          // An ebook import names its request; an audiobook import names the library chosen in the dialog
          ...(isEbook ? { requestId, requestType } : { ...library.choice, ...accepted }),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setConfirmable(CONFIRMABLE[data.code as string] ?? null);
        throw new Error(data.error || 'Import failed');
      }
      onSuccess();
      onClose();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setIsImporting(false);
    }
  };

  // Build breadcrumb segments
  const breadcrumbs = (() => {
    if (!currentPath) return [];
    const allPaths = [...pathHistory, currentPath];
    return allPaths.map((p) => {
      const parts = p.replace(/\\/g, '/').split('/');
      return parts[parts.length - 1] || p;
    });
  })();

  const visibleBreadcrumbs = (() => {
    if (breadcrumbs.length <= 3) return breadcrumbs.map((b, i) => ({ label: b, index: i }));
    return [
      { label: breadcrumbs[0], index: 0 },
      { label: '...', index: -1 },
      { label: breadcrumbs[breadcrumbs.length - 1], index: breadcrumbs.length - 1 },
    ];
  })();

  if (!isOpen) return null;

  const slideClass =
    slideDirection === 'right'
      ? 'animate-[slideRight_200ms_ease-out]'
      : 'animate-[slideLeft_200ms_ease-out]';

  const modalContent = (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm"
      style={{ height: '100dvh' }}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={isEbook ? 'Manual Ebook Import' : 'Manual Import'}
        tabIndex={-1}
        className="focus:outline-none relative w-full max-w-2xl bg-white dark:bg-gray-900 rounded-2xl shadow-2xl overflow-hidden flex flex-col"
        style={{ height: 'min(640px, 85vh)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-gray-700/50">
          <div className="flex items-center gap-2.5">
            <FolderArrowDownIcon className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {phase === 'browse' ? (isEbook ? 'Manual Ebook Import' : 'Manual Import') : 'Confirm Import'}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
          >
            <XMarkIcon className="w-5 h-5 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-hidden">
          {phase === 'browse' ? (
            <BrowsePhase
              roots={roots}
              currentPath={currentPath}
              entries={entries}
              currentAudioFiles={currentAudioFiles}
              fileKind={fileKind}
              checkedFiles={checkedFiles}
              isLoading={isLoading}
              error={error}
              hoveredFolder={hoveredFolder}
              breadcrumbs={visibleBreadcrumbs}
              slideClass={slideClass}
              onNavigateInto={navigateInto}
              onNavigateBack={navigateBack}
              onNavigateToRoot={navigateToRoot}
              onNavigateToBreadcrumb={navigateToBreadcrumb}
              onFolderClick={handleFolderClick}
              onSelectFiles={handleSelectFiles}
              onToggleFile={handleToggleFile}
              onHoverFolder={setHoveredFolder}
              onRetry={currentPath ? () => fetchDirectory(currentPath) : fetchRoots}
            />
          ) : (
            <ConfirmPhase
              audiobook={audiobook}
              selectedPath={selectedPath!}
              audioFiles={selectedAudioFiles}
              fileKind={fileKind}
              checkedFiles={checkedFiles}
              isImporting={isImporting}
              importError={importError}
              canConfirm={confirmable !== null}
              blocked={library.blocked}
              libraryField={<ImportLibraryField library={library} disabled={isImporting} onPick={(id) => { clearRefusal(); library.pick(id); }} />}
              slideClass={slideClass}
              cleanupSource={cleanupSource}
              onCleanupSourceChange={setCleanupSource}
              onToggleFile={handleToggleFile}
              onToggleAll={handleToggleAll}
              onBack={handleBackToBrowse}
              onStartImport={handleStartImport}
            />
          )}
        </div>

      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
