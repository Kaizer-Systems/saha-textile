import { describe, expect, it, vi } from 'vitest';

import { BooksPostingService } from '../src/ledger/books-posting';

/**
 * What a payment taken back leaves owed on Customers, and where the next payment goes (owner, 25 Dec 2026). The real
 * books and every way a payment is taken back are in `receipt-taken-back-replica-set.test.ts`; here, the edges.
 */

type Row = Record<string, unknown>;
const DAY = '2026-11-22';
const ADV = 'led_adv';
const DEB = 'led_deb';
const CTX = {} as never;
const line = (ledgerId: string, debitINR: number, creditINR: number) => ({
	ledgerId,
	locationId: 'loc_1',
	debitPaise: debitINR * 100,
	creditPaise: creditINR * 100,
});
const entry = (key: string, date: string, lines: Row[], over: Row = {}): Row => ({
	id: `jv_${key}`,
	idempotencyKey: key,
	date,
	lines,
	reversedById: null,
	reversalOfId: null,
	...over,
});

function setup(options: {
	payments: Row[];
	entries?: Row[];
	invoiced?: boolean;
	notSetUp?: boolean;
	ledgers?: Row[];
	giftCards?: string[];
}) {
	const entries = options.entries ?? [];
	const post = vi.fn(async (request: Row) => ({ id: `jv_${String(request['idempotencyKey'])}` }));
	const ledger = {
		post,
		chart: async () => ({
			ledgers: options.ledgers ?? [
				{ id: ADV, systemKey: 'customer_advances', active: true },
				{ id: DEB, systemKey: 'debtors_control', active: true },
			],
		}),
		voucherByKey: async (key: string) => entries.find((one) => one['idempotencyKey'] === key) ?? null,
		vouchersOfSource: async (_type: string, id: string) =>
			entries.filter((one) => String(one['idempotencyKey']).startsWith(`receipt:${id}`)),
	};
	const service = new BooksPostingService(
		ledger as never,
		{ get: async () => ({ receivedByBank: 'led_bank' }) } as never,
		{ list: async () => [] } as never,
		{
			listForOrder: async () =>
				options.invoiced
					? [
							{ id: 'ti_0', number: 'TI/0', status: 'cancelled' },
							{ id: 'ti_1', number: 'TI/1', status: 'issued' },
						]
					: [],
		} as never,
		{ listByOrder: async () => options.payments } as never,
		{ listForOrder: async () => [] } as never,
		{ booksSetUp: async () => !options.notSetUp } as never,
		null,
		null,
		null,
		null,
		{ cardsForOrder: async () => (options.giftCards ?? []).map((id) => ({ id })) } as never,
	);
	return { service, post };
}

const order = { id: 'ord_1', orderNumber: 'ST-1', shipsFromLocationId: 'loc_1' };
const paid = (id: string, amountINR: number, over: Row = {}): Row => ({
	id,
	orderId: 'ord_1',
	method: 'bankTransfer',
	state: 'received',
	amountINR,
	receiptNumber: null,
	receivedOn: '2026-11-20',
	recordedAt: '2026-11-20T06:00:00.000Z',
	...over,
});
const creditOf = (post: ReturnType<typeof setup>['post'], role: string) =>
	(post.mock.calls[0]?.[0]['lines'] as { ledger: Row; creditPaise?: number }[]).find(
		(one) => one.ledger['role'] === role,
	)?.creditPaise;

describe('a payment on an order with no invoice', () => {
	const cardSold = entry('giftCardSale:card_1', '2026-11-20', [line(ADV, 2_000, 0), line('led_cards', 0, 2_000)]);
	const bounced = [
		entry('receipt:p1', '2026-11-20', [line('led_bank', 2_000, 0), line(ADV, 0, 2_000)], { reversedById: 'jv_r' }),
		cardSold,
	];

	it('pays first what a payment taken back left owed (a gift card sold with it), the rest is the advance', async () => {
		const owed = entry('receipt:p1:owed:1', DAY, [line(DEB, 2_000, 0), line(ADV, 0, 2_000)]);
		const { service, post } = setup({
			payments: [paid('p1', 2_000, { state: 'void' }), paid('p2', 2_500)],
			entries: [...bounced, owed],
			giftCards: ['card_1'],
		});
		await service.paymentReceived(paid('p2', 2_500) as never, order as never, CTX, null);
		expect([creditOf(post, 'debtors_control'), creditOf(post, 'customer_advances')]).toEqual([200_000, 50_000]);
	});

	it('is all the advance when the payment taken back left nothing owed, or none was taken back', async () => {
		const taken = setup({ payments: [paid('p1', 2_000, { state: 'void' }), paid('p2', 2_500)] });
		await taken.service.paymentReceived(paid('p2', 2_500) as never, order as never, CTX, null);
		expect(creditOf(taken.post, 'customer_advances')).toBe(250_000);
		const none = setup({ payments: [paid('p2', 2_500)] });
		await none.service.paymentReceived(paid('p2', 2_500) as never, order as never, CTX, null);
		expect(creditOf(none.post, 'customer_advances')).toBe(250_000);
	});

	it('owes the gift card’s money again when its payment is taken back, named by the order alone', async () => {
		const { service, post } = setup({
			payments: [paid('p1', 2_000)],
			entries: bounced,
			giftCards: ['card_1'],
		});
		await service.owedAgain(paid('p1', 2_000) as never, 'ST-1', DAY, CTX, 'adm_1', true);
		expect(post).toHaveBeenCalledExactlyOnceWith(
			{
				date: DAY,
				narration: 'Owed again on order ST-1: a payment on it was taken back',
				source: { type: 'orderPayment', id: 'p1', number: 'ST-1' },
				idempotencyKey: 'receipt:p1:owed:1',
				lines: [
					{ ledger: { role: 'debtors_control' }, locationId: 'loc_1', debitPaise: 200_000 },
					{ ledger: { role: 'customer_advances' }, locationId: 'loc_1', creditPaise: 200_000 },
				],
				late: 'automatic',
				mayPostWhenClosed: true,
			},
			CTX,
			'adm_1',
		);
	});
});

describe('what a payment taken back left on Customer advances', () => {
	const usedIt = entry('taxInvoice:ti_1', '2026-11-21', [line(ADV, 1_000, 0), line('led_sales', 0, 1_000)]);

	it('is nothing before the books are set up, or without the ledger', async () => {
		const early = setup({ payments: [paid('p1', 1_000)], notSetUp: true });
		expect(await early.service.owedAgain(paid('p1', 1_000) as never, 'ST-1', DAY, CTX, null)).toEqual([]);
		const noLedger = setup({ payments: [paid('p1', 1_000)], entries: [usedIt], invoiced: true, ledgers: [] });
		expect(await noLedger.service.owedAgain(paid('p1', 1_000) as never, 'ST-1', DAY, CTX, null)).toEqual([]);
		expect(noLedger.post).not.toHaveBeenCalled();
	});

	it('counts a payment the books never took as its whole amount, with its receipt number', async () => {
		const { service, post } = setup({ payments: [paid('p1', 1_000)], entries: [usedIt], invoiced: true });
		await service.owedAgain(paid('p1', 1_000, { receiptNumber: 'RC/4' }) as never, 'ST-1', DAY, CTX, null);
		expect(post.mock.calls[0]?.[0]).toMatchObject({
			narration: 'Owed again on order ST-1, tax invoice TI/1: a payment on it was taken back',
			source: { number: 'RC/4' },
		});
		expect(post.mock.calls[0]?.[0]).not.toHaveProperty('mayPostWhenClosed');
	});

	it('is listed with the day it was taken back: its entry’s reversal, else its own record, else the day it came in', async () => {
		const receipt = (id: string) =>
			entry(`receipt:${id}`, '2026-11-20', [line('led_bank', 100, 0), line(ADV, 0, 100)], {
				reversedById: 'jv_r',
			});
		const { service } = setup({
			payments: [
				paid('p1', 100, { state: 'void' }),
				paid('p2', 100, { state: 'void', voided: { on: '2026-11-24' } }),
				paid('p3', 100, { state: 'void' }),
				paid('p4', 700),
			],
			entries: [
				receipt('p1'),
				entry('receipt:p1:bounced', '2026-11-23', [], { reversalOfId: 'jv_receipt:p1' }),
				usedIt,
			],
			invoiced: true,
		});
		const left = await service.leftOnAdvances('ord_1');
		expect(left.map(({ payment, on }) => [payment.id, on])).toEqual([
			['p1', '2026-11-23'],
			['p2', '2026-11-24'],
			['p3', '2026-11-20'],
		]);
		const none = setup({ payments: [paid('p4', 700)], entries: [usedIt], invoiced: true });
		expect(await none.service.leftOnAdvances('ord_1')).toEqual([]);
	});
});
