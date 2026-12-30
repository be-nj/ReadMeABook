/**
 * Component: Shelf Scope Select Tests
 * Documentation: documentation/features/multi-library-prd.md
 *
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ShelfScopeSelect } from '@/components/ui/ShelfScopeSelect';
import type { ShelfSummary } from '@/lib/hooks/useAudiobooks';

const shelves: ShelfSummary[] = [
  { libraryId: 'de-lib', label: 'German', audience: 'adult', regions: ['de'], isPrimary: false } as ShelfSummary,
  { libraryId: 'en-lib', label: 'English', audience: 'adult', regions: ['us', 'uk'], isPrimary: true } as ShelfSummary,
];

describe('ShelfScopeSelect', () => {
  it('lists every library once and preselects the primary one', () => {
    const onChange = vi.fn();
    render(<ShelfScopeSelect id="scope" shelves={shelves} value="" onChange={onChange} />);
    const select = screen.getByLabelText('Library') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['German (Germany)', 'English (United States, United Kingdom)']);
    expect(select).toHaveValue('en-lib');
    fireEvent.change(select, { target: { value: 'de-lib' } });
    expect(onChange).toHaveBeenCalledWith('de-lib');
  });
});
