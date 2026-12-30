/**
 * Component: Dialog Focus Hook
 * Documentation: documentation/frontend/components.md
 *
 * Keyboard handling for dialogs with their own markup, as in LibraryDialog and Change match: focus moves
 * into the panel, Tab stays in it, Esc closes, and focus goes back to the opener. A dialog above this one
 * owns the keyboard: one named by `paused`, or any full-screen layer portalled to the body after it.
 */

'use client';

import { useEffect, useRef } from 'react';
import { focusables } from '@/components/library/LibraryDialog';

interface DialogFocusOptions {
  /** The panel is on screen */
  open: boolean;
  onClose: () => void;
  /** A child dialog that is no later child of the body is open */
  paused?: boolean;
}

/** Another full-screen layer was added to the body after the one holding the panel */
function isCovered(panel: HTMLElement): boolean {
  let layer: Element | null = panel;
  while (layer?.parentElement && layer.parentElement !== document.body) layer = layer.parentElement;
  for (let next = layer?.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.matches('.fixed.inset-0')) return true;
  }
  return false;
}

/** Elements hidden at this screen size can't take focus (jsdom has no checkVisibility) */
const isVisible = (el: HTMLElement) => el.checkVisibility?.() ?? true;

/** Returns the ref for the panel, which needs role="dialog" and tabIndex={-1} */
export function useDialogFocus<T extends HTMLElement = HTMLDivElement>({ open, onClose, paused = false }: DialogFocusOptions) {
  const panelRef = useRef<T>(null);
  const latest = useRef({ onClose, paused });
  useEffect(() => {
    latest.current = { onClose, paused };
  }, [onClose, paused]);

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    panelRef.current?.focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      const panel = panelRef.current;
      if (!panel || (e.key !== 'Escape' && e.key !== 'Tab')) return;
      if (latest.current.paused || isCovered(panel)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        latest.current.onClose();
        return;
      }
      const items = focusables(panel).filter(isVisible);
      const active = document.activeElement;
      const inside = !!active && active !== panel && panel.contains(active);
      const edge = e.shiftKey ? items[0] : items[items.length - 1];
      if (inside && active !== edge) return;
      e.preventDefault();
      (e.shiftKey ? items[items.length - 1] : items[0])?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [open]);

  return panelRef;
}
