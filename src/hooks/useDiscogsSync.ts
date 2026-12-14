import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { runSyncRounds, type SyncRoundResult, type SyncTotals } from '@/utils/discogsSyncRounds';

type SyncResult = SyncRoundResult;

/** The Sync button's label while a sync runs, such as "Adding track lengths (512 left)…". */
export function syncProgressLabel(progress: SyncTotals | null): string {
  if (progress?.lengthsPending) return `Adding track lengths (${progress.lengthsPending} left)…`;
  return 'Syncing…';
}

/** The toast after a sync, from the totals of all its calls. */
export function syncSummary(totals: SyncTotals): { title: string; description: string } {
  const parts = [`↓ ${totals.pulled} new`];
  if (totals.linked > 0) parts.push(`${totals.linked} matched to existing records`);
  if (totals.lengthsAdded > 0) parts.push(`track lengths added to ${totals.lengthsAdded} records`);
  const counts = parts.join(' · ');

  if (totals.unfinished) {
    return { title: 'Partial sync complete', description: `${counts} — click Sync again to continue` };
  }
  if (totals.pulled === 0 && totals.linked === 0 && totals.lengthsAdded === 0) {
    return { title: 'Already in sync', description: 'Collection is already up to date.' };
  }
  return { title: 'Discogs sync complete', description: counts };
}

export function useDiscogsSync() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [progress, setProgress] = useState<SyncTotals | null>(null);

  const invokeOnce = async (): Promise<SyncResult> => {
    console.log('[DiscogsSync] invoking discogs-pull-sync edge function');
    const { data, error } = await supabase.functions.invoke('discogs-pull-sync');
    console.log('[DiscogsSync] invoke returned', { data, error });

    if (error) {
      let message = error.message ?? 'Discogs sync failed';
      try {
        // FunctionsHttpError stores the raw Response as .context.
        // Read as text first, then parse — more robust than .json() directly.
        const ctx = error.context;
        const bodyText = ctx instanceof Response
          ? await ctx.text()
          : typeof ctx === 'string'
            ? ctx
            : null;
        console.log('[DiscogsSync] error body:', bodyText);
        const parsed = bodyText ? JSON.parse(bodyText) : null;
        console.log('[DiscogsSync] error context parsed', parsed);
        if (parsed?.code === 'RATE_LIMITED') {
          message = 'Discogs rate limit hit. Please wait 60 seconds and try again.';
        } else if (parsed?.code === 'NOT_CONNECTED') {
          message = 'Discogs is not connected. Re-authorise it on the Security page.';
        } else if (parsed?.error) {
          message = parsed.details ? `${parsed.error} — ${parsed.details}` : parsed.error;
        }
      } catch (parseErr) {
        console.warn('[DiscogsSync] failed to parse error context', parseErr);
      }
      console.error('[DiscogsSync] throwing error:', message);
      throw new Error(message);
    }

    if (!data || typeof (data as SyncResult).pulled !== 'number') {
      console.error('[DiscogsSync] unexpected response shape:', data);
      throw new Error('Discogs sync returned an unexpected response. Check the console for details.');
    }

    return data as SyncResult;
  };

  const mutation = useMutation({
    mutationFn: async (): Promise<SyncTotals> => {
      setProgress(null);
      // Several calls: refresh the collection after each, so new records and lengths show as they land.
      return runSyncRounds(invokeOnce, {
        onRound: totals => {
          setProgress(totals);
          queryClient.invalidateQueries({ queryKey: ['physical_media'] });
        },
      });
    },
    onSuccess: (result) => {
      console.log('[DiscogsSync] onSuccess', result);
      queryClient.invalidateQueries({ queryKey: ['physical_media'] });
      toast(syncSummary(result));

      if (result.errors.length > 0) {
        toast({
          title: `${result.errors.length} item${result.errors.length === 1 ? '' : 's'} failed`,
          description: result.errors[0].reason,
          variant: 'destructive',
        });
      }
    },
    onError: (err: Error) => {
      console.error('[DiscogsSync] onError', err);
      // Earlier calls may have saved records and lengths before this one failed.
      queryClient.invalidateQueries({ queryKey: ['physical_media'] });
      toast({
        title: 'Discogs sync failed',
        description: err.message,
        variant: 'destructive',
      });
    },
  });

  return {
    sync: () => mutation.mutate(),
    isPending: mutation.isPending,
    /** The button label while syncing. */
    progressLabel: syncProgressLabel(progress),
    result: mutation.data,
  };
}
