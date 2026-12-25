import { describe, expect, it } from 'vitest';

import { listBillsToCheck } from '../src/migrations/bills-to-check';
import { listPlannedReversalsNotMade } from '../src/migrations/planned-reversals-to-check';
import { listReverseChargeBillsToCheck, newestRules } from '../src/migrations/reverse-charge-bills-to-check';
import { ExpenseBillModel } from '../src/models/bank.model';
import { BillParcelsModel } from '../src/models/bill-parcels.model';
import { PettyExpenseModel } from '../src/models/cash.model';
import { GstRegistrationModel } from '../src/models/company.model';
import { AccountsTemplateModel, LocationModel } from '../src/models/index';
import { ShopDetailsModel } from '../src/models/purchasing.model';

import { hasMongoEnv } from './mongo-test-env';
import { type Doc, everything, ownDatabase, put } from './own-database';
import { AT, chart, groupRow, journal, ledgerRow, locationRow, now, registrationRow } from './row-fixtures';

/** The lists a release hands to a person: bills (0097), reverse charge (0100) and planned reversals (0098). They change nothing. */
const GSTIN = '19DBYPS6736R1ZZ';
const SUPPLIER_GSTIN = '27AAKFR1234M1ZY';

/** A posted bill of ₹1,000 with no GST, on one ledger. */
const bill = (id: string, ledgerId: string, over: Doc = {}, line: Doc = {}): Doc => ({
	_id: id,
	number: `EB/${id}`,
	status: 'posted',
	supplierId: 'sup',
	supplierName: `Supplier of ${id}`,
	supplierGstin: null,
	billNumber: id,
	billDate: '2026-12-03',
	locationId: 'loc',
	lines: [
		{ expenseLedgerId: ledgerId, what: `What ${id} is for`, sac: '', taxableINR: 1_000, gstRatePct: 0, ...line },
	],
	interState: false,
	taxableINR: 1_000,
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 0,
	blockedTaxINR: 0,
	totalINR: 1_000,
	createdAt: AT,
	updatedAt: AT,
	version: 1,
	...over,
});
const gstBill = (over: Doc = {}): Doc => ({
	supplierGstin: SUPPLIER_GSTIN,
	supplierName: 'Tea Stall',
	billNumber: 'T-1',
	billDate: '2026-12-04',
	ratePercent: 5,
	taxablePaise: 10_000,
	cgstPaise: 250,
	sgstPaise: 250,
	igstPaise: 0,
	...over,
});
const petty = (id: string, headLedgerId: string, gst: Doc | null, over: Doc = {}): Doc => ({
	_id: id,
	number: `PC/${id}`,
	boxId: 'box',
	sheetId: null,
	locationId: 'loc',
	date: '2026-12-04',
	headLedgerId,
	headName: `Head ${headLedgerId}`,
	amountPaise: 10_500,
	paidTo: `Paid to ${id}`,
	whatFor: 'For the shop',
	billMediaId: null,
	gst,
	voucherId: `jv_${id}`,
	refillId: null,
	createdAt: AT,
	createdBy: null,
	...over,
});

/** A shop registered in its own State, and a second place under a composition registration. */
async function company(): Promise<void> {
	await put(ShopDetailsModel, { _id: 'shop', gstin: ` ${GSTIN} ` });
	await put(
		GstRegistrationModel,
		registrationRow('reg', GSTIN),
		registrationRow('reg_comp', '19AAKFR1234M1ZV', {
			terms: [{ from: '2020-04-01', kind: 'composition', scheme: 'qrmp' }],
		}),
	);
	await put(LocationModel, locationRow('loc'), locationRow('loc_comp', { gstRegistrationId: 'reg_comp' }));
	await chart(
		[groupRow('grp', { nature: 'expense' })],
		[
			ledgerRow('led_guard', { nature: 'expense', roles: ['security_services'] }),
			ledgerRow('led_rent', { nature: 'expense', systemKey: 'rent' }),
			ledgerRow('led_courier', { nature: 'expense', roles: ['courier_charges'] }),
			ledgerRow('led_food', { nature: 'expense', systemKey: 'refreshments' }),
			ledgerRow('led_print', { nature: 'expense' }),
		],
	);
}

describe.skipIf(!hasMongoEnv())('bills and entries a release lists for a person', () => {
	ownDatabase('step_bills_to_check');

	describe('0097: courier bills, petty cash bills and bills without GST', () => {
		it('says nothing waits on an empty database', async () => {
			expect(await listBillsToCheck(now())).toBe(
				'no courier bill, petty cash bill or unregistered supplier’s bill waits for a check',
			);
		});

		it('names a parcel charged twice with no reason, on one list or on two bills', async () => {
			const link = (id: string, rows: Doc[], over: Doc = {}): Doc => ({
				_id: `bp_${id}`,
				expenseBillId: id,
				supplierId: 'sup',
				month: '2026-12',
				mode: 'itemised',
				rows,
				version: 0,
				updatedAt: AT,
				updatedBy: null,
				...over,
			});
			const row = (trackingNumber: string, shipmentId: string | null, reason: string | null = null): Doc => ({
				trackingNumber,
				amountINR: 90,
				shipmentId,
				reason,
			});
			await put(
				ExpenseBillModel,
				bill('b1', 'led_print'),
				bill('b2', 'led_print', { number: null }),
				bill('b3', 'led_print'),
				bill('b_draft', 'led_print', { status: 'draft' }),
			);
			await put(
				BillParcelsModel,
				// Parcel 1 again on b2; parcel 2 twice on this list; parcel 3 came back to us, so its second charge has a reason.
				link('b1', [
					row('AWB-1', 's1'),
					row('AWB-2', 's2'),
					row('AWB-2', 's2'),
					row('AWB-3', 's3'),
					row('AWB-3', 's3', 'return_to_us'),
				]),
				link('b2', [row('AWB-1', 's1')]),
				link('b3', [row('AWB-4', 's4'), row('AWB-9', null), row('AWB-9', null)]),
				link('b_draft', [row('AWB-4', 's4')]),
			);
			const before = await everything();
			expect(await listBillsToCheck(now())).toBe(
				'FOR A PERSON, to look at with the CA: courier bills charging for a parcel twice with no reason: EB/b1 (AWB-1, AWB-2); b2 (AWB-1). Nothing was changed',
			);
			expect(await everything()).toEqual(before);
		});

		it('names a petty bill whose GST was claimed on food and drink, on any page of the list', async () => {
			await company();
			await put(
				PettyExpenseModel,
				petty('old', 'led_food', gstBill({ billDate: '2026-04-02' }), { date: '2026-04-02' }),
				petty('igst', 'led_food', gstBill({ cgstPaise: 0, sgstPaise: 0, igstPaise: 500 })),
				petty(
					'chosen',
					'led_food',
					gstBill({ credit: 'claim', showsOurGstin: true, creditReason: 'Sold with tea' }),
				),
				petty('no_tax', 'led_food', gstBill({ ratePercent: 0, cgstPaise: 0, sgstPaise: 0 })),
				petty('no_bill', 'led_food', null),
				petty('printing', 'led_print', gstBill()),
				petty('gone_head', 'led_gone', gstBill()),
				petty('early', 'led_food', gstBill({ billDate: '2017-06-30' })),
				...Array.from({ length: 200 }, (_, n) => petty(`plain_${n}`, 'led_print', null)),
			);
			expect(await listBillsToCheck(now())).toBe(
				'FOR A PERSON, to look at with the CA: petty cash bills whose GST was claimed on a head that usually allows no credit: PC/igst (Head led_food, 2026-12-04); PC/old (Head led_food, 2026-04-02). Nothing was changed',
			);
		});

		it('names a bill for a reverse-charge service from a supplier without a GSTIN, where we are to pay the tax', async () => {
			await company();
			await put(
				ExpenseBillModel,
				bill('guard', 'led_guard'),
				bill('unnumbered', 'led_guard', { number: null }),
				bill('by_code', 'led_print', {}, { sac: '9985' }),
				bill('registered', 'led_guard', { supplierGstin: SUPPLIER_GSTIN }),
				bill('done', 'led_guard', { reverseCharge: true }),
				bill('answered', 'led_guard', {}, { reverseCharge: { ruleKey: null, reason: 'Our own staff' } }),
				bill('taxed', 'led_guard', {}, { gstRatePct: 18 }),
				bill('printing', 'led_print'),
				// A composition buyer is left out of the security entry; before 2019 the entry was not there.
				bill('composition', 'led_guard', { locationId: 'loc_comp' }),
				bill('early', 'led_guard', { billDate: '2018-12-31' }),
				bill('unregistered_then', 'led_courier', { billDate: '2019-06-01' }),
				bill('lost_place', 'led_guard', { locationId: 'loc_gone' }),
			);
			expect(await listBillsToCheck(now())).toBe(
				'FOR A PERSON, to look at with the CA: bills with no GST from a supplier without a GSTIN, for a service on the reverse-charge list: EB/by_code (Supplier of by_code, 2026-12-03: What by_code is for); EB/guard (Supplier of guard, 2026-12-03: What guard is for); unnumbered (Supplier of unnumbered, 2026-12-03: What unnumbered is for). Nothing was changed',
			);
		});

		it('says all it found in one line', async () => {
			await company();
			await put(PettyExpenseModel, petty('tea', 'led_food', gstBill()));
			await put(ExpenseBillModel, bill('guard', 'led_guard'));
			expect(await listBillsToCheck(now())).toBe(
				'FOR A PERSON, to look at with the CA: petty cash bills whose GST was claimed on a head that usually allows no credit: PC/tea (Head led_food, 2026-12-04). Also bills with no GST from a supplier without a GSTIN, for a service on the reverse-charge list: EB/guard (Supplier of guard, 2026-12-03: What guard is for). Nothing was changed',
			);
		});
	});

	describe('0100: reverse charge on bills from suppliers with a GSTIN', () => {
		const NONE = 'no bill from a supplier with a GSTIN waits for a reverse-charge check';
		const registered = (id: string, ledgerId: string, over: Doc = {}, line: Doc = {}) =>
			bill(id, ledgerId, { supplierGstin: SUPPLIER_GSTIN, ...over }, line);

		it('says nothing waits on an empty database, nor with no GST registration to owe the tax', async () => {
			expect(await listReverseChargeBillsToCheck(now())).toBe(NONE);
			await chart([groupRow('grp')], [ledgerRow('led_guard', { roles: ['security_services'] })]);
			await put(LocationModel, locationRow('loc'));
			await put(ExpenseBillModel, registered('guard', 'led_guard'));
			expect(await listReverseChargeBillsToCheck(now())).toBe(NONE);
		});

		it('names the bills and petty bills with no GST, on any page, and changes nothing', async () => {
			await company();
			await put(
				ExpenseBillModel,
				registered('guard', 'led_guard'),
				registered('unnumbered', 'led_courier', { number: null, billDate: '2026-12-02' }),
				registered('done', 'led_guard', { reverseCharge: true }),
				registered('printing', 'led_print'),
				bill('unregistered', 'led_guard'),
			);
			await put(
				PettyExpenseModel,
				petty('van', 'led_courier', gstBill({ ratePercent: 0, supplierName: 'Van Service' }), {
					date: '2026-05-01',
				}),
				petty('unnamed', 'led_courier', gstBill({ ratePercent: 0, supplierName: '' })),
				petty('taxed', 'led_courier', gstBill()),
				petty('no_bill', 'led_courier', null),
				petty('printing', 'led_print', gstBill({ ratePercent: 0 })),
				...Array.from({ length: 200 }, (_, n) => petty(`plain_${n}`, 'led_print', null)),
			);
			const before = await everything();
			expect(await listReverseChargeBillsToCheck(now())).toBe(
				'FOR A PERSON: 4 bills with no GST from a supplier with a GSTIN, for a service on the reverse-charge list, to be checked with the CA: EB/guard (Supplier of guard, 2026-12-03: What guard is for); unnumbered (Supplier of unnumbered, 2026-12-02: What unnumbered is for); PC/unnamed (Paid to unnamed, 2026-12-04: Head led_courier); PC/van (Van Service, 2026-12-04: Head led_courier). Nothing was changed',
			);
			expect(await everything()).toEqual(before);
		});

		it('leaves out the entries that are only for suppliers without a GSTIN', async () => {
			await company();
			// Shop rent falls on us only from an unregistered landlord; the rent of a house falls on us from anyone.
			await put(
				ExpenseBillModel,
				registered('shop', 'led_print', {}, { sac: '997212' }),
				registered('house', 'led_print', {}, { sac: '997211' }),
			);
			expect(await listReverseChargeBillsToCheck(now())).toBe(
				'FOR A PERSON: 1 bill with no GST from a supplier with a GSTIN, for a service on the reverse-charge list, to be checked with the CA: EB/house (Supplier of house, 2026-12-03: What house is for). Nothing was changed',
			);
		});

		it('reads the newest list: the shipped one, or a later one published here', async () => {
			const list = (versions: number[]): Doc => ({
				_id: 'tpl',
				code: 'RS-RCM',
				kind: 'taxRules',
				name: 'Reverse-charge list',
				appliesTo: { all: true, kinds: [] },
				versions: versions.map((version) => ({
					version,
					validFrom: '2026-12-24',
					content: { kind: 'taxRules', list: 'reverseCharge', entries: [] },
					publishedAt: AT,
				})),
				createdAt: AT,
				updatedAt: AT,
			});
			const keys = async () => (await newestRules('RS-RCM', now())).map((entry) => entry.key);
			const shipped = await keys();
			expect(shipped).toContain('advocate_fees');
			await put(AccountsTemplateModel, list([]));
			expect(await keys()).toEqual(shipped);
			await AccountsTemplateModel.deleteMany({}).exec();
			await put(AccountsTemplateModel, list([1]));
			expect(await keys()).toEqual(shipped);
			await AccountsTemplateModel.deleteMany({}).exec();
			await put(AccountsTemplateModel, list([1, 900]));
			expect(await keys()).toEqual([]);
		});
	});

	describe('0098: planned reversals not made', () => {
		it('says none waits on an empty database, or before the day', async () => {
			expect(await listPlannedReversalsNotMade(now())).toBe('no voucher waits for a planned reversal');
			await journal(
				'later',
				[
					['a', 500, 0],
					['b', 0, 500],
				],
				{ reverseOn: '2026-12-25' },
			);
			await journal(
				'undone',
				[
					['a', 500, 0],
					['b', 0, 500],
				],
				{ reverseOn: '2026-12-10', reversedById: 'x' },
			);
			expect(await listPlannedReversalsNotMade(now())).toBe('no voucher waits for a planned reversal');
		});

		it('leaves the timed job’s own to it and names those a person undid already', async () => {
			await journal(
				'waits',
				[
					['a', 700, 0],
					['b', 0, 700],
				],
				{ reverseOn: '2026-12-24' },
			);
			await journal(
				'typed',
				[
					['a', 500, 0],
					['b', 0, 300],
					['c', 0, 200],
				],
				{ reverseOn: '2026-12-10' },
			);
			// One line more, and still the exact opposite on each ledger.
			await journal(
				'by_hand',
				[
					['b', 300, 0],
					['c', 150, 0],
					['c', 50, 0],
					['a', 0, 500],
				],
				{ date: '2026-12-11' },
			);
			// Near misses: another location, one ledger fewer, before the voucher's own day, made by the books, a reversal.
			await journal(
				'elsewhere',
				[
					['b', 700, 0, { locationId: 'loc_2' }],
					['a', 0, 700],
				],
				{ date: '2026-12-11' },
			);
			await journal(
				'fewer',
				[
					['b', 500, 0],
					['a', 0, 500],
				],
				{ date: '2026-12-05' },
			);
			await journal(
				'before',
				[
					['b', 700, 0],
					['a', 0, 700],
				],
				{ date: '2026-11-30' },
			);
			await journal(
				'books',
				[
					['b', 700, 0],
					['a', 0, 700],
				],
				{ source: { type: 'sale', id: 'x' } },
			);
			await journal(
				'reversal',
				[
					['b', 700, 0],
					['a', 0, 700],
				],
				{ reversalOfId: 'other' },
			);
			const before = await everything();
			const said = await listPlannedReversalsNotMade(now());
			expect(said).toBe(
				'the timed job "Planned reversals" reverses these on its next round: JV/waits (to reverse on 2026-12-24). FOR A PERSON: these look undone by hand already: JV/typed (to reverse on 2026-12-10) by JV/by_hand. The job reverses them too, so reverse the entry typed by hand (Accounts › Vouchers). Nothing was changed',
			);
			expect(await everything()).toEqual(before);
		});

		it('says only what there is to say', async () => {
			await journal(
				'waits',
				[
					['a', 700, 0],
					['b', 0, 700],
				],
				{ reverseOn: '2026-12-24' },
			);
			expect(await listPlannedReversalsNotMade(now())).toBe(
				'the timed job "Planned reversals" reverses these on its next round: JV/waits (to reverse on 2026-12-24). Nothing was changed',
			);
			await journal(
				'by_hand',
				[
					['b', 700, 0],
					['a', 0, 700],
				],
				{ date: '2026-12-11' },
			);
			expect(await listPlannedReversalsNotMade(now())).toBe(
				'FOR A PERSON: these look undone by hand already: JV/waits (to reverse on 2026-12-24) by JV/by_hand. The job reverses them too, so reverse the entry typed by hand (Accounts › Vouchers). Nothing was changed',
			);
		});
	});
});
