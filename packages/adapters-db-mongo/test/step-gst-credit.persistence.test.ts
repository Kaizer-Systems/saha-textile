import { describe, expect, it } from 'vitest';

import { keepWhatReturnsClaimed } from '../src/migrations/gst-credit-by-return';
import { ExpenseBillModel, Gstr2bImportModel, GstReturnDraftModel } from '../src/models/bank.model';
import { GstRegistrationModel } from '../src/models/company.model';
import { LocationModel } from '../src/models/index';
import { GstReturnModel } from '../src/models/ledger.model';
import {
	PurchaseInvoiceModel,
	PurchaseReturnModel,
	ShopDetailsModel,
	SupplierPaymentModel,
} from '../src/models/purchasing.model';
import { PaymentVoucherModel } from '../src/models/self-invoices.model';
import { StockTransferModel } from '../src/models/transfer.model';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, everything, ownDatabase, put, stored } from './own-database';
import { AT, chart, journal, ledgerRow, locationRow, now, registrationRow } from './row-fixtures';

/**
 * Release step 0103: a GSTR-3B approved before returns kept their bills gets the list of what it claimed, worked out
 * from its bills, GSTR-2B and payments as they stood when it was approved. Each half of the tax is in paise. The return
 * is May 2026's of the West Bengal registration, approved on 12 June:
 *
 *   paper                                             credit in it, each half (or IGST)
 *   B1    ₹500 + ₹500, in 2B, in the books in May      claimed  50,000
 *   B3    ₹100 + ₹100, cancelled only in July          claimed  10,000
 *   B5    ₹10 + ₹10, booked with no location           claimed   1,000  (the stock location is the shop's)
 *   E1    ₹90 + ₹90, claimed late by its own voucher   claimed   9,000
 *   T1    branch invoice from Mumbai, IGST ₹500        claimed  IGST 50,000
 *   CN-7  the supplier's credit note on B1, ₹20 + ₹20  note     −2,000
 *   P1    bill of 20 Oct 2025, ₹10,500, half unpaid    unpaid  −12,500  (180 days ended on 18 April: May gives it back)
 *   X2    bill of 20 Oct 2025, ₹1,180, all unpaid      unpaid   −9,000
 *
 * Its table 4: IGST ₹500, and ₹680 of each half less ₹215 taken back; the list ties with it.
 */
const WB = '19DBYPS6736R1ZZ';
const MH = '27AAKFR1234M1ZY';
const RANG = '19AAKFR1234M1ZV';
const APPROVED = '2026-06-12T06:00:00.000Z';
const BEFORE = '2026-06-10T06:00:00.000Z';
const LATER = '2026-07-15T06:00:00.000Z';

const half = (each: number) => ({ igst: 0, cgst: each, sgst: each });
const paper = (id: string, over: Doc): Doc => ({
	_id: id,
	number: `NO/${id}`,
	status: 'posted',
	supplierId: 'sup',
	supplierName: 'Rang Textiles',
	supplierGstin: RANG,
	billNumber: id,
	billDate: '2026-05-20',
	locationId: 'loc_wb',
	postedAt: BEFORE,
	createdAt: AT,
	updatedAt: AT,
	version: 1,
	...over,
});
/** A purchase entry with ₹`each` of CGST and as much SGST, at 5%. */
const purchase = (id: string, each: number, over: Doc = {}): Doc =>
	paper(id, {
		itcClaimable: true,
		creditedINR: 0,
		voidedAt: null,
		totals: {
			taxableINR: each * 40,
			cgstINR: each,
			sgstINR: each,
			igstINR: 0,
			totalINR: each * 42,
		},
		...over,
	});
/** An expense bill with ₹`each` of CGST and as much SGST, at 18%. */
const expense = (id: string, each: number, over: Doc = {}): Doc =>
	paper(id, {
		lines: [{ expenseLedgerId: 'led_x', what: 'Printing', sac: '', taxableINR: (each * 100) / 9, gstRatePct: 18 }],
		interState: false,
		taxableINR: (each * 100) / 9,
		cgstINR: each,
		sgstINR: each,
		igstINR: 0,
		blockedTaxINR: 0,
		totalINR: (each * 118) / 9,
		cancelledAt: null,
		...over,
	});
/** A GSTR-2B line of ₹`each` in each half, in paise. */
const line = (number: string, each: number, over: Doc = {}): Doc => ({
	key: `${RANG}|invoice|${number}`,
	kind: 'invoice',
	supplierGstin: RANG,
	supplierName: 'Rang Textiles',
	number,
	date: '2026-05-20',
	supplierPeriod: null,
	filedOn: null,
	taxable: each * 4_000,
	...half(each * 100),
	reverseCharge: false,
	itcAvailable: true,
	reason: null,
	...over,
});
const twoB = (month: string, registration: string, lines: Doc[]): Doc => ({
	_id: `2b_${registration}_${month}`,
	gstRegistrationId: registration,
	gstin: registration === 'reg_wb' ? WB : MH,
	month,
	generatedOn: null,
	lines,
	notRead: [],
	decisions: {},
	importedBy: null,
	importedByName: '',
	importedAt: AT,
	version: 0,
});
/** A return whose table 4 gives and takes back these rupees: [IGST, CGST, SGST]. */
const draft = (id: string, over: Doc, given: number[] = [0, 0, 0], back: number[] = [0, 0, 0]): Doc => {
	const row = ([iamt, camt, samt]: number[]) => ({ ty: 'OTH', iamt, camt, samt });
	return {
		_id: id,
		gstRegistrationId: 'reg_wb',
		gstin: WB,
		returnType: 'GSTR-3B',
		month: '2026-05',
		status: 'approved',
		summary: [],
		problems: [],
		portal: { itc_elg: { itc_avl: [row(given)], itc_rev: [row(back)] } },
		preparedBy: null,
		preparedAt: BEFORE,
		approvedAt: APPROVED,
		version: 3,
		...over,
	};
};
const registrations = () =>
	put(
		GstRegistrationModel,
		registrationRow('reg_wb', WB, { legalName: 'K.R. Marketing' }),
		registrationRow('reg_mh', MH, {
			legalName: 'K.R. Marketing',
			terms: [{ from: '2020-04-01', kind: 'regular', scheme: 'qrmp' }],
		}),
	);
const creditOf = async (id: string) => {
	const row = await stored(GstReturnDraftModel, id);
	return (row?.['credit'] as Doc[] | undefined)?.map((one) => [one['why'], one['number'], one['tax'], one['billId']]);
};
const none = 'every approved GSTR-3B already says what it claimed on each bill';

describe.skipIf(!hasMongoEnv())('step 0103: what approved GST returns claimed (integration, rs0)', () => {
	ownDatabase('gst_credit');

	it('changes nothing on a new database, or where no return was approved', async () => {
		expect(await keepWhatReturnsClaimed()).toBe(none);
		await registrations();
		await put(
			GstReturnDraftModel,
			draft('d_open', { status: 'prepared', approvedAt: null }),
			draft('d_sales', { returnType: 'GSTR-1' }),
			draft('d_kept', { month: '2026-04', credit: [] }),
		);
		const before = await everything();
		expect(await keepWhatReturnsClaimed(now())).toBe(none);
		expect(await everything()).toEqual(before);
	});

	it('works one return out again from its bills, its 2B, its late claims and what was unpaid', async () => {
		await registrations();
		await put(ShopDetailsModel, { _id: 'shop', gstin: ` ${WB} ` });
		await put(
			LocationModel,
			locationRow('loc_wb', { shipsOnline: true }),
			locationRow('loc_mh', { gstRegistrationId: 'reg_mh' }),
		);
		await chart(
			[],
			['igst', 'cgst', 'sgst'].map((head) => ledgerRow(`in_${head}`, { roles: [`input_${head}`] })),
		);
		await put(
			PurchaseInvoiceModel,
			purchase('B1', 500),
			// Posted only after the return was approved; undone before it; no credit in it; of the other registration.
			purchase('B2', 70, { postedAt: LATER }),
			purchase('B3', 100, { status: 'void', voidedAt: LATER }),
			purchase('B4', 60, { status: 'void', voidedAt: BEFORE }),
			purchase('B5', 10, { locationId: null }),
			purchase('B6', 40, { locationId: 'loc_mh' }),
			purchase('B7', 30, { itcClaimable: false }),
			purchase('B8', 20, { status: 'draft', postedAt: null }),
			purchase('P1', 250, { billDate: '2025-10-20' }),
		);
		const paid = (id: string, over: Doc): Doc => ({
			_id: id,
			supplierId: 'sup',
			purchaseEntryId: 'P1',
			amountINR: 5_250,
			paidOn: '2025-11-05',
			mode: 'bank_transfer',
			reference: null,
			proofAssetId: null,
			createdBy: null,
			createdAt: AT,
			reversedAt: null,
			reversedBy: null,
			reverseReason: null,
			...over,
		});
		// The first payment stood when the return was approved, the second had been taken back already.
		await put(SupplierPaymentModel, paid('sp1', { reversedAt: LATER }), paid('sp2', { reversedAt: BEFORE }));
		await put(
			ExpenseBillModel,
			expense('E1', 90, { billDate: '2026-04-10' }),
			expense('E2', 45, { supplierGstin: null }),
			expense('E3', 45, { status: 'cancelled', cancelledAt: BEFORE }),
			expense('E4', 0, { reverseCharge: true, blockedTaxINR: 90, billDate: '2025-10-20', totalINR: 500 }),
			expense('E5', 45, { locationId: 'loc_mh' }),
			expense('X1', 180, { billDate: '2025-10-20' }),
			expense('X2', 90, { billDate: '2025-10-20' }),
		);
		const voucher = (id: string, billId: string, amountINR: number, cancelledAt: string): Doc => ({
			_id: id,
			number: `PV/${id}`,
			date: '2025-11-05',
			supplierId: 'sup',
			payeeName: 'Rang Textiles',
			payeeAddress: 'Barasat',
			against: { kind: 'expenseBill', id: billId, number: `NO/${billId}` },
			amountINR,
			mode: 'bank_transfer',
			reference: null,
			paidFromLedgerId: 'bank',
			reverseChargeTaxINR: null,
			supplierPaymentId: null,
			journalVoucherId: null,
			locationId: 'loc_wb',
			createdAt: AT,
			createdBy: null,
			status: 'cancelled',
			cancelledAt,
		});
		await put(PaymentVoucherModel, voucher('v1', 'X1', 2_360, LATER), voucher('v2', 'X2', 1_180, BEFORE));
		await journal(
			'jv_e1',
			[
				['in_cgst', 9_000, 0],
				['in_sgst', 9_000, 0],
				['in_waiting', 0, 18_000],
			],
			{ idempotencyKey: 'expenseBill:E1:claim', source: { type: 'expenseBill', id: 'E1' }, date: '2026-05-04' },
		);
		const transfer = (id: string, received: string | null, over: Doc = {}): Doc => ({
			_id: id,
			number: `TR/${id}`,
			status: received ? 'received' : 'in_transit',
			fromLocationId: 'loc_mh',
			toLocationId: 'loc_wb',
			lines: [{ lineId: 'l1', variantId: 'v', productId: 'p', sku: 'S', title: 'Saree', quantity: 1 }],
			valueINR: 10_000,
			branchInvoice: {
				number: `BI/${id}`,
				date: '2026-05-22',
				fromGstin: MH,
				toGstin: WB,
				taxableINR: 10_000,
				igstINR: 500,
				totalINR: 10_500,
			},
			timeline: received ? [{ status: 'received', at: received, by: null }] : [],
			createdAt: AT,
			updatedAt: AT,
			...over,
		});
		await put(
			StockTransferModel,
			transfer('T1', '2026-05-25T06:00:00.000Z'),
			transfer('T2', null),
			transfer('T3', '2026-06-02T06:00:00.000Z'),
		);
		await put(PurchaseReturnModel, {
			_id: 'pr1',
			number: 'DN/1',
			supplierId: 'sup',
			purchaseEntryId: 'B1',
			settlements: [{ how: 'credit_note', reference: 'CN-7' }],
			createdAt: AT,
		});
		const branch = (number: string) =>
			line(number, 0, {
				key: `${MH}|invoice|${number}`,
				supplierGstin: MH,
				supplierName: 'K.R. Marketing',
				date: '2026-05-22',
				taxable: 1_000_000,
				igst: 50_000,
			});
		await put(
			Gstr2bImportModel,
			twoB('2026-05', 'reg_wb', [
				...[
					['B1', 500],
					['B2', 70],
					['B3', 100],
					['B4', 60],
					['B5', 10],
				].map(([number, each]) => line(number as string, each as number)),
				branch('BI/T1'),
				branch('BI/T2'),
				branch('BI/T3'),
				line('CN-7', 20, { key: `${RANG}|credit|CN-7`, kind: 'credit', date: '2026-05-28' }),
			]),
			// June's own statement has no part in May's return.
			twoB('2026-06', 'reg_wb', [line('E3', 45)]),
		);
		await put(
			GstReturnDraftModel,
			draft('d_may', {}, [500, 680, 680], [0, 215, 215]),
			// April's return keeps its list already: it is read, not written.
			draft('d_apr', { month: '2026-04', status: 'filed', credit: [] }),
		);

		const before = await everything();
		expect(await keepWhatReturnsClaimed(now())).toBe(
			'1 approved GSTR-3B return now says what was claimed on each bill',
		);
		expect(await creditOf('d_may')).toEqual([
			['claimed', 'B1', half(50_000), 'B1'],
			['claimed', 'B3', half(10_000), 'B3'],
			['claimed', 'B5', half(1_000), 'B5'],
			['claimed', 'BI/T1', { igst: 50_000, cgst: 0, sgst: 0 }, 'T1'],
			['note', 'CN-7', half(-2_000), null],
			['claimed', 'E1', half(9_000), 'E1'],
			['unpaid', 'P1', half(-12_500), 'P1'],
			['unpaid', 'X2', half(-9_000), 'X2'],
		]);
		expect(await stored(GstReturnDraftModel, 'd_may')).toMatchObject({ waiting: [], version: 3 });
		// Nothing else is touched, and nothing the second time.
		const after = await everything();
		const drafts = GstReturnDraftModel.collection.collectionName;
		expect({ ...after, [drafts]: after[drafts]?.filter((row) => (row as Doc)['_id'] !== 'd_may') }).toEqual({
			...before,
			[drafts]: before[drafts]?.filter((row) => (row as Doc)['_id'] !== 'd_may'),
		});
		expect(await keepWhatReturnsClaimed(now())).toBe(none);
		expect(await everything()).toEqual(after);
	});

	it('names the returns whose table 4 is not what their bills give, a quarter’s and one filed outside included', async () => {
		await registrations();
		// No shop GSTIN and no warehouse: a bill with no location is of no registration.
		await put(LocationModel, locationRow('loc_mh', { gstRegistrationId: 'reg_mh', warehouse: false, store: true }));
		const inter = { cgstINR: 0, sgstINR: 0, igstINR: 100, taxableINR: 2_000, totalINR: 2_100 };
		await put(
			PurchaseInvoiceModel,
			purchase('M1', 0, { locationId: 'loc_mh', totals: inter }),
			purchase('M2', 0, { locationId: null, totals: inter }),
		);
		const inter2b = { ...half(0), igst: 10_000, taxable: 200_000 };
		await put(Gstr2bImportModel, twoB('2026-05', 'reg_mh', [line('M1', 0, inter2b), line('M2', 0, inter2b)]));
		await put(
			GstReturnDraftModel,
			// April to June: ₹100 of IGST in May's 2B, where the return gave ₹40 and ₹30 of CGST.
			draft('d_q1', { gstRegistrationId: 'reg_mh', gstin: MH, month: '2026-06' }, [40, 30, 0]),
			// Filed outside the admin, so never approved in it: read as it stood when it was made.
			draft('d_aug', { month: '2026-08', status: 'prepared', approvedAt: null, preparedAt: LATER }, [0, 0, 5]),
			draft('d_sep', { month: '2026-09', status: 'prepared', approvedAt: null, preparedAt: LATER }, [0, 0, 5]),
		);
		const filing = (returnType: string, month: string): Doc => ({
			_id: `reg_wb:${returnType}:${month}`,
			gstRegistrationId: 'reg_wb',
			gstin: WB,
			returnType,
			month,
			arn: 'AA190826123456A',
			filedOn: '2026-09-20',
			at: LATER,
		});
		await put(GstReturnModel, filing('GSTR-3B', '2026-08'), filing('GSTR-1', '2026-09'));

		expect(await keepWhatReturnsClaimed(now())).toBe(
			'2 approved GSTR-3B returns now say what was claimed on each bill. FOR THE ACCOUNTANT: the figures of these differ from what their bills, GSTR-2B and payments give, by the amounts here (a minus: less was filed): ' +
				`${WB} 2026-08 (IGST ₹0.00, CGST ₹0.00, SGST ₹5.00); ${MH} 2026-06 (IGST −₹60.00, CGST ₹30.00, SGST ₹0.00). ` +
				'Compare each with the return as filed; its bills are taken as claimed as they were worked out',
		);
		expect(await creditOf('d_q1')).toEqual([['claimed', 'M1', { igst: 10_000, cgst: 0, sgst: 0 }, 'M1']]);
		const differs = (tax: Doc) => [{ why: 'credit_not_as_filed', supplierName: '', number: '', billId: null, tax }];
		expect((await stored(GstReturnDraftModel, 'd_q1'))?.['waiting']).toEqual(
			differs({ igst: -6_000, cgst: 3_000, sgst: 0 }),
		);
		expect(await stored(GstReturnDraftModel, 'd_aug')).toMatchObject({
			credit: [],
			waiting: differs({ igst: 0, cgst: 0, sgst: 500 }),
		});
		expect(await creditOf('d_sep')).toBeUndefined();
		expect(await keepWhatReturnsClaimed(now())).toBe(none);
	});
});
