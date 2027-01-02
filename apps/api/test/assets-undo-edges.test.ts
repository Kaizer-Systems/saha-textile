import { ConflictException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { AssetsController } from '../src/assets/assets.controller';
import { carriesRun, chargedInBooks, lacksEarlier, lastRunOf, runChargesOf } from '../src/assets/depreciation-runs';
import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { asset, assetWorld, NOW, owner, refused, sold } from './api-books-assets';

/** Taking back what the asset register posted: what holds a month or a purchase, and what a reversal elsewhere does. */

/** A refusal with its values. */
const refusedWith = (code: string, params: Record<string, string>) => ({
	response: { issues: [expect.objectContaining({ code, params })] },
});
/** November's run: ₹1,000 on each asset it charged. */
const run = (paise = 100_000, over: Record<string, unknown> = {}) => ({
	id: 'jv_nov',
	date: '2026-11-30',
	reversedById: null,
	reversalOfId: null,
	source: { type: 'depreciation', id: '2026-11' },
	idempotencyKey: 'depreciation:2026-11',
	lines: [
		{ ledgerId: 'led_dep', debitPaise: paise, creditPaise: 0 },
		{ ledgerId: 'led_acc', debitPaise: 0, creditPaise: paise },
	],
	createdAt: '2026-12-01T06:00:00.000Z',
	...over,
});
const NOVEMBER = 'depreciation:2026-11';

describe('undoing a month’s depreciation', () => {
	const undo = { reason: 'Wrong life' };

	it('turns the run round on its own day and gives each asset its month back, by nobody without a session', async () => {
		const { undo: service, ledger, store } = assetWorld({ assets: [asset('a1')], vouchers: { [NOVEMBER]: run() } });
		await service.undoMonth('2026-11', undo, undefined, NOW);
		expect(ledger.undoByKeys).toHaveBeenCalledWith(
			[NOVEMBER],
			{ on: '2026-11-30', reason: 'Depreciation for 2026-11 undone: Wrong life' },
			{ session: 'tx' },
			null,
			false,
		);
		expect(store.get('a1')).toMatchObject({ accumulatedPaise: 700_000, depreciatedThrough: '2026-10', version: 4 });
		expect(store.get('a1')?.charges).toHaveLength(7);
	});

	it('refuses a month whose run was turned round once the register no longer counts it', async () => {
		const { undo: service } = assetWorld({
			assets: [asset('a1', { charges: [], accumulatedPaise: 0, depreciatedThrough: null })],
			vouchers: { [NOVEMBER]: run(100_000, { reversedById: 'jv_back' }) },
		});
		await expect(service.undoMonth('2026-11', undo, owner, NOW)).rejects.toMatchObject(
			refusedWith('depreciation_not_posted', { month: '2026-11' }),
		);
	});

	it('puts only the register right when the run was turned round on its own page', async () => {
		const {
			undo: service,
			ledger,
			store,
		} = assetWorld({
			assets: [asset('a1')],
			vouchers: { [NOVEMBER]: run(100_000, { reversedById: 'jv_back' }) },
		});
		await service.undoMonth('2026-11', undo, owner, NOW);
		expect(ledger.undoByKeys).not.toHaveBeenCalled();
		expect(store.get('a1')).toMatchObject({ accumulatedPaise: 700_000, depreciatedThrough: '2026-10' });
	});

	it('changes nothing when what an asset was charged can’t be known, or doesn’t come to the entry', async () => {
		// Charged before the register kept each month, and not by the asset's own method.
		const unknown = assetWorld({
			assets: [asset('a1', { charges: [], accumulatedPaise: 812_345 })],
			vouchers: { [NOVEMBER]: run() },
		});
		await expect(unknown.undo.undoMonth('2026-11', undo, owner, NOW)).rejects.toMatchObject(
			refusedWith('depreciation_undo_unknown', { tag: 'FA-a1' }),
		);
		const other = assetWorld({ assets: [asset('a1'), asset('a2')], vouchers: { [NOVEMBER]: run(150_000) } });
		await expect(other.undo.undoMonth('2026-11', undo, owner, NOW)).rejects.toMatchObject(
			refusedWith('depreciation_undo_unknown', { tag: 'FA-a1, FA-a2' }),
		);
		expect(other.repo.save).not.toHaveBeenCalled();
	});

	it('is held by what holds any undo, and passes a failure of the books on', async () => {
		const vouchers = { [NOVEMBER]: run() };
		await expect(
			assetWorld({ assets: [asset('a1')], vouchers, hold: 'undo_year_closed' }).undo.undoMonth(
				'2026-11',
				undo,
				owner,
				NOW,
			),
		).rejects.toMatchObject(refused('undo_year_closed'));
		const down = new Error('the database is away');
		await expect(
			assetWorld({ assets: [asset('a1')], vouchers, saveFails: down }).undo.undoMonth(
				'2026-11',
				undo,
				owner,
				NOW,
			),
		).rejects.toBe(down);
		const raced = assetWorld({ assets: [asset('a1')], vouchers, saveFails: new Error('fixed_asset_changed') });
		await expect(raced.undo.undoMonth('2026-11', undo, owner, NOW)).rejects.toBeInstanceOf(ConflictException);
	});
});

describe('undoing the purchase the register posted', () => {
	const undo = { reason: 'Entered twice', version: 3 };
	const bought = (over: Parameters<typeof asset>[1] = {}) =>
		asset('a1', {
			acquisitionVoucherId: 'jv_buy',
			accumulatedPaise: 0,
			depreciatedThrough: null,
			charges: [],
			putToUseOn: '2026-11-10',
			...over,
		});
	const told = (one: ReturnType<typeof asset>, world: Parameters<typeof assetWorld>[0] = {}) =>
		assetWorld({ assets: [one], ...world }).undo.undoPurchase('a1', undo, owner, NOW);

	it('refuses an asset it doesn’t know, one gone, and one another document brought in', async () => {
		const missing = assetWorld().undo.undoPurchase('a1', undo, owner, NOW);
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(told(bought({ status: 'cancelled' }))).rejects.toMatchObject(refused('fixed_asset_cancelled'));
		await expect(told(bought({ acquisitionVoucherId: null, reference: 'EB/26-27/000004' }))).rejects.toMatchObject(
			refusedWith('asset_purchase_by_document', { reference: 'EB/26-27/000004' }),
		);
		await expect(told(bought({ acquisitionVoucherId: null }))).rejects.toMatchObject(
			refused('asset_purchase_in_books'),
		);
	});

	it('refuses while a sale, a month or the earlier books stand on it', async () => {
		await expect(told(sold('a1', { acquisitionVoucherId: 'jv_buy' }))).rejects.toMatchObject(
			refused('asset_purchase_sold'),
		);
		await expect(told(sold('a1', { acquisitionVoucherId: 'jv_buy', disposalINR: 0 }))).rejects.toMatchObject(
			refused('asset_purchase_scrapped'),
		);
		await expect(told(asset('a1', { acquisitionVoucherId: 'jv_buy' }))).rejects.toMatchObject(
			refusedWith('asset_purchase_depreciated', { month: '2026-11' }),
		);
		await expect(told(bought(), { profile: { booksStartOn: '2026-12-01' } })).rejects.toMatchObject(
			refused('asset_purchase_before_books'),
		);
	});

	it.each([
		['undo_bank_matched', 'asset_purchase_bank_matched'],
		['undo_cash_sheet_closed', 'asset_purchase_cash_closed'],
		['undo_year_closed', 'undo_year_closed'],
	])('says in the register’s words what holds it: %s', async (hold, code) => {
		await expect(told(bought(), { hold })).rejects.toMatchObject(refused(code));
	});

	it('takes it out of the register with the entry’s reversal, or today by nobody when nothing stood in the books', async () => {
		const back = await told(bought(), { profile: { booksStartOn: null } });
		expect(back).toMatchObject({
			status: 'cancelled',
			cancellation: { kind: 'purchase_undone', on: '2026-12-01', voucherId: 'jv_back', by: 'adm_owner' },
		});
		const world = assetWorld({ assets: [bought()], reversal: null });
		expect(await world.undo.undoPurchase('a1', undo, undefined, NOW)).toMatchObject({
			cancellation: { on: '2026-12-01', voucherId: null, by: null },
		});
	});
});

describe('an entry older than the books, reversed on its own page (V-14)', () => {
	const books = { booksStartOn: '2026-12-01' };
	const reversal = (type: string) => ({
		id: 'jv_back',
		reversalOfId: 'jv_nov',
		source: { type },
		createdAt: '2026-12-01T07:00:00.000Z',
	});

	it('counts the month among the earlier books’ on each asset it charged, a sold one’s “before” with it', async () => {
		const { store, tell } = assetWorld({
			assets: [
				asset('a1'),
				sold(
					'a2',
					{},
					{
						before: {
							accumulatedPaise: 800_000,
							depreciatedThrough: '2026-11',
							charges: asset('x').charges,
						},
					},
				),
				asset('a3', { charges: [], accumulatedPaise: 0, depreciatedThrough: null }),
			],
			vouchers: { [NOVEMBER]: run() },
			profile: books,
		});
		await tell(reversal('depreciation'));
		expect(store.get('a1')).toMatchObject({
			depreciationBeforeBooksINR: 1_000,
			accumulatedPaise: 800_000,
			updatedAt: '2026-12-01T07:00:00.000Z',
		});
		expect(store.get('a1')?.charges.map((charge) => charge.month)).not.toContain('2026-11');
		expect(store.get('a2')).toMatchObject({ depreciationBeforeBooksINR: 1_000 });
		expect(store.get('a2')?.disposal?.before.charges).toHaveLength(7);
		// Nothing was charged on the third.
		expect(store.get('a3')?.version).toBe(3);
	});

	it('is held by an asset whose figure for the month can’t be known, or one changed meanwhile', async () => {
		const unknown = assetWorld({
			assets: [asset('a1', { charges: [], accumulatedPaise: 812_345 })],
			vouchers: { [NOVEMBER]: run() },
			profile: books,
		});
		await expect(unknown.tell(reversal('depreciation'))).rejects.toMatchObject(
			refusedWith('depreciation_undo_unknown', { tag: 'FA-a1' }),
		);
		const raced = assetWorld({
			assets: [asset('a1')],
			vouchers: { [NOVEMBER]: run() },
			profile: books,
			saveFails: new Error('fixed_asset_changed'),
		});
		await expect(raced.tell(reversal('depreciation'))).rejects.toBeInstanceOf(ConflictException);
	});

	it('leaves an asset “already in the books” when its purchase is reversed, and follows no other entry', async () => {
		const purchase = { ...run(), source: { type: 'fixedAsset', id: 'a1' }, idempotencyKey: 'fixedAsset:a1' };
		const bought = asset('a1', { acquisitionVoucherId: 'jv_nov' });
		const followed = assetWorld({ assets: [bought], vouchers: { p: purchase }, profile: books });
		await followed.tell(reversal('fixedAsset'));
		expect(followed.store.get('a1')?.acquisitionVoucherId).toBeNull();
		// A sale's voucher, or one that names no asset, is not the purchase.
		for (const other of [
			{ ...purchase, idempotencyKey: 'fixedAssetDisposal:a1:1' },
			{ ...purchase, source: null },
		]) {
			const world = assetWorld({ assets: [bought], vouchers: { p: other }, profile: books });
			await world.tell(reversal('fixedAsset'));
			expect(world.repo.save).not.toHaveBeenCalled();
		}
	});
});

describe('how the register reads an asset’s months', () => {
	const company = { booksStartOn: null, yearStart: 4 };
	/** ₹1,000 a month from April to November, charged before the register kept each month. */
	const unkept = asset('a1', { charges: [] });

	it('says whether these books charged it anything, with or without a day they start', () => {
		expect(chargedInBooks(unkept, null)).toBe(true);
		expect(chargedInBooks(unkept, '2026-12-01')).toBe(false);
		expect(chargedInBooks({ ...unkept, depreciatedThrough: null }, '2026-12-01')).toBe(false);
		expect(lacksEarlier({ putToUseOn: '2026-04-10', depreciatedThrough: null }, '2026-12-01')).toBe(true);
	});

	it('knows the last month that charged it, kept or not', () => {
		expect(lastRunOf(asset('a1'))).toBe('2026-11');
		expect(lastRunOf(unkept)).toBe('2026-11');
		expect(lastRunOf({ ...unkept, accumulatedPaise: 0 })).toBeNull();
	});

	it('counts a month without a kept figure from its first use to the last such month', () => {
		expect(carriesRun(unkept, '2026-04')).toBe(true);
		expect(carriesRun(unkept, '2026-03')).toBe(false);
		expect(carriesRun(unkept, '2026-12')).toBe(false);
		// An amount with no month it was taken up to names no month.
		expect(carriesRun({ ...unkept, depreciatedThrough: null }, '2026-04')).toBe(false);
	});

	it('works the unkept months out again by the asset’s method, from the books’ start or its first use', () => {
		const months = runChargesOf(unkept, '2026-11', company);
		expect(months).toHaveLength(8);
		expect(months?.every((charge) => charge.paise === 100_000)).toBe(true);
		// The books' start day was set after April was charged: the months go back to its first use.
		expect(runChargesOf(unkept, '2026-11', { ...company, booksStartOn: '2026-06-01' })).toHaveLength(8);
		const brought = {
			...unkept,
			putToUseOn: '2025-04-10',
			depreciationBeforeBooksINR: 12_000,
			accumulatedPaise: 2_000_000,
		};
		expect(runChargesOf(brought, '2026-11', { ...company, booksStartOn: '2026-04-01' })).toHaveLength(8);
		expect(runChargesOf({ ...unkept, accumulatedPaise: 812_345 }, '2026-11', company)).toBeNull();
	});
});

describe('the routes that take an asset or a month back', () => {
	it('hand each call on with the person, needing Post to the books, and show the month again after its undo', async () => {
		const say = (name: string) => vi.fn((...args: unknown[]) => [name, ...args]);
		const assets = {
			list: async () => [asset('a1'), asset('a2', { locationId: 'loc_other' })],
			methodCheck: say('methodCheck'),
			preview: say('preview'),
			disposalPreview: say('disposalPreview'),
			disposalJournalled: say('disposalJournalled'),
			undoDisposal: say('undoDisposal'),
			creditNote: say('creditNote'),
			correct: say('correct'),
		};
		const undo = { undoMonth: vi.fn(async () => undefined), undoPurchase: say('undoPurchase') };
		const recurring = { answerMissed: say('answerMissed') };
		const c = new AssetsController(assets as never, recurring as never, undo as never);
		const body = { version: 3 } as never;
		expect(c.recurringMissedDay('rec_1', body, owner)).toEqual(['answerMissed', 'rec_1', body, owner]);
		expect(c.methodCheck()).toEqual(['methodCheck']);
		expect(await c.undoMonth('2026-11', body, owner)).toEqual(['preview', '2026-11']);
		expect(undo.undoMonth).toHaveBeenCalledWith('2026-11', body, owner);
		expect(c.undoPurchase('a1', body, owner)).toEqual(['undoPurchase', 'a1', body, owner]);
		expect(c.disposePreview('a1', body, owner)).toEqual(['disposalPreview', 'a1', body, owner]);
		expect(c.disposeJournalled('a1', body, owner)).toEqual(['disposalJournalled', 'a1', body, owner]);
		expect(c.disposeUndo('a1', body, owner)).toEqual(['undoDisposal', 'a1', body, owner]);
		expect(c.disposeCreditNote('a1', body, owner)).toEqual(['creditNote', 'a1', body, owner]);
		expect(c.correct('a1', body, owner)).toEqual(['correct', 'a1', body, owner]);
		// The register shows the assets of the places its reader may see.
		const reader = { userId: 'adm_1', reach: { see: { every: false, ids: ['loc_bar'] } } } as never;
		expect((await c.list(reader)).map((one) => one.id)).toEqual(['a1']);

		const need = (route: Exclude<keyof AssetsController, 'recurring'>) =>
			new Reflector().get<string[]>(PERMISSIONS_KEY, AssetsController.prototype[route]);
		for (const route of [
			'undoMonth',
			'undoPurchase',
			'disposePreview',
			'disposeJournalled',
			'disposeUndo',
			'disposeCreditNote',
			'correct',
		] as const)
			expect(need(route)).toEqual(['accounts.post']);
		expect(need('recurringMissedDay')).toEqual(['accounts.edit']);
		expect(need('methodCheck')).toEqual(['accounts.index']);
	});
});
