import { ConflictException, NotFoundException } from '@nestjs/common';
import { AssetCorrection, AssetDisposal, AssetSaleNoteWrite, FixedAssetEdit } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { AssetsService } from '../src/assets/assets.service';
import {
	AT,
	asset,
	assetWorld,
	disposalOf,
	FIGURES,
	NOW,
	owner,
	refused,
	REGISTRATION,
	SALE,
	sold,
} from './api-books-assets';
import { person } from './cash-box-people';
import { dayRefusal } from './day-checks';

/** Assets leaving the register: sold or scrapped, taken back, corrected, or gone with the bill that brought them. */

const going = (over: Record<string, unknown> = {}) =>
	AssetDisposal.parse({ on: '2026-11-20', proceedsINR: 0, version: 3, ...over });
const sale = (over: Record<string, unknown> = {}, invoice: Record<string, unknown> = {}) =>
	going({ proceedsINR: 50_000, receivedInLedgerId: 'led_hdfc', sale: { ...SALE, ...invoice }, ...over });

describe('what stops a disposal before anything is posted', () => {
	const told = (world: Parameters<typeof assetWorld>[0], write = going()) =>
		assetWorld(world).service.disposalPreview('a1', write, owner, NOW);

	it('refuses an asset out of the register, a day to come, one before the books, and one with no rate to go on', async () => {
		await expect(told({ assets: [asset('a1', { status: 'cancelled' })] })).rejects.toMatchObject(
			refused('fixed_asset_cancelled'),
		);
		await expect(told({ assets: [asset('a1')] }, going({ on: '2026-12-02' }))).rejects.toMatchObject(
			dayRefusal('asset_disposal_in_future'),
		);
		await expect(told({ assets: [asset('a1')], profile: { booksStartOn: '2026-12-01' } })).rejects.toMatchObject(
			dayRefusal('asset_disposal_before_books'),
		);
		await expect(told({ assets: [asset('a1', { method: 'wdv' })] })).rejects.toMatchObject({
			response: {
				issues: [expect.objectContaining({ code: 'asset_wdv_needs_residual', params: { tag: 'FA-a1' } })],
			},
		});
	});

	it('waits for the depreciation of the months before, by their runs', async () => {
		const behind = asset('a1', { depreciatedThrough: '2026-08', accumulatedPaise: 500_000, charges: [] });
		await expect(told({ assets: [behind] })).rejects.toMatchObject({
			response: {
				issues: [expect.objectContaining({ code: 'asset_disposal_month_first', params: { month: '2026-09' } })],
			},
		});
		const run = { id: 'jv_dep' };
		const figures = await told({
			assets: [behind],
			vouchers: { 'depreciation:2026-09': run, 'depreciation:2026-10': run },
		});
		// September and October in full, and November up to the 20th.
		expect(figures).toMatchObject({ depreciationPaise: 266_667, accumulatedPaise: 766_667 });
	});

	it('takes money only with a price, and only into a cash box or a bank', async () => {
		await expect(told({ assets: [asset('a1')] }, going({ proceedsINR: 5_000 }))).rejects.toMatchObject(
			refused('asset_sale_ledger_needed'),
		);
		for (const write of [going({ receivedInLedgerId: 'led_hdfc' }), going({ sale: SALE })])
			await expect(told({ assets: [asset('a1')] }, write)).rejects.toMatchObject(
				refused('asset_sale_without_price'),
			);
		await expect(
			told({ assets: [asset('a1')] }, going({ proceedsINR: 5_000, receivedInLedgerId: 'led_repairs' })),
		).rejects.toMatchObject(refused('asset_sale_ledger_not_money'));
	});

	it('goes into a cash box only by somebody who works there, already refused in the figures (R4-18)', async () => {
		const sold = going({ proceedsINR: 5_000, receivedInLedgerId: 'led_till' });
		const elsewhere = assetWorld({ assets: [asset('a1')] });
		for (const step of ['disposalPreview', 'dispose'] as const)
			await expect(elsewhere.service[step]('a1', sold, person('adm_gar'), NOW)).rejects.toMatchObject({
				status: 403,
				response: { issues: [{ code: 'location_out_of_scope', params: { cashBox: 1 } }] },
			});
		expect(elsewhere.ledger.post).not.toHaveBeenCalled();
		// What the system works out by itself has no person, so nobody's location is asked.
		expect(await elsewhere.service.disposalPreview('a1', sold, undefined, NOW)).toMatchObject({
			pricePaise: 500_000,
		});
		for (const by of [person('adm_bar'), person('adm_owner', true)])
			expect(await assetWorld({ assets: [asset('a1')] }).service.dispose('a1', sold, by, NOW)).toMatchObject({
				disposal: { receivedInLedgerId: 'led_till' },
			});
	});

	it('charges GST only where the place has a GSTIN that charges it, at a rate and digits of the day', async () => {
		const assets = [asset('a1')];
		await expect(told({ assets, registrationOf: null }, sale())).rejects.toMatchObject(
			refused('asset_sale_no_gstin'),
		);
		await expect(told({ assets, rules: null }, sale())).rejects.toMatchObject(refused('asset_sale_no_gstin'));
		const composition = { ...REGISTRATION, terms: [{ from: '2026-04-01', kind: 'composition', scheme: null }] };
		await expect(told({ assets, registration: composition }, sale())).rejects.toMatchObject(
			refused('asset_sale_composition'),
		);
		await expect(told({ assets }, sale({}, { gstRatePct: 17 }))).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({
						code: 'gst_rate_not_in_force',
						message: expect.stringContaining("17% isn't a GST rate on 2026-11-20"),
					}),
				],
			},
		});
		await expect(told({ assets }, sale({}, { hsn: '9403' }))).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'asset_sale_hsn_digits', params: { digits: '6' } })] },
		});
		await expect(told({ assets, numberProblem: 'asset_number_repeated' }, sale())).rejects.toMatchObject({
			response: {
				issues: [expect.objectContaining({ code: 'asset_number_repeated', params: { number: 'AS/1' } })],
			},
		});
		expect(await told({ assets }, sale())).toMatchObject({ cgstPaise: 450_000, sgstPaise: 450_000, igstPaise: 0 });
		expect(await told({ assets }, sale({}, { stateCode: '27' }))).toMatchObject({
			cgstPaise: 0,
			igstPaise: 900_000,
		});
	});

	it('takes more GST payable on an asset given away, reported under its GSTIN with no invoice', async () => {
		const { service, ledger } = assetWorld({ assets: [asset('a1')] });
		const given = going({ extraGst: { cgstINR: 900, sgstINR: 900 } });
		const gone = await service.dispose('a1', given, owner, NOW);
		expect(gone.disposal).toMatchObject({
			sale: null,
			gstRegistrationId: 'gst_wb',
			figures: { extraGstPaise: 180_000 },
		});
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({ narration: 'Fixed asset FA-a1 scrapped · Asset a1' });
	});

	it('refuses GST for a service built without the places and rules it is worked out from', async () => {
		const { repo, ledger, books } = assetWorld({ assets: [asset('a1')] });
		const bare = new AssetsService(repo as never, ledger as never, books as never, {} as never);
		await expect(bare.disposalPreview('a1', sale(), owner, NOW)).rejects.toMatchObject(
			refused('asset_sale_no_gstin'),
		);
	});
});

describe('posting a disposal once', () => {
	it('books it by nobody without a session, late on the day chosen, with no profit ledger when nothing is left over', async () => {
		const world = assetWorld({ assets: [asset('a1', { costINR: 8_000, lifeMonths: 8 })] });
		const gone = await world.service.dispose(
			'a1',
			going({ on: '2026-11-30', bookOn: '2026-12-01' }),
			undefined,
			NOW,
		);
		// Fully depreciated and scrapped: nothing to gain or lose.
		expect(gone.disposal).toMatchObject({ figures: { bookValuePaise: 0, resultPaise: 0 }, by: null });
		expect(world.ledger.ensureRoleLedger).not.toHaveBeenCalled();
		expect(world.ledger.post.mock.calls[0]?.[0]).toMatchObject({
			mayPostWhenClosed: false,
			late: { bookOn: '2026-12-01' },
		});
		expect(world.ledger.post.mock.calls[0]?.[2]).toBeNull();
	});

	it('lets one of two presses through, and passes any other failure on', async () => {
		const twice = assetWorld({ assets: [asset('a1')], postFails: new Error('duplicate_voucher_key') });
		const second = twice.service.dispose('a1', going(), owner, NOW);
		await expect(second).rejects.toBeInstanceOf(ConflictException);
		await expect(second).rejects.toMatchObject(refused('fixed_asset_changed'));
		const down = new Error('the database is away');
		await expect(
			assetWorld({ assets: [asset('a1')], postFails: down }).service.dispose('a1', going(), owner, NOW),
		).rejects.toBe(down);
		await expect(
			assetWorld({ assets: [asset('a1')], postFails: 'closed' }).service.dispose('a1', going(), owner, NOW),
		).rejects.toBe('closed');
	});
});

describe('a disposal whose entry was made by hand', () => {
	const marked = asset('a1', { status: 'disposed', disposedOn: '2026-11-20', disposalINR: 0 });
	const journal = (over: Record<string, unknown> = {}) => ({
		number: 'JV/26-27/000012',
		date: '2026-11-22',
		reversedById: null,
		reversalOfId: null,
		lines: [{ ledgerId: 'led_furniture', creditPaise: 12_000_000 }],
		...over,
	});
	const name = { voucherNumber: 'jv/26-27/000012', version: 3 };

	it('names the standing voucher that takes its cost out, so it is never posted again', async () => {
		const { service, ledger, books } = assetWorld({ assets: [marked], found: [journal()] });
		expect(await service.disposalJournalled('a1', name, owner, NOW)).toMatchObject({
			status: 'disposed',
			disposal: {
				voucherId: null,
				journalNumber: 'JV/26-27/000012',
				bookedOn: '2026-11-22',
				figures: null,
				before: { accumulatedPaise: 800_000, depreciatedThrough: '2026-11' },
				by: 'adm_owner',
				at: AT,
			},
		});
		expect(books.listVouchers).toHaveBeenCalledWith(
			expect.objectContaining({ from: '2026-04-10', to: '2026-12-01', search: 'jv/26-27/000012' }),
		);
		expect(ledger.post).not.toHaveBeenCalled();
		const nobody = assetWorld({ assets: [marked], found: [journal()] });
		expect((await nobody.service.disposalJournalled('a1', name, undefined, NOW)).disposal?.by).toBeNull();
	});

	it('refuses an asset in use or with an entry, and a voucher that is another, turned round, or takes no cost out', async () => {
		for (const one of [asset('a1'), sold('a1')])
			await expect(
				assetWorld({ assets: [one] }).service.disposalJournalled('a1', name, owner),
			).rejects.toMatchObject(refused('asset_disposal_has_entry'));
		for (const other of [
			journal({ number: 'JV/26-27/000013' }),
			journal({ reversedById: 'jv_9' }),
			journal({ reversalOfId: 'jv_9' }),
			journal({ lines: [{ ledgerId: 'led_repairs', creditPaise: 12_000_000 }] }),
			journal({ lines: [{ ledgerId: 'led_furniture', creditPaise: 0 }] }),
		])
			await expect(
				assetWorld({ assets: [marked], found: [other] }).service.disposalJournalled('a1', name, owner, NOW),
			).rejects.toMatchObject(refused('asset_disposal_journal_unknown'));
	});
});

describe('undoing a disposal', () => {
	const undo = { reason: 'The buyer never came', version: 3 };

	it('refuses an asset with no entry, and lets go of the name of a hand journal only', async () => {
		await expect(
			assetWorld({ assets: [asset('a1')] }).service.undoDisposal('a1', undo, owner),
		).rejects.toMatchObject(refused('asset_disposal_no_entry'));
		const { service, ledger } = assetWorld({
			assets: [sold('a1', {}, { voucherId: null, journalNumber: 'JV/26-27/000012', figures: null, sale: null })],
		});
		expect(await service.undoDisposal('a1', undo, owner, NOW)).toMatchObject({
			status: 'disposed',
			disposal: null,
		});
		expect(ledger.undoByKeys).not.toHaveBeenCalled();
	});

	it('says what holds it: a filed return asks a credit note for an invoice, anything else is named', async () => {
		const told = (hold: string, entry = {}) =>
			assetWorld({ assets: [sold('a1', {}, entry)], hold }).service.undoDisposal('a1', undo, owner, NOW);
		await expect(told('undo_gst_filed')).rejects.toMatchObject(refused('asset_sale_needs_note'));
		await expect(told('undo_gst_filed', { sale: null })).rejects.toMatchObject(refused('undo_gst_filed'));
		await expect(told('undo_bank_matched')).rejects.toMatchObject(refused('undo_bank_matched'));
	});

	it('turns a sale with GST round on its own day while that month takes postings, and not after', async () => {
		const open = assetWorld({ assets: [sold('a1')] });
		const back = await open.service.undoDisposal('a1', undo, undefined, NOW);
		expect(open.ledger.dayOpenFor).toHaveBeenCalledWith('2026-11-20', 'fixedAsset', 'gst_wb', false);
		expect(open.ledger.undoByKeys).toHaveBeenCalledWith(
			['fixedAssetDisposal:a1:1'],
			{ on: '2026-11-20', reason: 'Disposal of FA-a1 undone: The buyer never came' },
			{ session: 'tx' },
			null,
			false,
		);
		expect(back).toMatchObject({ status: 'active', accumulatedPaise: 700_000, depreciatedThrough: '2026-10' });
		expect(back.salesTakenBack).toMatchObject([{ takenBackOn: '2026-11-20', voucherId: 'jv_back', by: null }]);
		const shut = (entry: Parameters<typeof disposalOf>[0] = {}) =>
			assetWorld({ assets: [sold('a1', {}, entry)], dayOpen: false }).service.undoDisposal(
				'a1',
				undo,
				owner,
				NOW,
			);
		await expect(shut()).rejects.toMatchObject(refused('asset_sale_needs_note'));
		const extraGst = { cgstINR: 900, sgstINR: 900, igstINR: 0 };
		await expect(shut({ sale: null, extraGst })).rejects.toMatchObject(refused('undo_gst_filed'));
	});

	it('keeps the day it asked for when the books had nothing standing to turn round', async () => {
		const { service } = assetWorld({ assets: [sold('a1', {}, { bookedOn: '2026-12-01' })], reversal: null });
		const back = await service.undoDisposal('a1', undo, owner, NOW);
		expect(back.salesTakenBack).toMatchObject([{ takenBackOn: '2026-12-01', voucherId: null }]);
	});
});

describe('taking a sold asset back with a credit note', () => {
	const note = (over: Record<string, unknown> = {}) =>
		AssetSaleNoteWrite.parse({ number: 'ACN/1', on: '2026-12-01', reason: 'Sent back', version: 3, ...over });

	it('needs a sale with its invoice, and a day from the sale to today', async () => {
		for (const one of [
			asset('a1'),
			sold('a1', {}, { sale: null }),
			sold('a1', {}, { figures: null }),
			sold('a1', {}, { gstRegistrationId: null }),
			sold('a1', { disposedOn: null }),
		])
			await expect(
				assetWorld({ assets: [one] }).service.creditNote('a1', note(), owner, NOW),
			).rejects.toMatchObject(refused('asset_note_no_sale'));
		await expect(
			assetWorld({ assets: [sold('a1')] }).service.creditNote('a1', note({ on: '2026-12-02' }), owner, NOW),
		).rejects.toMatchObject(dayRefusal('asset_disposal_in_future'));
		await expect(
			assetWorld({ assets: [sold('a1')] }).service.creditNote('a1', note({ on: '2026-11-19' }), owner, NOW),
		).rejects.toMatchObject(dayRefusal('asset_note_before_sale'));
	});

	it('refuses one after the last day it can lower tax, which the year’s annual return brings nearer', async () => {
		const annual = { gstRegistrationId: 'gst_wb', returnType: 'GSTR-9', month: '2027-03', filedOn: '2027-06-10' };
		const later = new Date('2027-06-15T06:00:00.000Z');
		const { service } = assetWorld({ assets: [sold('a1')], filings: [annual] });
		await expect(service.creditNote('a1', note({ on: '2027-06-12' }), owner, later)).rejects.toMatchObject({
			response: {
				issues: [expect.objectContaining({ code: 'asset_note_too_late', params: { date: '2027-06-10' } })],
			},
		});
		const open = assetWorld({ assets: [sold('a1')], filings: null });
		expect((await open.service.creditNote('a1', note({ on: '2027-06-12' }), owner, later)).status).toBe('active');
	});

	it('is posted by nobody without a session, late on the day chosen, and knows no last day without the rules', async () => {
		const { service, ledger } = assetWorld({ assets: [sold('a1')], rules: null });
		const back = await service.creditNote('a1', note({ on: '2026-11-25', bookOn: '2026-12-01' }), undefined, NOW);
		expect(ledger.post.mock.calls[0]).toEqual([
			expect.objectContaining({
				date: '2026-11-25',
				idempotencyKey: 'fixedAssetCreditNote:a1:1',
				late: { bookOn: '2026-12-01' },
				mayPostWhenClosed: false,
			}),
			{ session: 'tx' },
			null,
		]);
		expect(back.salesTakenBack).toMatchObject([
			{ note: { number: 'ACN/1', date: '2026-11-25' }, figures: FIGURES },
		]);
	});
});

describe('an asset entered by mistake (A-19)', () => {
	const correction = (over: Record<string, unknown> = {}) =>
		AssetCorrection.parse({ on: '2026-11-30', ledgerId: 'led_repairs', reason: 'A repair', version: 3, ...over });

	it('refuses one gone, a day before its use or to come, earlier books’ depreciation, and a ledger it can’t move to', async () => {
		const told = (one: ReturnType<typeof asset>, write = correction(), profile: unknown = null) =>
			assetWorld({ assets: [one], profile }).service.correct('a1', write, owner, NOW);
		await expect(told(asset('a1', { status: 'cancelled' }))).rejects.toMatchObject(
			refused('fixed_asset_cancelled'),
		);
		await expect(told(sold('a1'))).rejects.toMatchObject(refused('fixed_asset_disposed'));
		await expect(told(asset('a1'), correction({ on: '2026-04-09' }))).rejects.toMatchObject(
			dayRefusal('asset_correction_before_use'),
		);
		await expect(told(asset('a1'), correction({ on: '2026-12-02' }))).rejects.toMatchObject(
			dayRefusal('asset_disposal_in_future'),
		);
		await expect(told(asset('a1', { depreciationBeforeBooksINR: 500 }))).rejects.toMatchObject(
			refused('asset_correction_before_books'),
		);
		const untold = asset('a1', {
			putToUseOn: '2025-04-10',
			depreciatedThrough: null,
			accumulatedPaise: 0,
			charges: [],
		});
		await expect(told(untold, correction(), { booksStartOn: '2026-04-01' })).rejects.toMatchObject(
			refused('asset_earlier_depreciation_needed'),
		);
		await expect(told(asset('a1'), correction({ ledgerId: 'led_hdfc' }))).rejects.toMatchObject(
			refused('asset_correction_ledger'),
		);
	});

	it('moves the cost and takes the depreciation back, by nobody without a session, late on the day chosen', async () => {
		const { service, ledger } = assetWorld({ assets: [asset('a1')] });
		const out = await service.correct('a1', correction({ bookOn: '2026-12-01' }), undefined, NOW);
		expect(out).toMatchObject({
			status: 'cancelled',
			cancellation: {
				kind: 'not_an_asset',
				on: '2026-11-30',
				ledgerId: 'led_repairs',
				voucherId: 'jv_1',
				by: null,
			},
		});
		const request = ledger.post.mock.calls[0]?.[0] as unknown as { lines: Record<string, unknown>[] };
		expect(request).toMatchObject({ idempotencyKey: 'fixedAssetCorrection:a1', late: { bookOn: '2026-12-01' } });
		expect(request.lines).toMatchObject([
			{ ledger: { id: 'led_repairs' }, debitPaise: 12_000_000, locationId: 'loc_bar' },
			{ ledger: { id: 'led_furniture' }, creditPaise: 12_000_000 },
			{ ledger: { id: 'led_acc' }, debitPaise: 800_000 },
			{ ledger: { role: 'depreciation' }, creditPaise: 800_000 },
		]);
	});
});

describe('the assets a cancelled bill made', () => {
	it('leave with it while nothing stands on them, and otherwise hold it by their tag', async () => {
		const context = { session: 'tx' } as never;
		const fresh = asset('a1', { accumulatedPaise: 0, depreciatedThrough: null, charges: [] });
		const { service, store } = assetWorld({ assets: [fresh] });
		await service.cancelWithBill(['a1'], 'Billed twice', 'adm_owner', NOW, context);
		expect(store.get('a1')).toMatchObject({
			status: 'cancelled',
			cancellation: { kind: 'bill_cancelled', on: '2026-12-01', reason: 'Billed twice', by: 'adm_owner' },
		});
		const missing = service.cancelWithBill(['a9'], 'Billed twice', null, NOW, context);
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		for (const [one, code] of [
			[asset('a1', { status: 'cancelled' }), 'expense_bill_asset_corrected'],
			[sold('a1'), 'expense_bill_asset_disposed'],
			[asset('a1'), 'expense_bill_asset_depreciated'],
			// Charged before the register kept each month's figure.
			[asset('a1', { charges: [] }), 'expense_bill_asset_depreciated'],
		] as const)
			await expect(
				assetWorld({ assets: [one] }).service.cancelWithBill(['a1'], 'Billed twice', null, NOW, context),
			).rejects.toMatchObject({
				response: { issues: [expect.objectContaining({ code, params: { tag: 'FA-a1' } })] },
			});
	});
});

describe('the register’s own checks', () => {
	it('gives no written-down value to an asset with no residual value, and changes none that left', async () => {
		const { acquisition: _acquisition, ...rest } = {
			...asset('a1'),
			acquisition: null,
		};
		const edit = (over: Record<string, unknown>) => FixedAssetEdit.parse({ ...rest, ...over });
		const { service } = assetWorld({ assets: [asset('a1'), asset('a2', { status: 'cancelled' })] });
		await expect(service.update('a1', edit({ method: 'wdv' }))).rejects.toMatchObject(
			refused('asset_wdv_needs_residual'),
		);
		expect((await service.update('a1', edit({ method: 'wdv', residualINR: 6_000 }))).method).toBe('wdv');
		await expect(service.update('a2', edit({}))).rejects.toMatchObject(refused('fixed_asset_cancelled'));
	});

	it('takes an old bill’s equipment as new to any books, with the earlier ones having charged nothing', async () => {
		const world = assetWorld({ profile: { booksStartOn: '2026-10-01' } });
		const line = {
			name: 'Printer table',
			categoryKey: 'furniture',
			locationId: 'loc_bar',
			costINR: 12_000,
			putToUseOn: '2026-08-05',
			inputGst: 'claimed',
		} as const;
		for (const principal of [owner, undefined])
			expect(
				await world.service.addForBill(
					await world.service.forBill(line, principal, NOW),
					'EB/26-27/000004',
					NOW,
					{},
				),
			).toMatchObject({
				depreciationBeforeBooksINR: 0,
				depreciatedThrough: '2026-09',
				accumulatedPaise: 0,
				assetLedgerId: 'led_furniture',
				acquisitionVoucherId: null,
			});
	});
});
