import { describe, expect, it } from 'vitest';

import { CustomerMoneyController } from '../src/reports/customer-money.controller';
import { CustomerMoneyService } from '../src/reports/customer-money.service';

/** "Customer money we hold" (Order to Invoice brief, picture 20). */
const NOW = new Date('2026-12-22T06:00:00.000Z');
const balance = (paidINR: number, refundedINR?: number) => ({
	paidINR,
	...(refundedINR === undefined ? {} : { refundedINR }),
});
const order = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	orderNumber: `ST-${id}`,
	buyer: { kind: 'person', customerId: 'cus_ananya', businessId: null, name: 'Ananya Sen' },
	balance: balance(0),
	moneyLeft: null,
	...over,
});
const held = (amountINR: number, settledAt: string | null = null) => ({
	amountINR,
	since: '2026-12-22T00:44:00.000Z',
	choice: 'hold',
	settledAt,
});

const ADVANCES = {
	id: 'led_adv',
	systemKey: 'customer_advances',
	name: 'Advances from customers',
	groupId: 'grp_current',
};
const WALLETS = { id: 'led_wal', systemKey: 'customer_wallet', name: 'Customer wallets', groupId: 'grp_wallets' };

function setup(
	options: {
		orders?: unknown[] | null;
		wallets?: Array<{ customerId: string; balanceINR: number }> | null;
		issued?: string[];
		ledgers?: Array<{ id: string; systemKey: string; name: string; groupId: string }>;
		balances?: Record<string, number>;
	} = {},
) {
	const asked: unknown[] = [];
	const service = new CustomerMoneyService(
		(options.orders === null ? {} : { listHoldingCustomerMoney: async () => options.orders ?? [] }) as never,
		{
			listForOrder: async (id: string) =>
				(options.issued ?? []).includes(id)
					? [{ status: 'cancelled' }, { status: 'issued' }]
					: [{ status: 'cancelled' }],
		} as never,
		(options.wallets === null ? {} : { positiveBalances: async () => options.wallets ?? [] }) as never,
		{
			findById: async (id: string) =>
				({
					cus_mitali: { displayName: 'Mitali Ghosh', email: 'm@x.test' },
					cus_mail: { displayName: '', email: 'only@x.test' },
					cus_blank: { displayName: '', email: null },
				})[id] ?? null,
		} as never,
		{
			findById: async (id: string) =>
				({
					biz_trade: { tradeName: 'Boutique Ruchi', legalName: 'Ruchi LLP' },
					biz_legal: { tradeName: '', legalName: 'Kaberi Textiles LLP' },
				})[id] ?? null,
		} as never,
		{
			chart: async () => ({
				ledgers: (options.ledgers ?? [ADVANCES, WALLETS]).map((ledger) => ({ ...ledger, active: true })),
				groups: [{ id: 'grp_current', name: 'Current liabilities' }],
			}),
			balances: async (day: string, principal: unknown) => (asked.push([day, principal]), options.balances ?? {}),
		} as never,
	);
	return { service, asked };
}

describe('customer money we hold', () => {
	it('lists each customer’s money paid for orders not invoiced, held, and in the wallet, tied to the books', async () => {
		const { service, asked } = setup({
			orders: [
				order('a', { balance: balance(6_300), moneyLeft: held(2_100) }),
				order('b', { balance: balance(3_150, 0) }),
				// Invoiced already: its money is a sale now.
				order('c', { balance: balance(4_000) }),
				// Paid and given back in full, or never paid.
				order('d', { balance: balance(1_000, 1_000) }),
				order('e', { balance: undefined }),
				// Held money settled meanwhile, and nothing paid ahead.
				order('f', { moneyLeft: held(500, '2026-12-22T01:00:00.000Z') }),
				order('g', { moneyLeft: held(0) }),
				order('h', {
					buyer: { kind: 'business', customerId: null, businessId: 'biz_kaberi', name: 'Kaberi Textiles' },
					balance: balance(1_200),
				}),
				// A guest: their own row, named as on the order (or by its number).
				order('i', {
					buyer: { kind: 'person', customerId: null, businessId: null, name: 'Guest Buyer' },
					balance: balance(800),
				}),
				order('j', { buyer: null, balance: balance(300) }),
				// Cancelled: its held money went back with the cancel; a refund still owed shows as paid, not invoiced.
				order('k', { status: 'cancelled', balance: balance(6_300, 6_300), moneyLeft: held(2_100) }),
			],
			wallets: [
				{ customerId: 'cus_ananya', balanceINR: 500 },
				{ customerId: 'cus_mitali', balanceINR: 750 },
				{ customerId: 'cus_mail', balanceINR: 10 },
				{ customerId: 'cus_blank', balanceINR: 20 },
				{ customerId: 'biz_trade', balanceINR: 30 },
				{ customerId: 'biz_legal', balanceINR: 40 },
				{ customerId: 'cus_gone', balanceINR: 50 },
			],
			issued: ['c'],
			balances: { led_adv: -847_000, led_wal: -140_000 },
		});
		const report = await service.report(undefined, NOW);
		expect(report.asAt).toBe('2026-12-22');
		const ananya = report.rows.find((row) => row.partyId === 'cus_ananya');
		expect(ananya).toEqual({
			partyId: 'cus_ananya',
			kind: 'customer',
			name: 'Ananya Sen',
			paidNotInvoiced: 315_000,
			paidOrders: [{ orderId: 'b', orderNumber: 'ST-b', since: null }],
			held: 210_000,
			heldOrders: [{ orderId: 'a', orderNumber: 'ST-a', since: '2026-12-22T00:44:00.000Z' }],
			wallet: 50_000,
			total: 575_000,
		});
		expect(report.rows.map((row) => row.name)).toEqual([
			'Ananya Sen',
			'Boutique Ruchi',
			'cus_blank',
			'cus_gone',
			'Guest Buyer',
			'Kaberi Textiles',
			'Kaberi Textiles LLP',
			'Mitali Ghosh',
			'only@x.test',
			'ST-j',
		]);
		// Whose page each name opens.
		expect(Object.fromEntries(report.rows.map((row) => [row.name, row.kind]))).toMatchObject({
			'Boutique Ruchi': 'business',
			'Kaberi Textiles': 'business',
			'Guest Buyer': 'guest',
			'ST-j': 'guest',
			cus_gone: 'customer',
			'Mitali Ghosh': 'customer',
		});
		expect(report.totals).toEqual({ paidNotInvoiced: 545_000, held: 210_000, wallet: 140_000, total: 895_000 });
		// The advances ledger holds 8,470 where the orders make 5,450 + 2,100: not tied, so the report says so.
		expect(report.books).toEqual({
			advances: 847_000,
			wallet: 140_000,
			tied: false,
			ledgers: {
				advances: { name: 'Advances from customers', group: 'Current liabilities' },
				// Its group is not in the chart any more.
				wallet: { name: 'Customer wallets', group: '' },
			},
		});
		expect(asked).toEqual([['2026-12-22', undefined]]);
	});

	it('is tied when the two ledgers hold exactly what the orders and wallets make', async () => {
		const { service } = setup({
			orders: [
				order('a', { balance: balance(6_300), moneyLeft: held(2_100) }),
				order('b', { balance: balance(3_150) }),
			],
			wallets: [{ customerId: 'cus_mitali', balanceINR: 750 }],
			balances: { led_adv: -525_000, led_wal: -75_000 },
		});
		expect((await service.report(undefined, NOW)).books).toMatchObject({ tied: true });
		// The wallets apart by a rupee: not tied.
		const apart = setup({
			wallets: [{ customerId: 'cus_mitali', balanceINR: 750 }],
			balances: { led_wal: -74_900 },
		});
		expect((await apart.service.report(undefined, NOW)).books).toMatchObject({ tied: false });
	});

	it('shows no books before they are set up, a wallet ledger not made yet as nothing, and works without the reads', async () => {
		expect((await setup({ ledgers: [] }).service.report(undefined, NOW)).books).toBeNull();
		expect((await setup({ ledgers: [ADVANCES] }).service.report(undefined, NOW)).books).toEqual({
			advances: 0,
			wallet: 0,
			tied: true,
			ledgers: { advances: { name: 'Advances from customers', group: 'Current liabilities' }, wallet: null },
		});
		const bare = await setup({ orders: null, wallets: null }).service.report(undefined, NOW);
		expect([bare.rows, bare.totals.total]).toEqual([[], 0]);
	});

	it('answers on its route for the person asking', async () => {
		const principal = { userId: 'adm_1' } as never;
		const calls: unknown[] = [];
		const controller = new CustomerMoneyController({
			report: async (p: unknown) => (calls.push(p), 'report'),
		} as never);
		expect(await controller.report(principal)).toBe('report');
		expect(calls).toEqual([principal]);
	});
});
