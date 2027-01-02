import {
	ExpenseBill as ExpenseBillSchema,
	type ExpenseBill,
	type ExpenseBillWrite,
	type SelfInvoice,
	type TaxRuleEntry,
} from '@saha-textile/contracts';
import { entriesInForce, expenseBillTotals, GST_LAW, LAW_YEARS, starterTemplates } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ExpenseBillsController, ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { OPEN_REGISTER, STILL_TAX_DAY } from './bill-register-memory';
import { payingCash } from './cash-memory';

/**
 * Expense bills on which we pay the GST for a supplier who is registered for it (NB-09, D6.4), a supplier's credit note
 * undone (NB-01), bills booked late (A-21), and what a bill needs that is not there. A transporter in Bihar bills
 * ₹10,000 of freight to the shop in West Bengal in November 2026; today is 25 November.
 */

const NOW = new Date('2026-11-25T06:30:00.000Z');
const TX = { session: 'tx' };
const ca = { userId: 'adm_ca', permissions: ['accounts.lock'] } as never;
const refusal = (code: string) => ({ response: { message: code } });
const GSTIN = '10AABCK1234L1Z5';
const SUPPLIER = {
	id: 'sup_carrier',
	shortName: 'Kolkata Carriers',
	legalName: 'Kolkata Carriers Pvt Ltd',
	gstin: GSTIN,
	stateCode: '10',
	paymentTermsDays: 0,
	address: { line: 'Strand Road', city: 'Patna', pin: '800001' },
};
const PLACES = [
	{ id: 'loc_shop', name: 'Barasat', active: true, stateCode: '19', gstRegistrationId: 'reg_wb' },
	{ id: 'loc_new', name: 'Pune', active: true, stateCode: '27', gstRegistrationId: 'reg_new' },
	{ id: 'loc_stall', name: 'Fair stall', active: true, stateCode: '19', gstRegistrationId: null },
];
const terms = (from: string) => [{ from, kind: 'regular', scheme: 'monthly' }];
/** Pune's registration has no terms until 2099, so it is on no scheme yet. */
const REGISTRATIONS = [
	{ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', terms: terms('2020-01-01') },
	{ id: 'reg_new', gstin: '27DBYPS6736R1ZZ', terms: terms('2099-01-01') },
];
const CHART = {
	groups: [{ id: 'g_bank', systemKey: 'bank_accounts', roles: [], parentId: null }],
	ledgers: [
		{
			id: 'led_freight',
			name: 'Freight',
			nature: 'expense',
			active: true,
			handPosting: true,
			roles: ['freight_inward'],
		},
		{ id: 'led_hdfc', name: 'HDFC', nature: 'asset', active: true, groupId: 'g_bank', systemKey: null, roles: [] },
	],
};
/** The reverse-charge list as it ships, each entry changed by `over` first. */
const listed = (over: (entry: TaxRuleEntry) => TaxRuleEntry) => {
	const content = starterTemplates(NOW.toISOString())
		.find((template) => template.code === 'RS-RCM')
		?.versions.at(-1)?.content;
	return content?.kind === 'taxRules' ? content.entries.map(over) : [];
};
/** The CA's other possible answer to D6.4: the transporter's own bill is paper enough. */
const billStandsIn = (entry: TaxRuleEntry): TaxRuleEntry =>
	entry.reverseCharge?.supplier === 'any'
		? { ...entry, reverseCharge: { ...entry.reverseCharge, registeredPaper: 'supplier_bill' } }
		: entry;

const write = (over: Partial<ExpenseBillWrite> = {}, line: object = {}): ExpenseBillWrite => ({
	supplierId: 'sup_carrier',
	billNumber: 'KC/118',
	billDate: '2026-11-20',
	locationId: 'loc_shop',
	lines: [
		{
			expenseLedgerId: 'led_freight',
			what: 'Lorry from Patna',
			sac: '996511',
			taxableINR: 10_000,
			gstRatePct: 0,
			credit: 'claim',
			blockedClause: '',
			reverseCharge: { ruleKey: 'goods_transport', reason: '' },
			...line,
		},
	],
	note: '',
	...over,
});
const stored = (over: Partial<ExpenseBill> = {}): ExpenseBill =>
	ExpenseBillSchema.parse({
		...write({}, { gstRatePct: 18, reverseCharge: null }),
		...expenseBillTotals(write({}, { gstRatePct: 18, reverseCharge: null }).lines, true),
		id: 'eb_1',
		number: 'EB/26-27/000003',
		status: 'posted',
		interState: true,
		voucherId: 'jv_1',
		postedAt: '2026-11-20T06:00:00.000Z',
		postedBy: null,
		createdAt: '2026-11-20T06:00:00.000Z',
		updatedAt: '2026-11-20T06:00:00.000Z',
		version: 2,
		...over,
	});

function build(o: { bill?: ExpenseBill; law?: (entry: TaxRuleEntry) => TaxRuleEntry; parts?: object } = {}) {
	const bills = new Map<string, ExpenseBill>(o.bill ? [[o.bill.id, o.bill]] : []);
	const invoices: SelfInvoice[] = [];
	const entries = listed(o.law ?? ((entry) => entry));
	const parts = {
		ledger: {
			post: vi.fn(async (_posting: object) => ({ id: 'jv_9' })),
			reverseByKey: vi.fn(async (_key: string, _undo: object) => ({ id: 'jv_10' })),
			voucherByKey: vi.fn(async (_key: string): Promise<object | null> => null),
			undoHold: vi.fn(async (): Promise<string | null> => null),
			undoByKeys: vi.fn(async (..._undo: unknown[]): Promise<{ id: string } | null> => ({ id: 'jv_undo' })),
			chart: async () => CHART,
			ledgerName: async (id: string | null) => (id ? `${id} by name` : null),
		},
		log: { append: vi.fn(async (..._entry: unknown[]) => undefined) },
	};
	const service = payingCash(
		Object.assign(
			new ExpenseBillsService(...([] as unknown as ConstructorParameters<typeof ExpenseBillsService>)),
			{
				...parts,
				bills: {
					get: async (id: string) => bills.get(id) ?? null,
					save: async (next: ExpenseBill, expected: number | null) => {
						const saved = { ...next, version: expected === null ? 0 : expected + 1 };
						bills.set(saved.id, saved);
						return saved;
					},
					list: async () => [...bills.values()],
				},
				suppliers: { findById: async (id: string) => (id === SUPPLIER.id ? SUPPLIER : null) },
				locations: { list: async () => PLACES },
				company: { listRegistrations: async () => REGISTRATIONS },
				numbers: {
					issue: async (kind: string) => (kind === 'selfInvoice' ? 'SI/26-27/000003' : 'EB/26-27/000003'),
					issueMoney: async () => ({
						number: 'SP/26-27/000011',
						paper: 'supplierPayment',
						gstRegistrationId: null,
					}),
					registrationAt: async () => 'reg_wb',
				},
				transactions: { withTransaction: (work: (context: object) => Promise<unknown>) => work(TX) },
				vouchers: { insert: async () => undefined },
				selfInvoices: {
					insert: async (invoice: SelfInvoice) => void invoices.push(invoice),
					get: async () => null,
				},
				templates: {
					ruleSetEntries: async () => [...GST_LAW.entries, ...LAW_YEARS.entries],
					rulesOn: async (_set: string, on: string) =>
						entriesInForce(entries, on).map((entry) => ({ entry, ref: { setCode: 'RS-RCM', version: 3 } })),
				},
				billRegister: OPEN_REGISTER,
				billTaxDay: STILL_TAX_DAY,
				...o.parts,
			},
		),
	) as unknown as ExpenseBillsService;
	return { service, bills, invoices, ...parts };
}
const without = (part: string, bill?: ExpenseBill) => build({ parts: { [part]: null }, ...(bill ? { bill } : {}) });

describe('the reverse-charge services asked about on a line', () => {
	it('come with the ledgers that book them and whether they count for any supplier, on the day and at the place', async () => {
		const routes = new ExpenseBillsController(build().service, {} as never);
		const { rules } = await routes.reverseChargeRules({ on: '2026-11-20', locationId: 'loc_shop' });
		expect(rules.find((rule) => rule.key === 'goods_transport')).toEqual({
			key: 'goods_transport',
			name: 'Goods transport agency',
			code: '996511',
			ratePercent: 5,
			ledgerIds: ['led_freight'],
			anySupplier: true,
		});
		expect(rules.find((rule) => rule.key === 'shop_rent')).toMatchObject({ ledgerIds: [], anySupplier: false });
	});

	it('are none where the business is on no scheme that day: no such place, no GSTIN, or terms not begun', async () => {
		const { service } = build();
		for (const locationId of ['loc_gone', 'loc_stall', 'loc_new'])
			expect(await service.reverseChargeRules({ on: '2026-11-20', locationId })).toEqual({ rules: [] });
	});
});

describe('a registered transporter’s bill, on which we pay the GST (NB-09)', () => {
	it('makes a self-invoice with its number, late by rule 47A’s days from the bill’s day', async () => {
		const s = build();
		const draft = await s.service.create(write({ billDate: '2026-10-01' }), NOW);
		expect(draft).toMatchObject({ totalINR: 10_000, igstINR: 500, reverseCharge: true });
		const posted = await s.service.post(draft.id, ca, NOW);
		expect(posted).toMatchObject({ status: 'posted', selfInvoiceNumber: 'SI/26-27/000003' });
		expect(s.invoices[0]).toMatchObject({
			number: 'SI/26-27/000003',
			supplierGstin: GSTIN,
			taxableINR: 10_000,
			igstINR: 500,
			taxOn: '2026-11-25',
			late: true,
		});
		// Billed before rule 47A began (1 November 2024): no last day, so never late.
		const old = build();
		const early = await old.service.create(write({ billDate: '2024-10-20' }), NOW);
		await old.service.post(early.id, ca, NOW);
		expect(old.invoices[0]?.late).toBe(false);
	});

	it('takes no number of ours where the supplier’s own bill is the paper: the record names it and is never late (D6.4)', async () => {
		const s = build({ law: billStandsIn });
		const draft = await s.service.create(write({ billDate: '2026-10-01' }), NOW);
		expect(await s.service.post(draft.id, ca, NOW)).toMatchObject({ selfInvoiceNumber: null });
		expect(s.invoices[0]).toMatchObject({ number: null, supplierBillNumber: 'KC/118', late: false, taxINR: 500 });
		expect(s.ledger.post).toHaveBeenLastCalledWith(
			expect.objectContaining({
				narration: 'Reverse charge on bill KC/118 · Kolkata Carriers · Goods transport agency',
				source: { type: 'selfInvoice', id: s.invoices[0]?.id, number: 'KC/118' },
			}),
			TX,
			'adm_ca',
		);
		// Cancelled, its tax goes back under the same name.
		const reasons = () => s.ledger.reverseByKey.mock.calls.map(([, undo]) => (undo as { reason: string }).reason);
		await s.service.cancel(draft.id, 'Billed twice', ca, NOW);
		expect(reasons().at(-1)).toBe('Cancelled reverse charge on bill KC/118: Billed twice');
	});

	it('is not cancelled once its tax is in a return already filed', async () => {
		const s = build();
		const draft = await s.service.create(write(), NOW);
		await s.service.post(draft.id, ca, NOW);
		s.ledger.undoHold.mockResolvedValueOnce('undo_gst_filed');
		await expect(s.service.cancel(draft.id, 'Billed twice', ca, NOW)).rejects.toMatchObject(
			refusal('expense_bill_self_invoice_filed'),
		);
		expect(s.ledger.reverseByKey).not.toHaveBeenCalled();
		expect(s.bills.get(draft.id)?.status).toBe('posted');
	});

	it('is not cancelled once it was paid first and its tax counted in that month’s filed return', async () => {
		const s = build();
		const draft = await s.service.create(write(), NOW);
		await s.service.post(draft.id, ca, NOW);
		Object.assign(s.service, { billTaxDay: { ...(STILL_TAX_DAY as object), inFiledReturn: async () => true } });
		await expect(s.service.cancel(draft.id, 'Billed twice', ca, NOW)).rejects.toMatchObject(
			refusal('expense_bill_self_invoice_filed'),
		);
		expect(s.ledger.reverseByKey).not.toHaveBeenCalled();
	});

	it('is not posted without the self-invoices, or when its supplier or its place is no longer there', async () => {
		const draft = async (s: ReturnType<typeof build>) => (await s.service.create(write(), NOW)).id;
		const none = without('selfInvoices');
		await expect(none.service.post(await draft(none), ca, NOW)).rejects.toMatchObject(
			refusal('self_invoices_unavailable'),
		);
		for (const parts of [
			{ suppliers: { findById: async () => null } },
			{ locations: { list: async () => PLACES.slice(1) } },
		]) {
			const s = build();
			const id = await draft(s);
			Object.assign(s.service, parts);
			await expect(s.service.post(id, ca, NOW)).rejects.toMatchObject(refusal('supplier_unknown'));
			expect([s.invoices, s.bills.get(id)?.status]).toEqual([[], 'draft']);
		}
	});
});

describe('an unregistered transporter of the shop’s own State', () => {
	const LOCAL = { ...SUPPLIER, id: 'sup_local', shortName: 'Barasat Lorry', gstin: null, stateCode: '19' };
	const local = () => build({ parts: { suppliers: { findById: async () => LOCAL } } });

	it('is taxed by us as CGST and SGST, and its self-invoice is cancelled with the bill under its number', async () => {
		const s = local();
		const draft = await s.service.create(write({ supplierId: 'sup_local' }), NOW);
		expect(draft).toMatchObject({ interState: false, cgstINR: 250, sgstINR: 250, igstINR: 0, totalINR: 10_000 });
		await s.service.post(draft.id, ca, NOW);
		expect(s.invoices[0]).toMatchObject({
			placeOfSupply: '19',
			interState: false,
			cgstINR: 250,
			sgstINR: 250,
			igstINR: 0,
			taxINR: 500,
			totalINR: 10_500,
		});
		expect(s.invoices[0]).not.toHaveProperty('supplierGstin');
		await s.service.cancel(draft.id, 'Billed twice', ca, NOW);
		expect(s.ledger.reverseByKey).toHaveBeenLastCalledWith(
			`selfInvoice:${s.invoices[0]?.id}`,
			expect.objectContaining({ reason: 'Cancelled self-invoice SI/26-27/000003: Billed twice' }),
			TX,
			'adm_ca',
		);
	});

	it('waits as a draft until the line is answered for, and is posted only then', async () => {
		const s = local();
		const draft = await s.service.create(write({ supplierId: 'sup_local' }, { reverseCharge: null }), NOW);
		await expect(s.service.post(draft.id, ca, NOW)).rejects.toMatchObject({
			response: {
				message: 'expense_bill_reverse_charge_ask',
				issues: [expect.objectContaining({ params: { what: 'Lorry from Patna' } })],
			},
		});
		expect([s.ledger.post.mock.calls, s.bills.get(draft.id)?.status]).toEqual([[], 'draft']);
		// A line goes by its own service code: one the list does not name asks nothing, even on the freight ledger.
		const packing = local();
		const line = { reverseCharge: null, sac: '998599', what: 'Folding and packing' };
		const plain = await packing.service.create(write({ supplierId: 'sup_local' }, line), NOW);
		expect(await packing.service.post(plain.id, ca, NOW)).toMatchObject({ status: 'posted', reverseCharge: false });
		expect(packing.invoices).toEqual([]);
	});
});

describe('a bill settled against what its supplier owes us', () => {
	const share = { setOffId: 'bso_1', number: 'SO/26-27/000002', date: '2026-11-22', amountINR: 500 };

	it('is cancelled only after that set-off is undone, said in its own words', async () => {
		const held = build({ bill: stored({ paidINR: 500, businessSetOffs: [share] } as never) });
		await expect(held.service.cancel('eb_1', 'Billed twice', ca, NOW)).rejects.toMatchObject(
			refusal('expense_bill_set_off'),
		);
		const undone = { on: '2026-11-23', reason: 'Wrong bill', at: NOW.toISOString(), by: null, number: null };
		const free = build({ bill: stored({ businessSetOffs: [{ ...share, undone }] } as never) });
		expect(await free.service.cancel('eb_1', 'Billed twice', ca, NOW)).toMatchObject({ status: 'cancelled' });
	});
});

describe('a supplier’s credit note undone (NB-01)', () => {
	const note = {
		id: 'ebcn_1',
		number: 'KC/CN/4',
		date: '2026-11-21',
		lines: [{ line: 0, taxableINR: 1_000 }],
		taxableINR: 1_000,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 180,
		blockedTaxINR: 0,
		totalINR: 1_180,
		journalVoucherId: 'jv_4',
	};
	const other = { ...note, id: 'ebcn_2', number: 'KC/CN/5', totalINR: 590 };
	const noted = (over: Partial<ExpenseBill> = {}) =>
		stored({ creditNotes: [note, other], creditedINR: 1_770, ...over } as never);
	const undo = (over: object = {}) => ({ version: 2, on: null, reason: 'Typed on the wrong bill', ...over }) as never;

	it('turns its entry round, moves it to the notes undone and has the bill owed that much more, through its route', async () => {
		const s = build({ bill: noted() });
		const back = await s.service.undoCreditNote('eb_1', 'ebcn_1', undo(), ca, NOW);
		expect(back.creditNotes?.map((n) => n.id)).toEqual(['ebcn_2']);
		expect(back.creditedINR).toBe(590);
		expect(back.creditNotesUndone).toEqual([
			{
				...note,
				undone: {
					on: '2026-11-25',
					reason: 'Typed on the wrong bill',
					at: NOW.toISOString(),
					by: 'adm_ca',
					voucherId: 'jv_undo',
				},
			},
		]);
		expect(s.ledger.undoByKeys).toHaveBeenCalledWith(
			['expenseBillCreditNote:ebcn_1'],
			{ on: '2026-11-25', reason: 'Credit note KC/CN/4 undone: Typed on the wrong bill' },
			TX,
			'adm_ca',
			true,
		);
		expect(s.log.append).toHaveBeenCalledWith(
			'adm_ca',
			'expenseBill.creditNote.undo',
			'expenseBill',
			'eb_1',
			[],
			{
				number: 'KC/CN/4',
				totalINR: 1_180,
				reason: 'Typed on the wrong bill',
			},
			TX,
		);
		// Pressed again: the bill as it stands, with nothing turned round a second time.
		const routes = new ExpenseBillsController(s.service, {} as never);
		expect(await routes.undoCreditNote('eb_1', 'ebcn_1', undo({ version: 3 }), ca)).toEqual(back);
		expect(s.ledger.undoByKeys).toHaveBeenCalledTimes(1);
		await expect(routes.undoCreditNote('eb_1', 'ebcn_9', undo({ version: 3 }), ca)).rejects.toMatchObject({
			status: 404,
			response: { message: 'expense_bill_note_not_found' },
		});
	});

	it('keeps the day chosen, for a note of before the books, on a bill that never kept what was credited', async () => {
		const undone = { on: '2026-11-22', reason: 'Not ours', at: NOW.toISOString(), by: null, voucherId: null };
		const { creditedINR: _none, ...older } = noted({ creditNotesUndone: [{ ...other, undone }] } as never);
		const s = build({ bill: older as ExpenseBill });
		s.ledger.undoByKeys.mockResolvedValueOnce(null);
		const back = await s.service.undoCreditNote('eb_1', 'ebcn_1', undo({ on: '2026-11-23' }), undefined, NOW);
		expect(back.creditedINR).toBe(0);
		expect(back.creditNotesUndone).toHaveLength(2);
		expect(back.creditNotesUndone?.[1]?.undone).toMatchObject({ on: '2026-11-23', by: null, voucherId: null });
		expect(s.ledger.undoByKeys.mock.calls[0]?.[4]).toBe(false);
	});

	it('waits for the bill as it is now, and for a month whose return is not filed; a bill with no note has none', async () => {
		const s = build({ bill: noted() });
		await expect(s.service.undoCreditNote('eb_1', 'ebcn_1', undo({ version: 1 }), ca, NOW)).rejects.toMatchObject({
			status: 409,
			response: { message: 'expense_bill_changed' },
		});
		s.ledger.undoHold.mockResolvedValueOnce('undo_gst_filed');
		await expect(s.service.undoCreditNote('eb_1', 'ebcn_1', undo(), ca, NOW)).rejects.toMatchObject(
			refusal('undo_gst_filed'),
		);
		expect(s.ledger.undoByKeys).not.toHaveBeenCalled();
		await expect(
			build({ bill: stored() }).service.undoCreditNote('eb_1', 'ebcn_1', undo(), ca, NOW),
		).rejects.toMatchObject(refusal('expense_bill_note_not_found'));
	});
});

describe('whether paying a bill sends money abroad (F-12)', () => {
	it('is read from the supplier’s own record, whatever the bill’s currency or state', async () => {
		const read = async (supplier: object | null, status: 'draft' | 'posted') =>
			(
				await build({
					bill: stored({ status }),
					parts: { suppliers: { findById: async () => supplier } },
				}).service.read('eb_1')
			).supplierAbroad;
		const abroad = { ...SUPPLIER, gstin: null, abroad: { countryCode: 'US', currency: 'INR' } };
		expect([await read(abroad, 'posted'), await read(abroad, 'draft')]).toEqual([true, true]);
		expect([await read(SUPPLIER, 'posted'), await read(null, 'posted')]).toEqual([false, false]);
	});
});

describe('a bill as its page reads it (A-21)', () => {
	const booked = async (vouchers: Record<string, object>, bill = stored()) => {
		const s = build({ bill });
		s.ledger.voucherByKey.mockImplementation(async (key: string) => vouchers[key] ?? null);
		return (await s.service.read('eb_1')).booked;
	};
	const [own, claim] = ['expenseBill:eb_1', 'expenseBill:eb_1:claim'];

	it('says the later day it is in the books, and the day its input tax was claimed while that claim stands', async () => {
		const later = { date: '2026-12-01', reversedById: null };
		const onDay = { date: '2026-11-20' };
		expect(await booked({ [own]: onDay })).toBeNull();
		expect(await booked({ [own]: later })).toEqual({ on: '2026-12-01', inputTaxClaimedOn: null });
		expect(await booked({ [own]: onDay, [claim]: later })).toEqual({
			on: '2026-11-20',
			inputTaxClaimedOn: '2026-12-01',
		});
		expect(await booked({ [own]: onDay, [claim]: { ...later, reversedById: 'jv_5' } })).toBeNull();
		expect(await booked({})).toBeNull();
		expect(await booked({ [own]: later }, stored({ status: 'draft' }))).toBeNull();
	});
});

describe('a bill or a payment in a shut month', () => {
	it('is booked on the open day accepted, each keeping its own day', async () => {
		const s = build();
		const draft = await s.service.create(write(), NOW);
		const posted = await s.service.post(draft.id, ca, NOW, { bookOn: '2026-12-01' });
		expect(s.ledger.post.mock.calls[0]?.[0]).toMatchObject({ date: '2026-11-20', late: { bookOn: '2026-12-01' } });
		const pay = {
			version: posted.version,
			amountINR: 10_000,
			paidOn: '2026-11-24',
			mode: 'bank_transfer',
			reference: 'NEFT 9',
			paidFromLedgerId: null,
			bookOn: '2026-12-01',
		};
		const { voucher } = await s.service.pay(draft.id, pay as never, ca, NOW);
		expect(voucher.date).toBe('2026-11-24');
		expect(s.ledger.post.mock.lastCall?.[0]).toMatchObject({
			date: '2026-11-24',
			late: { bookOn: '2026-12-01' },
		});
	});
});

describe('what a bill cannot do without', () => {
	it('refuses a total the books cannot hold on one entry, at Save (B-06)', async () => {
		const s = build();
		const huge = write({}, { taxableINR: 10_000_000_001, reverseCharge: null, gstRatePct: 0 });
		await expect(s.service.create(huge, NOW)).rejects.toMatchObject(refusal('expense_bill_too_large'));
		expect(s.bills.size).toBe(0);
	});

	it('names what is missing: the register of papers, the cash limit, the tax day, the asset register', async () => {
		await expect(without('billRegister').service.create(write(), NOW)).rejects.toMatchObject(
			refusal('bill_register_unavailable'),
		);
		const s = build();
		Object.assign(s.service, { cashPayments: null });
		await expect(s.service.paidFrom({ mode: 'cash', paidFromLedgerId: null }, ca)).rejects.toMatchObject(
			refusal('cash_limit_unavailable'),
		);
		const draft = await s.service.create(write(), NOW);
		await s.service.post(draft.id, ca, NOW);
		Object.assign(s.service, { billTaxDay: null });
		await expect(s.service.cancel(draft.id, 'Billed twice', ca, NOW)).rejects.toMatchObject(
			refusal('self_invoices_unavailable'),
		);
		const equipped = stored({ assets: [{ id: 'fa_1', tag: 'FA-1', line: 0 }] } as never);
		const noRegister = without('assets', equipped);
		await expect(noRegister.service.cancel('eb_1', 'Billed twice', ca, NOW)).rejects.toMatchObject(
			refusal('expense_bill_assets_unavailable'),
		);
		expect(noRegister.ledger.reverseByKey).not.toHaveBeenCalled();
	});
});
