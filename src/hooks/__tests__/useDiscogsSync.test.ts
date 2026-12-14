import { describe, it, expect, vi } from 'vitest';
import type { SyncTotals } from '@/utils/discogsSyncRounds';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() } } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const { syncProgressLabel, syncSummary } = await import('@/hooks/useDiscogsSync');

/** The Sync button's label and the toast after a sync (MAK-243). */

const totals = (fields: Partial<SyncTotals>): SyncTotals => ({
  pulled: 0, linked: 0, lengthsAdded: 0, lengthsPending: 0, unfinished: false, errors: [], rounds: 1, ...fields,
});

describe('syncProgressLabel', () => {
  it('counts down the records still waiting for lengths', () => {
    expect(syncProgressLabel(totals({ lengthsPending: 512 }))).toBe('Adding track lengths (512 left)…');
  });

  it('says Syncing before the first call returns and when no lengths are left', () => {
    expect(syncProgressLabel(null)).toBe('Syncing…');
    expect(syncProgressLabel(totals({ lengthsPending: 0 }))).toBe('Syncing…');
    expect(syncProgressLabel(totals({ lengthsPending: null }))).toBe('Syncing…');
  });
});

describe('syncSummary', () => {
  it('lists new records, matched records and lengths added', () => {
    expect(syncSummary(totals({ pulled: 2, linked: 1, lengthsAdded: 905 }))).toEqual({
      title: 'Discogs sync complete',
      description: '↓ 2 new · 1 matched to existing records · track lengths added to 905 records',
    });
  });

  it('asks for another click when work is left', () => {
    expect(syncSummary(totals({ lengthsAdded: 40, lengthsPending: 3, unfinished: true }))).toEqual({
      title: 'Partial sync complete',
      description: '↓ 0 new · track lengths added to 40 records — click Sync again to continue',
    });
  });

  it('says the collection is up to date when nothing changed', () => {
    expect(syncSummary(totals({})).title).toBe('Already in sync');
  });
});
