import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GenreBadge, type GenreBadgeKind } from '@/components/GenreBadge';

const css = readFileSync(path.resolve(import.meta.dirname, '../../index.css'), 'utf8');
const KINDS: GenreBadgeKind[] = ['superGenre', 'suggested', 'genre', 'overridden', 'none'];

/** Relative luminance (WCAG) of a "H S% L%" token in index.css */
function luminance(token: string): number {
  const match = new RegExp(`--${token}: ([\\d.]+) ([\\d.]+)% ([\\d.]+)%;`).exec(css);
  if (!match) throw new Error(`--${token} isn't in index.css`);
  const [h, s, l] = [Number(match[1]), Number(match[2]) / 100, Number(match[3]) / 100];
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
}

function classes(kind: GenreBadgeKind): string[] {
  const html = renderToStaticMarkup(<GenreBadge kind={kind}>House</GenreBadge>);
  return /class="([^"]*)"/.exec(html)![1].split(' ');
}

describe('GenreBadge', () => {
  it.each(KINDS)('%s text meets WCAG AA on its own solid background', (kind) => {
    const list = classes(kind);
    const text = list.filter((c) => c.startsWith('text-') && c !== 'text-xs');
    const background = list.filter((c) => c.startsWith('bg-'));
    // One of each: a leftover variant colour would make the result depend on CSS order
    expect([text.length, background.length]).toEqual([1, 1]);
    // A see-through background would let the row's colour change the contrast
    expect(background[0]).not.toContain('/');

    const [low, high] = [luminance(text[0].slice(5)), luminance(background[0].slice(3))].sort((a, b) => a - b);
    expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

  it('has no hover colour', () => {
    for (const kind of KINDS) expect(classes(kind).filter((c) => c.startsWith('hover:'))).toEqual([]);
  });

  it('gives each kind its own look', () => {
    expect(new Set(KINDS.map((kind) => classes(kind).join(' '))).size).toBe(KINDS.length);
  });
});
