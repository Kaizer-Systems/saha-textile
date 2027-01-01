import 'reflect-metadata';

import type { FeeInvoice, FeeInvoiceWrite, PaymentMethodNode, Settlement } from '@saha-textile/contracts';
import { type BankChargesBooked, GST_LAW, LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { bookedFrom, FeeInvoicesController, FeeInvoicesService, monthDays } from '../src/expense-bills/fee-invoices';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('accounts_problem_', 'undo_problem_');

import { dayChecks, dayRefusal } from './day-checks';

/** Brief 26 revision 10, H8: a provider's monthly fee invoice, matched to what its payouts booked. */

const NOW = new Date('2026-12-05T06:30:00.000Z');
const CHART = {
	groups: [
		{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
		{ id: 'g_exp', systemKey: 'indirect_expenses', parentId: null },
	],
	ledgers: [
		{ id: 'led_hdfc', name: 'HDFC Bank 4521', groupId: 'g_bank' },
		{ id: 'led_rent', name: 'Rent', groupId: 'g_exp' },
	],
};
/** RS-GST's rates in force on the invoice's day. */
const RATES = { ruleSetEntries: async () => [...GST_LAW.entries, ...LAW_YEARS.entries] };
const node = (over: Partial<PaymentMethodNode> & Pick<PaymentMethodNode, 'id' | 'kind'>) =>
	({ parentId: null, name: { en: over.id, bn: '' }, gateway: null, ...over }) as PaymentMethodNode;
const ROWS = [
	node({ id: 'pm_card', kind: 'card' }),
	node({ id: 'pm_pine', kind: 'card', parentId: 'pm_card', name: { en: 'Pine Labs', bn: '' } }),
	node({ id: 'pm_plutus', kind: 'card', parentId: 'pm_pine' }),
	node({ id: 'pm_cod', kind: 'cashOnDelivery' }),
	node({ id: 'pm_ship', kind: 'cashOnDelivery', parentId: 'pm_cod', name: { en: 'Shiprocket', bn: '' } }),
	node({ id: 'pm_gw', kind: 'gateway' }),
	node({ id: 'pm_cca', kind: 'gateway', parentId: 'pm_gw', gateway: 'ccavenue', name: { en: 'CCAvenue', bn: '' } }),
	node({ id: 'pm_cash', kind: 'cash' }),
];
const payout = (id: string, over: Partial<Settlement> = {}) =>
	({
		id,
		provider: 'Pine Labs',
		chargesPaise: 1_000,
		gstPaise: 180,
		methodRowId: 'pm_plutus',
		...over,
	}) as Settlement;
const write = (over: Partial<FeeInvoiceWrite> = {}): FeeInvoiceWrite => ({
	methodRowId: 'pm_pine',
	month: '2026-11',
	number: 'PL/INV/26/118204',
	date: '2026-12-05',
	lines: [{ what: 'MDR', taxableINR: 12.4, gstINR: 2.23, how: 'keptFromPayouts' }],
	...over,
});

function setup(
	options: {
		fees?: { supplierId: string | null; chargesLedgerId: string | null };
		supplierState?: string;
		payouts?: Settlement[];
		stored?: FeeInvoice | null;
		insertFails?: string;
		clearing?: { id: string } | null;
		gatewayClearing?: { id: string } | null;
		noLocation?: boolean;
		landing?: { cashOnDelivery: string | null; receivedByGateway: string | null };
		billRefused?: string;
		madeBill?: 'draft' | 'posted' | 'cancelled';
		/** The paper is in the books already, on another screen. */
		seen?: string;
		gatewayFees?: { chargesPaise: number; gstPaise: number };
		/** What the bank account paid in charges that month. */
		bankCharges?: BankChargesBooked;
		/** Someone else undid the match first. */
		undoneFirst?: boolean;
	} = {},
) {
	const inserted: FeeInvoice[] = [];
	const saved: FeeInvoice[] = [];
	const store = {
		feeInvoices: vi.fn(async (_month?: string) => ['fee']),
		feeInvoice: vi.fn(async () => (options.stored === undefined ? null : options.stored)),
		insertFeeInvoice: vi.fn(async (invoice: FeeInvoice) => {
			if (options.insertFails) throw new Error(options.insertFails);
			inserted.push(invoice);
		}),
		saveFeeInvoice: vi.fn(async (invoice: FeeInvoice) => void saved.push(invoice)),
		unmatchFeeInvoice: vi.fn(async () => !options.undoneFirst),
		list: vi.fn(async (query: { page: number }) => ({
			items: query.page === 1 ? (options.payouts ?? []) : [],
			total: 250,
		})),
	};
	const suppliers = {
		findById: async (id: string) =>
			id === 'sup_pine'
				? {
						id,
						legalName: 'Pine Labs Pvt Ltd',
						gstin: '09AAACP1234A1Z5',
						stateCode: options.supplierState ?? '09',
					}
				: null,
	};
	const locations = {
		list: async () =>
			options.noLocation
				? []
				: [
						{
							id: 'loc_b',
							stateCode: '19',
							active: true,
							warehouse: true,
							shipsOnline: true,
							createdAt: '2026-01-01',
						},
					],
	};
	const transactions = { withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ tx: 1 }) };
	const ledger = {
		post: vi.fn(async (request: { idempotencyKey: string; lines: unknown[] }) => ({
			id: `jv_${request.idempotencyKey.split(':')[2]}`,
		})),
		undoHold: vi.fn(async () => null),
		undoByKeys: vi.fn(async () => ({ id: 'jv_back' })),
		reverseByKey: vi.fn(async () => null),
		chart: vi.fn(async () => CHART),
	};
	const register = {
		paperKeys: vi.fn(async ({ number }: { number: string }) => [`bill|${number}`]),
		refuseIfSeen: vi.fn(async () => {
			if (options.seen) throw new Error(options.seen);
		}),
		hold: vi.fn(async () => undefined),
		release: vi.fn(async () => undefined),
		rethrow: () => async (error: unknown) => {
			throw error;
		},
	};
	const inputTax = {
		gatewayFees: vi.fn(async () => options.gatewayFees ?? { chargesPaise: 0, gstPaise: 0 }),
		bankCharges: vi.fn(
			async () =>
				options.bankCharges ?? {
					chargesPaise: 0,
					tax: { igst: 0, cgst: 0, sgst: 0 },
					entries: 0,
					locationId: null,
				},
		),
	};
	const books = { gatewayClearing: vi.fn(async () => options.gatewayClearing ?? null) };
	const methods = {
		rows: async () => ROWS,
		feesOf: vi.fn(async () => options.fees ?? { supplierId: 'sup_pine', chargesLedgerId: 'led_mdr' }),
		clearingFor: vi.fn(async () => (options.clearing === undefined ? { id: 'led_pine_clr' } : options.clearing)),
	};
	const bills = {
		create: vi.fn(
			async (_write: unknown, _now?: Date, added?: (bill: { id: string }, context: unknown) => Promise<void>) => {
				if (options.billRefused) throw new Error(options.billRefused);
				await added?.({ id: 'eb_fee' }, { tx: 1 });
				return { id: 'eb_fee' };
			},
		),
		post: vi.fn(async () => ({ id: 'eb_fee' })),
		get: vi.fn(async (id: string) => ({ id, status: options.madeBill ?? 'draft' })),
	};
	const log = { append: vi.fn(async () => undefined) };
	const service = new FeeInvoicesService(
		store as never,
		suppliers as never,
		locations as never,
		transactions as never,
		ledger as never,
		books as never,
		methods as never,
		bills as never,
		log as never,
		{ get: async () => options.landing ?? { cashOnDelivery: null, receivedByGateway: null } } as never,
		register as never,
		inputTax as never,
		RATES as never,
		dayChecks(),
	);
	return { service, store, ledger, books, methods, bills, log, register, inputTax, inserted, saved };
}

const principal = { userId: 'adm_1', permissions: [] } as never;

describe('a month and what its payouts booked', () => {
	it('reads a month’s first and last days, February too', () => {
		expect(monthDays('2026-11')).toEqual(['2026-11-01', '2026-11-30']);
		expect(monthDays('2028-02')).toEqual(['2028-02-01', '2028-02-29']);
	});

	it('adds up a provider’s payouts by its row (or a row inside it), and a gateway’s by the gateway, however it was named', () => {
		const payouts = [
			payout('p1'),
			payout('p2', { methodRowId: 'pm_pine' }),
			payout('p3', { methodRowId: null }),
			payout('p4', { provider: 'CC Avenue', gateway: 'ccavenue', methodRowId: undefined }),
			payout('p5', { provider: 'CCAvenue', gateway: null, methodRowId: undefined }),
		];
		const pine = ROWS[1] as PaymentMethodNode;
		const cca = ROWS[6] as PaymentMethodNode;
		expect(bookedFrom(payouts, ROWS, pine)).toEqual({ chargesPaise: 2_000, gstPaise: 360, payouts: 2 });
		expect(bookedFrom(payouts, ROWS, cca)).toEqual({ chargesPaise: 1_000, gstPaise: 180, payouts: 1 });
	});

	it('reads every page of the month’s payouts of the provider’s kind', async () => {
		const { service, store } = setup({ payouts: [payout('p1')] });
		expect(await service.booked('pm_pine', '2026-11')).toEqual({ chargesPaise: 1_000, gstPaise: 180, payouts: 1 });
		expect(store.list.mock.calls.map((c) => [c[0]])).toEqual([
			[expect.objectContaining({ kind: 'card_machine', from: '2026-11-01', to: '2026-11-30', page: 1 })],
			[expect.objectContaining({ page: 2 })],
		]);
		await service.booked('pm_ship', '2026-11');
		expect(store.list.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'cod' });
		await expect(service.booked('pm_cash', '2026-11')).rejects.toThrow('fee_invoice_not_a_provider');
		await expect(service.booked('pm_gone', '2026-11')).rejects.toThrow('fee_invoice_not_a_provider');
		// The gateways' group isn't a provider; each gateway's own row is.
		await expect(service.booked('pm_gw', '2026-11')).rejects.toThrow('fee_invoice_not_a_provider');
		expect(await service.list('2026-11')).toEqual(['fee']);
		expect(await service.list()).toEqual(['fee']);
		expect(store.feeInvoices.mock.calls).toEqual([['2026-11'], [undefined]]);
		await expect(service.list('2099-01')).rejects.toMatchObject(dayRefusal('date_after_today'));
	});
});

/** The invoice's own day is on the accountant's list since it was saved; the bill made of it isn't listed again. */
const LISTED_ALREADY = { bookOn: null, dayListed: true };

describe('saving a fee invoice', () => {
	it('keeps it as typed with its supplier, the GST split their State gives and what the payouts booked', async () => {
		const { service, store, inserted, log } = setup({ payouts: [payout('p1')] });
		const saved = await service.create(write(), principal, NOW);
		expect(saved).toMatchObject({
			provider: 'Pine Labs',
			supplierId: 'sup_pine',
			supplierName: 'Pine Labs Pvt Ltd',
			supplierGstin: '09AAACP1234A1Z5',
			interState: true,
			status: 'saved',
			booked: { chargesPaise: 1_000, gstPaise: 180, payouts: 1 },
			createdBy: 'adm_1',
			matchedAt: null,
		});
		expect(inserted).toHaveLength(1);
		// In the invoice's own transaction: a step run again leaves one line, and one that fails none.
		expect(store.insertFeeInvoice).toHaveBeenCalledWith(saved, { tx: 1 });
		expect(log.append).toHaveBeenCalledExactlyOnceWith(
			'adm_1',
			'feeInvoice.save',
			'feeInvoice',
			saved.id,
			[],
			{
				provider: 'Pine Labs',
				month: '2026-11',
				date: '2026-12-05',
				keyedLate: 0,
				lateKind: 'supplierBills',
			},
			{ tx: 1 },
		);
		// Keyed 45 days after its day: the line holds what the list of late entries shows, as it was that day.
		const late = setup();
		const kept = await late.service.create(write(), principal, new Date('2027-01-19T06:00:00.000Z'));
		expect((late.log.append.mock.calls as unknown[][])[0]?.[5]).toMatchObject({
			keyedLate: 45,
			late: {
				what: 'feeInvoice',
				documentId: kept.id,
				number: kept.number,
				party: 'Pine Labs Pvt Ltd',
				voucherId: null,
				locationId: 'loc_b',
			},
		});
		const ours = await setup({ supplierState: '19' }).service.create(write(), undefined, NOW);
		expect([ours.interState, ours.createdBy]).toEqual([false, null]);
	});

	it('refuses a provider no supplier invoices, a bank line without its bank, a month taken, and no location', async () => {
		await expect(
			setup({ fees: { supplierId: null, chargesLedgerId: null } }).service.create(write(), principal),
		).rejects.toThrow('fee_invoice_needs_supplier');
		await expect(
			setup({ fees: { supplierId: 'sup_gone', chargesLedgerId: null } }).service.create(write(), principal),
		).rejects.toThrow('fee_invoice_needs_supplier');
		const bankLine = { what: 'Rent', taxableINR: 1, gstINR: 0, how: 'debitedFromBank' as const };
		await expect(setup().service.create(write({ lines: [bankLine] }), principal)).rejects.toThrow(
			'fee_invoice_bank_needed',
		);
		await expect(
			setup({ insertFails: 'fee_invoice_month_taken' }).service.create(write(), principal),
		).rejects.toThrow('fee_invoice_month_taken');
		// Anything else the store answers is a fault, never a refusal with its text in it.
		const down = setup({ insertFails: 'connection to the store lost' }).service.create(write(), principal);
		await expect(down).rejects.toEqual(new Error('connection to the store lost'));
		await expect(setup({ noLocation: true }).service.create(write(), principal)).rejects.toThrow(
			'books_need_a_location',
		);
	});
});

describe('Match', () => {
	const stored = (over: Partial<FeeInvoice> = {}): FeeInvoice =>
		({
			...write({
				lines: [
					{ what: 'MDR', taxableINR: 13.6, gstINR: 2.45, how: 'keptFromPayouts' },
					{
						what: 'Terminal rent',
						taxableINR: 1_000,
						gstINR: 180,
						how: 'debitedFromBank',
						bankLedgerId: 'led_hdfc',
					},
					{ what: 'Retrieval fee', taxableINR: 250, gstINR: 45, how: 'toBePaid' },
				],
			}),
			id: 'fee_1',
			provider: 'Pine Labs',
			supplierId: 'sup_pine',
			supplierName: 'Pine Labs Pvt Ltd',
			supplierGstin: null,
			interState: true,
			status: 'saved',
			booked: { chargesPaise: 0, gstPaise: 0, payouts: 0 },
			adjustmentVoucherId: null,
			bankVoucherId: null,
			expenseBillId: null,
			createdAt: NOW.toISOString(),
			createdBy: null,
			matchedAt: null,
			...over,
		}) as FeeInvoice;

	it('posts the difference from the payouts, the bank’s charges and a bill for what is to be paid, once', async () => {
		const { service, ledger, bills, saved, log } = setup({ stored: stored(), payouts: [payout('p1')] });
		const done = await service.match('fee_1', principal, NOW);
		expect(ledger.post.mock.calls.map((c) => (c[0] as { lines: unknown[] }).lines)).toEqual([
			[
				{ ledger: { id: 'led_mdr' }, debitPaise: 360, locationId: 'loc_b' },
				{ ledger: { role: 'input_igst' }, debitPaise: 65, locationId: 'loc_b' },
				{ ledger: { id: 'led_pine_clr' }, creditPaise: 425, locationId: 'loc_b' },
			],
			[
				{ ledger: { id: 'led_mdr' }, debitPaise: 100_000, locationId: 'loc_b' },
				{ ledger: { role: 'input_igst' }, debitPaise: 18_000, locationId: 'loc_b' },
				{ ledger: { id: 'led_hdfc' }, creditPaise: 118_000, locationId: 'loc_b' },
			],
		]);
		expect(bills.create.mock.calls[0]?.[0]).toMatchObject({
			supplierId: 'sup_pine',
			billNumber: 'PL/INV/26/118204',
			locationId: 'loc_b',
			lines: [
				{ expenseLedgerId: 'led_mdr', what: 'Retrieval fee', taxableINR: 250, gstRatePct: 18, credit: 'claim' },
			],
		});
		expect(bills.post).toHaveBeenCalledWith('eb_fee', principal, expect.any(Date), LISTED_ALREADY);
		expect(done).toMatchObject({
			status: 'matched',
			adjustmentVoucherId: 'jv_adjustment',
			bankVoucherId: 'jv_bank',
			expenseBillId: 'eb_fee',
			booked: { chargesPaise: 1_000, gstPaise: 180, payouts: 1 },
		});
		// The bill is kept on the invoice in the bill's own step, then the invoice is matched with it.
		expect(saved.map((s) => [s.status, s.expenseBillId])).toEqual([
			['saved', 'eb_fee'],
			['matched', 'eb_fee'],
		]);
		expect(log.append).toHaveBeenCalledWith(
			'adm_1',
			'feeInvoice.match',
			'feeInvoice',
			'fee_1',
			[],
			{
				chargesDiffPaise: 360,
				gstDiffPaise: 65,
			},
			{ tx: 1 },
		);
	});

	it('stops before posting anything when the bill for charges to be paid is refused, and reuses a bill made before', async () => {
		const owing = stored({
			lines: [
				{ what: 'MDR', taxableINR: 12, gstINR: 2, how: 'keptFromPayouts' },
				{ what: 'Weight dispute', taxableINR: 500, gstINR: 90, how: 'toBePaid' },
			],
		});
		const refused = setup({ stored: owing, billRefused: 'use_self_invoice' });
		await expect(refused.service.match('fee_1', principal, NOW)).rejects.toThrow('use_self_invoice');
		expect(refused.ledger.post).not.toHaveBeenCalled();
		expect(refused.saved).toEqual([]);
		// A Match run again after its bill was made: a draft is posted, a posted bill is left, neither made twice.
		const draft = setup({ stored: { ...owing, expenseBillId: 'eb_made' } });
		const again = await draft.service.match('fee_1', principal, NOW);
		expect(draft.bills.create).not.toHaveBeenCalled();
		expect(draft.bills.post).toHaveBeenCalledWith('eb_made', principal, expect.any(Date), LISTED_ALREADY);
		expect(again).toMatchObject({ status: 'matched', expenseBillId: 'eb_made' });
		const posted = setup({ stored: { ...owing, expenseBillId: 'eb_made' }, madeBill: 'posted' });
		await posted.service.match('fee_1', principal, NOW);
		expect([posted.bills.create.mock.calls.length, posted.bills.post.mock.calls.length]).toEqual([0, 0]);
	});

	it('refuses charges to pay whose GST fits no rate in force that day, naming the rates, and any without the rates', async () => {
		const owing = stored({ lines: [{ what: 'Late fee', taxableINR: 500, gstINR: 75, how: 'toBePaid' }] });
		const odd = setup({ stored: owing });
		await expect(odd.service.match('fee_1', principal, NOW)).rejects.toMatchObject({
			status: 400,
			response: {
				message: 'fee_invoice_gst_not_a_rate',
				issues: [
					{ params: { what: 'Late fee', day: '2026-12-05', rates: expect.stringMatching(/^0%, .*18%/) } },
				],
			},
		});
		expect(odd.bills.create).not.toHaveBeenCalled();
		const without = setup({ stored: stored() });
		Object.assign(without.service, { templates: null });
		await expect(without.service.match('fee_1', principal, NOW)).rejects.toThrow('gst_rates_unavailable');
		expect(without.ledger.post).not.toHaveBeenCalled();
	});

	it('posts an invoice unmatched before under keys of its own, so it is a new entry that still posts once', async () => {
		const again = setup({ stored: stored({ matchRun: 1 }), payouts: [payout('p1')] });
		await again.service.match('fee_1', principal, NOW);
		expect(again.ledger.post.mock.calls.map(([request]) => request.idempotencyKey)).toEqual([
			'feeInvoice:fee_1:adjustment:1',
			'feeInvoice:fee_1:bank:1',
		]);
	});

	it('posts nothing for an invoice that agrees with its payouts, and books to the kind’s ledger when none is set', async () => {
		const agree = stored({ lines: [{ what: 'MDR', taxableINR: 10, gstINR: 1.8, how: 'keptFromPayouts' }] });
		const { service, ledger, bills } = setup({ stored: agree, payouts: [payout('p1')] });
		const done = await service.match('fee_1', undefined, NOW);
		expect(ledger.post).not.toHaveBeenCalled();
		expect(bills.create).not.toHaveBeenCalled();
		expect([done.adjustmentVoucherId, done.bankVoucherId, done.expenseBillId]).toEqual([null, null, null]);
		const less = setup({
			stored: stored({ lines: [{ what: 'MDR', taxableINR: 9, gstINR: 1.8, how: 'keptFromPayouts' }] }),
			payouts: [payout('p1')],
			fees: { supplierId: 'sup_pine', chargesLedgerId: null },
		});
		await less.service.match('fee_1', principal, NOW);
		expect((less.ledger.post.mock.calls[0]?.[0] as { lines: unknown[] }).lines).toEqual([
			{ ledger: { role: 'bank_charges' }, creditPaise: 100, locationId: 'loc_b' },
			{ ledger: { id: 'led_pine_clr' }, debitPaise: 100, locationId: 'loc_b' },
		]);
	});

	it('clears a gateway’s difference from its own clearing, a courier’s or a machine’s without one from the shared one', async () => {
		const kept = [{ what: 'Fees', taxableINR: 1, gstINR: 0, how: 'keptFromPayouts' as const }];
		const gateway = setup({
			stored: stored({ methodRowId: 'pm_cca', lines: kept }),
			gatewayClearing: { id: 'led_cca_clr' },
			fees: { supplierId: 'sup_pine', chargesLedgerId: null },
		});
		await gateway.service.match('fee_1', principal, NOW);
		const lines = (gateway.ledger.post.mock.calls[0]?.[0] as { lines: { ledger: unknown }[] }).lines;
		expect(lines.map((l) => l.ledger)).toEqual([{ role: 'gateway_charges' }, { id: 'led_cca_clr' }]);
		const noOwn = setup({ stored: stored({ methodRowId: 'pm_cca', lines: kept }), clearing: { id: 'led_m' } });
		await noOwn.service.match('fee_1', principal, NOW);
		expect((noOwn.ledger.post.mock.calls[0]?.[0] as { lines: { ledger: unknown }[] }).lines[1]?.ledger).toEqual({
			id: 'led_m',
		});
		const machine = setup({ stored: stored({ lines: kept }), clearing: null });
		await machine.service.match('fee_1', principal, NOW);
		expect((machine.ledger.post.mock.calls[0]?.[0] as { lines: { ledger: unknown }[] }).lines[1]?.ledger).toEqual({
			role: 'upi_card_clearing',
		});
		// A courier without a clearing of its own: where cash on delivery lands, as its payouts cleared it (COD receivable).
		const courier = setup({ stored: stored({ methodRowId: 'pm_ship', lines: kept }), clearing: null });
		await courier.service.match('fee_1', principal, NOW);
		expect(
			(courier.ledger.post.mock.calls[0]?.[0] as { lines: { ledger: unknown }[] }).lines.map((l) => l.ledger),
		).toEqual([{ id: 'led_mdr' }, { role: 'cod_receivable' }]);
		const landed = setup({
			stored: stored({ methodRowId: 'pm_ship', lines: kept }),
			clearing: null,
			landing: { cashOnDelivery: 'led_cod_set', receivedByGateway: null },
		});
		await landed.service.match('fee_1', principal, NOW);
		expect((landed.ledger.post.mock.calls[0]?.[0] as { lines: { ledger: unknown }[] }).lines[1]?.ledger).toEqual({
			id: 'led_cod_set',
		});
		// A gateway with no bank chosen yet: where gateway money lands (Payment gateway clearing).
		const gatewayNoBank = setup({ stored: stored({ methodRowId: 'pm_cca', lines: kept }), clearing: null });
		await gatewayNoBank.service.match('fee_1', principal, NOW);
		expect(
			(gatewayNoBank.ledger.post.mock.calls[0]?.[0] as { lines: { ledger: unknown }[] }).lines[1]?.ledger,
		).toEqual({ role: 'gateway_clearing' });
	});

	it('refuses an invoice gone, matched already, or with charges to pay and no ledger for them', async () => {
		await expect(setup().service.match('fee_9', principal, NOW)).rejects.toThrow('fee_invoice_not_found');
		await expect(
			setup({ stored: stored({ status: 'matched' }) }).service.match('fee_1', undefined),
		).rejects.toThrow('fee_invoice_matched');
		const zero = stored({ lines: [{ what: 'Waived', taxableINR: 0, gstINR: 0, how: 'toBePaid' }] });
		const unpriced = setup({ stored: zero, fees: { supplierId: 'sup_pine', chargesLedgerId: 'led_mdr' } });
		await unpriced.service.match('fee_1', principal, NOW);
		expect(unpriced.bills.create.mock.calls[0]?.[0]).toMatchObject({ lines: [{ gstRatePct: 0 }] });
		await expect(
			setup({ stored: stored(), fees: { supplierId: 'sup_pine', chargesLedgerId: null } }).service.match(
				'fee_1',
				undefined,
			),
		).rejects.toThrow('fee_invoice_ledger_needed');
	});
});

describe('the provider’s paper, once in the books', () => {
	const kept = [{ what: 'MDR', taxableINR: 12.4, gstINR: 2.23, how: 'keptFromPayouts' as const }];
	const invoice = (over: Partial<FeeInvoice> = {}): FeeInvoice =>
		({
			...write({ lines: kept }),
			id: 'fee_1',
			provider: 'Pine Labs',
			supplierId: 'sup_pine',
			supplierGstin: '09AAACP1234A1Z5',
			interState: true,
			status: 'saved',
			expenseBillId: null,
			...over,
		}) as FeeInvoice;
	const holder = { kind: 'feeInvoice', id: 'fee_1' };

	it('refuses, at Save and at Match, one already entered as a bill, before anything posts', async () => {
		const seen = 'bill_seen_before:paper:expenseBill:EB/26-27/000009';
		const typed = setup({ seen });
		await expect(typed.service.create(write(), principal, NOW)).rejects.toThrow(seen);
		expect(typed.inserted).toEqual([]);
		const matched = setup({ stored: invoice(), seen });
		await expect(matched.service.match('fee_1', principal, NOW)).rejects.toThrow(seen);
		expect(matched.ledger.post).not.toHaveBeenCalled();
	});

	it('holds it from Match until the match is undone; the bill of charges still to be paid holds its own', async () => {
		const done = setup({ stored: invoice() });
		await done.service.match('fee_1', principal, NOW);
		expect(done.register.hold).toHaveBeenCalledWith(
			expect.objectContaining({ ...holder, number: 'PL/INV/26/118204' }),
			['bill|PL/INV/26/118204'],
			{ tx: 1 },
			NOW,
		);
		const owing = setup({
			stored: invoice({ lines: [{ what: 'Fine', taxableINR: 250, gstINR: 45, how: 'toBePaid' }] }),
		});
		await owing.service.match('fee_1', principal, NOW);
		expect(owing.register.hold).not.toHaveBeenCalled();
	});

	it('undoing the match frees it and turns round the write-off of its lost credit', async () => {
		const back = setup({ stored: invoice({ status: 'matched' }) });
		const saved = await back.service.unmatch('fee_1', { reason: 'Wrong month', on: '2026-12-06' }, principal, NOW);
		expect([saved.status, saved.matchRun]).toEqual(['saved', 1]);
		expect(back.register.release).toHaveBeenCalledWith(holder, { tx: 1 });
		expect(back.ledger.reverseByKey).toHaveBeenCalledWith(
			'gstLapsedCredit:fee_invoice:fee_1',
			expect.objectContaining({ idempotencyKey: 'gstLapsedCredit:fee_invoice:fee_1:unmatch:0' }),
			{ tx: 1 },
			'adm_1',
			false,
		);
		const late = setup({ stored: invoice({ status: 'matched' }), undoneFirst: true });
		await expect(
			late.service.unmatch('fee_1', { reason: 'Wrong month', on: '2026-12-06' }, principal, NOW),
		).rejects.toThrow('fee_invoice_not_matched');
	});

	it('undoes no match that isn’t there, nor one whose bill stands or whose entries are held', async () => {
		const undo = (s: ReturnType<typeof setup>) =>
			s.service.unmatch('fee_1', { reason: 'Wrong month' }, principal, NOW);
		await expect(undo(setup())).rejects.toMatchObject({
			status: 404,
			response: { message: 'fee_invoice_not_found' },
		});
		await expect(undo(setup({ stored: invoice() }))).rejects.toMatchObject({
			status: 409,
			response: { message: 'fee_invoice_not_matched' },
		});
		const matched = invoice({ status: 'matched', expenseBillId: 'eb_fee' });
		await expect(undo(setup({ stored: matched, madeBill: 'posted' }))).rejects.toMatchObject({
			status: 400,
			response: { message: 'fee_invoice_bill_stands' },
		});
		const held = setup({ stored: matched, madeBill: 'cancelled' });
		held.ledger.undoHold.mockResolvedValueOnce('undo_gst_filed' as never);
		await expect(undo(held)).rejects.toMatchObject({ response: { message: 'undo_gst_filed' } });
		expect(held.ledger.undoByKeys).not.toHaveBeenCalled();
	});

	it('undone with no day given is undone today, keeps each undo, and names no voucher when none was posted', async () => {
		const earlier = { on: '2026-12-01', reason: 'First', at: NOW.toISOString(), by: 'adm_2', voucherId: 'jv_1' };
		const s = setup({
			stored: invoice({ status: 'matched', matchRun: 1, matchesUndone: [earlier], expenseBillId: 'eb_fee' }),
			madeBill: 'cancelled',
		});
		s.ledger.undoByKeys.mockResolvedValueOnce(null as never);
		const saved = await s.service.unmatch('fee_1', { reason: 'Wrong month' }, undefined, NOW);
		expect(s.ledger.undoHold).toHaveBeenCalledWith(
			['feeInvoice:fee_1:adjustment:1', 'feeInvoice:fee_1:bank:1'],
			'2026-12-05',
			'2026-12-05',
		);
		expect(saved).toMatchObject({
			status: 'saved',
			expenseBillId: null,
			matchRun: 2,
			matchesUndone: [earlier, { on: '2026-12-05', reason: 'Wrong month', by: null, voucherId: null }],
		});
	});

	it('counts a gateway’s fees on disputes and refunds as booked, so Match books them no second time', async () => {
		const lines = [
			{ what: 'Fees and a chargeback', taxableINR: 110, gstINR: 19.8, how: 'keptFromPayouts' as const },
		];
		const fees = setup({
			stored: invoice({ methodRowId: 'pm_cca', lines }),
			payouts: [payout('p1', { gateway: 'ccavenue' })],
			gatewayFees: { chargesPaise: 100_00, gstPaise: 18_00 },
		});
		const done = await fees.service.match('fee_1', principal, NOW);
		expect(fees.inputTax.gatewayFees).toHaveBeenCalledWith('ccavenue', '2026-11-01', '2026-11-30');
		expect(done.booked).toEqual({ chargesPaise: 110_00, gstPaise: 19_80, payouts: 1 });
		expect(fees.ledger.post).not.toHaveBeenCalled();
	});
});

describe('a bank’s own invoice for its charges', () => {
	const lines = [{ what: 'SMS and NEFT charges', taxableINR: 100, gstINR: 18, how: 'debitedFromBank' as const }];
	const typed = write({ methodRowId: 'bank:led_hdfc', supplierId: 'sup_pine', number: 'HDFC/11/9', lines });
	const paid: BankChargesBooked = {
		chargesPaise: 100_00,
		tax: { igst: 0, cgst: 9_00, sgst: 9_00 },
		entries: 3,
		locationId: 'loc_b',
	};

	it('is saved under its account and the supplier chosen, every line taken from the account', async () => {
		const { service, inserted } = setup({ bankCharges: paid });
		await service.create(typed, principal, NOW);
		expect(inserted[0]).toMatchObject({
			methodRowId: 'bank:led_hdfc',
			provider: 'HDFC Bank 4521',
			supplierId: 'sup_pine',
			locationId: 'loc_b',
			interState: true,
			lines: [{ how: 'debitedFromBank', bankLedgerId: 'led_hdfc' }],
			booked: { chargesPaise: 100_00, gstPaise: 18_00, payouts: 3 },
		});
		await expect(setup().service.create({ ...typed, supplierId: null }, principal, NOW)).rejects.toThrow(
			'fee_invoice_bank_needs_supplier',
		);
		await expect(
			setup().service.create({ ...typed, methodRowId: 'bank:led_rent' }, principal, NOW),
		).rejects.toThrow('fee_invoice_not_a_provider');
	});

	it('is not saved with a total the account did not pay', async () => {
		const { service, inserted } = setup({ bankCharges: { ...paid, chargesPaise: 50_00 } });
		await expect(service.create(typed, principal, NOW)).rejects.toThrow('fee_invoice_bank_total_differs');
		expect(inserted).toEqual([]);
	});

	it('matched, books only how the charges split, never the money again; refused while the totals differ', async () => {
		const stored = {
			...typed,
			id: 'fee_1',
			provider: 'HDFC Bank 4521',
			supplierGstin: null,
			interState: true,
			locationId: 'loc_b',
			status: 'saved',
			expenseBillId: null,
		} as FeeInvoice;
		const done = setup({ stored, bankCharges: paid });
		expect(await done.service.match('fee_1', principal, NOW)).toMatchObject({
			status: 'matched',
			adjustmentVoucherId: 'jv_adjustment',
			locationId: 'loc_b',
		});
		expect(done.ledger.post).toHaveBeenCalledTimes(1);
		expect((done.ledger.post.mock.calls[0]?.[0] as { lines: unknown[] }).lines).toEqual([
			{ ledger: { role: 'input_igst' }, debitPaise: 18_00, locationId: 'loc_b' },
			{ ledger: { role: 'input_cgst' }, creditPaise: 9_00, locationId: 'loc_b' },
			{ ledger: { role: 'input_sgst' }, creditPaise: 9_00, locationId: 'loc_b' },
		]);
		expect(done.register.hold).toHaveBeenCalled();
		const same = setup({ stored: { ...stored, interState: false }, bankCharges: paid });
		await same.service.match('fee_1', principal, NOW);
		expect(same.ledger.post).not.toHaveBeenCalled();
		// Booked where the bank's charges were; else where the invoice was saved; else at the books' first location.
		for (const [charged, kept, at] of [
			['loc_c', 'loc_d', 'loc_c'],
			[null, 'loc_d', 'loc_d'],
			[null, null, 'loc_b'],
		]) {
			const placed = setup({
				stored: { ...stored, locationId: kept } as FeeInvoice,
				bankCharges: { ...paid, locationId: charged as string | null },
			});
			expect((await placed.service.match('fee_1', undefined, NOW)).locationId).toBe(at);
			expect(placed.log.append.mock.calls[0]?.[0 as never]).toBeNull();
		}
		const early = setup({ stored, bankCharges: { ...paid, chargesPaise: 50_00 } });
		await expect(early.service.match('fee_1', principal, NOW)).rejects.toThrow('fee_invoice_bank_total_differs');
		expect(early.saved).toEqual([]);
	});
});

describe('the fee invoice routes', () => {
	it('hand each call on; reading needs accounts.index, changes accounts.edit', async () => {
		const service = {
			list: vi.fn(async () => 'list'),
			booked: vi.fn(async () => 'booked'),
			create: vi.fn(async () => 'saved'),
			match: vi.fn(async () => 'matched'),
			unmatch: vi.fn(async () => 'unmatched'),
		};
		const routes = new FeeInvoicesController(service as never);
		expect(await routes.list({ month: '2026-11' })).toBe('list');
		expect(service.list).toHaveBeenCalledWith('2026-11');
		expect(await routes.booked({ methodRowId: 'pm_pine', month: '2026-11' })).toBe('booked');
		expect(await routes.create(write(), principal)).toBe('saved');
		expect(await routes.match('fee_1', principal)).toBe('matched');
		expect(service.match).toHaveBeenCalledWith('fee_1', principal);
		expect(await routes.unmatch('fee_1', { reason: 'Wrong month' }, principal)).toBe('unmatched');
		expect(service.unmatch).toHaveBeenCalledWith('fee_1', { reason: 'Wrong month' }, principal);
		const perm = (m: keyof FeeInvoicesController) =>
			Reflect.getMetadata(PERMISSIONS_KEY, FeeInvoicesController.prototype[m]);
		expect(['list', 'booked', 'create', 'match', 'unmatch'].map((m) => perm(m as never))).toEqual([
			['accounts.index'],
			['accounts.index'],
			['accounts.edit'],
			['accounts.edit'],
			['accounts.edit'],
		]);
		expect(Reflect.getMetadata('path', FeeInvoicesController)).toBe('admin/accounts/fee-invoices');
		// The bills service is read once both files have loaded (they register each other).
		const injected = Reflect.getMetadata('self:paramtypes', FeeInvoicesService) as {
			index: number;
			param: { forwardRef?: () => unknown };
		}[];
		expect(injected.find((p) => p.index === 7)?.param.forwardRef?.()).toBe(ExpenseBillsService);
	});
});
