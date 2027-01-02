import { signal } from '@angular/core';

import { vi } from 'vitest';

import { BellReads } from './bell-reads';

import type { BellLine } from '@saha-textile/contracts';

/** What a person read in the bell, for a spec that draws it: `mark` is watched, and keeps the lines as the server does. */
export function bellReads(read: readonly BellLine[] = []) {
	const counts = signal(new Map(read.map(({ line, count }) => [line, count])));
	const reads = {
		ready: signal(true),
		counts,
		isRead: ({ line, count }: BellLine) => count <= (counts().get(line) ?? -1),
		mark: vi.fn(async (lines: readonly BellLine[]) => {
			counts.update((kept) => new Map([...kept, ...lines.map(({ line, count }) => [line, count] as const)]));
		}),
	};
	return { reads, provider: { provide: BellReads, useValue: reads } };
}
