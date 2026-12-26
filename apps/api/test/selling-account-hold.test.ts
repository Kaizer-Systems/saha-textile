import type { LedgerEntry, Order, OrderPayment, TaxInvoice } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { onAccountBusiness } from '../src/invoicing/account-hold.service';
import { accountHoldOn } from './account-hold-memory';

/**
 * An order on account in its business's own account (OS-09, R1-02): what it holds of the credit limit, what its tax
 * invoices charge, and what the money of another order counts for. Two copies at once: `o2i-races-replica-set.test.ts`.
 */
const AT = '2026-12-22T06:00:00.000Z';
const context = {} as never;
const terms = { dueOn: '2027-01-21', note: null };

const orderOf = (over: Record<string, unknown> = {}): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2612-482190',
		placedWith: 'onAccount',
		buyer: { kind: 'business', businessId: 'biz_1' },
		totalINR: 9_000,
		balance: { totalINR: 10_000 },
		...over,
	}) as unknown as Order;
const heldMoneyFrom = (orderId: string): OrderPayment =>
	({
		id: `pay_from_${orderId}`,
		method: 'heldMoney',
		state: 'received',
		amountINR: 1_500,
		receiptNumber: null,
		from: { orderId },
	}) as unknown as OrderPayment;

function setup(options: Partial<Parameters<typeof accountHoldOn>[0]> = {}) {
	const rows: LedgerEntry[] = [];
	const service = accountHoldOn({ rows, business: null, ...options });
	const written = () => rows.map(({ id, kind, amountINR, note }) => ({ id, kind, amountINR, note }));
	return { service, rows, written };
}

describe('which business an order is charged to', () => {
	it('is the buyer of an order on account, and nobody for any other', () => {
		expect(onAccountBusiness(orderOf())).toBe('biz_1');
		expect(onAccountBusiness(orderOf({ placedWith: 'paid' }))).toBeNull();
		expect(onAccountBusiness(orderOf({ buyer: { kind: 'person', customerId: 'cus_1' } }))).toBeNull();
		expect(onAccountBusiness(orderOf({ buyer: { kind: 'business' } }))).toBeNull();
	});
});

describe('the credit a business has left', () => {
	it('is its limit less what it owes, and unknown for a business that does not buy from us', async () => {
		const customer = { standing: 'active', creditLimitINR: 50_000, creditDays: 30 };
		const buys = setup({ business: { roles: { customer } }, outstandingINR: 45_000 }).service;
		await expect(buys.creditInTurn('biz_1', 6_000, true, context)).resolves.toEqual({
			availableINR: 5_000,
			refusal: 'overLimit',
			overByINR: 1_000,
		});
		const supplies = setup({ business: { roles: { supplier: {} } } }).service;
		await expect(supplies.creditInTurn('biz_1', 6_000, true, context)).resolves.toBeNull();
		await expect(setup().service.creditInTurn('biz_9', 6_000, true, context)).resolves.toBeNull();
	});
});

describe('an order going on account', () => {
	it('holds the whole order, by its own balance or, before orders kept one, its total', async () => {
		const { service, rows } = setup();
		await service.goesOnAccount(orderOf(), terms, 'adm_1', AT, context);
		await service.goesOnAccount(orderOf({ id: 'ord_2', balance: undefined }), terms, null, AT, context);
		expect(rows).toMatchObject([
			{
				id: 'led_order_ord_1',
				kind: 'orderOnAccount',
				amountINR: 10_000,
				dueOn: '2027-01-21',
				by: 'adm_1',
				documentNumber: 'ST-2612-482190',
			},
			{ id: 'led_order_ord_2', amountINR: 9_000, by: 'unknown' },
		]);
	});

	it('holds nothing for an order not on account, or one that comes to nothing', async () => {
		const { service, rows } = setup();
		await service.goesOnAccount(orderOf({ placedWith: 'paid' }), terms, 'adm_1', AT, context);
		await service.goesOnAccount(orderOf({ balance: { totalINR: 0 } }), terms, 'adm_1', AT, context);
		expect(rows).toEqual([]);
	});
});

describe('held money of another order that pays this one', () => {
	const other = { ord_account: 'onAccount', ord_paid: 'paid' } as Record<string, string>;
	const orders = (id: string) => (other[id] ? orderOf({ id, placedWith: other[id] }) : null);
	const paidBy = (order: Order, ...from: string[]) => {
		const made = setup({ orders, payments: () => from.map(heldMoneyFrom) });
		return made.service.moneyFollows(order, 'adm_1', AT, context).then(made.written);
	};

	it('lowers the account when it comes from outside it, and stays where it is when that order is on account', async () => {
		expect(await paidBy(orderOf(), 'ord_paid', 'ord_account', 'ord_gone')).toEqual([
			{
				id: 'led_money_pay_from_ord_paid_0',
				kind: 'receipt',
				amountINR: -1_500,
				note: 'Order ST-2612-482190',
			},
			{
				id: 'led_money_pay_from_ord_gone_0',
				kind: 'receipt',
				amountINR: -1_500,
				note: 'Order ST-2612-482190',
			},
		]);
	});

	it('leaves the account for an order that is not on it', async () => {
		const paid = orderOf({ placedWith: 'paid' });
		expect(await paidBy(paid, 'ord_account', 'ord_paid')).toMatchObject([
			{ id: 'led_money_pay_from_ord_account_0', kind: 'refund', amountINR: 1_500 },
		]);
	});
});

describe('a tax invoice of an order on account', () => {
	const invoice = (over: Partial<TaxInvoice> = {}) =>
		({ id: 'inv_1', number: 'TI/26-27/000006', date: '2026-12-22', totalINR: 4_000, ...over }) as TaxInvoice;
	const charged = async (over: Partial<TaxInvoice>, business: unknown) => {
		const { service, rows } = setup({ business });
		await service.goesOnAccount(orderOf(), terms, 'adm_1', AT, context);
		await service.invoiced(orderOf(), invoice(over), false, 'adm_1', AT, context);
		return rows.slice(1);
	};

	it('lets go of its own total of the hold and charges it, due on the invoice’s own day', async () => {
		expect(await charged({ credit: { days: 30, dueOn: '2027-01-21' } }, null)).toMatchObject([
			{ id: 'led_hold_inv_1', kind: 'orderHoldRelease', amountINR: -4_000, note: 'Tax invoice TI/26-27/000006' },
			{
				id: 'led_inv_inv_1',
				kind: 'invoice',
				amountINR: 4_000,
				documentType: 'taxInvoice',
				documentNumber: 'TI/26-27/000006',
				dueOn: '2027-01-21',
			},
		]);
	});

	it('works the day out from the business’s credit days when the invoice keeps none; at once when it has none', async () => {
		const customer = { standing: 'active', creditLimitINR: 50_000, creditDays: 15 };
		expect((await charged({}, { roles: { customer } }))[1]?.dueOn).toBe('2027-01-06');
		expect((await charged({}, { roles: {} }))[1]?.dueOn).toBe('2026-12-22');
		expect((await charged({}, null))[1]?.dueOn).toBe('2026-12-22');
	});
});

describe('letting go of what an order still holds', () => {
	it('says why, once, and writes nothing when nothing is held', async () => {
		for (const [why, note] of [
			['order_cancelled', 'Order cancelled'],
			['pieces_cancelled', 'Pieces cancelled'],
			['pieces_left_out', 'Pieces left out'],
		] as const) {
			const { service, written } = setup();
			await service.goesOnAccount(orderOf(), terms, 'adm_1', AT, context);
			await service.letGo(orderOf(), why, 'adm_1', AT, context);
			await service.letGo(orderOf(), why, 'adm_1', AT, context);
			await service.letGo(orderOf({ placedWith: 'paid' }), why, 'adm_1', AT, context);
			expect(written().slice(1)).toEqual([
				{ id: 'led_hold_rest_ord_1', kind: 'orderHoldRelease', amountINR: -10_000, note },
			]);
		}
	});
});
