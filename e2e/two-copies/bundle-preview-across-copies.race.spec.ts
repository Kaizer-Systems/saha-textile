import { expect, test } from '@playwright/test';

import { withDatabase } from '../database';
import { adminOnEveryCopy, expectOneWinner, needTwoCopies, type CopyApi } from './copies';

/**
 * N-04 (NCOPY-DESIGN §3.4): a bundle builder's preview code is kept in the database since 259762b46, so the copy that
 * swaps it need not be the copy that made it. Before, the shop's swap reached the other copy about half the time.
 */
test.describe('bundle preview codes across two API copies', () => {
	test.beforeEach(needTwoCopies);

	let copies: CopyApi[] = [];
	let dispose = async () => {};
	let bundleId = '';

	test.beforeAll(async () => {
		({ copies, dispose } = await adminOnEveryCopy());
		bundleId = await withDatabase(async (db) => {
			const bundle = await db.collection('products').findOne({ type: 'bundle' }, { projection: { _id: 1 } });
			return bundle ? String(bundle['_id']) : '';
		});
	});
	test.afterAll(() => dispose());

	const codeFrom = async (copy: CopyApi) =>
		(await copy.ok<{ code: string }>('POST', `/admin/page-builder/bundles/${bundleId}/preview-code`)).code;

	test('20 of 20 codes made on one copy are swapped on the other', async () => {
		test.skip(!bundleId, 'the test database holds no bundle product');
		for (let index = 0; index < 20; index += 1) {
			const maker = copies[index % 2] as CopyApi;
			const swapper = copies[(index + 1) % 2] as CopyApi;
			const swapped = await swapper.call('POST', '/storefront/preview/exchange', {
				data: { code: await codeFrom(maker) },
			});
			expect(swapped.status, `code ${index + 1}: ${JSON.stringify(swapped.body)}`).toBe(200);
			expect((swapped.body as { pageType: string }).pageType).toBe('bundle');
		}
	});

	test('one code swapped on both copies at once opens one preview', async () => {
		test.skip(!bundleId, 'the test database holds no bundle product');
		const code = await codeFrom(copies[0] as CopyApi);
		await expectOneWinner(
			2,
			async (index: number) =>
				(await (copies[index] as CopyApi).call('POST', '/storefront/preview/exchange', { data: { code } }))
					.status === 200,
		);
	});
});
