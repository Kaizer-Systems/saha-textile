import type { SeoRedirect } from '@saha-textile/contracts';
import { collapseRedirectTarget } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { followAddresses, typedRowsGone } from '../src/catalog/old-addresses';

/** Old addresses as the store keeps them: each row jumps once, and one that would lead back to itself is refused. */
function kept(rows: Record<string, string | 410> = {}, reason: SeoRedirect['reason'] = 'slug_change') {
	const stored = new Map<string, SeoRedirect>(
		Object.entries(rows).map(([sourcePath, to], index) => [
			sourcePath,
			{
				id: `r${index}`,
				sourcePath,
				reason,
				...(to === 410 ? { statusCode: 410 } : { statusCode: 301, targetPath: to }),
			},
		]),
	);
	const writes: string[] = [];
	const redirects = {
		list: async () => [...stored.values()],
		findBySource: async (sourcePath: string) => stored.get(sourcePath) ?? null,
		save: async (row: SeoRedirect) => {
			const others = [...stored.values()].filter((other) => other.sourcePath !== row.sourcePath);
			const collapsed = collapseRedirectTarget(row.sourcePath, row.targetPath, row.statusCode, others);
			if ('error' in collapsed) throw new Error('redirect loop');
			writes.push(`${row.sourcePath} -> ${collapsed.targetPath ?? 'gone'}`);
			const { targetPath: _targetPath, ...rest } = row;
			stored.set(row.sourcePath, { ...rest, ...collapsed });
			return stored.get(row.sourcePath) as SeoRedirect;
		},
		remove: async (sourcePath: string) => {
			writes.push(`${sourcePath} removed`);
			stored.delete(sourcePath);
		},
	};
	const leads = () =>
		Object.fromEntries([...stored.values()].map((row) => [row.sourcePath, row.targetPath ?? row.statusCode]));
	return { redirects, writes, leads };
}
const about = { reason: 'category_move', entityType: 'category', entityId: 'cat_1' } as const;

describe('the old addresses follow the pages', () => {
	it('of two that change places in one step, with the older ones of each, and leaves no row for either', async () => {
		const { redirects, writes, leads } = kept({ '/silk': '/for-now', '/oldest': '/silk', '/older': '/cotton' });
		const gone = await followAddresses(redirects, {
			moves: [
				{ from: '/silk', to: '/cotton' },
				{ from: '/cotton', to: '/silk' },
			],
			live: ['/cotton', '/silk'],
			about,
		});
		expect(leads()).toEqual({ '/oldest': '/cotton', '/older': '/silk' });
		expect(gone.map((row) => row.sourcePath)).toEqual(['/silk']);
		expect(writes).toEqual(['/silk removed', '/oldest -> /cotton', '/older -> /silk']);
	});

	it('of a page that takes over the address of one moving on, in one step', async () => {
		const { redirects, leads } = kept({ '/older': '/silk' });
		await followAddresses(redirects, {
			moves: [
				{ from: '/silk', to: '/cotton' },
				{ from: '/linen', to: '/silk' },
			],
			live: ['/cotton', '/silk'],
			about,
		});
		expect(leads()).toEqual({ '/older': '/cotton', '/linen': '/silk' });
	});

	it('straight to the new address, also from the ones before it', async () => {
		const { redirects, leads } = kept({ '/first': '/second' });
		await followAddresses(redirects, { moves: [{ from: '/second', to: '/third' }], live: ['/third'], about });
		expect(leads()).toEqual({ '/first': '/third', '/second': '/third' });
	});

	it('of a page not on the shop, whose new address keeps leading where it led', async () => {
		const { redirects, leads } = kept({ '/new': '/other', '/gone': 410 });
		expect(await followAddresses(redirects, { moves: [{ from: '/old', to: '/new' }], live: [], about })).toEqual(
			[],
		);
		expect(leads()).toEqual({ '/new': '/other', '/gone': 410, '/old': '/other' });
	});

	it('of a page not on the shop back to where it was, however long the way round', async () => {
		const { redirects, leads } = kept({ '/first': '/middle', '/middle': '/second' });
		const gone = await followAddresses(redirects, { moves: [{ from: '/second', to: '/first' }], live: [], about });
		expect(gone.map((row) => row.sourcePath)).toEqual(['/first']);
		expect(leads()).toEqual({ '/middle': '/first', '/second': '/first' });
	});

	it('of a page not on the shop, never to the page that takes its place', async () => {
		const { redirects, leads } = kept({ '/cotton': '/silk', '/silk': '/typed-long-ago' });
		await followAddresses(redirects, {
			moves: [
				{ from: '/silk', to: '/cotton' },
				{ from: '/linen', to: '/silk' },
			],
			live: ['/silk'],
			about,
		});
		expect(leads()).toEqual({ '/linen': '/silk' });
	});

	it('and nothing is written when no address changed', async () => {
		const { redirects, writes } = kept({ '/a': '/b' });
		expect(await followAddresses(redirects, { moves: [], live: [], about })).toEqual([]);
		expect(await followAddresses(redirects, { moves: [], live: ['/c'], about })).toEqual([]);
		expect(writes).toEqual([]);
	});

	it('names a row somebody typed, with where it led', async () => {
		const { redirects } = kept({ '/typed': '/offers', '/typed-gone': 410 }, 'manual');
		const gone = await followAddresses(redirects, { moves: [], live: ['/typed', '/typed-gone'], about });
		expect(typedRowsGone([...gone, { ...(gone[0] as SeoRedirect), reason: 'slug_change' }])).toEqual([
			{ sourcePath: '/typed', statusCode: 301, targetPath: '/offers', because: 'page_live' },
			{ sourcePath: '/typed-gone', statusCode: 410, targetPath: null, because: 'page_live' },
		]);
	});
});
