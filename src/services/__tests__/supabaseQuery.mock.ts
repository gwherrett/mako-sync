import { vi } from 'vitest';
import { supabase } from '@/integrations/supabase/client';

/**
 * A stand-in for the supabase query builder, shared by the review service tests. Every
 * `from()` call is recorded with the chain of methods called on it. Filters are recorded, not
 * applied: each test passes the rows the database would return. Reads are served one
 * `range()` page at a time, like PostgREST. Writes resolve to no error, a write ending in
 * `.single()` returns a new row id, and a multi-row `insert().select()` returns one per row.
 */

export const WRITE_METHODS = ['upsert', 'insert', 'update', 'delete'] as const;
export type WriteMethod = (typeof WRITE_METHODS)[number];

export type Op = { method: string; args: unknown[] };
export type QueryCall = { table: string; ops: Op[] };

const BUILDER_METHODS = ['select', 'eq', 'in', 'is', 'not', 'contains', 'order', 'range', 'single', ...WRITE_METHODS];

export function mockSupabase(
  rowsByTable: Record<string, unknown[]>,
  {
    writeErrors = {},
    deleteCount = 1,
  }: { writeErrors?: Partial<Record<WriteMethod, { message: string }>>; deleteCount?: number } = {}
): QueryCall[] {
  const calls: QueryCall[] = [];
  let nextId = 0;

  vi.mocked(supabase.from).mockImplementation(((table: string) => {
    const call: QueryCall = { table, ops: [] };
    calls.push(call);

    const respond = () => {
      const write = WRITE_METHODS.find(method => call.ops.some(op => op.method === method));
      if (write) {
        const error = writeErrors[write];
        if (error) return { data: null, error, count: null };
        if (write === 'delete') return { data: null, error: null, count: deleteCount };
        const single = call.ops.some(op => op.method === 'single');
        if (single) return { data: { id: `tm-new-${++nextId}` }, error: null };
        // A multi-row insert with select() returns a new id per row, in the order given.
        const inserted = call.ops.find(op => op.method === 'insert')?.args[0];
        if (Array.isArray(inserted) && call.ops.some(op => op.method === 'select')) {
          return { data: inserted.map(() => ({ id: `tm-new-${++nextId}` })), error: null };
        }
        return { data: null, error: null };
      }
      const rows = rowsByTable[table] ?? [];
      const range = call.ops.find(op => op.method === 'range');
      const [from, to] = (range?.args ?? [0, rows.length - 1]) as number[];
      return { data: rows.slice(from, to + 1), error: null };
    };

    const builder: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(respond()).then(resolve, reject),
    };
    for (const method of BUILDER_METHODS) {
      builder[method] = (...args: unknown[]) => {
        call.ops.push({ method, args });
        return builder;
      };
    }
    return builder;
  }) as unknown as typeof supabase.from);

  return calls;
}

/** The queries on `table` that called `method`, in order. */
export function queriesOn(calls: QueryCall[], table: string, method: string): QueryCall[] {
  return calls.filter(call => call.table === table && call.ops.some(op => op.method === method));
}

/** The args of every `method` call on one query. */
export function argsOf(call: QueryCall, method: string): unknown[][] {
  return call.ops.filter(op => op.method === method).map(op => op.args);
}
