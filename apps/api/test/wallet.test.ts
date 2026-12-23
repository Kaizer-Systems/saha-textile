import { UnauthorizedException } from '@nestjs/common';
import type { WalletEntry, WalletMove } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { REFUND_VOUCHER_REPOSITORY } from '../src/infra/tokens';
import { ReturnsModule } from '../src/returns/returns.module';
import { ShopCheckoutModule } from '../src/shop-checkout/shop-checkout.module';
import {
	AdminBusinessWalletController,
	AdminOrderWalletController,
	AdminWalletController,
	StorefrontWalletController,
} from '../src/wallet/wallet.controller';
import { WalletModule } from '../src/wallet/wallet.module';
import { WalletService } from '../src/wallet/wallet.service';

/** The customer wallet (owner, 29 Nov 2026): moves from documents, once each, and the two read routes. */

function store() {
	const entries: WalletEntry[] = [];
	let balance = 0;
	let held = 0;
	const repo = {
		apply: async (move: WalletMove) => {
			if (move.amountINR < 0 && balance - held < -move.amountINR) throw new Error('wallet_balance_short');
			balance += move.amountINR;
			const entry = { ...move, balanceAfterINR: balance } as WalletEntry;
			entries.push(entry);
			return entry;
		},
		balance: async () => balance,
		held: async () => held,
		hold: async (_customerId: string, amountINR: number) => (held += amountINR),
		findByKey: async (key: string) => entries.find((e) => e.key === key) ?? null,
		list: async () => ({ items: [...entries].reverse(), total: entries.length }),
		listForOrder: async (orderId: string) => entries.filter((e) => e.orderId === orderId),
	};
	return { service: new WalletService(repo as never), entries };
}

const AT = new Date('2026-11-29T10:00:00.000Z');
const refund = {
	customerId: 'cus_1',
	kind: 'refund' as const,
	amountINR: 9_400,
	order: { id: 'ord_1', number: 'ST-2611-482190' },
	document: { type: 'refundVoucher' as const, id: 'rf_1', number: 'RF/26-27/000019' },
	by: 'adm_1',
};

describe('customer wallet service', () => {
	it('puts a refund in and a spend out, each once, keyed by its document', async () => {
		const { service, entries } = store();
		const credit = await service.move(refund, AT);
		expect(credit).toMatchObject({ amountINR: 9_400, key: 'refundVoucher:rf_1:refund', note: '', by: 'adm_1' });
		expect(await service.move(refund, AT)).toBe(credit);
		const spend = await service.move(
			{
				...refund,
				kind: 'spent',
				amountINR: 5_000.004,
				order: { id: 'ord_2', number: 'ST-2611-503377' },
				document: { type: 'payment', id: 'pay_9', number: null },
				note: 'Checkout',
			},
			AT,
		);
		expect(spend).toMatchObject({ amountINR: -5_000, balanceAfterINR: 4_400, note: 'Checkout' });
		expect(entries).toHaveLength(2);
		expect(await service.balance('cus_1')).toBe(4_400);
		expect((await service.listForOrder('ord_2')).map((e) => e.id)).toEqual([spend.id]);
		expect(await service.view('cus_1', { page: 1, pageSize: 20 })).toMatchObject({
			balanceINR: 4_400,
			total: 2,
			page: 1,
			pageSize: 20,
		});
	});
});

describe('a balance held while a dispute is open (30 Nov 2026)', () => {
	it('rounds half a paisa away from zero, in or out (owner money rule, 19 Dec 2026)', async () => {
		const { service } = store();
		// ₹10,000.005 is ₹10,000.01 going in and −₹10,000.01 going out (the old rounding gave ₹10,000.00).
		const credit = await service.move({ ...refund, amountINR: 10_000.005 }, AT);
		const spend = await service.move(
			{
				...refund,
				kind: 'spent',
				amountINR: 10_000.005,
				document: { type: 'payment', id: 'pay_10', number: null },
			},
			AT,
		);
		expect([credit.amountINR, spend.amountINR]).toEqual([10_000.01, -10_000.01]);
	});

	it('holds what can be spent, never more, keeps it from a spend, and lets it go', async () => {
		const { service } = store();
		expect(await service.hold('cus_1', 500, AT as never)).toBe(0);
		await service.move(refund, AT);
		expect(await service.hold('cus_1', 12_000)).toBe(9_400);
		expect(await service.available('cus_1')).toBe(0);
		await expect(
			service.move(
				{ ...refund, kind: 'spent', amountINR: 100, document: { type: 'payment', id: 'p9', number: null } },
				AT,
			),
		).rejects.toThrow('wallet_balance_short');
		await service.release('cus_1', 9_400);
		await service.release('cus_1', 0);
		expect(await service.available('cus_1')).toBe(9_400);
		expect((await service.view('cus_1', { page: 1, pageSize: 20 })).heldINR).toBe(0);
	});
});

describe('a refund paid in PayPal instead', () => {
	it('takes the money back out of the wallet (W11)', async () => {
		const { service } = store();
		await service.move(refund, AT);
		const out = await service.move(
			{
				...refund,
				kind: 'paid_in_paypal',
				document: { type: 'paypalRefund', id: 'ppr_1', number: '8AB12345CD' },
			},
			AT,
		);
		expect(out).toMatchObject({ amountINR: -9_400, balanceAfterINR: 0, key: 'paypalRefund:ppr_1:paid_in_paypal' });
	});
});

describe('an order’s wallet entries for its Payments card (wallet brief W12)', () => {
	const entry = (id: string, type: string) =>
		({ id, document: { type, id, number: null } }) as unknown as WalletEntry;
	const wallets = {
		listForOrder: async () => [
			entry('rf_1', 'refundVoucher'),
			entry('cn_1', 'creditNote'),
			entry('rf_2', 'refundVoucher'),
		],
	};

	it('carries the PayPal share each refund voucher kept, and nothing for other documents', async () => {
		const vouchers = {
			listForOrder: async () => [
				{ id: 'rf_1', chargeINR: 636 },
				{ id: 'rf_2', chargeINR: 0 },
			],
		};
		const service = new WalletService(wallets as never, vouchers as never);
		expect((await service.forOrder('ord_1')).map((e) => e.keptINR)).toEqual([636, 0, 0]);
		// Without the vouchers' store (an older wiring), nothing is shown as kept.
		expect((await new WalletService(wallets as never).forOrder('ord_1')).map((e) => e.keptINR)).toEqual([0, 0, 0]);
	});

	it('is wired to the refund vouchers’ store, optional and last', () => {
		const params = Reflect.getMetadata('self:paramtypes', WalletService) as { index: number; param: unknown }[];
		expect(params).toContainEqual({ index: 1, param: REFUND_VOUCHER_REPOSITORY });
		expect(Reflect.getMetadata('optional:paramtypes', WalletService)).toContain(1);
	});
});

describe('customer wallet routes', () => {
	const calls: unknown[][] = [];
	const service = {
		view: async (...args: unknown[]) => (calls.push(args), 'view'),
		forOrder: async (...args: unknown[]) => (calls.push(args), []),
	};
	const query = { page: 1, pageSize: 20 };

	it('shows the shopper their own wallet without staff notes, and refuses without a session', async () => {
		const shopService = {
			view: async (...args: unknown[]) => (
				calls.push(args),
				{ balanceINR: 9_400, entries: [{ id: 'wal_1', note: 'PayPal charges kept: ₹600' }] }
			),
		};
		const shop = new StorefrontWalletController(shopService as never);
		expect(await shop.view(query, { userId: 'cus_1' } as never)).toEqual({
			balanceINR: 9_400,
			entries: [{ id: 'wal_1', note: '' }],
		});
		await expect(shop.view(query)).rejects.toThrow(UnauthorizedException);
		expect(calls[0]).toEqual(['cus_1', query]);
	});

	it('shows staff a customer’s wallet by id', async () => {
		const admin = new AdminWalletController(service as never);
		expect(await admin.view('cus_7', query)).toBe('view');
		expect(calls.at(-1)).toEqual(['cus_7', query]);
	});

	it('shows staff a business account’s wallet by its id (developer, 30 Nov)', async () => {
		const admin = new AdminBusinessWalletController(service as never);
		expect(await admin.view('biz_3', query)).toBe('view');
		expect(calls.at(-1)).toEqual(['biz_3', query]);
		expect(Reflect.getMetadata('controllers', WalletModule)).toContain(AdminBusinessWalletController);
	});

	it('lists an order’s own wallet entries for its Payments card (wallet brief W12)', async () => {
		const admin = new AdminOrderWalletController(service as never);
		expect(await admin.list('ord_9')).toEqual([]);
		expect(calls.at(-1)).toEqual(['ord_9']);
		expect(Reflect.getMetadata('controllers', WalletModule)).toContain(AdminOrderWalletController);
	});
});

describe('customer wallet wiring', () => {
	it('is imported wherever it is injected, so refunds never meet a missing wallet (optional injection is null otherwise)', () => {
		for (const module of [ReturnsModule, ShopCheckoutModule])
			expect(Reflect.getMetadata('imports', module)).toContain(WalletModule);
	});
});

describe('the wallet page: why each refund came in, and what a dispute holds (wallet brief W7, W23)', () => {
	const entry = (over: Partial<WalletEntry>): WalletEntry =>
		({
			id: 'wal_1',
			customerId: 'cus_1',
			kind: 'refund',
			amountINR: 9_400,
			balanceAfterINR: 9_400,
			orderId: 'ord_1',
			orderNumber: 'ST-2611-482190',
			document: { type: 'refundVoucher', id: 'rf_1', number: null },
			note: '',
			key: 'k',
			at: '2026-11-27T10:00:00.000Z',
			by: null,
			...over,
		}) as WalletEntry;
	const items = [
		entry({ id: 'a', document: { type: 'refundVoucher', id: 'rf_cancel', number: null } }),
		entry({ id: 'b', document: { type: 'refundVoucher', id: 'rf_lines', number: null } }),
		entry({ id: 'c', document: { type: 'refundVoucher', id: 'rf_sold_out', number: null } }),
		entry({ id: 'd', document: { type: 'refundVoucher', id: 'rf_gone', number: null } }),
		entry({ id: 'e', document: { type: 'creditNote', id: 'cn_lost', number: null } }),
		entry({ id: 'f', document: { type: 'creditNote', id: 'cn_back', number: null } }),
		entry({ id: 'g', document: { type: 'creditNote', id: 'cn_price', number: null } }),
		entry({ id: 'h', document: { type: 'paymentDispute', id: 'pd_1', number: null } }),
		entry({ id: 'i', kind: 'spent', amountINR: -5_000, document: { type: 'payment', id: 'pay_1', number: null } }),
	];
	const repo = {
		balance: async () => 4_680,
		held: async () => 4_680,
		list: async () => ({ items, total: items.length }),
		listForOrder: async (orderId: string) =>
			orderId === 'ord_mine' ? [entry({ customerId: 'cus_1' })] : [entry({ customerId: 'cus_2' })],
	};
	const vouchers = {
		listForOrder: async () => [],
		get: async (id: string) =>
			({ rf_cancel: 'order_cancelled', rf_lines: 'line_cancelled', rf_sold_out: 'sold_out_before_payment' })[id]
				? {
						reason: {
							rf_cancel: 'order_cancelled',
							rf_lines: 'line_cancelled',
							rf_sold_out: 'sold_out_before_payment',
						}[id],
						// Owner, 7 Dec 2026: the cancel's rupees went to the wallet because the buyer asked.
						buyerAsked: id === 'rf_cancel' ? { how: 'whatsapp', words: 'Keep it' } : null,
					}
				: null,
	};
	const creditNotes = {
		get: async (id: string) =>
			({
				cn_lost: { kind: 'lost_in_transit' },
				cn_back: { kind: 'goods_returned', refund: { buyerAsked: { how: 'phone', words: 'Keep it' } } },
				cn_price: { kind: 'price_adjustment' },
			})[id] ?? null,
	};
	const disputes = {
		listOpen: async () => [
			{
				orderId: 'ord_mine',
				orderNumber: 'ST-2611-881068',
				walletHeldINR: 4_680,
				createdAt: '2026-11-30T04:00:00.000Z',
			},
			{
				orderId: 'ord_other',
				orderNumber: 'ST-2611-000001',
				walletHeldINR: 1_000,
				createdAt: '2026-11-30T05:00:00.000Z',
			},
			{
				orderId: 'ord_mine',
				orderNumber: 'ST-2611-881069',
				walletHeldINR: 0,
				createdAt: '2026-11-30T06:00:00.000Z',
			},
		],
	};

	it('names each refund from its voucher or credit note, lists the open disputes on this wallet, and keeps the total held', async () => {
		const service = new WalletService(repo as never, vouchers as never, creditNotes as never, disputes as never);
		const view = await service.view('cus_1', { page: 1, pageSize: 20 });
		expect(view.entries.map((e) => [e.id, e.reason, e.atRequest])).toEqual([
			['a', 'cancelled', true],
			['b', 'pieces_cancelled', false],
			['c', null, false],
			['d', null, false],
			['e', 'parcel_lost', false],
			['f', 'returned', true],
			['g', null, false],
			['h', null, false],
			['i', null, false],
		]);
		expect(view.holds).toEqual([
			{ orderNumber: 'ST-2611-881068', amountINR: 4_680, since: '2026-11-30T04:00:00.000Z' },
		]);
		expect(view.heldINR).toBe(4_680);
	});

	it('lists a period in Indian days with the balance it opened on, and no opening balance without one (W21)', async () => {
		const asked: unknown[] = [];
		const periodRepo = {
			...repo,
			list: async (_customerId: string, query: unknown) => (asked.push(query), { items: [], total: 0 }),
			balanceBefore: async (_customerId: string, at: string) => (asked.push(at), 2_350),
		};
		const service = new WalletService(periodRepo as never);
		const view = await service.view('biz_1', { page: 1, pageSize: 20, from: '2026-04-01', to: '2026-11-30' });
		expect(view.openingINR).toBe(2_350);
		expect(asked).toEqual([
			{ page: 1, pageSize: 20, since: '2026-03-31T18:30:00.000Z', before: '2026-11-30T18:30:00.000Z' },
			'2026-03-31T18:30:00.000Z',
		]);
		asked.length = 0;
		expect((await service.view('biz_1', { page: 2, pageSize: 10 })).openingINR).toBe(0);
		expect(asked).toEqual([{ page: 2, pageSize: 10, since: undefined, before: undefined }]);
	});

	it('gives no reasons and no holds when those records are not wired in', async () => {
		const service = new WalletService(repo as never);
		const view = await service.view('cus_1', { page: 1, pageSize: 20 });
		expect(view.entries.every((e) => e.reason === null && !e.atRequest)).toBe(true);
		expect(view.holds).toEqual([]);
	});
});
