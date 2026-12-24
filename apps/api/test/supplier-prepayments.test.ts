import 'reflect-metadata';

import type { ExpenseBill, PaymentVoucher, Supplier } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SupplierPrepaymentsController } from '../src/expense-bills/expense-bills';
import { prepaidPut, SupplierPrepaymentsService } from '../src/expense-bills/supplier-prepayments';
import { payingCash } from './cash-memory';

/** Brief 26 revision 10, H3: paying a supplier before their bill, chosen per supplier (R10-D3). */

const NOW = new Date('2026-11-30T06:30:00.000Z');
const SHIPROCKET = {
	id: 'sup_ship',
	legalName: 'Shiprocket Pvt Ltd',
	address: { line: 'Plot 7', city: 'Delhi', pin: '110020' },
	rechargeStyle: 'advance',
} as unknown as Supplier;
const MSG91 = {
	id: 'sup_msg',
	legalName: 'MSG91',
	address: { line: '', city: '', pin: '' },
	rechargeStyle: 'prepaid',
	usedUpLedgerId: 'led_sms',
	prepaidUses: [{ id: 'ppu_1', date: '2026-10-31', amountINR: 1_000, note: 'Oct', journalVoucherId: 'jv_old' }],
} as unknown as Supplier;
const CHART = {
	ledgers: [
		{ id: 'led_prepaid', active: true, roles: ['prepaid_expenses'] },
		{ id: 'led_off', active: false, roles: ['prepaid_expenses'] },
	],
};
const bill = (over: Partial<ExpenseBill> = {}): ExpenseBill =>
	({
		id: 'eb_1',
		number: 'EB/26-27/000041',
		billNumber: 'SR/NOV/1123',
		supplierId: 'sup_ship',
		supplierName: 'Shiprocket',
		billDate: '2026-11-25',
		locationId: 'loc_b',
		status: 'posted',
		version: 2,
		totalINR: 16_520,
		paidINR: 0,
		lines: [],
		...over,
	}) as unknown as ExpenseBill;
const advance = (id: string, amountINR: number, status: PaymentVoucher['status'] = 'paid') =>
	({
		id,
		number: `PV/${id}`,
		date: '2026-11-02',
		amountINR,
		status,
		against: { kind: 'supplierAdvance', id: 'sup_ship', number: `PV/${id}`, detail: 'advance' },
	}) as unknown as PaymentVoucher;

type PrepaidUse = NonNullable<Supplier['prepaidUses']>[number];

function setup(
	options: {
		suppliers?: Record<string, Supplier>;
		bills?: ExpenseBill[];
		vouchers?: PaymentVoucher[];
		chart?: typeof CHART;
		noLocation?: boolean;
	} = {},
) {
	const uses: PrepaidUse[] = [];
	const suppliers = {
		findById: vi.fn(
			async (id: string) => (options.suppliers ?? { sup_ship: SHIPROCKET, sup_msg: MSG91 })[id] ?? null,
		),
		claimPrepayments: vi.fn(async () => undefined),
		addPrepaidUse: vi.fn(async (_id: string, use: PrepaidUse) => void uses.push(use)),
	};
	const bills = {
		list: vi.fn(async () => options.bills ?? []),
		get: vi.fn(async (id: string) => (options.bills ?? []).find((b) => b.id === id) ?? null),
		save: vi.fn(async (next: ExpenseBill, _expected: number, _context?: unknown) => next),
	};
	const vouchers = {
		get: vi.fn(async (id: string) => (options.vouchers ?? []).find((v) => v.id === id) ?? null),
		insert: vi.fn(async () => undefined),
		forSupplier: vi.fn(async () => options.vouchers ?? []),
	};
	const locations = {
		list: async () =>
			options.noLocation
				? []
				: [{ id: 'loc_b', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' }],
	};
	const ledger = {
		post: vi.fn(async (_request: { lines: unknown[] }, _context: unknown, _by: string | null) => ({ id: 'jv_1' })),
		ensureRoleLedger: vi.fn(async (role: string) => `led_${role}`),
		chart: async () => options.chart ?? CHART,
	};
	const numbers = {
		issueMoney: vi.fn(async () => ({
			number: 'PV/26-27/000020',
			paper: 'supplierPayment',
			gstRegistrationId: null,
		})),
	};
	const transactions = { withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({}) };
	const log = { append: vi.fn(async () => undefined) };
	const service = payingCash(
		new SupplierPrepaymentsService(
			suppliers as never,
			bills as never,
			vouchers as never,
			locations as never,
			ledger as never,
			numbers as never,
			transactions as never,
			log as never,
		),
	);
	return { service, suppliers, bills, vouchers, ledger, log, uses };
}

const principal = { userId: 'adm_1', permissions: [] } as never;
const pay = {
	amountINR: 20_000,
	paidOn: '2026-11-02',
	mode: 'upi' as const,
	reference: 'UTR9',
	paidFromLedgerId: null,
	requestKey: 'advance-1',
};

describe('the supplier page’s money paid before their bills', () => {
	it('holds what advances paid in less what bills were set against, and what is still prepaid', async () => {
		const { service } = setup({
			vouchers: [
				advance('a1', 20_000),
				advance('a2', 5_000, 'cancelled'),
				{ against: { kind: 'expenseBill' } } as never,
			],
			bills: [
				bill({ setOffs: [{ date: '2026-11-30', amountINR: 16_520, journalVoucherId: 'jv_s' }] }),
				bill({ id: 'eb_2', number: null, billNumber: 'SR/2' }),
			],
		});
		expect(await service.view('sup_ship')).toEqual({
			advanceHeldINR: 3_480,
			advances: [
				{ voucherId: 'a1', number: 'PV/a1', date: '2026-11-02', amountINR: 20_000, status: 'paid' },
				{ voucherId: 'a2', number: 'PV/a2', date: '2026-11-02', amountINR: 5_000, status: 'cancelled' },
			],
			setOffs: [{ billId: 'eb_1', billNumber: 'EB/26-27/000041', date: '2026-11-30', amountINR: 16_520 }],
			prepaidLedgerId: 'led_prepaid',
			prepaidINR: 0,
			used: [],
		});
		const prepaid = setup({
			bills: [
				bill({
					supplierId: 'sup_msg',
					lines: [
						{ expenseLedgerId: 'led_prepaid', taxableINR: 10_000, gstRatePct: 18, credit: 'claim' },
						{ expenseLedgerId: 'led_prepaid', taxableINR: 100, gstRatePct: 18, credit: 'blocked' },
						{ expenseLedgerId: 'led_other', taxableINR: 500, gstRatePct: 18, credit: 'claim' },
					] as never,
				}),
			],
			chart: { ledgers: [] },
		});
		expect(await prepaid.service.view('sup_msg')).toMatchObject({ prepaidLedgerId: null, prepaidINR: -1_000 });
		await expect(setup().service.view('sup_gone')).rejects.toThrow('supplier_unknown');
	});

	it('puts a recharge billed at once into Prepaid expenses, with any tax kept in its cost', () => {
		const lines = [
			{ expenseLedgerId: 'led_prepaid', taxableINR: 10_000, gstRatePct: 18, credit: 'claim' },
			{ expenseLedgerId: 'led_prepaid', taxableINR: 100, gstRatePct: 18, credit: 'blocked' },
			{ expenseLedgerId: 'led_other', taxableINR: 500, gstRatePct: 18, credit: 'claim' },
		];
		expect(prepaidPut([bill({ lines: lines as never })], 'led_prepaid')).toBe(10_118);
		// Their credit notes take off what they credited on those lines (H4), the blocked tax with it.
		const noted = {
			lines: lines as never,
			creditNotes: [
				{ lines: [{ line: 0, taxableINR: 1_000 }] },
				{
					lines: [
						{ line: 1, taxableINR: 50 },
						{ line: 2, taxableINR: 500 },
					],
				},
			],
		};
		expect(prepaidPut([noted], 'led_prepaid')).toBe(9_059);
	});
});

describe('Pay in advance', () => {
	it('issues a payment voucher to Advances to suppliers from the bank, and logs it', async () => {
		const { service, ledger, vouchers, log } = setup();
		const voucher = await service.payAdvance('sup_ship', pay, { id: 'led_hdfc' }, principal, NOW);
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'advances_to_suppliers',
			'Advances to suppliers',
			'loans_and_advances',
			'adm_1',
		);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			date: '2026-11-02',
			lines: [
				{ ledger: { id: 'led_advances_to_suppliers' }, debitPaise: 2_000_000, locationId: 'loc_b' },
				{ ledger: { id: 'led_hdfc' }, creditPaise: 2_000_000, locationId: 'loc_b' },
			],
			source: { type: 'paymentVoucher', number: 'PV/26-27/000020' },
		});
		expect(voucher).toMatchObject({
			number: 'PV/26-27/000020',
			supplierId: 'sup_ship',
			payeeAddress: 'Plot 7, Delhi 110020',
			against: { kind: 'supplierAdvance', id: 'sup_ship', detail: 'advance' },
			paidFromLedgerId: 'led_hdfc',
			journalVoucherId: 'jv_1',
			status: 'paid',
		});
		expect(vouchers.insert).toHaveBeenCalled();
		expect(log.append).toHaveBeenCalledWith('adm_1', 'paymentVoucher.advance', 'paymentVoucher', voucher.id, [], {
			number: 'PV/26-27/000020',
			supplier: 'Shiprocket Pvt Ltd',
			amountINR: 20_000,
		});
		const cash = await service.payAdvance('sup_msg', { ...pay, mode: 'cash' }, { role: 'cash' }, undefined, NOW);
		expect([cash.payeeAddress, cash.paidFromLedgerId, cash.createdBy]).toEqual(['', null, null]);
	});

	it('answers the same form sent again with the first voucher, and refuses it with other details', async () => {
		const first = {
			...advance('pv_advance-1', 20_000),
			supplierId: 'sup_ship',
			mode: 'upi',
			reference: 'UTR9',
			paidFromLedgerId: 'led_hdfc',
		} as PaymentVoucher;
		const { service, ledger, vouchers, suppliers, log } = setup({ vouchers: [first] });
		const again = (over: Partial<typeof pay> = {}, from: { id: string } | { role: string } = { id: 'led_hdfc' }) =>
			service.payAdvance('sup_ship', { ...pay, ...over }, from, principal, NOW);
		expect(await again()).toBe(first);
		expect(suppliers.claimPrepayments).toHaveBeenCalledWith('sup_ship', {});
		for (const changed of [
			again({ amountINR: 25_000 }),
			again({ paidOn: '2026-11-03' }),
			again({ reference: null as never }),
			again({}, { role: 'cash' }),
			service.payAdvance('sup_msg', pay, { id: 'led_hdfc' }, principal, NOW),
		])
			await expect(changed).rejects.toThrow('supplier_advance_already_booked');
		expect([ledger.post, vouchers.insert, log.append].map((made) => made.mock.calls.length)).toEqual([0, 0, 0]);
	});

	it('refuses a payment dated ahead, an unknown supplier, and books with no stock location', async () => {
		await expect(
			setup().service.payAdvance('sup_ship', { ...pay, paidOn: '2026-12-01' }, { role: 'cash' }, principal, NOW),
		).rejects.toThrow('paid_in_future');
		await expect(setup().service.payAdvance('sup_gone', pay, { role: 'cash' }, principal, NOW)).rejects.toThrow(
			'supplier_unknown',
		);
		await expect(
			setup({ noLocation: true }).service.payAdvance('sup_ship', pay, { role: 'cash' }, principal, NOW),
		).rejects.toThrow('books_need_a_location');
	});
});

describe('Set against the advance', () => {
	const held = { vouchers: [advance('a1', 20_000)], bills: [bill()] };

	it('settles the bill from the advance held and keeps the set-off on it', async () => {
		const { service, ledger, bills, log } = setup(held);
		const saved = await service.setOff(
			'eb_1',
			{ amountINR: 16_520, date: '2026-11-30', version: 2 },
			principal,
			NOW,
		);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			lines: [
				{ ledger: { role: 'creditors_control' }, debitPaise: 1_652_000, locationId: 'loc_b' },
				{ ledger: { id: 'led_advances_to_suppliers' }, creditPaise: 1_652_000, locationId: 'loc_b' },
			],
			source: { type: 'advanceSetOff', id: 'eb_1', number: 'EB/26-27/000041' },
		});
		expect(saved).toMatchObject({
			paidINR: 16_520,
			setOffs: [{ date: '2026-11-30', amountINR: 16_520, journalVoucherId: 'jv_1' }],
		});
		expect(bills.save.mock.calls[0]?.[1]).toBe(2);
		expect(log.append).toHaveBeenCalledWith('adm_1', 'expenseBill.setOff', 'expenseBill', 'eb_1', [], {
			number: 'EB/26-27/000041',
			amountINR: 16_520,
		});
		// A bill set against before keeps its earlier set-offs; an unnumbered bill's own number is used.
		const again = setup({
			...held,
			bills: [
				bill({
					number: null,
					setOffs: [{ date: '2026-11-26', amountINR: 1, journalVoucherId: 'jv_0' }],
				}),
			],
		});
		const twice = await again.service.setOff(
			'eb_1',
			{ amountINR: 10, date: '2026-11-30', version: 2 },
			undefined,
			NOW,
		);
		expect(twice.setOffs).toHaveLength(2);
	});

	it('refuses what can’t be set off', async () => {
		const attempt = (over: Partial<ExpenseBill>, write = {}) =>
			setup({ ...held, bills: [bill(over)] }).service.setOff(
				'eb_1',
				{ amountINR: 100, date: '2026-11-30', version: 2, ...write },
				principal,
				NOW,
			);
		await expect(
			setup().service.setOff('eb_9', { amountINR: 1, date: '2026-11-30', version: 0 }, principal, NOW),
		).rejects.toThrow('expense_bill_not_found');
		await expect(attempt({ status: 'draft' })).rejects.toThrow('expense_bill_not_posted');
		await expect(attempt({}, { version: 1 })).rejects.toThrow('expense_bill_changed');
		await expect(attempt({}, { amountINR: 16_521 })).rejects.toThrow('overpayment');
		await expect(attempt({}, { date: '2026-12-01' })).rejects.toThrow('paid_in_future');
		await expect(attempt({}, { date: '2026-11-24' })).rejects.toThrow('expense_bill_paid_before_bill');
		await expect(attempt({}, { amountINR: 16_000 }).catch(() => null)).resolves.not.toBeNull();
		const short = setup({ vouchers: [advance('a1', 50)], bills: [bill()] });
		await expect(
			short.service.setOff('eb_1', { amountINR: 100, date: '2026-11-30', version: 2 }, principal, NOW),
		).rejects.toThrow('expense_bill_advance_short');
	});
});

describe('Used this month', () => {
	const recharge = {
		bills: [
			bill({
				supplierId: 'sup_msg',
				lines: [
					{ expenseLedgerId: 'led_prepaid', taxableINR: 10_000, gstRatePct: 18, credit: 'claim' },
				] as never,
			}),
		],
	};

	it('moves what was used to the supplier’s expense ledger and keeps the use on the supplier', async () => {
		const { service, ledger, uses, log } = setup(recharge);
		const view = await service.useUp(
			'sup_msg',
			{ amountINR: 3_250, date: '2026-11-30', note: 'Nov', requestKey: 'november-1' },
			principal,
			NOW,
		);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			narration: 'Used this month · MSG91 · Nov',
			lines: [
				{ ledger: { id: 'led_sms' }, debitPaise: 325_000, locationId: 'loc_b' },
				{ ledger: { id: 'led_prepaid' }, creditPaise: 325_000, locationId: 'loc_b' },
			],
			source: { type: 'prepaidUse' },
		});
		// Added beside the uses already there, never the supplier saved whole.
		expect(uses).toEqual([
			{ id: 'ppu_november-1', date: '2026-11-30', amountINR: 3_250, note: 'Nov', journalVoucherId: 'jv_1' },
		]);
		expect(log.append).toHaveBeenCalledWith('adm_1', 'supplier.prepaidUse', 'supplier', 'sup_msg', [], {
			amountINR: 3_250,
		});
		expect(view.prepaidLedgerId).toBe('led_prepaid');
		// No note, no prepaid uses before, and nobody signed in.
		const fresh = setup({ ...recharge, suppliers: { sup_msg: { ...MSG91, prepaidUses: undefined } as Supplier } });
		await fresh.service.useUp(
			'sup_msg',
			{ amountINR: 1, date: '2026-11-30', note: '', requestKey: 'november-2' },
			undefined,
			NOW,
		);
		expect(fresh.ledger.post.mock.calls[0]?.[0]).toMatchObject({ narration: 'Used this month · MSG91' });
		expect(fresh.uses).toHaveLength(1);
	});

	it('books one use for one form sent twice, and refuses it with other details', async () => {
		const booked = {
			id: 'ppu_november-1',
			date: '2026-11-30',
			amountINR: 100,
			note: 'Nov',
			journalVoucherId: 'jv',
		};
		const { service, ledger, uses } = setup({
			...recharge,
			suppliers: { sup_msg: { ...MSG91, prepaidUses: [booked] } as Supplier },
		});
		const again = (over: Partial<typeof booked> = {}) =>
			service.useUp(
				'sup_msg',
				{ amountINR: 100, date: '2026-11-30', note: 'Nov', requestKey: 'november-1', ...over },
				principal,
				NOW,
			);
		expect((await again()).used).toEqual([booked]);
		for (const changed of [{ amountINR: 90 }, { date: '2026-11-29' }, { note: '' }])
			await expect(again(changed)).rejects.toThrow('supplier_prepaid_already_used');
		expect([ledger.post.mock.calls.length, uses.length]).toEqual([0, 0]);
	});

	it('refuses a supplier not billed at recharge, a day ahead, or more than is still prepaid', async () => {
		const use = { amountINR: 100, date: '2026-11-30', note: '', requestKey: 'november-3' };
		await expect(setup(recharge).service.useUp('sup_ship', use, principal, NOW)).rejects.toThrow(
			'supplier_not_prepaid',
		);
		const noLedger = setup({ ...recharge, suppliers: { sup_msg: { ...MSG91, usedUpLedgerId: null } as Supplier } });
		await expect(noLedger.service.useUp('sup_msg', use, principal, NOW)).rejects.toThrow('supplier_not_prepaid');
		await expect(
			setup(recharge).service.useUp('sup_msg', { ...use, date: '2026-12-01' }, principal, NOW),
		).rejects.toThrow('paid_in_future');
		await expect(
			setup(recharge).service.useUp('sup_msg', { ...use, amountINR: 9_001 }, principal, NOW),
		).rejects.toThrow('supplier_prepaid_short');
		await expect(
			setup({ ...recharge, chart: { ledgers: [] } }).service.useUp('sup_msg', use, principal, NOW),
		).rejects.toThrow('supplier_prepaid_short');
	});
});

describe('the supplier prepayment routes', () => {
	it('hand each call on, with the bank or cash the advance leaves from', async () => {
		const prepayments = {
			view: vi.fn(async () => 'view'),
			payAdvance: vi.fn(async () => 'paid'),
			useUp: vi.fn(async () => 'used'),
		};
		const bills = { paidFrom: vi.fn(async () => ({ id: 'led_hdfc' })) };
		const routes = new SupplierPrepaymentsController(prepayments as never, bills as never);
		expect(await routes.view('sup_ship')).toBe('view');
		expect(await routes.advance('sup_ship', pay, principal)).toBe('paid');
		expect(prepayments.payAdvance).toHaveBeenCalledWith('sup_ship', pay, { id: 'led_hdfc' }, principal);
		const use = { amountINR: 1, date: '2026-11-30', note: '', requestKey: 'november-4' };
		expect(await routes.useUp('sup_msg', use, principal)).toBe('used');
		expect(prepayments.useUp).toHaveBeenCalledWith('sup_msg', use, principal);
		expect(Reflect.getMetadata('path', SupplierPrepaymentsController)).toBe('admin/suppliers');
	});
});
