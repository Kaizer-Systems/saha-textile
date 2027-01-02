import type { PaymentVoucher, RcmChoice, SelfInvoice, TdsDeduction } from '@saha-textile/contracts';
import { GST_LAW } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { paymentVoucherData, selfInvoiceData } from '../src/documents/self-invoice-print';
import { SelfInvoicesController } from '../src/self-invoices/self-invoices.controller';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { payingCash } from './cash-memory';

/**
 * Self-invoices where the supplier is registered for GST (NB-09, D6.4), where one for the same month stands already
 * (numbering review, 23 Dec 2026), and payments of a shut month, or cancelled while a bill takes the money. Rent of
 * ₹30,000 at 18% in November 2026, made on 21 November.
 */

const NOW = new Date('2026-11-21T06:30:00.000Z');
const owner = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;
const GSTIN = '10AABCK1234L1Z5';
const choice = (over: Partial<RcmChoice> = {}): RcmChoice => ({
	templateCode: 'RS-RCM',
	templateVersion: 3,
	key: 'goods_transport',
	name: 'Goods transport agency',
	code: '996511',
	ratePercent: 5,
	expenseRole: 'freight_inward',
	source: '13/2017',
	...over,
});
const supplier = (id: string, gstin: string | null) => ({
	id,
	legalName: id === 'sup_carrier' ? 'Kolkata Carriers' : 'Bose Properties',
	gstin,
	// Where its office is: a registered supplier's GSTIN, of another State here, says where it supplies from.
	stateCode: '19',
	active: true,
	address: { line: 'Strand Road', city: 'Kolkata', pin: '700001' },
});
const SUPPLIERS = [supplier('sup_bose', null), supplier('sup_carrier', GSTIN)];

function build(over: { choices?: RcmChoice[]; heldINR?: number[]; reversal?: { id: string } | null } = {}) {
	const invoices = new Map<string, SelfInvoice>();
	const vouchers = new Map<string, PaymentVoucher>();
	const parts = {
		log: { append: vi.fn(async (..._entry: unknown[]) => undefined) },
		ledger: {
			post: vi.fn(async (_posting: object) => ({ id: 'jv_1' })),
			reverseByKey: vi.fn(async () => (over.reversal === undefined ? { id: 'jv_back' } : over.reversal)),
			isSuperAdmin: async () => true,
			ledgerName: async (id: string | null) => (id ? `${id} by name` : null),
			chart: async () => ({
				groups: [{ id: 'g_bank', systemKey: 'bank_accounts', roles: [], parentId: null }],
				ledgers: [{ id: 'led_hdfc', groupId: 'g_bank', active: true, systemKey: null, roles: [] }],
			}),
		},
		suppliers: {
			findById: async (id: string) => SUPPLIERS.find((s) => s.id === id) ?? null,
			list: async () => ({ items: SUPPLIERS, total: SUPPLIERS.length }),
			claimPrepayments: vi.fn(async () => undefined),
		},
	};
	const held = [...(over.heldINR ?? [])];
	const service = payingCash(
		Object.assign(
			new SelfInvoicesService(...([] as unknown as ConstructorParameters<typeof SelfInvoicesService>)),
			{
				...parts,
				invoices: {
					get: async (id: string) => invoices.get(id) ?? null,
					insert: async (invoice: SelfInvoice) => void invoices.set(invoice.id, invoice),
					save: async (invoice: SelfInvoice, expected: number) => {
						const next = { ...invoice, version: expected + 1 };
						invoices.set(invoice.id, next);
						return next;
					},
					forSupplier: async (id: string) => [...invoices.values()].filter((one) => one.supplierId === id),
				},
				vouchers: {
					get: async (id: string) => vouchers.get(id) ?? null,
					insert: async (voucher: PaymentVoucher) => void vouchers.set(voucher.id, voucher),
					cancel: async (voucher: PaymentVoucher) => void vouchers.set(voucher.id, voucher),
					forDocument: async () => [...vouchers.values()],
				},
				company: { getRegistration: async (id: string) => ({ id, gstin: '19DBYPS6736R1ZZ' }) },
				locationRepo: {
					list: async () =>
						['loc_shop', 'loc_store'].map((id) => ({ id, active: true, gstRegistrationId: id })),
				},
				locations: { scope: async () => ({ all: true, ids: [], current: null }) },
				filings: { list: async () => [] },
				tx: { withTransaction: (work: (context: object) => Promise<unknown>) => work({}) },
				numbers: {
					issue: async () => `SI/26-27/00000${invoices.size}`,
					issueMoney: async () => ({
						number: `PV/26-27/00000${vouchers.size + 1}`,
						paper: 'paymentVoucher',
						gstRegistrationId: 'reg_wb',
					}),
					registrationAt: async (id: string) => id,
				},
				templates: {
					rcmChoices: async () => over.choices ?? [choice({ supplier: 'any' })],
					ruleSetEntries: async () => GST_LAW.entries,
				},
				periods: { list: async () => [] },
				// What the supplier holds of ours, read before the cancelling and again once it has the money to itself.
				paidAhead: { of: async () => ({ heldINR: held.length > 1 ? held.shift() : (held[0] ?? 0) }) },
			},
		),
	) as unknown as SelfInvoicesService;
	return { service, invoices, vouchers, ...parts };
}
const write = (over: Record<string, unknown> = {}) =>
	({
		supplierId: 'sup_carrier',
		ruleKey: 'goods_transport',
		forMonth: '2026-11',
		receivedOn: '2026-11-05',
		taxableINR: 30_000,
		locationId: 'loc_shop',
		version: null,
		...over,
	}) as never;
const pay = (over: Record<string, unknown> = {}) =>
	({
		amountINR: 10_000,
		paidOn: '2026-11-20',
		mode: 'bank_transfer',
		reference: 'NEFT 7712',
		paidFromLedgerId: null,
		version: 1,
		tds: null,
		...over,
	}) as never;
const issued = async (s: ReturnType<typeof build>, over: Record<string, unknown> = {}) => {
	const draft = await s.service.create(write(over), owner, NOW);
	return s.service.issue(draft.id, draft.version, owner, NOW);
};

describe('a supplier registered for GST whose service we pay the tax on (NB-09)', () => {
	it('is offered, from the State of its GSTIN, only while its own bill does not stand in for the self-invoice', async () => {
		const bose = { id: 'sup_bose', name: 'Bose Properties', stateCode: '19' };
		const carrier = { id: 'sup_carrier', name: 'Kolkata Carriers', stateCode: '10', registered: true };
		const offered = async (...choices: RcmChoice[]) =>
			(await build({ choices }).service.form('2026-11-05', owner, 'loc_shop')).suppliers;
		expect(await offered(choice({ supplier: 'any' }))).toEqual([bose, carrier]);
		expect(await offered(choice({ supplier: 'any', registeredPaper: 'supplier_bill' }))).toEqual([bose]);
		expect(await offered(choice({ supplier: 'unregistered' } as never))).toEqual([bose]);
	});

	it('keeps its GSTIN on the draft, with IGST from another State, and the draft’s own location when none is named', async () => {
		const s = build();
		const draft = await s.service.create(write({ locationId: 'loc_store' }), owner, NOW);
		expect(draft).toMatchObject({ supplierGstin: GSTIN, interState: true, igstINR: 1_500, cgstINR: 0 });
		const saved = await s.service.save(draft.id, write({ locationId: undefined, taxableINR: 20_000 }), owner, NOW);
		expect([saved.locationId, saved.taxINR]).toEqual(['loc_store', 1_000]);
	});

	it('prints its GSTIN, and that the buyer pays the tax whoever supplies the service', async () => {
		const s = build();
		const seller = { name: 'Saha Textile', lines: [] };
		const { rateLines: _none, ...invoice } = await issued(s);
		const printed = selfInvoiceData(invoice as SelfInvoice, seller);
		expect(printed.parties['supplier']).toEqual({
			heading: 'Supplier',
			lines: ['Kolkata Carriers', 'Strand Road, Kolkata 700001', `GSTIN ${GSTIN}`],
		});
		expect(printed.values['rcmNote']).toBe(
			'Tax payable on reverse charge: Yes. The buyer pays the tax on this service whoever supplies it.',
		);
	});
});

describe('a second self-invoice of the same supplier, service and month', () => {
	it('waits for the reason it is a supply of its own, which the edit log keeps with the first one’s number', async () => {
		const s = build();
		const first = await issued(s);
		const draft = await s.service.create(write({ taxableINR: 12_000 }), owner, NOW);
		await expect(s.service.issue(draft.id, draft.version, owner, NOW)).rejects.toMatchObject({
			status: 409,
			response: {
				message: 'self_invoice_same_month',
				issues: [{ params: { number: first.number, month: '2026-11' } }],
			},
		});
		expect(s.invoices.get(draft.id)?.status).toBe('draft');
		const second = await s.service.issue(draft.id, draft.version, owner, NOW, 'The second lorry of the month');
		expect(second.status).toBe('issued');
		expect(s.log.append).toHaveBeenLastCalledWith(
			'adm_owner',
			'selfInvoice.issue',
			'selfInvoice',
			draft.id,
			[],
			{
				number: second.number,
				late: false,
				besides: first.number,
				reason: 'The second lorry of the month',
			},
			{},
		);
		// A new one, made and issued in one step, is asked the same and goes with the same reason.
		await expect(s.service.createIssued(write({ taxableINR: 9_000 }), owner, NOW)).rejects.toMatchObject({
			status: 409,
			response: { message: 'self_invoice_same_month', issues: [{ params: { month: '2026-11' } }] },
		});
		const sameMonthReason = 'The third lorry of the month';
		const third = await s.service.createIssued(write({ taxableINR: 9_000, sameMonthReason }), owner, NOW);
		expect(third).toMatchObject({ status: 'issued', taxableINR: 9_000 });
		expect(s.log.append).toHaveBeenLastCalledWith(
			'adm_owner',
			'selfInvoice.issue',
			'selfInvoice',
			third.id,
			[],
			expect.objectContaining({ reason: sameMonthReason }),
			{},
		);
		// Another month's is a supply of its own without a word.
		expect((await issued(s, { forMonth: '2026-10' })).status).toBe('issued');
	});
});

describe('paying a self-invoice', () => {
	it('keeps the day the money left, its entry booked on the open day accepted for a shut month', async () => {
		const s = build();
		const invoice = await issued(s);
		const { voucher } = await s.service.pay(invoice.id, pay({ bookOn: '2026-12-01' }), owner, NOW);
		expect(voucher.date).toBe('2026-11-20');
		expect(s.ledger.post).toHaveBeenLastCalledWith(
			expect.objectContaining({ date: '2026-11-20', late: { bookOn: '2026-12-01' } }),
			{},
			'adm_owner',
		);
	});

	it('refuses cash where the day’s limit cannot be checked', async () => {
		const s = build();
		const invoice = await issued(s);
		Object.assign(s.service, { cashPayments: null });
		await expect(s.service.pay(invoice.id, pay({ mode: 'cash' }), owner, NOW)).rejects.toMatchObject({
			status: 400,
			response: { message: 'cash_limit_unavailable' },
		});
		expect(s.vouchers.size).toBe(0);
	});
});

describe('cancelling a payment voucher', () => {
	it('puts the tax back on the self-invoice’s own day, for one from before that day was kept, posted or not', async () => {
		const s = build({ reversal: null });
		const invoice = await issued(s);
		const { voucher } = await s.service.pay(invoice.id, pay(), owner, NOW);
		const { taxOn: _before, ...older } = s.invoices.get(invoice.id) as SelfInvoice;
		s.invoices.set(invoice.id, older as SelfInvoice);
		const back = await s.service.cancelPaymentVoucher(voucher.id, { reason: 'Wrong bank' } as never, owner, NOW);
		expect([back.status, back.reversalVoucherId]).toEqual(['cancelled', null]);
		expect(s.invoices.get(invoice.id)).toMatchObject({ paidINR: 0, taxOn: '2026-11-21' });
	});

	it('leaves money paid ahead that a bill took at the same moment', async () => {
		const s = build({ heldINR: [5_000, 2_000] });
		const advance = {
			id: 'pv_adv',
			number: 'PV/26-27/000009',
			status: 'paid',
			supplierId: 'sup_bose',
			against: { kind: 'supplierAdvance', id: 'sup_bose', number: null },
			mode: 'bank_transfer',
			date: '2026-11-10',
			amountINR: 5_000,
			tdsINR: 0,
		} as unknown as PaymentVoucher;
		s.vouchers.set(advance.id, advance);
		await expect(
			s.service.cancelPaymentVoucher('pv_adv', { reason: 'Paid twice' } as never, owner, NOW),
		).rejects.toMatchObject({ status: 409, response: { message: 'payment_voucher_advance_used' } });
		expect(s.suppliers.claimPrepayments).toHaveBeenCalledWith('sup_bose', {});
		expect(s.ledger.reverseByKey).not.toHaveBeenCalled();
		expect(s.vouchers.get('pv_adv')?.status).toBe('paid');
	});
});

describe('the papers', () => {
	const voucher = {
		number: 'PV/26-27/000001',
		date: '2026-11-18',
		createdAt: '2026-11-21T06:30:00.000Z',
		against: { kind: 'selfInvoice', id: 'si_1', number: 'SI/26-27/000001' },
		amountINR: 9_000,
		mode: 'upi',
		reference: null,
		reverseChargeTaxINR: null,
		payeeName: 'Bose Properties',
		payeeAddress: '',
	} as unknown as PaymentVoucher;

	it('a voucher from before the two papers were split is a payment voucher, with the day it was paid beside its own', () => {
		const seller = { name: 'Saha Textile', lines: [] };
		const tds = { amountINR: 1_000, code: '194I', name: 'Rent', ratePercent: 10, baseINR: 10_000 } as TdsDeduction;
		const printed = paymentVoucherData(voucher, seller, tds);
		expect(printed.title).toBe('Payment voucher');
		expect(printed.values['date']).toBe('21 Nov 2026 (paid on 18 Nov 2026)');
		expect(printed.values['tdsDeducted']).toBe('₹1,000.00 · s.194I Rent (10%) on ₹10,000.00');
		const sameDay = { ...voucher, date: '2026-11-21' };
		expect(paymentVoucherData(sameDay, seller).values['date']).toBe('21 Nov 2026');
	});

	it('there is no self-invoice to print where the supplier’s own bill is the paper (D6.4)', async () => {
		const printed = vi.fn();
		const routes = new SelfInvoicesController(
			{ get: async () => ({ id: 'si_1', supplierBillNumber: 'KC/118' }), printed } as never,
			{} as never,
			{} as never,
		);
		await expect(routes.pdf('si_1', {} as never, owner)).rejects.toMatchObject({
			status: 409,
			response: { message: 'self_invoice_on_supplier_bill' },
		});
		expect(printed).not.toHaveBeenCalled();
	});
});
