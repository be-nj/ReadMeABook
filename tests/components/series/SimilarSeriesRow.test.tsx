/**
 * Component: Similar Series Row Tests (links stay in the store of the series)
 * Documentation: documentation/frontend/components.md
 */

// @vitest-environment jsdom

import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SimilarSeriesRow } from '@/components/series/SimilarSeriesRow';

vi.mock('next/image', () => ({ __esModule: true, default: () => null }));

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

const series = [{ asin: 'B0SIMILAR1', title: 'Other' }];

describe('SimilarSeriesRow', () => {
  it('passes the store on with the title', () => {
    render(<SimilarSeriesRow series={series} currentSeriesTitle="A & B" region="de" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/series/B0SIMILAR1?from=A%20%26%20B&region=de');
  });

  it('names no store for a series of the global one', () => {
    render(<SimilarSeriesRow series={series} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/series/B0SIMILAR1');
  });
});
