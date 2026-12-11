import type { FixedAsset, FixedAssetWrite } from '@saha-textile/contracts';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { AssetsController } from '../src/assets/assets.controller';
import { AssetsService } from '../src/assets/assets.service';
import { PERMISSIONS_KEY } from '../src/auth/session.guard';

/**
 * Fixed assets the books start with (FY 2025-26 audit V-14, CA round 4 K1.1 a; F-06): an asset used before the books
 * start comes in at its original cost and date with the depreciation the earlier books charged, nothing is depreciated
 * for a month before the books start, and an asset already in the books sits in the ledger that holds its cost.
 */

const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
const START = '2025-04-01';
const refusal = (code: string) => ({ response: { message: code } });
const accountant = { userId: 'adm_acc', permissions: ['accounts.post'] } as never;

const CHART = {
	groups: [
		{ id: 'g_fa', systemKey: 'fixed_assets', parentId: null },
		// The opening import's own group inside Fixed assets.
		{ id: 'g_fa_office', systemKey: null, parentId: 'g_fa' },
		{ id: 'g_ca', systemKey: 'current_assets', parentId: null },
	],
	ledgers: [
		{ id: 'led_computers', groupId: 'g_fa', name: 'Computers', roles: [] },
		{ id: 'led_computers_printers', groupId: 'g_fa_office', name: 'Computers and printers', roles: [] },
		{ id: 'led_cash', groupId: 'g_ca', name: 'Cash', roles: [] },
		{ id: 'led_dep', groupId: 'g_exp', name: 'Depreciation', roles: ['depreciation'] },
		{ id: 'led_acc', groupId: 'g_fa', name: 'Accumulated depreciation', roles: [] },
	],
};

/** A computer bought in October 2021, ₹1,20,000, ₹6,000 residual over ten years, ₹53,000 charged by the earlier books. */
const write = (over: Partial<FixedAssetWrite> = {}): FixedAssetWrite => ({
	name: 'Office computer',
	categoryKey: 'computers',
	locationId: 'loc_bar',
	costINR: 120_000,
	putToUseOn: '2021-10-05',
	method: 'slm',
	lifeMonths: 120,
	residualINR: 6_000,
	run: 'monthly',
	taxRatePct: 40,
	inputGst: 'claimed',
	reference: 'Opening balances',
	depreciationBeforeBooksINR: 53_000,
	acquisition: { kind: 'books' },
	...over,
});

const asset = (id: string, over: Partial<FixedAsset> = {}): FixedAsset => ({
	name: `Asset ${id}`,
	categoryKey: 'computers',
	locationId: 'loc_bar',
	costINR: 120_000,
	putToUseOn: '2021-10-05',
	method: 'slm',
	lifeMonths: 120,
	residualINR: 6_000,
	run: 'monthly',
	taxRatePct: 40,
	inputGst: 'claimed',
	reference: '',
	depreciationBeforeBooksINR: 53_000,
	id,
	tag: `FA-${id}`,
	status: 'active',
	disposedOn: null,
	disposalINR: null,
	accumulatedPaise: 5_300_000,
	depreciatedThrough: '2025-03',
	yearOpening: null,
	assetLedgerId: 'led_computers',
	acquisitionVoucherId: null,
	createdBy: 'adm_acc',
	createdAt: at,
	updatedAt: at,
	version: 0,
	...over,
});

function build(
	options: { assets?: FixedAsset[]; profile?: unknown; noCompany?: boolean; balances?: Record<string, number> } = {},
) {
	const store = new Map((options.assets ?? []).map((a) => [a.id, a]));
	const repo = {
		list: async () => [...store.values()],
		get: async (id: string) => store.get(id) ?? null,
		count: async () => store.size,
		insert: vi.fn(async (next: FixedAsset) => void store.set(next.id, next)),
		save: vi.fn(async (next: FixedAsset, expectedVersion: number) => {
			const saved = { ...next, version: expectedVersion + 1 };
			store.set(next.id, saved);
			return saved;
		}),
	};
	let posted = 0;
	const ledger = {
		chart: async () => CHART,
		balancesAtLocations: vi.fn(
			async (_day: string, _principal: unknown, _only: readonly string[]) => options.balances ?? {},
		),
		addLedger: vi.fn(async () => ({ id: 'led_new' })),
		post: vi.fn(async (_request: unknown, _context: unknown, _by: string | null) => ({ id: `jv_${++posted}` })),
	};
	const company = {
		getProfile: vi.fn(async () => (options.profile === undefined ? { booksStartOn: START } : options.profile)),
	};
	const service = new AssetsService(
		repo as never,
		ledger as never,
		{ findVoucherByKey: async () => null } as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		options.noCompany ? null : (company as never),
	);
	return { service, repo, ledger, store, company };
}

describe('an asset used before the books start (V-14, K1.1 a)', () => {
	it('keeps its original cost and date with the earlier books’ depreciation, and these books go on from April', async () => {
		const { service, ledger } = build();
		const added = await service.create(write(), accountant, now);
		expect(added).toMatchObject({
			costINR: 120_000,
			putToUseOn: '2021-10-05',
			depreciationBeforeBooksINR: 53_000,
			accumulatedPaise: 5_300_000,
			depreciatedThrough: '2025-03',
			assetLedgerId: 'led_computers',
			acquisitionVoucherId: null,
		});
		// Already in the opening balances: nothing posted.
		expect(ledger.post).not.toHaveBeenCalled();
		// None charged before: the months before the books start are still never depreciated here.
		expect(await service.create(write({ depreciationBeforeBooksINR: undefined }), accountant, now)).toMatchObject({
			accumulatedPaise: 0,
			depreciatedThrough: '2025-03',
		});
	});

	it('refuses earlier depreciation for an asset first used in these books, or with no start day set', async () => {
		await expect(
			build().service.create(write({ putToUseOn: '2025-04-01' }), accountant, now),
		).rejects.toMatchObject(refusal('asset_earlier_depreciation_after_books'));
		// DT-03: without a books start there are no earlier books to bring depreciation from.
		for (const options of [{ profile: null }, { profile: { booksStartOn: null } }, { noCompany: true }])
			await expect(build(options).service.create(write(), accountant, now)).rejects.toMatchObject(
				refusal('books_start_not_set'),
			);
		// None to bring: the asset is registered (it posts nothing).
		expect(
			(await build({ profile: null }).service.create(write({ depreciationBeforeBooksINR: 0 }), accountant, now))
				.depreciatedThrough,
		).toBeNull();
	});

	it('refuses more earlier depreciation than its cost less its residual value', async () => {
		await expect(
			build().service.create(write({ depreciationBeforeBooksINR: 114_000.01 }), accountant, now),
		).rejects.toMatchObject(refusal('asset_earlier_depreciation_above_cost'));
		expect(
			(await build().service.create(write({ depreciationBeforeBooksINR: 114_000 }), accountant, now))
				.accumulatedPaise,
		).toBe(11_400_000);
	});

	it('never posts its purchase again: it is in the opening balances', async () => {
		const { service, ledger } = build();
		await expect(
			service.create(
				write({ depreciationBeforeBooksINR: 0, acquisition: { kind: 'post', ledgerId: 'led_cash' } }),
				accountant,
				now,
			),
		).rejects.toMatchObject(refusal('asset_post_before_books'));
		expect(ledger.post).not.toHaveBeenCalled();
		// One first used in these books is posted as before.
		await service.create(
			write({
				putToUseOn: '2025-06-10',
				depreciationBeforeBooksINR: 0,
				acquisition: { kind: 'post', ledgerId: 'led_cash' },
			}),
			accountant,
			now,
		);
		expect(ledger.post).toHaveBeenCalledTimes(1);
	});
});

describe('the ledger that holds an asset already in the books (F-06)', () => {
	it('puts it in the ledger named when that sits under Fixed assets, in a group within it too', async () => {
		const { service, ledger } = build();
		const added = await service.create(
			write({ acquisition: { kind: 'books', ledgerId: 'led_computers_printers' } }),
			accountant,
			now,
		);
		expect(added.assetLedgerId).toBe('led_computers_printers');
		expect(ledger.addLedger).not.toHaveBeenCalled();
	});

	it('refuses a ledger outside Fixed assets, or one the chart hasn’t got', async () => {
		for (const ledgerId of ['led_cash', 'led_dep', 'led_gone'])
			await expect(
				build().service.create(write({ acquisition: { kind: 'books', ledgerId } }), accountant, now),
			).rejects.toMatchObject(refusal('asset_ledger_not_fixed_assets'));
	});

	it('moves an asset already in the books to the ledger that holds it, never one whose purchase it posted', async () => {
		const { service } = build({ assets: [asset('a1'), asset('a_posted', { acquisitionVoucherId: 'jv_buy' })] });
		const { acquisition: _a, costINR: _c, putToUseOn: _p, depreciationBeforeBooksINR: _d, ...editable } = write();
		expect(
			await service.update('a1', { ...editable, assetLedgerId: 'led_computers_printers', version: 0 }, now),
		).toMatchObject({ assetLedgerId: 'led_computers_printers', version: 1 });
		// The same ledger again changes nothing.
		expect(
			await service.update('a1', { ...editable, assetLedgerId: 'led_computers_printers', version: 1 }, now),
		).toMatchObject({ assetLedgerId: 'led_computers_printers', version: 2 });
		await expect(
			service.update('a1', { ...editable, assetLedgerId: 'led_cash', version: 2 }, now),
		).rejects.toMatchObject(refusal('asset_ledger_not_fixed_assets'));
		await expect(
			service.update('a_posted', { ...editable, assetLedgerId: 'led_computers_printers', version: 0 }, now),
		).rejects.toMatchObject(refusal('asset_ledger_posted'));
	});
});

describe('changing the earlier books’ depreciation (V-14)', () => {
	const { acquisition: _a, costINR: _c, putToUseOn: _p, depreciationBeforeBooksINR: _d, ...editable } = write();

	it('sets it while these books have charged nothing, and leaves it when left out or the same', async () => {
		const { service } = build({
			assets: [
				asset('a1', { depreciationBeforeBooksINR: undefined, accumulatedPaise: 0, depreciatedThrough: null }),
			],
		});
		expect(
			await service.update('a1', { ...editable, depreciationBeforeBooksINR: 60_000, version: 0 }, now),
		).toMatchObject({
			depreciationBeforeBooksINR: 60_000,
			accumulatedPaise: 6_000_000,
			depreciatedThrough: '2025-03',
		});
		expect(await service.update('a1', { ...editable, version: 1 }, now)).toMatchObject({
			accumulatedPaise: 6_000_000,
		});
		expect(
			await service.update('a1', { ...editable, depreciationBeforeBooksINR: 60_000, version: 2 }, now),
		).toMatchObject({ accumulatedPaise: 6_000_000, version: 3 });
	});

	it('refuses once these books have charged some, and keeps the same rules as when adding', async () => {
		const charged = build({
			assets: [asset('a1', { accumulatedPaise: 5_600_000, depreciatedThrough: '2025-04' })],
		});
		await expect(
			charged.service.update('a1', { ...editable, depreciationBeforeBooksINR: 40_000, version: 0 }, now),
		).rejects.toMatchObject(refusal('asset_depreciation_posted'));
		const fresh = build({ assets: [asset('a1')] });
		await expect(
			fresh.service.update('a1', { ...editable, depreciationBeforeBooksINR: 200_000, version: 0 }, now),
		).rejects.toMatchObject(refusal('asset_earlier_depreciation_above_cost'));
		const later = build({
			assets: [asset('a1', { putToUseOn: '2025-05-01', depreciationBeforeBooksINR: 0, accumulatedPaise: 0 })],
		});
		await expect(
			later.service.update('a1', { ...editable, depreciationBeforeBooksINR: 10, version: 0 }, now),
		).rejects.toMatchObject(refusal('asset_earlier_depreciation_after_books'));
	});
});

describe('no depreciation for a month before the books start (V-14)', () => {
	it('previews nothing and refuses to post such a month', async () => {
		const { service, ledger } = build({ assets: [asset('a1')] });
		expect(await service.preview('2021-10')).toMatchObject({ month: '2021-10', rows: [], totalPaise: 0 });
		await expect(service.post('2025-03', accountant, now)).rejects.toMatchObject(
			refusal('depreciation_before_books'),
		);
		expect(ledger.post).not.toHaveBeenCalled();
	});

	it('starts an asset entered before this fix from the books’ first month, not from its first month of use', async () => {
		// Put to use in 2021, never depreciated here: April 2025 is its first month in these books.
		const legacy = asset('a1', {
			depreciationBeforeBooksINR: undefined,
			accumulatedPaise: 0,
			depreciatedThrough: null,
		});
		const { service, ledger } = build({ assets: [legacy] });
		expect((await service.preview('2025-04')).rows).toHaveLength(1);
		const run = await service.post('2025-04', accountant, now);
		expect(run.totalPaise).toBe(95_000);
		expect(ledger.post).toHaveBeenCalledTimes(1);
		// May waits for April where April isn't posted yet.
		const behind = build({ assets: [legacy] });
		await expect(behind.service.post('2025-05', accountant, now)).rejects.toMatchObject(
			refusal('depreciation_earlier_month_first'),
		);
	});

	it('goes on from the books’ first month for an asset brought in with its earlier depreciation', async () => {
		const { service } = build({ assets: [asset('a1')] });
		// (1,20,000 − 6,000) / 120 a month, on top of the ₹53,000 already charged.
		expect((await service.post('2025-04', accountant, now)).rows[0]).toMatchObject({
			thisMonthPaise: 95_000,
			bookValueAfterPaise: 12_000_000 - 5_300_000 - 95_000,
		});
	});
});

describe('a written-down-value year works from its opening value (A-23)', () => {
	it('keeps the year’s opening on the asset at its first month and takes the same twelfth all year', async () => {
		const wdv = asset('a1', {
			method: 'wdv',
			lifeMonths: 120,
			depreciationBeforeBooksINR: 0,
			accumulatedPaise: 0,
			depreciatedThrough: '2025-03',
		});
		const { service, store } = build({ assets: [wdv] });
		const april = await service.post('2025-04', accountant, now);
		expect(store.get('a1')?.yearOpening).toEqual({ year: '2025-26', paise: 12_000_000 });
		const may = await service.post('2025-05', accountant, now);
		expect(may.totalPaise).toBe(april.totalPaise);
		expect(store.get('a1')?.yearOpening).toEqual({ year: '2025-26', paise: 12_000_000 });
		// A new year takes a new opening: the book value left at its first month.
		store.set('a1', { ...(store.get('a1') as FixedAsset), depreciatedThrough: '2026-03' });
		await service.post('2026-04', accountant, now);
		expect(store.get('a1')?.yearOpening).toEqual({
			year: '2026-27',
			paise: 12_000_000 - april.totalPaise - may.totalPaise,
		});
	});

	it('lists each asset whose depreciation taken differs from its method, after the earlier books’ figure', async () => {
		const { service } = build({
			assets: [
				// Charged a twelfth of the yearly rate on each month's value for April and May 2025: less than the method.
				asset('wdv', {
					method: 'wdv',
					depreciationBeforeBooksINR: 53_000,
					accumulatedPaise: 5_300_000 + 2 * 50_000,
					depreciatedThrough: '2025-05',
				}),
				// Straight line, charged as its method says.
				asset('slm', { accumulatedPaise: 5_300_000 + 95_000, depreciatedThrough: '2025-04' }),
				// Nothing charged in these books yet, or never depreciated.
				asset('fresh'),
				asset('never', {
					depreciatedThrough: null,
					depreciationBeforeBooksINR: undefined,
					accumulatedPaise: 0,
				}),
			],
		});
		const { rows } = await service.methodCheck();
		expect(rows).toHaveLength(1);
		const yearly = (12_000_000 - 5_300_000) * (1 - (600_000 / 12_000_000) ** (1 / 10));
		expect(rows[0]).toEqual({
			assetId: 'wdv',
			tag: 'FA-wdv',
			name: 'Asset wdv',
			method: 'wdv',
			fromMonth: '2025-04',
			throughMonth: '2025-05',
			takenPaise: 100_000,
			byMethodPaise: 2 * Math.round(yearly / 12),
			differencePaise: 2 * Math.round(yearly / 12) - 100_000,
		});
		// Without a books start an asset is checked from its first month of use.
		const plain = build({
			profile: { booksStartOn: null },
			assets: [
				asset('a', {
					depreciationBeforeBooksINR: undefined,
					accumulatedPaise: 0,
					depreciatedThrough: '2021-10',
				}),
			],
		});
		expect((await plain.service.methodCheck()).rows[0]).toMatchObject({ fromMonth: '2021-10', takenPaise: 0 });
	});
});

describe('the register tied to the ledgers (V-14 opening check, F-06)', () => {
	const opening = [
		// Filed in "Computers"; the opening import put ₹80,000 in "Computers and printers" with no asset there.
		asset('a1', { costINR: 55_000, depreciationBeforeBooksINR: 10_000, accumulatedPaise: 1_000_000 }),
		// A ledger the chart no longer has.
		asset('a2', {
			costINR: 1_000,
			assetLedgerId: 'led_old',
			depreciationBeforeBooksINR: undefined,
			accumulatedPaise: 0,
		}),
		// Put to use later than the day read.
		asset('a3', {
			putToUseOn: '2026-01-10',
			depreciationBeforeBooksINR: undefined,
			accumulatedPaise: 0,
			depreciatedThrough: null,
		}),
	];
	const balances = {
		led_computers: 5_500_000,
		led_computers_printers: 8_000_000,
		led_acc: -1_000_000,
		led_old: 100_000,
	};

	it('ties each fixed-asset ledger’s balance to the cost filed in it, and the earlier depreciation on the eve', async () => {
		const { service, ledger } = build({ assets: opening, balances });
		const tie = await service.ledgerTie('2025-03-31', accountant);
		expect(ledger.balancesAtLocations).toHaveBeenCalledWith('2025-03-31', accountant, []);
		expect(tie).toEqual({
			on: '2025-03-31',
			ledgers: [
				{
					ledgerId: 'led_computers',
					name: 'Computers',
					assets: 1,
					registerPaise: 5_500_000,
					booksPaise: 5_500_000,
					differencePaise: 0,
				},
				{
					ledgerId: 'led_computers_printers',
					name: 'Computers and printers',
					assets: 0,
					registerPaise: 0,
					booksPaise: 8_000_000,
					differencePaise: 8_000_000,
				},
				{
					ledgerId: 'led_old',
					name: 'led_old',
					assets: 1,
					registerPaise: 100_000,
					booksPaise: 100_000,
					differencePaise: 0,
				},
			],
			accumulated: { ledgerId: 'led_acc', registerPaise: 1_000_000, booksPaise: 1_000_000, differencePaise: 0 },
		});
	});

	it('reads the depreciation taken from the last month posted on, and none between', async () => {
		const posted = opening.map((a) => ({
			...a,
			depreciatedThrough: a.id === 'a1' ? '2025-06' : a.depreciatedThrough,
		}));
		const { service } = build({ assets: posted, balances: { led_acc: -1_200_000 } });
		expect((await service.ledgerTie('2025-06-30', accountant)).accumulated).toEqual({
			ledgerId: 'led_acc',
			registerPaise: 1_000_000,
			booksPaise: 1_200_000,
			differencePaise: 200_000,
		});
		expect((await service.ledgerTie('2025-05-31', accountant)).accumulated).toBeNull();
		// Today, when no day is named; with no books start and nothing depreciated, every day is known.
		const bare = build({ profile: { booksStartOn: null }, assets: [], balances: {} });
		expect(await bare.service.ledgerTie(undefined, accountant, now)).toMatchObject({
			on: '2026-12-01',
			accumulated: { registerPaise: 0, booksPaise: 0, differencePaise: 0 },
		});
	});

	it('shows no accumulated ledger when the chart has none', async () => {
		const { service, ledger } = build({ assets: [], balances: {} });
		ledger.chart = async () => ({ ...CHART, ledgers: CHART.ledgers.filter((l) => l.id !== 'led_acc') });
		expect((await service.ledgerTie('2025-03-31', accountant)).accumulated).toEqual({
			ledgerId: null,
			registerPaise: 0,
			booksPaise: 0,
			differencePaise: 0,
		});
	});
});

describe('the register checks’ routes (V-14, F-06, A-23)', () => {
	it('hands the day and the person to the tie, the method check as it is, both before an asset by id', () => {
		const assets = {
			ledgerTie: vi.fn((...args: unknown[]) => ['tie', ...args]),
			methodCheck: vi.fn(() => ['check']),
		};
		const c = new AssetsController(assets as never, {} as never);
		expect([c.ledgerTie({ on: '2025-03-31' }, accountant), c.ledgerTie({}), c.methodCheck()]).toEqual([
			['tie', '2025-03-31', accountant],
			['tie', undefined, undefined],
			['check'],
		]);
		const order = Object.getOwnPropertyNames(AssetsController.prototype);
		for (const route of ['ledgerTie', 'methodCheck'] as const) {
			expect(new Reflector().get(PERMISSIONS_KEY, AssetsController.prototype[route])).toEqual(['accounts.index']);
			expect(order.indexOf(route)).toBeLessThan(order.indexOf('get'));
		}
	});
});
