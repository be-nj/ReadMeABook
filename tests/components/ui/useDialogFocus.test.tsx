/**
 * Component: Dialog Focus Hook Tests
 * Documentation: documentation/frontend/components.md
 *
 * @vitest-environment jsdom
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDialogFocus } from '@/components/ui/useDialogFocus';

function Dialog({ name, onClose, paused, children }: { name: string; onClose: () => void; paused?: boolean; children?: React.ReactNode }) {
  const panelRef = useDialogFocus({ open: true, onClose, paused });
  return createPortal(
    <div className="fixed inset-0">
      <div ref={panelRef} role="dialog" aria-label={name} tabIndex={-1}>
        <button>{name} first</button>
        <button>{name} last</button>
        {children}
      </div>
    </div>,
    document.body
  );
}

function Page({ onClose = vi.fn() }: { onClose?: () => void }) {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <button onClick={() => setOuter(true)}>Open</button>
      {outer && (
        <Dialog name="outer" onClose={() => { onClose(); setOuter(false); }}>
          <button onClick={() => setInner(true)}>Open inner</button>
        </Dialog>
      )}
      {inner && <Dialog name="inner" onClose={() => setInner(false)} />}
    </>
  );
}

const click = (name: string) => {
  const button = screen.getByRole('button', { name });
  button.focus();
  fireEvent.click(button);
};
const key = (name: string, shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name, shiftKey });

describe('useDialogFocus', () => {
  it('moves focus in, keeps Tab inside, and Esc closes and returns focus', () => {
    render(<Page />);
    click('Open');
    expect(screen.getByRole('dialog', { name: 'outer' })).toHaveFocus();
    key('Tab');
    expect(screen.getByRole('button', { name: 'outer first' })).toHaveFocus();
    key('Tab', true);
    expect(screen.getByRole('button', { name: 'Open inner' })).toHaveFocus();
    key('Tab');
    expect(screen.getByRole('button', { name: 'outer first' })).toHaveFocus();
    key('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('Esc closes only the dialog on top', () => {
    const onClose = vi.fn();
    render(<Page onClose={onClose} />);
    click('Open');
    click('Open inner');
    key('Escape');
    expect(screen.queryByRole('dialog', { name: 'inner' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Open inner' })).toHaveFocus();
    key('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('paused: keys are left to the child dialog', () => {
    const onClose = vi.fn();
    render(<Dialog name="outer" onClose={onClose} paused />);
    key('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });
});
