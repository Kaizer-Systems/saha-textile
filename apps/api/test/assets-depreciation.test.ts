import { describe, expect, it } from 'vitest';

import { asset, assetWorld, NOW, owner, refused } from './api-books-assets';

/** A month's depreciation when assets joined late, end their value, or lack what their method needs; and A-23's check. */

/** An asset nothing was charged on yet. */
const fresh = (id: string, over: Parameters<typeof asset>[1] = {}) =>
	asset(id, { accumulatedPaise: 0, depreciatedThrough: null, charges: [], ...over });

describe('the assets a month charges', () => {
	it('names the earliest month left out, looking each month up once, and leaves out what is gone or has no rate', async () => {
		const { service } = assetWorld({
			assets: [
				fresh('late', { putToUseOn: '2026-10-05' }),
				fresh('later', { putToUseOn: '2026-10-08' }),
				fresh('earliest', { putToUseOn: '2026-08-05' }),
				// Left out of August as well, whose month is known by now.
				fresh('also', { putToUseOn: '2026-08-20' }),
				fresh('left', { status: 'disposed', disposedOn: '2026-09-30' }),
				fresh('norate', { method: 'wdv' }),
			],
		});
		const month = await service.preview('2026-11');
		expect(month.rows.map((row) => [row.tag, row.fromMonth, row.thisMonthPaise])).toEqual([
			['FA-late', '2026-11', 100_000],
			['FA-later', '2026-11', 100_000],
			['FA-earliest', '2026-11', 100_000],
			['FA-also', '2026-11', 100_000],
		]);
		expect(month.needResidual).toEqual(['FA-norate']);
		await expect(service.post('2026-11', owner, NOW)).rejects.toMatchObject({
			response: {
				issues: [expect.objectContaining({ code: 'asset_wdv_needs_residual', params: { tag: 'FA-norate' } })],
			},
		});
	});

	it('says which month goes first: the earliest any asset still waits for', async () => {
		const { service } = assetWorld({
			assets: [fresh('late', { putToUseOn: '2026-10-05' }), fresh('earliest', { putToUseOn: '2026-08-05' })],
		});
		await expect(service.post('2026-11', owner, NOW)).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({ code: 'depreciation_earlier_month_first', params: { month: '2026-08' } }),
				],
			},
		});
	});

	it('charges a written-down asset from its year’s opening value, and leaves out one too small to charge a paisa', async () => {
		const machine = fresh('machine', { method: 'wdv', residualINR: 6_000, putToUseOn: '2026-11-01' });
		const pin = fresh('pin', { costINR: 0.5, putToUseOn: '2026-11-01' });
		const { service, store } = assetWorld({ assets: [machine, pin] });
		const posted = await service.post('2026-11', owner, NOW);
		expect(posted.rows.map((row) => row.tag)).toEqual(['FA-machine']);
		expect(store.get('machine')?.yearOpening).toEqual({ from: '2026-04-01', paise: 12_000_000 });
		expect(store.get('pin')?.depreciatedThrough).toBeNull();
	});

	it('still shows a month whose journal was turned round on its own page, while the register counts it', async () => {
		const turned = { 'depreciation:2026-11': { id: 'jv_dep', reversedById: 'jv_back' } };
		const counted = assetWorld({ assets: [asset('a1')], vouchers: turned });
		expect(await counted.service.preview('2026-11')).toMatchObject({ voucherId: 'jv_dep', rows: [] });
		await expect(counted.service.post('2026-11', owner, NOW)).rejects.toMatchObject(refused('depreciation_posted'));
		// Put right in the register, the month is free again.
		const free = assetWorld({ assets: [fresh('a1', { putToUseOn: '2026-11-03' })], vouchers: turned });
		expect(await free.service.preview('2026-11')).toMatchObject({ voucherId: null, totalPaise: 100_000 });
	});
});

describe('the check of written-down assets charged by the old way (A-23)', () => {
	it('gives the difference from the yearly rate, only for assets with months charged before each was kept', async () => {
		const wdv = (id: string, over: Parameters<typeof asset>[1] = {}) =>
			asset(id, { method: 'wdv', residualINR: 6_000, accumulatedPaise: 1_500_000, charges: [], ...over });
		const { service } = assetWorld({
			assets: [
				wdv('old', { depreciatedThrough: '2026-06' }),
				// April to June were charged the old way, July by its kept figure.
				wdv('part', {
					depreciatedThrough: '2026-07',
					accumulatedPaise: 1_750_000,
					charges: [{ month: '2026-07', paise: 250_000 }],
				}),
				wdv('brought', {
					putToUseOn: '2025-04-10',
					depreciationBeforeBooksINR: 5_000,
					depreciatedThrough: '2026-03',
					accumulatedPaise: 500_000,
				}),
				wdv('never', { accumulatedPaise: 0, depreciatedThrough: null }),
				wdv('kept', { charges: [{ month: '2026-04', paise: 1_500_000 }] }),
				asset('straight'),
				wdv('gone', { status: 'disposed' }),
				wdv('norate', { residualINR: 0 }),
			],
			profile: { booksStartOn: '2026-04-01' },
		});
		const { rows } = await service.methodCheck();
		expect(rows.map((row) => [row.tag, row.fromMonth, row.throughMonth, row.takenPaise])).toEqual([
			['FA-old', '2026-04', '2026-06', 1_500_000],
			['FA-part', '2026-04', '2026-06', 1_500_000],
		]);
		for (const row of rows) expect(row.differencePaise).toBe(row.byMethodPaise - row.takenPaise);
		// Taken exactly as the yearly rate gives it, an asset is not named.
		const exact = rows[0]?.byMethodPaise ?? 0;
		const right = assetWorld({
			assets: [wdv('old', { depreciatedThrough: '2026-06', accumulatedPaise: exact })],
		});
		expect(await right.service.methodCheck()).toEqual({ rows: [] });
	});
});
