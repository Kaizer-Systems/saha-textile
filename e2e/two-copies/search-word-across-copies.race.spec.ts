import { expect, test } from '@playwright/test';

import { withDatabase } from '../database';
import { WAITS_FOR, adminOnEveryCopy, needTwoCopies, type CopyApi } from './copies';

/**
 * N-10 and N-05 (NCOPY-DESIGN §3.4). Since f7254a889 the search index's settings read the admin's search words from
 * MongoDB, so a word saved through one copy works whichever copy answers the search. Since 05d1ed0bf every copy drops
 * its search words when one copy changes them, so a product document another copy writes afterwards carries the word.
 */
test.describe('search words across two API copies', () => {
	test.beforeEach(needTwoCopies);

	let copies: CopyApi[] = [];
	let dispose = async () => {};
	let productIds: string[] = [];
	test.beforeAll(async () => {
		({ copies, dispose } = await adminOnEveryCopy());
		productIds = await withDatabase(async (db) =>
			(await db.collection('products').find({ slug: /ikkat/, status: 'live' }).project({ _id: 1 }).toArray()).map(
				(row) => String(row['_id']),
			),
		);
	});
	test.afterAll(() => dispose());

	/** A live search word for `ids`, saved through copy 1; removed through copy 2 at the end. */
	async function withWord(ids: string[], work: (spelling: string) => Promise<void>): Promise<void> {
		const spelling = `ikkatcopies${Date.now() % 100_000}`;
		const created = await (copies[0] as CopyApi).ok<{ id: string }>('POST', '/admin/search-terms', {
			name: { en: 'Ikat', bn: 'ইকাত' },
			spellings: { en: [spelling] },
			productIds: ids,
			status: 'live',
		});
		try {
			await work(spelling);
		} finally {
			await (copies[1] as CopyApi).call('DELETE', `/admin/search-terms/${created.id}`);
		}
	}

	test('a search word saved through one copy finds its products through the other (N-10)', async () => {
		test.setTimeout(120_000);
		test.skip(productIds.length === 0, 'the test database holds no live ikkat product');
		await withWord(productIds, async (spelling) => {
			const found = async () => {
				const answer = await (copies[1] as CopyApi).call('GET', `/catalog/search?q=${spelling}&locale=en`);
				const items = (answer.body as { items?: Array<{ slug: string }> } | null)?.items ?? [];
				return items.some((item) => item.slug.includes('ikkat'));
			};
			await expect.poll(found, { timeout: 60_000, intervals: [1_000] }).toBe(true);
		});
	});

	test('a product the other copy saves right after carries the new word (N-05)', async () => {
		// Every path that rewrites a product's document from a search word drops the saving copy's own words first, so
		// only a plain product save on copy 2 tells the fix apart; Go Live refuses the demo products (needs work) and the
		// form save takes the whole product, so this race waits for that save to be written.
		test.fixme(true, WAITS_FOR.toWrite('05d1ed0bf'));
	});
});
