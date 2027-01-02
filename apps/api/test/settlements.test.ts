import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Settlement, SettlementImportWrite, SettlementRowWrite } from '@saha-textile/contracts';
import { type PaidByPayout, PayoutHeldError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BanksModule } from '../src/banks/banks.module';
import { SettlementsController } from '../src/banks/settlements.controller';
import { refundRounds, SettlementsService } from '../src/banks/settlements.service';

/** Gateway payouts and courier COD remittances (accounts brief Q10, D27). */

const at = '2026-11-28T06:00:00.000Z';
const now = new Date(at);
const poster = { userId: 'adm_1', permissions: ['accounts.edit'] } as never;

/** "Where money lands" with nothing chosen: the gateway's money waits in Gateway clearing, the courier's in COD receivable. */
const LANDING = {
	receivedByGateway: null,
	receivedByUpi: null,
	receivedByBank: null,
	cashOnDelivery: null,
	paidByBank: null,
	paidInCash: null,
	updatedAt: null,
	updatedBy: null,
};

interface Payment {
	id: string;
	orderId: string;
	method: string;
	state: string;
	reference: string | null;
	gateway: { id: string; reference: string | null } | null;
	receivedOn: string | null;
	amountINR: number;
	currency: string;
	amount: number;
	refundedINR?: number;
	/** Revision 9 (F5): the card machine it was taken on. */
	instrumentId?: string | null;
}
const payment = (id: string, over: Partial<Payment> = {}): Payment => ({
	id,
	orderId: 'ord_1',
	method: 'gateway',
	state: 'received',
	reference: null,
	gateway: null,
	receivedOn: '2026-11-10',
	amountINR: 1000,
	currency: 'INR',
	amount: over.amountINR ?? 1000,
	...over,
});

const ORDERS: { id: string; orderNumber: string; shipsFromLocationId?: string }[] = [
	{ id: 'ord_1', orderNumber: 'ST-1' },
	{ id: 'ord_2', orderNumber: 'ST-2' },
	{ id: 'ord_3', orderNumber: 'ST-3' },
	// Revision 6, C2: two counter sales at Gariahat and one at Lake Mall, by card.
	{ id: 'ord_g1', orderNumber: 'ST-G1', shipsFromLocationId: 'loc_gar' },
	{ id: 'ord_g2', orderNumber: 'ST-G2', shipsFromLocationId: 'loc_gar' },
	{ id: 'ord_l1', orderNumber: 'ST-L1', shipsFromLocationId: 'loc_lake' },
];
const CARD_PAYMENTS = [
	payment('card_1', {
		orderId: 'ord_g1',
		method: 'card',
		receivedOn: '2026-11-11',
		amountINR: 12_000,
		instrumentId: 'pm_plutus1',
	}),
	payment('card_2', {
		orderId: 'ord_g2',
		method: 'card',
		receivedOn: '2026-11-11',
		amountINR: 6_500,
		instrumentId: 'pm_plutus2',
	}),
	payment('card_3', { orderId: 'ord_l1', method: 'card', receivedOn: '2026-11-11', amountINR: 900 }),
	payment('card_4', { orderId: 'ord_gone', method: 'card', receivedOn: '2026-11-11', amountINR: 1 }),
];
const PAYMENTS = [
	payment('pay_1', { gateway: { id: 'ccavenue', reference: 'tr_1' } }),
	payment('pay_2', { orderId: 'ord_2', method: 'cashOnDelivery' }),
	// Its order is gone since: the row still finds the payment, with no order number.
	payment('pay_gone', { orderId: 'ord_gone', gateway: { id: 'paypal', reference: 'PP_9' } }),
	payment('pay_3', { orderId: 'ord_3', method: 'upi', reference: '409912345678' }),
];

const row = (over: Partial<SettlementRowWrite> = {}): SettlementRowWrite => ({
	payoutReference: 'UTR_1',
	date: '2026-11-22',
	reference: 'tr_1',
	grossPaise: 100_000,
	chargesPaise: 2_000,
	gstPaise: 360,
	salesDate: null,
	keptBackPaise: 0,
	...over,
});

const write = (over: Partial<SettlementImportWrite> = {}): SettlementImportWrite => ({
	kind: 'gateway',
	provider: 'CCAvenue',
	bankAccountId: 'bank_1',
	fileName: 'payouts.csv',
	rows: [row()],
	locationId: null,
	acceptedPayouts: [],
	...over,
});

function build(
	options: {
		already?: string[];
		posts?: boolean;
		accountLocation?: string | null;
		locations?: unknown[];
		settlements?: Settlement[];
		received?: Payment[];
		/** C-13: what the payouts in the books paid of each payment. */
		paidOut?: PaidByPayout[];
		/** Revision 8: the gateway's own clearing, and where each payment's receipt landed. */
		own?: { id: string } | null;
		receipts?: Record<string, string>;
		/** Revision 9 (F5): Settings › Payment methods rows, and each row's clearing (left out: not wired). */
		methods?: {
			rows: unknown[];
			clearing: Record<string, string>;
			/** Revision 10, H9: who invoices the provider's fees, and where its charges go. */
			fees?: { supplierId: string | null; chargesLedgerId: string | null };
		};
		/** H9: the suppliers who invoice providers' fees, by id. */
		suppliers?: Record<string, { stateCode: string }>;
		/** F-23: the orders' payments, when a test needs its own. */
		payments?: Payment[];
		/**
		 * F1: refund vouchers and credit notes by order (left out: not wired), each refund's books entry by its key (the
		 * ledger it was paid from and how much), and the refunds earlier payouts took.
		 */
		refunds?: {
			vouchers?: Record<string, unknown>[];
			notes?: Record<string, unknown>[];
			posted?: Record<string, { ledgerId: string; paise: number } | 'no credit'>;
			taken?: string[];
		};
		/** C-13: undoing a payout: what holds its entry, the fee invoices, and whether somebody undid it just before. */
		undo?: {
			entries?: Record<string, { idempotencyKey: string; latestId: string | null }>;
			hold?: string;
			feeInvoices?: unknown[];
			raced?: boolean;
		};
		/** A-11: what the Suspense ledger holds (left out: nothing was moved out of it), and a payout changed meanwhile. */
		suspense?: { holdsPaise?: number; savedMeanwhile?: boolean };
	} = {},
) {
	// F-23 (review P7): the chart says which ledgers are bank accounts and cash; every other ledger is a clearing.
	const chart = vi.fn(async () => ({
		groups: [
			{ id: 'grp_banks', parentId: null, systemKey: 'bank_accounts' },
			{ id: 'grp_cash', parentId: null, systemKey: 'cash_in_hand' },
			{ id: 'grp_current', parentId: null, systemKey: 'current_assets' },
		],
		ledgers: [
			{ id: 'led_bank', groupId: 'grp_banks' },
			{ id: 'led_hdfc', groupId: 'grp_banks' },
			{ id: 'led_cash', groupId: 'grp_cash' },
			{ id: 'led_upi_card_clearing', groupId: 'grp_current' },
			{ id: 'led_shared', groupId: 'grp_current' },
		],
	}));
	const inserted: Settlement[] = [];
	const undone = new Map<string, unknown>();
	const changed = new Map<string, Settlement>();
	const saved = (id: string) => {
		const found = changed.get(id) ?? (options.settlements ?? []).find((s) => s.id === id);
		return found ? (undone.has(id) ? { ...found, undone: undone.get(id) } : found) : null;
	};
	const repo = {
		payoutsHolding: vi.fn(async (holds: string[], _context?: unknown) => {
			const held = holds.filter((hold) => (options.already ?? []).includes(hold.split('|').at(-1) as string));
			return held.length ? [{ id: 'stl_old', provider: 'CC Avenue', date: '2026-11-20', holds: held }] : [];
		}),
		insert: vi.fn(async (entry: Settlement, _context?: unknown) => void inserted.push(entry)),
		list: vi.fn(async (_query: unknown) => ({
			items: options.settlements ?? [],
			total: (options.settlements ?? []).length,
			counts: { gateway: (options.settlements ?? []).length, cod: 0 },
		})),
		get: async (id: string) => saved(id),
		waiting: vi.fn(async () =>
			(options.settlements ?? []).map((s) => changed.get(s.id) ?? s).filter((s) => s.waitingPaise),
		),
		saveCleared: vi.fn(async (next: Settlement, _waitingPaise: number, _context: unknown) => {
			if (options.suspense?.savedMeanwhile) return false;
			changed.set(next.id, next);
			return true;
		}),
		markUndone: vi.fn(async (id: string, mark: unknown, _context: unknown) => {
			if (options.undo?.raced) undone.set(id, { reason: 'theirs' });
			if (undone.has(id)) return false;
			undone.set(id, mark);
			return true;
		}),
		feeInvoices: vi.fn(async (_month?: string) => options.undo?.feeInvoices ?? []),
		paidOutOf: vi.fn(async (ids: string[], _context?: unknown) =>
			[
				...(options.paidOut ?? []),
				...[...changed.values()].flatMap((payout) =>
					payout.rows.flatMap((one) =>
						one.paymentId ? [paidBy(one.paymentId, one.grossPaise, payout.payoutReference)] : [],
					),
				),
			].filter((entry) => ids.includes(entry.paymentId)),
		),
		refundDocumentsTaken: vi.fn(
			async (ids: string[]) => new Set(ids.filter((id) => (options.refunds?.taken ?? []).includes(id))),
		),
	};
	const payments = {
		findById: async (id: string) =>
			[...(options.payments ?? []), ...PAYMENTS, ...CARD_PAYMENTS].find((p) => p.id === id) ?? null,
		claimForPayout: vi.fn(async (_ids: string[], _context: unknown) => undefined),
		findByGatewayReference: vi.fn(
			async (gateway: string, reference: string) =>
				PAYMENTS.find((p) => p.gateway?.id === gateway && p.gateway.reference === reference) ?? null,
		),
		listByOrder: async (orderId: string) => (options.payments ?? PAYMENTS).filter((p) => p.orderId === orderId),
		listGatewayReceived: vi.fn(async (_from: string, _to: string) => options.received ?? []),
		listCardReceived: vi.fn(async (from: string, to: string) =>
			CARD_PAYMENTS.filter((p) => (p.receivedOn as string) >= from && (p.receivedOn as string) <= to),
		),
	};
	const orders = {
		findById: async (id: string) => ORDERS.find((o) => o.id === id) ?? null,
		findByNumber: vi.fn(async (number: string) => ORDERS.find((o) => o.orderNumber === number) ?? null),
	};
	const audit = vi.fn(async (_entry: Record<string, unknown>, _context?: unknown) => undefined);
	const post = vi.fn(async (_request: Record<string, unknown>, _context: unknown, _by: string | null) => ({
		id: `jv_${post.mock.calls.length}`,
	}));
	const ensureRoleLedger = vi.fn(
		async (role: string, _name: string, _group: string, _by: string | null) => `led_${role}`,
	);
	// A credit balance is below nothing. Left out: the ledger holds all that waits.
	const balancesAt = vi.fn(async (_day: string, _places: unknown) => ({
		led_payouts_not_matched: -(options.suspense?.holdsPaise ?? 1_000_000_000),
	}));
	const undoHold = vi.fn(async (_keys: string[], _on: string, _today: string) => options.undo?.hold ?? null);
	const undoByKeys = vi.fn(
		async (keys: string[], _write: unknown, _context: unknown, _by: string | null, _closed: boolean) =>
			keys.length ? { id: 'jv_undo' } : null,
	);
	const service = new SettlementsService(
		repo as never,
		{
			get: async (id: string) =>
				id === 'bank_1'
					? {
							id: 'bank_1',
							ledgerId: 'led_bank',
							locationId: options.accountLocation === undefined ? null : options.accountLocation,
						}
					: null,
		} as never,
		payments as never,
		orders as never,
		{ get: async () => LANDING } as never,
		{
			list: async () =>
				options.locations ?? [
					{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
				],
		} as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		{ append: audit } as never,
		{
			post,
			chart,
			ensureRoleLedger,
			undoHold,
			undoByKeys,
			voucher: async (id: string) => options.undo?.entries?.[id],
			voucherByKey: async (key: string) => {
				const refund = options.refunds?.posted?.[key];
				if (refund === 'no credit') return { lines: [{ ledgerId: 'led_adv', debitPaise: 1, creditPaise: 0 }] };
				if (refund)
					return {
						lines: [
							{ ledgerId: 'led_adv', debitPaise: refund.paise, creditPaise: 0 },
							{ ledgerId: refund.ledgerId, debitPaise: 0, creditPaise: refund.paise },
						],
					};
				const landed = options.receipts?.[key];
				if (!landed) return null;
				// A receipt with no debit line can't say where its money landed.
				const lines = [{ ledgerId: 'led_adv', debitPaise: 0 }];
				return { lines: landed === 'none' ? lines : [...lines, { ledgerId: landed, debitPaise: 1 }] };
			},
		} as never,
		{ willPost: async () => options.posts ?? true, gatewayClearing: async () => options.own ?? null } as never,
		(options.methods
			? {
					rows: async () => options.methods?.rows,
					clearingFor: async (id: string | null) => {
						const ledger = id ? options.methods?.clearing[id] : undefined;
						return ledger ? { id: ledger } : null;
					},
					feesOf: vi.fn(async () => options.methods?.fees ?? { supplierId: null, chargesLedgerId: null }),
					// RS-HSN-RATES' rate for a payment fee (SAC 997158) on the batch's day.
					feeGstRate: vi.fn(async (_day: string) => 18),
				}
			: null) as never,
		(options.suppliers ? { findById: async (id: string) => options.suppliers?.[id] ?? null } : null) as never,
		(options.refunds?.vouchers
			? {
					listForOrder: async (orderId: string) =>
						options.refunds?.vouchers?.filter((v) => v['orderId'] === orderId),
				}
			: null) as never,
		(options.refunds?.notes
			? {
					listForOrder: async (orderId: string) =>
						options.refunds?.notes?.filter((n) => n['orderId'] === orderId),
				}
			: null) as never,
		null,
		{ balancesAt } as never,
	);
	return {
		service,
		repo,
		payments,
		orders,
		audit,
		post,
		inserted,
		chart,
		undoHold,
		undoByKeys,
		ensureRoleLedger,
		balancesAt,
	};
}

/** C-13: an earlier payout's row that paid this payment. */
const paidBy = (paymentId: string, paise: number, payoutReference = 'UTR_0'): PaidByPayout => ({
	paymentId,
	paise,
	provider: 'CCAvenue',
	payoutReference,
	date: '2026-11-15',
});

const refusal = (code: string, params?: Record<string, string>) => ({
	response: { message: code, ...(params ? { issues: [{ code, params }] } : {}) },
});

describe('matching a payout file’s rows to order payments (Q10)', () => {
	it('counts every row it is sent, also one that matches nothing: a file’s total line is left out before', async () => {
		const { service, inserted, post } = build();
		const rows = [
			row(),
			row({ reference: 'tr_2', grossPaise: 200_000 }),
			row({ reference: 'Total', grossPaise: 300_000 }),
		];
		await service.import(write({ rows }), poster, now);
		expect(inserted[0]).toMatchObject({ grossPaise: 600_000, matched: 1 });
		expect(post).toHaveBeenCalledOnce();
	});

	it('finds a gateway’s own payment id, whatever case the provider is typed in, and its order number', async () => {
		const { service, payments } = build();
		const preview = await service.preview(write({ provider: ' ccAvenue ' }));
		expect(payments.findByGatewayReference).toHaveBeenCalledWith('ccavenue', 'tr_1');
		expect(preview.payouts[0]?.rows).toEqual([
			{
				reference: 'tr_1',
				grossPaise: 100_000,
				chargesPaise: 2_000,
				gstPaise: 360,
				salesDate: null,
				keptBackPaise: 0,
				cardSalesPaise: null,
				expectedChargesPaise: null,
				orderId: 'ord_1',
				orderNumber: 'ST-1',
				paymentId: 'pay_1',
			},
		]);
	});

	it('checks each payout against what its payments were expected to cost (brief 26 revision 8, E4)', async () => {
		const { service, payments } = build();
		const expected = { chargesPaise: 1_800, gstPaise: 324, netPaise: 97_876, source: 'agreed' as const };
		payments.findByGatewayReference.mockResolvedValueOnce({ ...PAYMENTS[0], expected } as never);
		const preview = await service.preview(write());
		// The file took ₹20 + ₹3.60; ₹18 + ₹3.24 was expected: ₹2.36 less reached the bank.
		expect(preview.payouts[0]).toMatchObject({ expectedPaise: 97_876, differencePaise: -236, differingRows: 1 });
		expect(preview.payouts[0]?.rows[0]?.expectedChargesPaise).toBe(2_124);
		// A row found by its order number brings its payment's expectation too, or none.
		const byNumber = await service.preview(
			write({ kind: 'cod', provider: 'Shiprocket', rows: [row({ reference: 'ST-2' })] }),
		);
		expect(byNumber.payouts[0]?.rows[0]?.expectedChargesPaise).toBeNull();
		const noPayment = await service.preview(write({ rows: [row({ reference: 'ST-3' })] }));
		expect(noPayment.payouts[0]?.rows[0]?.expectedChargesPaise).toBeNull();
		const nothing = await service.preview(write({ rows: [row({ reference: 'ST-9' })] }));
		expect(nothing.payouts[0]).toMatchObject({ expectedPaise: null, differencePaise: 0 });
	});

	it('keeps a PayPal payment whose order is gone, with no order number', async () => {
		const { service } = build();
		const preview = await service.preview(write({ provider: 'PayPal', rows: [row({ reference: 'PP_9' })] }));
		expect(preview.payouts[0]?.rows[0]).toMatchObject({
			orderId: 'ord_gone',
			orderNumber: null,
			paymentId: 'pay_gone',
		});
	});

	it('falls back to the order number: the order’s gateway payment, or none when the order has no such payment', async () => {
		const { service, payments, orders } = build();
		const preview = await service.preview(
			write({
				rows: [row({ reference: 'ST-1' }), row({ reference: 'ST-3' }), row({ reference: 'ST-404' })],
			}),
		);
		expect(payments.findByGatewayReference).toHaveBeenCalledTimes(3);
		expect(orders.findByNumber.mock.calls.map(([number]) => number)).toEqual(['ST-1', 'ST-3', 'ST-404']);
		expect(preview.payouts[0]?.rows.map((r) => [r.reference, r.orderId, r.orderNumber, r.paymentId])).toEqual([
			['ST-1', 'ord_1', 'ST-1', 'pay_1'],
			// F-23: paid by UPI, which a UPI provider's payout pays out too.
			['ST-3', 'ord_3', 'ST-3', 'pay_3'],
			['ST-404', null, null, null],
		]);
		expect(preview.payouts[0]?.matched).toBe(2);
	});

	it('pays an order’s UPI or card money, the payment of the row’s amount first, never one not taken (F-23)', async () => {
		const { service } = build({
			payments: [
				payment('upi_waiting', { orderId: 'ord_3', method: 'upi', state: 'pending', amountINR: 1000 }),
				payment('upi_failed', { orderId: 'ord_3', method: 'upi', state: 'failed', amountINR: 1000 }),
				payment('cash_1', { orderId: 'ord_3', method: 'cash', amountINR: 1000 }),
				payment('card_1', { orderId: 'ord_3', method: 'card', amountINR: 600 }),
				payment('upi_part', { orderId: 'ord_3', method: 'upi', state: 'partRefunded', amountINR: 400 }),
				payment('cod_1', { orderId: 'ord_2', method: 'cashOnDelivery', state: 'void' }),
				payment('cod_2', { orderId: 'ord_2', method: 'cashOnDelivery', state: 'refunded' }),
			],
		});
		const gateway = await service.preview(
			write({
				provider: 'PhonePe',
				rows: [row({ reference: 'ST-3', grossPaise: 40_000 }), row({ reference: 'ST-3', grossPaise: 99_900 })],
			}),
		);
		expect(gateway.payouts[0]?.rows.map((r) => r.paymentId)).toEqual(['upi_part', 'card_1']);
		const cod = await service.preview(
			write({ kind: 'cod', provider: 'Delhivery', rows: [row({ reference: 'ST-2' })] }),
		);
		expect(cod.payouts[0]?.rows.map((r) => r.paymentId)).toEqual(['cod_2']);
	});

	it('clears UPI money from the ledger its receipt landed in, not the gateway’s clearing (F-23)', async () => {
		const { service, post } = build({
			own: { id: 'led_cc_clearing' },
			receipts: { 'receipt:pay_3': 'led_upi_card_clearing' },
		});
		await service.import(write({ provider: 'CCAvenue', rows: [row({ reference: 'ST-3' })] }), poster, now);
		const credits = (
			post.mock.calls[0]?.[0] as { lines: { ledger: unknown; creditPaise?: number }[] }
		).lines.filter((l) => l.creditPaise);
		expect(credits.map((l) => l.ledger)).toEqual([{ id: 'led_upi_card_clearing' }]);
	});

	it('never clears a payment whose money landed straight in a bank or cash ledger: it is not part of a payout (F-23, P7)', async () => {
		const upiInBank = payment('upi_bank', { orderId: 'ord_3', method: 'upi', amountINR: 1000 });
		const upiInCash = payment('upi_cash', { orderId: 'ord_2', method: 'upi', amountINR: 1000 });
		const { service, post, chart } = build({
			own: { id: 'led_cc_clearing' },
			payments: [upiInBank, upiInCash],
			receipts: { 'receipt:upi_bank': 'led_hdfc', 'receipt:upi_cash': 'led_cash' },
		});
		const preview = await service.preview(write({ provider: 'PhonePe', rows: [row({ reference: 'ST-3' })] }));
		// The check step still names the order and its payment.
		expect(preview.payouts[0]?.rows[0]).toMatchObject({ orderNumber: 'ST-3', paymentId: 'upi_bank' });
		const refusal = await service
			.import(
				write({
					provider: 'PhonePe',
					rows: [row({ reference: 'tr_x', grossPaise: 1 }), row({ reference: 'ST-3' })],
				}),
				poster,
				now,
			)
			.catch((error: unknown) => error);
		expect(refusal).toBeInstanceOf(BadRequestException);
		expect((refusal as BadRequestException).getResponse()).toMatchObject({
			issues: [
				{
					code: 'payout_payment_in_hand',
					path: 'rows',
					params: { payoutReference: 'UTR_1', orderNumber: 'ST-3' },
					message:
						'The payment of order ST-3 was received straight into a bank or cash ledger, so it is not part of payout UTR_1.',
				},
			],
		});
		await expect(
			service.import(write({ provider: 'PhonePe', rows: [row({ reference: 'ST-2' })] }), poster, now),
		).rejects.toThrow(BadRequestException);
		expect(post).not.toHaveBeenCalled();
		// The chart is read once for each preview and import.
		expect(chart).toHaveBeenCalledTimes(3);
	});

	it('names the row’s reference when a payment in hand has no order left (F-23, P7)', async () => {
		const { service } = build({ receipts: { 'receipt:pay_gone': 'led_bank' } });
		const refusal = await service
			.import(write({ provider: 'PayPal', rows: [row({ reference: 'PP_9' })] }), poster, now)
			.catch((error: unknown) => error);
		expect((refusal as BadRequestException).getResponse()).toMatchObject({
			issues: [{ code: 'payout_payment_in_hand', params: { orderNumber: 'PP_9' } }],
		});
	});

	it('picks the order’s payment still waiting in a clearing before one already in the bank, the row’s amount first (F-23, P7)', async () => {
		const { service, post } = build({
			payments: [
				payment('upi_bank', { orderId: 'ord_3', method: 'upi', amountINR: 1000 }),
				payment('card_wait', { orderId: 'ord_3', method: 'card', amountINR: 600 }),
				payment('upi_wait', { orderId: 'ord_3', method: 'upi', amountINR: 1000 }),
			],
			receipts: {
				'receipt:upi_bank': 'led_bank',
				'receipt:upi_wait': 'led_upi_card_clearing',
				// A ledger the chart no longer holds is not a bank or cash ledger.
				'receipt:card_wait': 'led_gone',
			},
		});
		const preview = await service.preview(
			write({
				provider: 'PhonePe',
				rows: [row({ reference: 'ST-3' }), row({ reference: 'ST-3', grossPaise: 7 })],
			}),
		);
		expect(preview.payouts[0]?.rows.map((r) => r.paymentId)).toEqual(['upi_wait', 'card_wait']);
		await service.import(write({ provider: 'PhonePe', rows: [row({ reference: 'ST-3' })] }), poster, now);
		const credits = (
			post.mock.calls[0]?.[0] as { lines: { ledger: unknown; creditPaise?: number }[] }
		).lines.filter((l) => l.creditPaise);
		expect(credits.map((l) => l.ledger)).toEqual([{ id: 'led_upi_card_clearing' }]);
	});

	it('looks up a provider it doesn’t know as a gateway, and a courier’s remittance, by order number only', async () => {
		const { service, payments } = build();
		const phonePe = await service.preview(write({ provider: 'PhonePe', rows: [row({ reference: 'ST-1' })] }));
		expect(phonePe.payouts[0]?.rows[0]?.paymentId).toBe('pay_1');
		const cod = await service.preview(
			write({
				kind: 'cod',
				provider: 'CCAvenue',
				rows: [row({ reference: 'ST-2' }), row({ reference: 'ST-1' })],
			}),
		);
		expect(payments.findByGatewayReference).not.toHaveBeenCalled();
		// A courier pays cash on delivery: the order's gateway payment is not what it remits.
		expect(cod.payouts[0]?.rows.map((r) => r.paymentId)).toEqual(['pay_2', null]);
	});
});

describe('the preview of a payout file (Q10)', () => {
	it('groups rows into payouts, oldest first, with their sums, and marks one imported before', async () => {
		const { service, repo } = build({ already: ['UTR_2'] });
		const preview = await service.preview(
			write({
				rows: [
					row({ payoutReference: 'UTR_2', date: '2026-11-25', reference: 'ST-404' }),
					row(),
					row({
						payoutReference: 'UTR_2',
						date: '2026-11-26',
						reference: 'ST-1',
						chargesPaise: 0,
						gstPaise: 0,
					}),
				],
			}),
		);
		// Known by the gateway and by the bank account, never by the name typed.
		expect(repo.payoutsHolding).toHaveBeenCalledWith([
			'gateway|bank:bank_1|UTR_1',
			'gateway|gateway:ccavenue|UTR_1',
			'gateway|bank:bank_1|UTR_2',
			'gateway|gateway:ccavenue|UTR_2',
		]);
		expect(preview.payouts.map((p) => p.importedAs)).toEqual([
			undefined,
			{ provider: 'CC Avenue', date: '2026-11-20' },
		]);
		expect(
			preview.payouts.map((p) => [
				p.payoutReference,
				p.date,
				p.rows.length,
				p.grossPaise,
				p.chargesPaise,
				p.gstPaise,
				p.netPaise,
				p.matched,
				p.already,
			]),
		).toEqual([
			['UTR_1', '2026-11-22', 1, 100_000, 2_000, 360, 97_640, 1, false],
			['UTR_2', '2026-11-26', 2, 200_000, 2_000, 360, 197_640, 1, true],
		]);
	});
});

describe('importing a payout file (Q10)', () => {
	it('leaves out a payout another import saved meanwhile, and runs again when the database refuses it', async () => {
		const { service, repo, post, inserted } = build();
		// Free when checked, held by the time it is written.
		repo.payoutsHolding.mockResolvedValueOnce([]);
		repo.payoutsHolding.mockImplementationOnce(async (holds: string[]) => [
			{ id: 'stl_other', provider: 'CCAvenue', date: '2026-11-22', holds },
		]);
		expect(await service.import(write(), poster, now)).toEqual({
			saved: [],
			skipped: ['UTR_1'],
			unmatched: [],
			paidBefore: [],
		});
		expect([post.mock.calls.length, inserted]).toEqual([0, []]);
		// Two saved at the same moment: the second insert is refused, and the payout is then found held.
		repo.insert.mockImplementationOnce(async () => {
			repo.payoutsHolding.mockImplementationOnce(async (holds: string[]) => [
				{ id: 'stl_other', provider: 'CCAvenue', date: '2026-11-22', holds },
			]);
			throw new PayoutHeldError();
		});
		expect((await service.import(write(), poster, now)).skipped).toEqual(['UTR_1']);
		repo.insert.mockRejectedValueOnce(new Error('the database went away'));
		await expect(service.import(write(), poster, now)).rejects.toThrow('the database went away');
	});

	it('refuses a bank account that doesn’t exist', async () => {
		const { service } = build();
		const refused = service.import(write({ bankAccountId: 'bank_9' }), poster, now);
		await expect(refused).rejects.toBeInstanceOf(NotFoundException);
		await expect(refused).rejects.toMatchObject(refusal('bank_account_not_found'));
	});

	it('refuses a new payout with nothing in it or more taken off than it held, but not one imported before', async () => {
		const empty = build().service.import(
			write({ rows: [row({ grossPaise: 0, chargesPaise: 0, gstPaise: 0 })] }),
			poster,
			now,
		);
		await expect(empty).rejects.toBeInstanceOf(BadRequestException);
		await expect(empty).rejects.toMatchObject(refusal('settlement_empty', { payoutReference: 'UTR_1' }));
		await expect(
			build().service.import(
				write({ rows: [row({ grossPaise: 1_000, chargesPaise: 1_000, gstPaise: 180 })] }),
				poster,
				now,
			),
		).rejects.toMatchObject(refusal('settlement_net_negative', { payoutReference: 'UTR_1' }));
		const { service, inserted } = build({ already: ['UTR_1'] });
		expect(await service.import(write({ rows: [row({ grossPaise: 0 })] }), poster, now)).toEqual({
			saved: [],
			skipped: ['UTR_1'],
			unmatched: [],
			paidBefore: [],
		});
		expect(inserted).toEqual([]);
	});

	it('posts each new payout at the shop’s first warehouse: Bank, charges and input IGST against Gateway clearing', async () => {
		const { service, post, inserted, audit } = build({ already: ['UTR_0'] });
		const result = await service.import(
			write({
				rows: [
					row({ payoutReference: 'UTR_0', date: '2026-11-20' }),
					row(),
					row({ reference: 'ST-404', grossPaise: 50_000, chargesPaise: 1_000, gstPaise: 180 }),
				],
			}),
			poster,
			now,
		);
		expect(result.skipped).toEqual(['UTR_0']);
		expect(result.saved).toHaveLength(1);
		const saved = result.saved[0] as Settlement;
		expect(saved.id).toMatch(/^stl_/);
		expect(saved).toMatchObject({
			kind: 'gateway',
			provider: 'CCAvenue',
			payoutReference: 'UTR_1',
			date: '2026-11-22',
			bankAccountId: 'bank_1',
			grossPaise: 150_000,
			chargesPaise: 3_000,
			gstPaise: 540,
			netPaise: 146_460,
			matched: 1,
			voucherId: 'jv_1',
			fileName: 'payouts.csv',
			createdAt: at,
			createdBy: 'adm_1',
		});
		expect(saved.rows.map((r) => r.paymentId)).toEqual(['pay_1', null]);
		expect(inserted).toEqual([saved]);
		expect(post).toHaveBeenCalledTimes(1);
		expect(post.mock.calls[0]).toEqual([
			{
				kind: 'receipt',
				date: '2026-11-22',
				narration: 'CCAvenue payout UTR_1',
				source: { type: 'settlement', id: saved.id, number: 'UTR_1' },
				idempotencyKey: `settlement:${saved.id}`,
				late: 'automatic',
				mayPostWhenClosed: false,
				lines: [
					{ ledger: { id: 'led_bank' }, debitPaise: 146_460, locationId: 'loc_bar' },
					{ ledger: { role: 'gateway_charges' }, debitPaise: 3_000, locationId: 'loc_bar' },
					{ ledger: { role: 'input_igst' }, debitPaise: 540, locationId: 'loc_bar' },
					{ ledger: { role: 'gateway_clearing' }, creditPaise: 100_000, locationId: 'loc_bar' },
					// A-11: nobody knows whose money the second row is, so it waits in Suspense.
					{ ledger: { id: 'led_payouts_not_matched' }, creditPaise: 50_000, locationId: 'loc_bar' },
				],
			},
			{ session: 'tx' },
			'adm_1',
		]);
		expect(audit).toHaveBeenCalledWith(
			expect.objectContaining({
				actorUserId: 'adm_1',
				action: 'settlement.import',
				entityType: 'settlement',
				entityId: saved.id,
				retentionTier: 'books',
				metadata: {
					provider: 'CCAvenue',
					payoutReference: 'UTR_1',
					netPaise: 146_460,
					matched: '1 of 2',
					waitingPaise: 50_000,
				},
				createdAt: at,
			}),
			{ session: 'tx' },
		);
	});

	it('posts a courier’s remittance at the bank account’s own location, against COD receivable, with no charges', async () => {
		const { service, post } = build({ accountLocation: 'loc_shop', locations: [] });
		const result = await service.import(
			write({
				kind: 'cod',
				provider: 'Shiprocket',
				rows: [row({ reference: 'ST-2', chargesPaise: 0, gstPaise: 0 })],
			}),
			poster,
			now,
		);
		expect(result.saved[0]).toMatchObject({ kind: 'cod', matched: 1, voucherId: 'jv_1' });
		expect(post.mock.calls[0]?.[0]).toMatchObject({
			narration: 'Shiprocket payout UTR_1',
			idempotencyKey: `settlement:${result.saved[0]?.id}`,
			lines: [
				{ ledger: { id: 'led_bank' }, debitPaise: 100_000, locationId: 'loc_shop' },
				{ ledger: { role: 'cod_receivable' }, creditPaise: 100_000, locationId: 'loc_shop' },
			],
		});
	});

	it('clears each row where its payment landed, else the gateway’s own clearing (brief 26 revision 8)', async () => {
		const { service, post } = build({
			own: { id: 'led_cc_clearing' },
			receipts: { 'receipt:pay_1': 'led_shared' },
			payments: [payment('pay_unposted', { orderId: 'ord_3', amountINR: 500 })],
		});
		await service.import(
			write({
				rows: [
					row({ reference: 'tr_1' }),
					// Its receipt isn't in the books, so nothing says where this one landed.
					row({ reference: 'ST-3', grossPaise: 50_000, keptBackPaise: 10_000 }),
				],
			}),
			poster,
			now,
		);
		const credits = (
			post.mock.calls[0]?.[0] as { lines: { ledger: unknown; creditPaise?: number }[] }
		).lines.filter((l) => l.creditPaise);
		expect(credits.map((l) => [l.ledger, l.creditPaise])).toEqual([
			[{ id: 'led_shared' }, 100_000],
			[{ id: 'led_cc_clearing' }, 40_000],
		]);
	});

	it('clears from Where money lands for a gateway it doesn’t know, or a receipt that says nothing', async () => {
		const credited = (post: { mock: { calls: unknown[][] } }) =>
			(post.mock.calls[0]?.[0] as { lines: { ledger: unknown; creditPaise?: number }[] }).lines
				.filter((l) => l.creditPaise)
				.map((l) => l.ledger);
		const unknown = build({ own: { id: 'led_cc_clearing' } });
		await unknown.service.import(write({ provider: 'PhonePe', rows: [row({ reference: 'ST-1' })] }), poster, now);
		expect(credited(unknown.post)).toEqual([{ role: 'gateway_clearing' }]);
		const silent = build({ receipts: { 'receipt:pay_1': 'none' } });
		await silent.service.import(write(), poster, now);
		expect(credited(silent.post)).toEqual([{ role: 'gateway_clearing' }]);
	});

	it('pays the bank less what a gateway kept back, and clears the sales less it (revision 7, D2)', async () => {
		const { service, post, inserted } = build();
		const result = await service.import(
			write({ provider: 'PayPal', rows: [row({ reference: 'PP_9', keptBackPaise: 50_000 })] }),
			poster,
			now,
		);
		expect(result.saved[0]).toMatchObject({ keptBackPaise: 50_000, netPaise: 47_640 });
		expect(inserted[0]?.rows[0]?.keptBackPaise).toBe(50_000);
		expect((post.mock.calls[0]?.[0] as { lines: unknown[] }).lines).toMatchObject([
			{ ledger: { id: 'led_bank' }, debitPaise: 47_640 },
			{ ledger: { role: 'gateway_charges' }, debitPaise: 2_000 },
			{ ledger: { role: 'input_igst' }, debitPaise: 360 },
			{ ledger: { role: 'gateway_clearing' }, creditPaise: 50_000 },
		]);
	});

	it('needs a location only when the books are set up and something new is to post', async () => {
		const noPlace = { accountLocation: null, locations: [] };
		await expect(build(noPlace).service.import(write(), poster, now)).rejects.toMatchObject(
			refusal('books_need_a_location'),
		);
		const allImported = build({ ...noPlace, already: ['UTR_1'] });
		expect(await allImported.service.import(write(), poster, now)).toEqual({
			saved: [],
			skipped: ['UTR_1'],
			unmatched: [],
			paidBefore: [],
		});
		// Before the books are set up a payout is saved with no voucher, by nobody when no one is signed in.
		const { service, post, audit } = build({ ...noPlace, posts: false });
		const result = await service.import(write(), undefined);
		expect(result.saved[0]).toMatchObject({ voucherId: null, createdBy: null });
		expect(post).not.toHaveBeenCalled();
		expect(audit).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: null }), { session: 'tx' });
	});
});

describe('a payout that pays a payment again (C-13)', () => {
	const beforeIt = { paidOut: [paidBy('pay_1', 100_000)] };

	it('shows the payment, what is paid, what is left and what the row pays, and books it only when chosen', async () => {
		const { service, inserted, post, payments, audit } = build(beforeIt);
		const again = row({ payoutReference: 'UTR_9' });
		const other = row({ payoutReference: 'UTR_99', reference: 'ST-3' });
		const preview = await service.preview(write({ rows: [again, other] }));
		const shown = preview.payouts.map((p) => [p.payoutReference, p.accept !== null, p.rows[0]?.beyond]);
		expect(shown).toEqual([
			[
				'UTR_9',
				true,
				{
					currency: 'INR',
					amount: 1_000,
					paid: 1_000,
					left: 0,
					pays: 1_000,
					by: [{ provider: 'CCAvenue', payoutReference: 'UTR_0', date: '2026-11-15' }],
				},
			],
			['UTR_99', false, undefined],
		]);
		// Not chosen: left out and named, and the rest of the file is booked.
		const first = await service.import(write({ rows: [again, other] }), poster, now);
		expect([first.saved.map((s) => s.payoutReference), first.paidBefore]).toEqual([['UTR_99'], ['UTR_9']]);
		expect(post).toHaveBeenCalledTimes(1);
		// Chosen from what the check showed: booked, the choice kept in the history and never on the payout's rows.
		const accept = preview.payouts[0]?.accept as string;
		const second = await service.import(write({ rows: [again], acceptedPayouts: [accept] }), poster, now);
		expect([second.saved.map((s) => s.payoutReference), second.paidBefore]).toEqual([['UTR_9'], []]);
		expect(inserted.at(-1)?.rows[0]).not.toHaveProperty('beyond');
		expect(payments.claimForPayout).toHaveBeenLastCalledWith(['pay_1'], { session: 'tx' });
		expect(audit.mock.calls.at(-1)?.[0]['metadata']).toMatchObject({ paidBeyond: 'ST-1' });
	});

	it('asks nothing about a payment that is gone since its row found it', async () => {
		const { service, payments } = build(beforeIt);
		vi.spyOn(payments, 'findById').mockResolvedValue(null);
		const [payout] = (await service.preview(write())).payouts;
		expect([payout?.rows[0]?.paymentId, payout?.rows[0]?.beyond, payout?.accept]).toEqual([
			'pay_1',
			undefined,
			null,
		]);
	});

	it('takes the rest of a payment paid in part without a question, and asks about one row more', async () => {
		const { service } = build({ paidOut: [paidBy('pay_1', 60_000)] });
		const part = (payoutReference: string, date: string) =>
			row({ payoutReference, date, grossPaise: 40_000, chargesPaise: 0, gstPaise: 0 });
		const file = write({ rows: [part('UTR_A', '2026-11-22'), part('UTR_B', '2026-11-23')] });
		expect((await service.preview(file)).payouts.map((p) => p.rows[0]?.beyond?.left ?? null)).toEqual([null, 0]);
		const answer = await service.import(file, poster, now);
		expect([answer.saved.map((s) => s.payoutReference), answer.paidBefore]).toEqual([['UTR_A'], ['UTR_B']]);
	});

	it('leaves out a payout whose payment another file paid between the check and the booking, chosen or not', async () => {
		const { service, repo, post } = build();
		repo.paidOutOf.mockResolvedValueOnce([]);
		repo.paidOutOf.mockResolvedValueOnce([paidBy('pay_1', 100_000)]);
		expect(await service.import(write(), poster, now)).toMatchObject({ saved: [], paidBefore: ['UTR_1'] });
		// Chosen with one payout before it, two by the time it is written: more than was shown.
		const { service: again, repo: books } = build(beforeIt);
		const accept = (await again.preview(write())).payouts[0]?.accept as string;
		books.paidOutOf.mockResolvedValueOnce([paidBy('pay_1', 100_000)]);
		books.paidOutOf.mockResolvedValueOnce([paidBy('pay_1', 100_000), paidBy('pay_1', 100_000, 'UTR_7')]);
		const late = await again.import(write({ acceptedPayouts: [accept] }), poster, now);
		expect([late.saved, late.paidBefore, post.mock.calls.length]).toEqual([[], ['UTR_1'], 0]);
	});

	it('names the row’s reference in the history when the payment’s order is gone', async () => {
		const gone = { rows: [row({ reference: 'PP_9' })], provider: 'PayPal' };
		const { service, audit } = build({ paidOut: [paidBy('pay_gone', 100_000)] });
		const accept = (await service.preview(write(gone))).payouts[0]?.accept as string;
		await service.import(write({ ...gone, acceptedPayouts: [accept] }), poster, now);
		expect(audit.mock.calls[0]?.[0]['metadata']).toMatchObject({ paidBeyond: 'PP_9' });
	});
});

describe('payout rows that match no payment (A-11)', () => {
	type PostedLine = { ledger: unknown; debitPaise?: number; creditPaise?: number; locationId: string };
	const linesOf = (post: { mock: { calls: unknown[][] } }, call = 0) =>
		(post.mock.calls[call]?.[0] as { lines: PostedLine[] }).lines;
	const credits = (post: { mock: { calls: unknown[][] } }, call = 0) =>
		linesOf(post, call)
			.filter((line) => line.creditPaise)
			.map((line) => [line.ledger, line.creditPaise]);
	const SUSPENSE = { id: 'led_payouts_not_matched' };
	const entries = {
		jv_1: { idempotencyKey: 'settlement:stl_w', latestId: null, lines: [{ locationId: 'loc_bar' }] },
	};
	/** A payout in the books whose first row found no payment when it came in. */
	const waitingPayout = (over: Partial<Settlement> = {}, reference = 'tr_1'): Settlement =>
		({
			id: 'stl_w',
			kind: 'gateway',
			provider: 'CCAvenue',
			gateway: 'ccavenue',
			payoutReference: 'UTR_W',
			date: '2026-11-22',
			voucherId: 'jv_1',
			matched: 0,
			waitingPaise: 100_000,
			rows: [
				{
					reference,
					grossPaise: 100_000,
					chargesPaise: 2_000,
					gstPaise: 360,
					salesDate: null,
					keptBackPaise: 0,
					cardSalesPaise: null,
					expectedChargesPaise: null,
					orderId: null,
					orderNumber: null,
					paymentId: null,
					waiting: { paise: 100_000, cleared: null },
				},
			],
			...over,
		}) as unknown as Settlement;

	it('wait in Suspense, less what the gateway kept back, and the payout says how much', async () => {
		const { service, post, inserted, ensureRoleLedger } = build();
		await service.import(
			write({ rows: [row(), row({ reference: 'ST-404', grossPaise: 50_000, keptBackPaise: 5_000 })] }),
			poster,
			now,
		);
		expect(ensureRoleLedger).toHaveBeenCalledWith(
			'payouts_not_matched',
			'Payouts not matched',
			'suspense_account',
			'adm_1',
		);
		expect(credits(post)).toEqual([
			[{ role: 'gateway_clearing' }, 100_000],
			[SUSPENSE, 45_000],
		]);
		expect(inserted[0]).toMatchObject({ waitingPaise: 45_000, matched: 1 });
		expect(inserted[0]?.rows.map((one) => one.waiting)).toEqual([undefined, { paise: 45_000, cleared: null }]);
	});

	it('make no Suspense ledger for a payout whose rows are all matched', async () => {
		const { service, inserted, ensureRoleLedger } = build();
		await service.import(write(), poster, now);
		expect(ensureRoleLedger).not.toHaveBeenCalled();
		expect(inserted[0]).not.toHaveProperty('waitingPaise');
	});

	it('wait there for a courier too, beside what its landing clears', async () => {
		const { service, post } = build();
		await service.import(
			write({
				kind: 'cod',
				provider: 'Shiprocket',
				rows: [
					row({ reference: 'ST-2', chargesPaise: 0, gstPaise: 0 }),
					row({ reference: 'ST-404', grossPaise: 30_000, chargesPaise: 0, gstPaise: 0 }),
				],
			}),
			poster,
			now,
		);
		expect(credits(post)).toEqual([
			[{ role: 'cod_receivable' }, 100_000],
			[SUSPENSE, 30_000],
		]);
	});

	it('are cleared off the payment’s own clearing once it is recorded, and only once', async () => {
		const expected = { chargesPaise: 1_800, gstPaise: 324, netPaise: 97_876, source: 'agreed' as const };
		const { service, repo, payments, post, audit } = build({
			settlements: [waitingPayout()],
			own: { id: 'led_cc_clearing' },
			receipts: { 'receipt:pay_1': 'led_shared' },
			undo: { entries },
		});
		payments.findByGatewayReference.mockResolvedValue({ ...PAYMENTS[0], expected } as never);
		expect(await service.matchWaiting(now)).toEqual({ cleared: 1, refused: [] });
		expect(payments.claimForPayout).toHaveBeenCalledWith(['pay_1'], { session: 'tx' });
		expect(post.mock.calls).toEqual([
			[
				{
					kind: 'journal',
					date: '2026-11-28',
					narration: 'Payout UTR_W: tr_1 is order ST-1',
					source: { type: 'settlement', id: 'stl_w', number: 'UTR_W' },
					idempotencyKey: 'settlement:stl_w:row0',
					late: 'automatic',
					lines: [
						{ ledger: { role: 'payouts_not_matched' }, debitPaise: 100_000, locationId: 'loc_bar' },
						{ ledger: { id: 'led_shared' }, creditPaise: 100_000, locationId: 'loc_bar' },
					],
				},
				{ session: 'tx' },
				null,
			],
		]);
		const [saved, was, context] = repo.saveCleared.mock.calls[0] as [Settlement, number, unknown];
		expect([was, context]).toEqual([100_000, { session: 'tx' }]);
		expect(saved).toMatchObject({ matched: 1, waitingPaise: 0, expectedPaise: 97_876, differencePaise: -236 });
		expect(saved.rows[0]).toMatchObject({
			orderId: 'ord_1',
			orderNumber: 'ST-1',
			paymentId: 'pay_1',
			expectedChargesPaise: 2_124,
			waiting: { paise: 100_000, cleared: { on: '2026-11-28', at, voucherId: 'jv_1' } },
		});
		expect(audit.mock.calls[0]?.[0]).toMatchObject({
			action: 'settlement.rowMatched',
			entityId: 'stl_w',
			retentionTier: 'books',
			metadata: { payoutReference: 'UTR_W', reference: 'tr_1', order: 'ST-1', paise: 100_000 },
		});
		// The next look finds nothing that waits.
		expect(await service.matchWaiting()).toEqual({ cleared: 0, refused: [] });
		expect(post).toHaveBeenCalledOnce();
	});

	it('are cleared on the first open day when today’s month is shut, naming the order by its id when it is gone', async () => {
		const gone = build({
			settlements: [waitingPayout({ provider: 'PayPal', gateway: 'paypal' } as never, 'PP_9')],
			own: { id: 'led_pp_clearing' },
			undo: { entries },
		});
		gone.post.mockResolvedValueOnce({ id: 'jv_late', date: '2026-12-01' } as never);
		await gone.service.matchWaiting(now);
		expect(gone.post.mock.calls[0]?.[0]).toMatchObject({ narration: 'Payout UTR_W: PP_9 is order ord_gone' });
		expect(gone.repo.saveCleared.mock.calls[0]?.[0].rows[0]?.waiting?.cleared).toEqual({
			on: '2026-12-01',
			at,
			voucherId: 'jv_late',
		});
		expect(gone.audit.mock.calls[0]?.[0]).toMatchObject({ metadata: { order: 'ord_gone' } });
	});

	it('clear a courier’s row off Cash on delivery with couriers, and off its own clearing when it has one', async () => {
		const cod = { kind: 'cod', provider: 'Shiprocket', gateway: undefined } as never;
		const plain = build({ settlements: [waitingPayout(cod, 'ST-2')], undo: { entries } });
		await plain.service.matchWaiting(now);
		expect(credits(plain.post)).toEqual([[{ role: 'cod_receivable' }, 100_000]]);
		const own = build({
			settlements: [waitingPayout({ ...(cod as object), methodRowId: 'pm_sr' }, 'ST-2')],
			methods: {
				rows: [{ id: 'pm_sr', parentId: null, kind: 'courier', name: 'Shiprocket' }],
				clearing: { pm_sr: 'led_sr' },
			},
			undo: { entries },
		});
		await own.service.matchWaiting(now);
		expect(credits(own.post)).toEqual([[{ id: 'led_sr' }, 100_000]]);
	});

	it('save the match alone for a payout saved before the books were set up', async () => {
		const { service, repo, post, balancesAt } = build({ settlements: [waitingPayout({ voucherId: null })] });
		expect(await service.matchWaiting(now)).toEqual({ cleared: 1, refused: [] });
		expect([post.mock.calls.length, balancesAt.mock.calls.length]).toEqual([0, 0]);
		expect(repo.saveCleared.mock.calls[0]?.[0].rows[0]?.waiting?.cleared).toEqual({
			on: '2026-11-28',
			at,
			voucherId: null,
		});
	});

	it('go on waiting without a payment, with one already in the bank, or with one payouts have paid in full', async () => {
		const unknown = build({ settlements: [waitingPayout({}, 'ST-404')], undo: { entries } });
		const inHand = build({
			settlements: [waitingPayout()],
			receipts: { 'receipt:pay_1': 'led_hdfc' },
			undo: { entries },
		});
		const paid = build({
			settlements: [waitingPayout()],
			paidOut: [paidBy('pay_1', 100_000)],
			undo: { entries },
		});
		for (const { service, repo, post } of [unknown, inHand, paid]) {
			expect(await service.matchWaiting(now)).toEqual({ cleared: 0, refused: [] });
			expect([post.mock.calls.length, repo.saveCleared.mock.calls.length]).toEqual([0, 0]);
		}
	});

	it('clear one of two rows that name the same payment: the second would pay it twice', async () => {
		const two = waitingPayout();
		const { service, repo } = build({
			settlements: [{ ...two, rows: [...two.rows, ...two.rows], waitingPaise: 200_000 }],
			undo: { entries },
		});
		expect(await service.matchWaiting(now)).toEqual({ cleared: 1, refused: [] });
		expect(repo.saveCleared.mock.calls[0]?.[0]).toMatchObject({ matched: 1, waitingPaise: 100_000 });
	});

	it('are looked for beside rows that matched when the payout came in, which are left alone', async () => {
		const one = waitingPayout();
		const matched = { ...one.rows[0], reference: 'tr_2', waiting: undefined } as Settlement['rows'][number];
		const { service, repo, post } = build({
			settlements: [{ ...one, rows: [matched, ...one.rows], matched: 1 }],
			undo: { entries },
		});
		expect(await service.matchWaiting(now)).toEqual({ cleared: 1, refused: [] });
		expect(post.mock.calls[0]?.[0]).toMatchObject({ idempotencyKey: 'settlement:stl_w:row1' });
		expect(repo.saveCleared.mock.calls[0]?.[0].rows[0]).toEqual(matched);
	});

	it('are left as they are when the payout was undone or its row cleared since it was read', async () => {
		const { service, repo, post } = build({ settlements: [waitingPayout()], undo: { entries } });
		for (const since of [{ undone: { on: '2026-11-28' } }, { rows: [{ reference: 'tr_1' }] }, { rows: [] }]) {
			repo.waiting.mockResolvedValueOnce([waitingPayout()]);
			vi.spyOn(repo, 'get').mockResolvedValueOnce({ ...waitingPayout(), ...since } as never);
			expect(await service.matchWaiting(now)).toEqual({ cleared: 0, refused: [] });
		}
		const cleared = waitingPayout();
		const [first] = cleared.rows;
		const done = { paise: 100_000, cleared: { on: '2026-11-28', at, voucherId: 'jv_1' } };
		for (const since of [null, { ...cleared, rows: [{ ...first, waiting: done }] }]) {
			repo.waiting.mockResolvedValueOnce([waitingPayout()]);
			vi.spyOn(repo, 'get').mockResolvedValueOnce(since as never);
			expect(await service.matchWaiting(now)).toEqual({ cleared: 0, refused: [] });
		}
		expect(post).not.toHaveBeenCalled();
	});

	it('name a row whose entry is refused, and go on with the others', async () => {
		const other = {
			...waitingPayout({}, 'PP_9'),
			id: 'stl_x',
			provider: 'PayPal',
			gateway: 'paypal',
		} as Settlement;
		const { service, post } = build({ settlements: [waitingPayout(), other], undo: { entries } });
		post.mockRejectedValueOnce(new BadRequestException('voucher_problem:period_locked'));
		expect(await service.matchWaiting(now)).toEqual({
			cleared: 1,
			refused: [{ reference: 'tr_1', why: 'voucher_problem:period_locked' }],
		});
		const raced = build({
			settlements: [waitingPayout()],
			suspense: { savedMeanwhile: true },
			undo: { entries },
		});
		expect((await raced.service.matchWaiting(now)).refused).toEqual([
			{ reference: 'tr_1', why: 'The payout changed at the same moment' },
		]);
		expect(raced.audit).not.toHaveBeenCalled();
	});

	it('are all left while Suspense holds less than they come to: a person moved money out of it', async () => {
		const { service, post, balancesAt } = build({
			settlements: [waitingPayout()],
			suspense: { holdsPaise: 99_999 },
			undo: { entries },
		});
		expect(await service.matchWaiting(now)).toEqual({
			cleared: 0,
			refused: [
				{
					reference: 'Payouts not matched',
					why: 'holds less than its rows, so a person moved money out of it',
				},
			],
		});
		expect(balancesAt).toHaveBeenCalledWith('2026-11-28', { every: true });
		balancesAt.mockResolvedValueOnce({} as never);
		expect((await service.matchWaiting(now)).cleared).toBe(0);
		expect(post).not.toHaveBeenCalled();
	});

	it('stop between two rows when the job has to', async () => {
		const { service, post } = build({ settlements: [waitingPayout()], undo: { entries } });
		expect(await service.matchWaiting(now, AbortSignal.abort())).toEqual({ cleared: 0, refused: [] });
		expect(post).not.toHaveBeenCalled();
	});

	it('go back with their payout when it is undone, never on a day before their own entry', async () => {
		const [first] = waitingPayout().rows;
		const cleared = (on: string, voucherId: string | null) =>
			({ ...first, waiting: { paise: 100_000, cleared: { on, at, voucherId } } }) as Settlement['rows'][number];
		const { service, undoByKeys } = build({
			settlements: [
				waitingPayout({
					rows: [
						cleared('2026-11-26', 'jv_7'),
						cleared('2026-12-01', 'jv_8'),
						cleared('2026-11-26', null),
						first as Settlement['rows'][number],
					],
				}),
			],
			undo: { entries },
		});
		await service.undo('stl_w', { reason: 'the wrong file' }, poster, now);
		const reason = 'Payout UTR_W undone: the wrong file';
		expect(undoByKeys.mock.calls.map(([keys, write]) => [keys, write])).toEqual([
			[['settlement:stl_w:row0'], { on: '2026-11-28', reason }],
			[['settlement:stl_w:row1'], { on: '2026-12-01', reason }],
			[['settlement:stl_w'], { on: '2026-11-28', reason }],
		]);
	});

	it('turn nothing round for a payout that is gone when its undo reads it', async () => {
		const { service, repo, undoByKeys } = build({ settlements: [waitingPayout()], undo: { entries } });
		vi.spyOn(repo, 'get').mockResolvedValueOnce(waitingPayout()).mockResolvedValueOnce(null);
		await service.undo('stl_w', { reason: 'the wrong file' }, poster, now);
		expect(undoByKeys.mock.calls.map(([keys]) => keys)).toEqual([['settlement:stl_w']]);
	});
});

describe('undoing a payout imported by mistake (C-13, NB-04)', () => {
	const payout = (over: Partial<Settlement> = {}) =>
		({
			id: 'stl_1',
			kind: 'gateway',
			provider: 'CCAvenue',
			gateway: 'ccavenue',
			payoutReference: 'UTR_1',
			date: '2026-11-20',
			rows: [],
			voucherId: 'jv_1',
			...over,
		}) as unknown as Settlement;
	const entries = {
		jv_1: { idempotencyKey: 'settlement:gateway:CCAvenue:UTR_1', latestId: null },
		// Edited on the voucher page once: its second version stands.
		jv_2: { idempotencyKey: 'settlement:stl_2', latestId: 'jv_3' },
		jv_3: { idempotencyKey: 'edit:jv_2:1', latestId: null },
	};
	const asked = { reason: 'the wrong file' };

	it('turns its own entry round today and marks it once, by the key that entry has', async () => {
		const { service, repo, audit, undoHold, undoByKeys } = build({ settlements: [payout()], undo: { entries } });
		const undone = await service.undo('stl_1', asked, poster, now);
		expect(undoHold).toHaveBeenCalledWith(['settlement:gateway:CCAvenue:UTR_1'], '2026-11-28', '2026-11-28');
		expect(undoByKeys).toHaveBeenCalledWith(
			['settlement:gateway:CCAvenue:UTR_1'],
			{ on: '2026-11-28', reason: 'Payout UTR_1 undone: the wrong file' },
			{ session: 'tx' },
			'adm_1',
			false,
		);
		const mark = { on: '2026-11-28', reason: 'the wrong file', at, by: 'adm_1', voucherId: 'jv_undo' };
		expect(undone.undone).toEqual(mark);
		expect(audit.mock.calls[0]?.[0]).toMatchObject({ action: 'settlement.undo', entityId: 'stl_1' });
		// Pressed again: the same answer, and nothing is turned round twice.
		expect((await service.undo('stl_1', asked, poster, now)).undone).toEqual(mark);
		expect([undoByKeys.mock.calls.length, repo.markUndone.mock.calls.length]).toEqual([1, 1]);
	});

	it('follows an entry edited since to the version that stands, and undoes a payout the books never took', async () => {
		const edited = build({ settlements: [payout({ voucherId: 'jv_2' })], undo: { entries } });
		await edited.service.undo('stl_1', { ...asked, on: '2026-11-27' }, undefined, now);
		expect(edited.undoHold).toHaveBeenCalledWith(['edit:jv_2:1'], '2026-11-27', '2026-11-28');
		const unposted = build({ settlements: [payout({ voucherId: null })] });
		const done = await unposted.service.undo('stl_1', asked, poster);
		expect([done.undone?.voucherId, unposted.undoByKeys.mock.calls[0]?.[0]]).toEqual([null, []]);
	});

	it('answers the second of two people with the first one’s undo, and passes on any other failure', async () => {
		const raced = build({ settlements: [payout()], undo: { entries, raced: true } });
		expect((await raced.service.undo('stl_1', asked, poster, now)).undone).toEqual({ reason: 'theirs' });
		expect(raced.audit).not.toHaveBeenCalled();
		const failing = build({ settlements: [payout()], undo: { entries } });
		failing.undoByKeys.mockRejectedValueOnce(new BadRequestException('voucher_problem:period_locked'));
		await expect(failing.service.undo('stl_1', asked, poster, now)).rejects.toThrow(
			'voucher_problem:period_locked',
		);
	});

	it('is refused while a bank line is matched, and while its provider’s fee invoice of the month is', async () => {
		const held = build({ settlements: [payout()], undo: { entries, hold: 'undo_bank_matched' } });
		await expect(held.service.undo('stl_1', asked, poster, now)).rejects.toMatchObject(
			refusal('undo_bank_matched'),
		);
		const invoice = { number: 'CCA/11', status: 'matched', methodRowId: 'pm_cca' };
		const methods = {
			rows: [
				{ id: 'pm_cca', parentId: null, kind: 'gateway', gateway: 'ccavenue' },
				{ id: 'pm_paypal', parentId: null, kind: 'gateway', gateway: 'paypal' },
			],
			clearing: {},
		};
		const matched = (feeInvoices: unknown[]) =>
			build({ settlements: [payout()], methods, undo: { entries, feeInvoices } });
		const counted = matched([invoice]);
		await expect(counted.service.undo('stl_1', asked, poster, now)).rejects.toMatchObject({
			response: {
				issues: [{ code: 'settlement_fee_invoice_matched', params: { number: 'CCA/11', month: '2026-11' } }],
			},
		});
		expect(counted.repo.feeInvoices).toHaveBeenCalledWith('2026-11');
		// Only saved, of another gateway, or of a row that is gone: nothing rests on this payout.
		const free = matched([
			{ ...invoice, status: 'saved' },
			{ ...invoice, methodRowId: 'pm_paypal' },
			{ ...invoice, methodRowId: 'pm_gone' },
		]);
		expect((await free.service.undo('stl_1', asked, poster, now)).undone?.by).toBe('adm_1');
	});
});

describe('the list of payouts and the unsettled gateway payments (Q10)', () => {
	const settlement = {
		id: 'stl_1',
		kind: 'gateway',
		payoutReference: 'UTR_1',
		date: '2026-11-20',
		locationId: null,
		rows: [],
	} as unknown as Settlement;

	it('flags gateway payments 7 to 90 days old, by the day in India, that no payout has paid, or only in part', async () => {
		const { service, repo, payments } = build({
			settlements: [settlement],
			received: [
				payment('pay_a', { gateway: { id: 'ccavenue', reference: 'tr_a' }, receivedOn: '2026-11-12' }),
				payment('pay_b', { orderId: 'ord_2', reference: 'ST-2', receivedOn: '2026-11-13', amountINR: 450 }),
				payment('pay_c', { gateway: { id: 'paypal', reference: null }, reference: 'PP_ref' }),
				payment('pay_paid', { gateway: { id: 'ccavenue', reference: 'tr_p' } }),
				payment('pay_part', { gateway: { id: 'ccavenue', reference: 'tr_q' } }),
			],
			paidOut: [paidBy('pay_paid', 100_000), paidBy('pay_part', 60_000)],
		});
		const query = {
			kind: 'gateway',
			from: '2026-11-01',
			to: '2026-11-30',
			page: 1,
			pageSize: 20,
			show: 'all',
		} as const;
		// 01:30 on 28 Nov in India, still the 27th in UTC.
		const list = await service.list(query, new Date('2026-11-27T20:00:00.000Z'));
		expect(repo.list).toHaveBeenCalledWith(query, []);
		expect(payments.listGatewayReceived).toHaveBeenCalledWith('2026-08-30', '2026-11-21');
		expect(repo.paidOutOf).toHaveBeenCalledWith(['pay_a', 'pay_b', 'pay_c', 'pay_paid', 'pay_part']);
		expect(list).toEqual({
			items: [{ ...settlement, stores: [], machines: [] }],
			total: 1,
			counts: { gateway: 1, cod: 0 },
			unsettled: [
				{
					paymentId: 'pay_a',
					orderId: 'ord_1',
					gateway: 'ccavenue',
					reference: 'tr_a',
					receivedOn: '2026-11-12',
					amountINR: 1000,
					paidINR: 0,
				},
				{
					paymentId: 'pay_b',
					orderId: 'ord_2',
					gateway: 'gateway',
					reference: 'ST-2',
					receivedOn: '2026-11-13',
					amountINR: 450,
					paidINR: 0,
				},
				{
					paymentId: 'pay_c',
					orderId: 'ord_1',
					gateway: 'paypal',
					reference: 'PP_ref',
					receivedOn: '2026-11-10',
					amountINR: 1000,
					paidINR: 0,
				},
				{
					paymentId: 'pay_part',
					orderId: 'ord_1',
					gateway: 'ccavenue',
					reference: 'tr_q',
					receivedOn: '2026-11-10',
					amountINR: 400,
					paidINR: 600,
				},
			],
		});
		const today = await service.list(query);
		expect(today.unsettled).toHaveLength(4);
	});

	it('opens one payout, and refuses one that doesn’t exist', async () => {
		const { service } = build({ settlements: [settlement] });
		expect(await service.get('stl_1')).toBe(settlement);
		const missing = service.get('stl_9');
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('settlement_not_found'));
	});
});

describe('the settlement routes', () => {
	it('hand each call to the service; reading needs accounts.index, preview and import accounts.edit', async () => {
		const settlements = new Proxy(
			{},
			{
				get:
					(_t, name: string) =>
					(...args: unknown[]) => [name, ...args],
			},
		);
		const c = new SettlementsController(settlements as never);
		const query = {
			kind: 'cod',
			from: '2026-11-01',
			to: '2026-11-30',
			page: 1,
			pageSize: 20,
			show: 'all',
		} as const;
		const body = write();
		expect([c.list(query), c.preview(body), c.import(body, poster), c.import(body), c.get('stl_1')]).toEqual([
			['list', query],
			['preview', body],
			['import', body, poster],
			['import', body, undefined],
			['get', 'stl_1'],
		]);
		expect(c.undo('stl_1', { reason: 'the wrong file' }, poster)).toEqual([
			'undo',
			'stl_1',
			{ reason: 'the wrong file' },
			poster,
		]);
		const perm = (m: keyof SettlementsController) =>
			new Reflector().get(PERMISSIONS_KEY, SettlementsController.prototype[m]);
		expect([perm('list'), perm('get')]).toEqual([['accounts.index'], ['accounts.index']]);
		expect([perm('preview'), perm('import'), perm('undo')]).toEqual(Array(3).fill(['accounts.edit']));
		expect(Reflect.getMetadata('providers', BanksModule)).toContain(SettlementsService);
		expect(Reflect.getMetadata('controllers', BanksModule)).toContain(SettlementsController);
	});
});

describe('a store’s card machine payouts (revision 6, C2)', () => {
	const GARIAHAT = [
		{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
		{ id: 'loc_gar', active: true, warehouse: false, shipsOnline: false, createdAt: '2026-02-01' },
	];
	const card = (rows: SettlementRowWrite[]) =>
		write({ kind: 'card_machine', provider: 'HDFC POS', locationId: 'loc_gar', rows });
	// The brief's batches: 12 Nov pays the card sales of 11 Nov (18,500 at Gariahat); 13 Nov's batch names 12 Nov.
	const batches = [
		row({ payoutReference: 'UTR_441', date: '2026-11-12', reference: 'batch 0441', grossPaise: 1_850_000 }),
		row({
			payoutReference: 'UTR_442',
			date: '2026-11-13',
			reference: 'batch 0442',
			grossPaise: 620_000,
			salesDate: '2026-11-12',
		}),
	].map((r) => ({ ...r, chargesPaise: 27_750, gstPaise: 4_995 }));

	it('matches each batch to the store’s own card sales on its day, reading each day once', async () => {
		const { service, payments } = build({ locations: GARIAHAT });
		const preview = await service.preview(card([...batches, { ...batches[0]!, reference: 'batch 0441b' }]));
		expect(
			preview.payouts.map((p) => [
				p.payoutReference,
				p.matched,
				p.rows.map((r) => [r.salesDate, r.cardSalesPaise]),
			]),
		).toEqual([
			[
				'UTR_441',
				2,
				[
					['2026-11-11', 1_850_000],
					['2026-11-11', 1_850_000],
				],
			],
			['UTR_442', 0, [['2026-11-12', 0]]],
		]);
		expect(payments.listCardReceived.mock.calls).toEqual([
			['2026-11-11', '2026-11-11'],
			['2026-11-12', '2026-11-12'],
		]);
		expect(payments.findByGatewayReference).not.toHaveBeenCalled();
	});

	it('posts a matched payout at the store: Bank, bank charges, CGST and SGST against UPI and card clearing', async () => {
		const { service, post, inserted } = build({ locations: GARIAHAT });
		const result = await service.import(card(batches), poster, now);
		// A batch with no card sales on its day is listed, never posted.
		expect([result.saved.map((s) => s.payoutReference), result.unmatched]).toEqual([['UTR_441'], ['UTR_442']]);
		expect(inserted[0]).toMatchObject({
			kind: 'card_machine',
			locationId: 'loc_gar',
			matched: 1,
			netPaise: 1_817_255,
		});
		expect(post.mock.calls[0]?.[0]).toMatchObject({
			narration: 'HDFC POS payout UTR_441',
			idempotencyKey: `settlement:${inserted[0]?.id}`,
			lines: [
				{ ledger: { id: 'led_bank' }, debitPaise: 1_817_255, locationId: 'loc_gar' },
				{ ledger: { role: 'bank_charges' }, debitPaise: 27_750, locationId: 'loc_gar' },
				{ ledger: { role: 'input_cgst' }, debitPaise: 2_498, locationId: 'loc_gar' },
				{ ledger: { role: 'input_sgst' }, debitPaise: 2_497, locationId: 'loc_gar' },
				{ ledger: { role: 'upi_card_clearing' }, creditPaise: 1_850_000, locationId: 'loc_gar' },
			],
		});
	});

	it('refuses a store that isn’t an active location', async () => {
		const { service } = build({ locations: GARIAHAT });
		await expect(service.import({ ...card(batches), locationId: 'loc_closed' }, poster, now)).rejects.toMatchObject(
			refusal('location_unknown'),
		);
	});
});

describe('a card machine provider’s or a courier’s payout, picked from Payment methods (brief 26 revision 9, F5)', () => {
	const node = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		parentId: null,
		kind: 'card',
		name: { en: id, bn: '' },
		order: 0,
		on: true,
		terminalId: null,
		...over,
	});
	const METHOD_ROWS = [
		node('pm_card'),
		node('pm_pine', { parentId: 'pm_card' }),
		node('pm_plutus1', { parentId: 'pm_pine', terminalId: '8812' }),
		node('pm_plutus2', { parentId: 'pm_pine', terminalId: '8813', order: 1 }),
		node('pm_mswipe', { parentId: 'pm_card', order: 1 }),
		node('pm_cod', { kind: 'cashOnDelivery' }),
	];
	const methods = { rows: METHOD_ROWS, clearing: { pm_plutus1: 'led_pine', pm_cod: 'led_ship' } };
	const machineRows = [
		row({
			payoutReference: 'PL-1',
			date: '2026-11-12',
			reference: 'b1',
			grossPaise: 1_200_000,
			chargesPaise: 0,
			gstPaise: 0,
			terminalId: ' 8812 ',
		}),
		row({
			payoutReference: 'PL-1',
			date: '2026-11-12',
			reference: 'b2',
			grossPaise: 650_000,
			chargesPaise: 0,
			gstPaise: 0,
			terminalId: '8813',
		}),
	];

	it('matches each batch to its machine by terminal ID, and to that machine’s card sales of its day', async () => {
		const { service } = build({ methods });
		const preview = await service.preview(
			write({ kind: 'card_machine', provider: 'Pine Labs', methodRowId: 'pm_pine', rows: machineRows }),
		);
		expect(preview.payouts[0]?.rows.map((r) => [r.instrumentId, r.terminalId, r.cardSalesPaise])).toEqual([
			['pm_plutus1', ' 8812 ', 1_200_000],
			['pm_plutus2', '8813', 650_000],
		]);
		expect(preview.payouts[0]?.matched).toBe(2);
		const unknown = await service.preview(
			write({
				kind: 'card_machine',
				provider: 'Pine Labs',
				methodRowId: 'pm_pine',
				rows: [row({ date: '2026-11-12', terminalId: '9999' })],
			}),
		);
		expect(unknown.payouts[0]?.rows[0]).toMatchObject({ instrumentId: null, cardSalesPaise: 0 });
		// Two batches of one machine and day read its sales once.
		const twice = await build({ methods }).service.preview(
			write({
				kind: 'card_machine',
				provider: 'Pine Labs',
				methodRowId: 'pm_pine',
				rows: [
					row({ date: '2026-11-12', terminalId: '8813' }),
					row({ date: '2026-11-12', reference: 'b9', terminalId: '8813' }),
				],
			}),
		);
		expect(twice.payouts[0]?.rows.map((r) => r.cardSalesPaise)).toEqual([650_000, 650_000]);
	});

	it('takes the only machine for a batch with no terminal ID, the provider itself when it has none inside', async () => {
		const { service } = build({ methods });
		const lone = await service.preview(
			write({
				kind: 'card_machine',
				provider: 'Mswipe',
				methodRowId: 'pm_mswipe',
				rows: [row({ date: '2026-11-12' })],
			}),
		);
		expect(lone.payouts[0]?.rows[0]).toMatchObject({
			instrumentId: 'pm_mswipe',
			cardSalesPaise: 0,
			terminalId: null,
		});
		const none = build();
		const unwired = await none.service.preview(
			write({
				kind: 'card_machine',
				provider: 'Pine Labs',
				methodRowId: 'pm_pine',
				rows: [row({ date: '2026-11-12' })],
			}),
		);
		expect(unwired.payouts[0]?.rows[0]).toMatchObject({ instrumentId: null, cardSalesPaise: 0 });
	});

	it('posts a provider’s payout against each machine’s clearing, the shared one for a machine without, and keeps the provider', async () => {
		const { service, post, inserted } = build({ methods });
		await service.import(
			write({ kind: 'card_machine', provider: 'Pine Labs', methodRowId: 'pm_pine', rows: machineRows }),
			undefined,
		);
		const lines = (post.mock.calls[0]?.[0] as { lines: { ledger: unknown; creditPaise?: number }[] }).lines;
		expect(lines.filter((l) => l.creditPaise)).toEqual([
			expect.objectContaining({ ledger: { id: 'led_pine' }, creditPaise: 1_200_000 }),
			expect.objectContaining({ ledger: { role: 'upi_card_clearing' }, creditPaise: 650_000 }),
		]);
		expect(inserted[0]).toMatchObject({ methodRowId: 'pm_pine', provider: 'pm_pine', gateway: null });
	});

	it('posts a courier’s remittance against its own clearing, else where money lands', async () => {
		const own = build({ methods });
		await own.service.import(
			write({ kind: 'cod', provider: 'Shiprocket', methodRowId: 'pm_cod', rows: [row({ reference: 'ST-2' })] }),
			undefined,
		);
		const ownLines = (own.post.mock.calls[0]?.[0] as { lines: { ledger: unknown; creditPaise?: number }[] }).lines;
		expect(ownLines.find((l) => l.creditPaise)?.ledger).toEqual({ id: 'led_ship' });
		const elsewhere = build({ methods: { rows: METHOD_ROWS, clearing: {} } });
		await elsewhere.service.import(
			write({ kind: 'cod', provider: 'Shiprocket', methodRowId: 'pm_cod', rows: [row({ reference: 'ST-2' })] }),
			undefined,
		);
		const otherLines = (elsewhere.post.mock.calls[0]?.[0] as { lines: { ledger: unknown; creditPaise?: number }[] })
			.lines;
		expect(otherLines.find((l) => l.creditPaise)?.ledger).toEqual({ role: 'cod_receivable' });
		const unwired = build();
		await unwired.service.import(
			write({ kind: 'cod', provider: 'Shiprocket', methodRowId: 'pm_cod', rows: [row({ reference: 'ST-2' })] }),
			undefined,
		);
		expect(unwired.inserted[0]).toMatchObject({ methodRowId: 'pm_cod' });
	});
});

describe('a provider’s charges by its State, its card types and its stores (brief 26 revisions 10 H9 and 11 K8)', () => {
	const node = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		parentId: null,
		kind: 'card',
		name: { en: id, bn: '' },
		order: 0,
		on: true,
		terminalId: null,
		usedAt: null,
		...over,
	});
	const METHOD_ROWS = [
		node('pm_card'),
		node('pm_pine', { parentId: 'pm_card', charges: { creditCard: { percent: 1, flatINR: 0, gstPercent: 18 } } }),
		node('pm_plutus1', {
			parentId: 'pm_pine',
			terminalId: '8812',
			usedAt: { online: false, locationIds: ['loc_gar'] },
			placesBefore: [{ usedAt: { online: false, locationIds: ['loc_bar'] }, until: '2026-11-15' }],
		}),
		node('pm_gw', { kind: 'gateway' }),
		node('pm_cca', {
			kind: 'gateway',
			parentId: 'pm_gw',
			gateway: 'ccavenue',
			name: { en: 'CCAvenue', bn: '' },
		}),
	];
	const LOCS = [
		{
			id: 'loc_bar',
			name: 'Barasat',
			stateCode: '19',
			active: true,
			warehouse: true,
			shipsOnline: true,
			createdAt: '2026-01-01',
		},
		{ id: 'loc_gar', name: 'Gariahat', stateCode: '19', active: true, warehouse: true, createdAt: '2026-02-01' },
	];
	const charged = (fees: { supplierId: string | null; chargesLedgerId: string | null }) =>
		build({
			methods: { rows: METHOD_ROWS, clearing: {}, fees },
			suppliers: { sup_pine: { stateCode: '09' }, sup_wb: { stateCode: '19' } },
			locations: LOCS,
		});
	const lines = (post: ReturnType<typeof build>['post']) =>
		(post.mock.calls[0]?.[0] as { lines: { ledger: unknown; debitPaise?: number }[] }).lines.filter(
			(l) => l.debitPaise,
		);

	it('books a gateway’s charges to its row’s ledger, their GST by the invoicing supplier’s State', async () => {
		const other = charged({ supplierId: 'sup_pine', chargesLedgerId: 'led_fees' });
		await other.service.import(write({ provider: ' ccavenue ' }), undefined);
		expect(lines(other.post).map((l) => [l.ledger, l.debitPaise])).toEqual([
			[{ id: 'led_bank' }, 97_640],
			[{ id: 'led_fees' }, 2_000],
			[{ role: 'input_igst' }, 360],
		]);
		const ours = charged({ supplierId: 'sup_wb', chargesLedgerId: null });
		await ours.service.import(write(), undefined);
		expect(lines(ours.post).map((l) => l.ledger)).toEqual([
			{ id: 'led_bank' },
			{ role: 'gateway_charges' },
			{ role: 'input_cgst' },
			{ role: 'input_sgst' },
		]);
		// A supplier gone, or a gateway with no row of its own: as before.
		const gone = charged({ supplierId: 'sup_gone', chargesLedgerId: null });
		await gone.service.import(write(), undefined);
		expect(lines(gone.post).map((l) => l.ledger)).toContainEqual({ role: 'input_igst' });
		const unnamed = charged({ supplierId: 'sup_wb', chargesLedgerId: 'led_fees' });
		await unnamed.service.import(write({ provider: 'PhonePe' }), undefined);
		expect(lines(unnamed.post).map((l) => l.ledger)).toContainEqual({ role: 'gateway_charges' });
		// No supplier set to look up: the split stays as before, the ledger still the row's.
		const noSuppliers = build({
			methods: { rows: METHOD_ROWS, clearing: {}, fees: { supplierId: 'sup_pine', chargesLedgerId: null } },
		});
		await noSuppliers.service.import(write(), undefined);
		expect(lines(noSuppliers.post).map((l) => l.ledger)).toContainEqual({ role: 'input_igst' });
	});

	it('expects each machine row only at the rate typed for its card type’s way, none when nothing is typed (16 Dec 2026)', async () => {
		const typed = METHOD_ROWS.map((r) =>
			r.id === 'pm_pine'
				? {
						...r,
						charges: {
							creditCard: { percent: 1, flatINR: 0, gstPercent: 18 },
							upi: { percent: 0.5, flatINR: 0, gstPercent: null },
						},
					}
				: r,
		);
		const { service } = build({ methods: { rows: typed, clearing: {} } });
		const preview = await service.preview(
			write({
				kind: 'card_machine',
				provider: 'Pine Labs',
				methodRowId: 'pm_pine',
				rows: [
					row({ date: '2026-11-12', terminalId: '8812', cardType: 'RuPay Debit' }),
					row({ date: '2026-11-12', reference: 'b2', terminalId: '8812', cardType: 'Visa Credit' }),
					row({ date: '2026-11-12', reference: 'b3', terminalId: '8812', cardType: 'Visa Debit' }),
					row({ date: '2026-11-12', reference: 'b4', terminalId: '8812' }),
					row({ date: '2026-11-12', reference: 'b5', terminalId: '9999', cardType: 'Visa Credit' }),
					row({ date: '2026-11-12', reference: 'b6', terminalId: '8812', cardType: 'UPI' }),
				],
			}),
		);
		// RuPay debit is a debit card like any other, and no debit-card rate is typed: nothing expected. UPI at its own
		// typed rate, its GST the law's rate on the day.
		expect(preview.payouts[0]?.rows.map((r) => r.expectedChargesPaise)).toEqual([
			null,
			1_180,
			null,
			null,
			null,
			590,
		]);
		const unwired = await build().service.preview(
			write({
				kind: 'card_machine',
				provider: 'Pine Labs',
				methodRowId: 'pm_pine',
				rows: [row({ date: '2026-11-12', cardType: 'UPI' })],
			}),
		);
		expect(unwired.payouts[0]?.rows[0]?.expectedChargesPaise).toBeNull();
	});

	it('lists one store’s payouts, with each payout’s machines and their stores on its day', async () => {
		const payout = (id: string, date: string, over: Partial<Settlement> = {}) =>
			({
				id,
				kind: 'card_machine',
				payoutReference: id,
				date,
				locationId: null,
				rows: [
					{ instrumentId: 'pm_plutus1' },
					{ instrumentId: 'pm_plutus1' },
					{ instrumentId: 'pm_lost' },
					{ instrumentId: null },
				],
				...over,
			}) as unknown as Settlement;
		const { service, repo } = build({
			methods: { rows: METHOD_ROWS, clearing: {} },
			locations: LOCS,
			settlements: [payout('p_old', '2026-11-10'), payout('p_new', '2026-11-20', { locationId: 'loc_x' })],
		});
		const query = {
			kind: 'card_machine',
			from: '2026-11-01',
			to: '2026-11-30',
			page: 1,
			pageSize: 20,
			show: 'all',
		} as const;
		const list = await service.list({ ...query, locationId: 'loc_bar' }, new Date('2026-11-30T06:00:00.000Z'));
		expect(repo.list).toHaveBeenCalledWith({ ...query, locationId: 'loc_bar' }, ['pm_plutus1']);
		expect(list.items.map((p) => [p.id, p.stores, p.machines])).toEqual([
			['p_old', ['Barasat'], ['pm_plutus1 (2)', 'pm_lost (1)']],
			['p_new', ['loc_x', 'Gariahat'], ['pm_plutus1 (2)', 'pm_lost (1)']],
		]);
		await service.list({ ...query, locationId: 'loc_gar' }, new Date('2026-11-30T06:00:00.000Z'));
		expect(repo.list).toHaveBeenLastCalledWith({ ...query, locationId: 'loc_gar' }, ['pm_plutus1']);
		await service.list({ ...query, locationId: 'loc_none' }, new Date('2026-11-30T06:00:00.000Z'));
		expect(repo.list).toHaveBeenLastCalledWith({ ...query, locationId: 'loc_none' }, []);
	});
});

describe('refunds a gateway or card machine took out of a payout (F1, 19 Dec 2026)', () => {
	/** RF/26-27/000014: ₹480 back to order ST-1's CCAvenue payment, paid out of the shared gateway clearing. */
	const voucher = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		number: `RF/26-27/${id}`,
		orderId: 'ord_1',
		paymentId: 'pay_1',
		how: 'gateway',
		status: 'refunded',
		...over,
	});
	const note = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		number: `CN/26-27/${id}`,
		orderId: 'ord_2',
		refund: { status: 'paid', method: 'gateway', paymentId: 'pay_x' },
		...over,
	});
	const refundRow = (over: Partial<SettlementRowWrite> = {}) =>
		row({ grossPaise: 0, refundPaise: 48_000, chargesPaise: 280, gstPaise: 50, ...over });
	const REFUNDS = {
		vouchers: [voucher('rf_14')],
		notes: [note('cn_5')],
		posted: {
			'refundVoucher:rf_14': { ledgerId: 'led_shared', paise: 48_000 },
			'creditNoteRefund:cn_5': { ledgerId: 'led_ccav', paise: 20_000 },
		},
	};

	it('matches a refund row to its refund voucher by the gateway’s id, else to a credit note by the order number', async () => {
		const { service, repo } = build({ refunds: REFUNDS });
		const preview = await service.preview(
			write({
				rows: [
					row(),
					refundRow(),
					refundRow({ reference: 'ST-2', refundPaise: 20_000, terminalId: '8812' }),
					refundRow({ reference: 'ST-404' }),
				],
			}),
		);
		const [payout] = preview.payouts;
		expect(
			payout?.rows.slice(1).map((r) => [r.orderNumber, r.paymentId, r.refundDocument?.number ?? null]),
		).toEqual([
			['ST-1', null, 'RF/26-27/rf_14'],
			['ST-2', null, 'CN/26-27/cn_5'],
			[null, null, null],
		]);
		expect(payout?.rows[2]).toMatchObject({ terminalId: '8812', refundPaise: 20_000, cardSalesPaise: null });
		// Gross ₹1,000; ₹480 + ₹200 + ₹480 refunds taken; charges ₹20 + 3 × ₹2.80 and GST ₹3.60 + 3 × ₹0.50.
		expect(payout).toMatchObject({ grossPaise: 100_000, refundPaise: 116_000, netPaise: -19_350, matched: 3 });
		expect(repo.refundDocumentsTaken).toHaveBeenCalledWith(['rf_14']);
	});

	it('finds a credit note’s refund paid in a later round, newest first, and one whose money came back (B7-ED5)', async () => {
		const undo = (how: string, method: string | null = 'gateway') => ({ how, method });
		const rounds = note('cn_7', {
			refund: {
				status: 'paid',
				method: 'gateway',
				paymentId: 'pay_x',
				undone: [undo('came_back'), undo('never_left'), undo('came_back', 'bank_transfer')],
			},
		});
		const { service, repo } = build({
			refunds: {
				notes: [rounds],
				posted: {
					'creditNoteRefund:cn_7~3': { ledgerId: 'led_ccav', paise: 30_000 },
					'creditNoteRefund:cn_7': { ledgerId: 'led_ccav', paise: 20_000 },
				},
			},
		});
		const preview = await service.preview(
			write({
				rows: [
					refundRow({ reference: 'ST-2', refundPaise: 30_000 }),
					refundRow({ reference: 'ST-2', refundPaise: 20_000 }),
				],
			}),
		);
		expect(preview.payouts[0]?.rows.map((r) => r.refundDocument)).toEqual([
			{ type: 'creditNote', id: 'cn_7~3', number: 'CN/26-27/cn_7' },
			{ type: 'creditNote', id: 'cn_7', number: 'CN/26-27/cn_7' },
		]);
		// Round 3 paid now, then round 0 whose money came back; round 1 never went out, round 2 went by hand.
		expect(repo.refundDocumentsTaken).toHaveBeenCalledWith(['cn_7~3', 'cn_7']);
		expect(
			refundRounds({ id: 'cn_8', number: null, refund: null } as never, new Set(['gateway']), () => true),
		).toEqual([]);
		expect(
			refundRounds({ id: 'cn_8', number: 'CN/8', refund: null } as never, new Set(['gateway']), () => true),
		).toEqual([]);
		expect(
			refundRounds(
				{
					id: 'cn_8',
					number: 'CN/8',
					refund: { status: 'due', method: null, undone: [undo('came_back', null)] },
				} as never,
				new Set(['gateway']),
				() => true,
			),
		).toEqual([]);
	});

	it('takes only a refund made through the same gateway, refunded, of the same payment and amount, once', async () => {
		const { service } = build({
			refunds: {
				vouchers: [
					voucher('rf_bank', { how: 'bank_transfer' }),
					voucher('rf_waiting', { status: 'waiting_for_gateway' }),
					voucher('rf_other_payment', { paymentId: 'pay_9' }),
					voucher('rf_unposted'),
					voucher('rf_no_credit'),
					voucher('rf_earlier'),
					voucher('rf_small'),
					voucher('rf_a'),
				],
				notes: [
					note('cn_draft', { number: null }),
					note('cn_due', { refund: { status: 'due', method: 'gateway', paymentId: null } }),
					note('cn_none', { refund: null }),
					note('cn_no_method', { refund: { status: 'paid', method: null, paymentId: null } }),
					note('cn_other', {
						orderId: 'ord_1',
						refund: { status: 'paid', method: 'gateway', paymentId: 'pay_9' },
					}),
				],
				posted: {
					'refundVoucher:rf_bank': { ledgerId: 'led_hdfc', paise: 48_000 },
					'refundVoucher:rf_waiting': { ledgerId: 'led_shared', paise: 48_000 },
					'refundVoucher:rf_other_payment': { ledgerId: 'led_shared', paise: 48_000 },
					'refundVoucher:rf_no_credit': 'no credit',
					'refundVoucher:rf_earlier': { ledgerId: 'led_shared', paise: 48_000 },
					'refundVoucher:rf_small': { ledgerId: 'led_shared', paise: 47_000 },
					'refundVoucher:rf_a': { ledgerId: 'led_shared', paise: 48_000 },
					'creditNoteRefund:cn_no_method': { ledgerId: 'led_shared', paise: 48_000 },
				},
				taken: ['rf_earlier'],
			},
		});
		// Two rows for the same ₹480: the first takes RF rf_a, the second finds none left.
		const preview = await service.preview(
			write({ rows: [refundRow(), refundRow(), refundRow({ reference: 'ST-2' })] }),
		);
		expect(preview.payouts[0]?.rows.map((r) => r.refundDocument?.id ?? null)).toEqual(['rf_a', null, null]);
		expect(preview.payouts[0]?.matched).toBe(1);
	});

	it('shows an imported payout’s own refunds again, and leaves a refund unread without its books entry', async () => {
		const { service, repo } = build({
			already: ['UTR_1'],
			refunds: { ...REFUNDS, taken: ['rf_14'] },
			payments: PAYMENTS.filter((p) => p.id !== 'pay_1'),
		});
		const preview = await service.preview(write({ rows: [refundRow()] }));
		expect(preview.payouts[0]?.rows[0]?.refundDocument?.id).toBe('rf_14');
		expect(repo.refundDocumentsTaken).not.toHaveBeenCalled();
		// The refunded payment found, its order gone: no order number.
		const gone = build({
			refunds: { vouchers: [voucher('rf_9', { orderId: 'ord_gone', paymentId: 'pay_gone' })], posted: {} },
		});
		const unread = await gone.service.preview(
			write({ provider: 'PayPal', rows: [refundRow({ reference: 'PP_9' })] }),
		);
		expect(unread.payouts[0]?.rows[0]).toMatchObject({
			orderId: 'ord_gone',
			orderNumber: null,
			refundDocument: null,
		});
		const read = build({
			refunds: {
				vouchers: [voucher('rf_9', { orderId: 'ord_gone', paymentId: 'pay_gone' })],
				posted: { 'refundVoucher:rf_9': { ledgerId: 'led_shared', paise: 48_000 } },
			},
		});
		const found = await read.service.preview(
			write({ provider: 'PayPal', rows: [refundRow({ reference: 'PP_9' })] }),
		);
		expect(found.payouts[0]?.rows[0]).toMatchObject({ orderNumber: null, refundDocument: { id: 'rf_9' } });
	});

	it('finds no refund when refund vouchers and credit notes aren’t wired, and reads a courier’s row as a payment', async () => {
		const { service } = build();
		const preview = await service.preview(write({ rows: [refundRow()] }));
		expect(preview.payouts[0]?.rows[0]).toMatchObject({ orderId: 'ord_1', refundDocument: null });
		// The contract refuses refunds on a courier's file; were one to arrive, it is matched as a payment.
		const courier = await service.preview(
			write({ kind: 'cod', provider: 'Shiprocket', rows: [refundRow({ reference: 'ST-2' })] }),
		);
		expect(courier.payouts[0]?.rows[0]).toMatchObject({ paymentId: 'pay_2' });
	});

	it('posts the bank what reached it and clears the payments less the refund, from where the refund was paid', async () => {
		const { service, post, inserted } = build({
			refunds: REFUNDS,
			receipts: { 'receipt:pay_1': 'led_ccav' },
			payments: [payment('pay_1', { gateway: { id: 'ccavenue', reference: 'tr_1' }, amountINR: 2_500 })],
		});
		const done = await service.import(
			write({ rows: [row({ grossPaise: 250_000 }), refundRow({ reference: 'ST-2', refundPaise: 20_000 })] }),
			poster,
			now,
		);
		expect(done.saved).toHaveLength(1);
		const lines = (post.mock.calls[0]?.[0] as { lines: Record<string, unknown>[] }).lines;
		// ₹2,500 less the ₹200 refund, ₹22.80 charges and ₹4.10 GST reach the bank; the refund was paid from CCAvenue's
		// own clearing too, so that clearing is credited ₹2,300.
		expect(lines.map((l) => [l['ledger'], l['debitPaise'] ?? 0, l['creditPaise'] ?? 0])).toEqual([
			[{ id: 'led_bank' }, 227_310, 0],
			[{ role: 'gateway_charges' }, 2_280, 0],
			[{ role: 'input_igst' }, 410, 0],
			[{ id: 'led_ccav' }, 0, 230_000],
		]);
		expect(inserted[0]).toMatchObject({ refundPaise: 20_000, netPaise: 227_310, matched: 2 });
		expect(inserted[0]?.rows[1]?.refundDocument).toEqual({
			type: 'creditNote',
			id: 'cn_5',
			number: 'CN/26-27/cn_5',
		});
		// A refund paid from another clearing: that clearing is debited back.
		const other = build({ refunds: REFUNDS, receipts: { 'receipt:pay_1': 'led_ccav' } });
		await other.service.import(write({ rows: [row(), refundRow()] }), poster, now);
		const otherLines = (other.post.mock.calls[0]?.[0] as { lines: Record<string, unknown>[] }).lines;
		expect(otherLines.slice(-2).map((l) => [l['ledger'], l['debitPaise'] ?? 0, l['creditPaise'] ?? 0])).toEqual([
			[{ id: 'led_ccav' }, 0, 100_000],
			[{ id: 'led_shared' }, 48_000, 0],
		]);
	});

	it('refuses a new payout whose refund row matches no refund, but skips one imported before', async () => {
		const { service, post } = build({ refunds: REFUNDS });
		await expect(
			service.import(write({ rows: [row(), refundRow({ reference: 'ST-404' })] }), poster, now),
		).rejects.toMatchObject(
			refusal('settlement_refund_unmatched', { payoutReference: 'UTR_1', reference: 'ST-404' }),
		);
		expect(post).not.toHaveBeenCalled();
		const again = build({ refunds: REFUNDS, already: ['UTR_1'] });
		const done = await again.service.import(
			write({ rows: [row(), refundRow({ reference: 'ST-404' })] }),
			poster,
			now,
		);
		expect([done.saved, done.skipped]).toEqual([[], ['UTR_1']]);
	});

	it('takes a card machine’s refund back from where it was paid, with or without its provider (F1)', async () => {
		const machineRefunds = {
			vouchers: [voucher('rf_card', { orderId: 'ord_g1', paymentId: 'card_1', how: 'card_machine' })],
			posted: { 'refundVoucher:rf_card': { ledgerId: 'led_plutus_refunds', paise: 50_000 } },
		};
		const stores = [
			{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
			{ id: 'loc_gar', active: true, warehouse: false, shipsOnline: false, createdAt: '2026-02-01' },
		];
		const store = build({ refunds: machineRefunds, locations: stores });
		await store.service.import(
			write({
				kind: 'card_machine',
				provider: 'HDFC POS',
				locationId: 'loc_gar',
				rows: [
					row({ reference: 'B-1', grossPaise: 1_850_000, salesDate: '2026-11-11' }),
					refundRow({ reference: 'ST-G1', refundPaise: 50_000 }),
				],
			}),
			poster,
			now,
		);
		const storeLines = (store.post.mock.calls[0]?.[0] as { lines: Record<string, unknown>[] }).lines;
		expect(storeLines.slice(-2).map((l) => [l['ledger'], l['debitPaise'] ?? 0, l['creditPaise'] ?? 0])).toEqual([
			[{ role: 'upi_card_clearing' }, 0, 1_850_000],
			[{ id: 'led_plutus_refunds' }, 50_000, 0],
		]);
		// The same refund on a provider's payout, its batch matched to Plutus 1 by terminal ID.
		const provider = build({
			refunds: machineRefunds,
			locations: stores,
			methods: {
				rows: [
					{
						id: 'pm_pine',
						parentId: null,
						kind: 'card',
						name: { en: 'Pine Labs', bn: '' },
						terminalId: null,
					},
					{
						id: 'pm_plutus1',
						parentId: 'pm_pine',
						kind: 'card',
						name: { en: 'Plutus 1', bn: '' },
						terminalId: '8812',
					},
				],
				clearing: { pm_plutus1: 'led_plutus1' },
			},
		});
		await provider.service.import(
			write({
				kind: 'card_machine',
				provider: 'Pine Labs',
				methodRowId: 'pm_pine',
				rows: [
					row({ reference: 'B-1', grossPaise: 1_200_000, salesDate: '2026-11-11', terminalId: '8812' }),
					refundRow({ reference: 'ST-G1', refundPaise: 50_000, terminalId: '8812' }),
				],
			}),
			poster,
			now,
		);
		const providerLines = (provider.post.mock.calls[0]?.[0] as { lines: Record<string, unknown>[] }).lines;
		expect(providerLines.slice(-2).map((l) => [l['ledger'], l['debitPaise'] ?? 0, l['creditPaise'] ?? 0])).toEqual([
			[{ id: 'led_plutus1' }, 0, 1_200_000],
			[{ id: 'led_plutus_refunds' }, 50_000, 0],
		]);
	});

	it('clears a refund whose entry can no longer be read like any other row', async () => {
		const { service } = build({ refunds: REFUNDS });
		const read = service as unknown as { refundLedger(row: unknown): Promise<unknown> };
		expect(
			await read.refundLedger({ refundDocument: { type: 'creditNote', id: 'cn_gone', number: 'CN/9' } }),
		).toBeNull();
		expect(await read.refundLedger({ refundDocument: null })).toBeNull();
	});
});
