import { describe, expect, it, vi } from 'vitest';

import { FILES_WAIT_MS, purgeAsset } from '../src';
import { beforeRun } from '../src/assets/depreciation-rules';
import { cashOverLimitRows } from '../src/cash/cash-paid-limit';
import { drawLots } from '../src/gift-cards/gift-card-rules';
import { isdDistribution } from '../src/gst/gst-schemes';
import { documentsIssued } from '../src/gst/gstr1-rules';
import { reclaimBalance } from '../src/gst/gstr3b-rules';
import { noteCandidates } from '../src/gst/supplier-note-ties';
import { FIRST_SEND_KEY, firstSentOn, reminderToSend } from '../src/invoicing/credit-reminders';
import { arrivedCostINR, carrierClaimOf } from '../src/locations/transfer-rules';
import { holdReleasePaise } from '../src/orders/account-hold';
import { lineTrail } from '../src/orders/line-trail';
import { tdsKeptShares } from '../src/orders/receipt-undo';
import { sameParcelPossible } from '../src/orders/stock-out-notes';
import { countReversalLines } from '../src/purchasing/count-reversal';
import { drawEntryPieces } from '../src/purchasing/entry-layers';
import { claimedBesides } from '../src/purchasing/kept-out-rules';
import { payoutOfProvider } from '../src/settlements/payout-identity';
import { GSTR1_DOCUMENT_ROWS } from '../src/templates/law-packs';
import { rcmChoiceOf } from '../src/templates/reverse-charge-rules';

/** What each rule does with a row that comes rarely: nothing to give back, a figure an older record never kept. */

const heads = (igst: number, cgst = 0, sgst = 0) => ({ igst, cgst, sgst });

describe('stock', () => {
	it('draws the older layer first, and by its id where two came in at the same moment', () => {
		const layer = (id: string) => ({
			id,
			entryLineId: 'l1',
			quantityRemaining: 2,
			locationId: 'loc_1',
			receivedAt: '2026-11-01T00:00:00.000Z',
		});
		expect(drawEntryPieces([layer('b'), layer('a')], 'l1', { here: 'loc_1', home: 'loc_1' }, 3)).toEqual([
			{ layerId: 'a', quantity: 2 },
			{ layerId: 'b', quantity: 1 },
		]);
	});

	it('turns round a count posted before its value and layers were kept', () => {
		const line = { variantId: 'v1', productId: 'p1', difference: -2, valueINR: null };
		expect(countReversalLines({ lines: [line], posting: null } as never)).toEqual([
			{ variantId: 'v1', productId: 'p1', quantityDelta: 2, valueINR: 0, layers: null },
		]);
	});

	it('takes a claim for a line its entry does not have as claimed besides', () => {
		const lines = [{ entryLineId: 'gone', quantity: 1, sku: 'SKU-1' }];
		expect(claimedBesides({ id: 'r1', kind: 'short_supply', lines } as never, [], [])).toBe('SKU-1');
	});

	it('claims nothing from the carrier when every piece arrived, and counts none of a line not counted yet', () => {
		const drawn = [{ layerId: 'a', quantity: 2, unitCostINR: 100 }] as never;
		const transfer = { short: 'carrier_claim' as const, crossGstin: false, valueINR: 200, branchInvoice: null };
		const claim = (arrived: number | null) =>
			carrierClaimOf({ ...transfer, lines: [{ arrived, drawn }], claimEntries: [] });
		expect(claim(2)).toEqual({ amountINR: 0, paidINR: 0, writtenOffINR: 0, openINR: 0 });
		expect(claim(null)?.amountINR).toBe(200);
		expect(arrivedCostINR([{ arrived: null, drawn }])).toBe(0);
	});
});

describe('orders and money', () => {
	it('lets go of nothing for an order with no invoice and a piece still to decide', () => {
		expect(holdReleasePaise({ holdLeftPaise: 50_000, allDecided: false })).toBe(0);
		expect(holdReleasePaise({ holdLeftPaise: 50_000, allDecided: true })).toBe(50_000);
	});

	it('puts deducted TDS back on the shares that hold money alone', () => {
		const shares = [
			{ orderId: 'o1', amountINR: 0 },
			{ orderId: 'o2', amountINR: 30 },
		];
		expect(tdsKeptShares(shares, 20)).toEqual([{ orderId: 'o2', amountINR: 20 }]);
	});

	it('compares an address by its country’s name where it keeps no code', () => {
		const address = { line1: '1 Test Road', city: 'Testpur', postalCode: '700001', country: 'India' };
		const asks = (newDelivery: object) =>
			sameParcelPossible({ waitingPieces: 1, firstDelivery: address, newDelivery });
		expect(asks({ ...address, country: ' INDIA' })).toBe(true);
		expect(asks({ ...address, country: 'Nepal' })).toBe(false);
	});

	it('shows a left-out row only for a line that left something out', () => {
		const line = { lineId: 'l1', quantity: 2, lineTotalINR: 200, lineTotalPaid: 200 };
		expect(lineTrail({ lines: [line] } as never).map((row) => [row.part, row.leftOut])).toEqual([['going', []]]);
	});

	it('takes the paise off the last sold lot, never off promotional money that expires after it', () => {
		const lot = (id: string, kind: string, leftINR: number, expiresOn: string) =>
			({ id, kind, leftINR, expiresOn, addedOn: '2026-01-01', createdAt: '2026-01-01T00:00:00.000Z' }) as never;
		const lots = [lot('sold', 'sold', 100.5, '2027-01-31'), lot('promo', 'promotional', 50, '2027-02-28')];
		expect(drawLots(lots, 100_000, '2026-12-01').map((draw) => [draw.lot.id, draw.paise])).toEqual([
			['sold', 10_000],
			['promo', 5_000],
		]);
	});

	it('takes an undone payout as nobody’s', () => {
		const payout = { gateway: 'ccavenue', methodRowId: null, undone: null };
		const row = { id: 'row_1', gateway: 'ccavenue' };
		expect(payoutOfProvider(payout as never, [], row as never)).toBe(true);
		expect(payoutOfProvider({ ...payout, undone: { at: 'x' } } as never, [], row as never)).toBe(false);
	});

	it('reads the day of a first send that kept only the day it was due to go', () => {
		const plan = { weeklyEveryDays: 7, beforeDueDays: [3], onDueDay: true, overdueEveryDays: 2 };
		const first = { key: FIRST_SEND_KEY, stage: 'first', on: '2027-01-01' };
		expect(firstSentOn({ reminders: [first] } as never)).toBe('2027-01-01');
		// 8 January is the first weekly day; a message kept without its sent day stands in for it by the day it was for.
		const asks = (reminders: object[]) =>
			reminderToSend({ reminders } as never, { dueOn: '2027-01-31', today: '2027-01-08' }, plan)?.key ?? null;
		expect(asks([first])).toBe('weekly:1');
		expect(asks([first, { key: 'byHand', stage: 'byHand', on: '2027-01-08' }])).toBeNull();
	});
});

describe('the books and the returns', () => {
	it('lists a day’s payments over the cash limit by the person’s name', () => {
		const over = (name: string) => ({
			day: '2026-11-02',
			limitINR: 10_000,
			paise: 1_200_000,
			payments: [
				{ payee: { name, supplierId: null, pan: null }, expenseBillId: null, paise: 1_200_000, answer: null },
			],
		});
		const { rows } = cashOverLimitRows([over('Test Zari'), over('Test Ambar')] as never, {
			named: () => null,
			isAsset: () => false,
		});
		expect(rows.map((row) => row['payee'])).toEqual(['Test Ambar', 'Test Zari']);
	});

	it('works out again the year a written-down asset stood in, when the register kept none', () => {
		const before = beforeRun(
			{
				costPaise: 100_000,
				accumulatedPaise: 30_000,
				method: 'wdv',
				charges: [
					{ month: '2026-04', paise: 10_000 },
					{ month: '2026-05', paise: 10_000 },
				],
			},
			'2026-05',
			4,
		);
		// ₹1,000 less the ₹100 charged before April.
		expect(before?.yearOpening).toEqual({ from: '2026-04-01', paise: 90_000 });
	});

	it('lists no paper of a series table 13 has no row for', () => {
		const paper = {
			series: 'quotation',
			year: '2026-27',
			count: 1,
			number: 'Q/1',
			day: '2026-11-02',
			cancelled: false,
		};
		expect(documentsIssued([paper], GSTR1_DOCUMENT_ROWS.entries)).toEqual([]);
	});

	it('keeps the ISD invoice number a recipient already has, and gives a new one the lowest free', () => {
		const recipient = (registrationId: string, stateCode: string) => ({
			registrationId,
			gstin: `${stateCode}AAACS1234K1ZD`,
			stateCode,
			turnoverPaise: 100_000,
		});
		const { shares } = isdDistribution({
			isdGstin: '19AAACS1234K1ZD',
			isdState: '19',
			month: '2026-11',
			lines: [{ kind: 'invoice', ...heads(1_000) }] as never,
			recipients: [recipient('reg_new', '27'), recipient('reg_old', '19')] as never,
			kept: new Map([['reg_old', 'ISD2611-1']]),
		});
		expect(shares.map((share) => [share.registrationId, share.invoiceNumber])).toEqual([
			['reg_new', 'ISD2611-2'],
			['reg_old', 'ISD2611-1'],
		]);
	});

	it('counts nothing to claim again from a return file with no credit table, or without the row', () => {
		const opening = heads(700);
		expect(reclaimBalance([{}, { itc_elg: { itc_rev: [{ ty: 'RUL', iamt: 5 }] } }], opening)).toEqual(opening);
	});

	it('offers a claimed bill our books no longer hold, with the tax claimed where the supplier states none', () => {
		const one = { supplierGstin: '27AAAAA0000A1Z5', number: 'B-1', date: '2026-05-10', tax: heads(1_800) };
		const [gone] = noteCandidates({ bills: [], claimed: [one] as never, idOf: () => 'pe_1', stated: () => null });
		expect(gone).toMatchObject({ billId: 'pe_1', gone: true, whole: heads(1_800), dropped: [heads(1_800)] });
	});

	it('offers a reverse-charge entry that says nothing of its suppliers without them', () => {
		const entry = { key: 'rent', name: 'Rent', code: '9972', ratePercent: 18, expenseRole: 'rent', source: 's' };
		const choice = rcmChoiceOf(entry as never, { code: 'RS-RCM', version: 3 });
		expect(choice).toEqual({ ...entry, templateCode: 'RS-RCM', templateVersion: 3 });
		expect(rcmChoiceOf({ ...entry, expenseRole: null } as never, { code: 'RS-RCM', version: 3 })).toBeNull();
	});
});

describe('a photo deleted for good', () => {
	it('has its email pictures recorded and kept, and every other file deleted', async () => {
		const keep = vi.fn().mockResolvedValue(undefined);
		const enqueue = vi.fn().mockResolvedValue(undefined);
		const hardDelete = vi.fn().mockResolvedValue(undefined);
		const email = 'media/a1/saree-email-thumb-600w-0a1b2c3d.jpg';
		await purgeAsset(
			{
				assets: { hardDelete },
				storage: { getUrl: (key: string) => `https://cdn.test/${key}` },
				queue: { enqueue },
				emailPictures: { keep },
			} as never,
			{
				id: 'a1',
				slug: 'saree',
				displayName: null,
				visibility: 'public',
				originalStorageKey: 'originals/a1.tif',
				derivatives: [
					{ storageKey: 'media/a1/saree-card-600w-0a1b2c3d.webp', width: 600, byteSize: 9 },
					{ storageKey: email, width: 600, byteSize: 7 },
				],
				renditions: [],
			} as never,
		);
		expect(keep).toHaveBeenCalledWith([
			expect.objectContaining({ key: email, assetId: 'a1', why: 'deleted', bytes: 7 }),
		]);
		expect(enqueue).toHaveBeenCalledWith(
			{
				type: 'delete-objects',
				keys: ['originals/a1.tif', 'media/a1/saree-card-600w-0a1b2c3d.webp'],
				urls: ['https://cdn.test/media/a1/saree-card-600w-0a1b2c3d.webp'],
			},
			{ delayMs: FILES_WAIT_MS },
		);
		expect(hardDelete).toHaveBeenCalledWith('a1');
	});
});
