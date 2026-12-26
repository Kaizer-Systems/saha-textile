import {
	LedgerEntry,
	ReceiptBounced,
	ReceiptEnteredWrongly,
	type BusinessSetOffShare,
	type OrderPayment,
} from '@saha-textile/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReceiptUndoService } from '../src/admin-orders/receipt-undo.service';
import { dayChecks, dayRefusal } from './day-checks';

/**
 * "Cheque bounced" and "Receipt entered wrongly" (audit A-31), step by step: who may, on what day, what each order, bill,
 * account row and entry becomes, and what two runs at once end with. The stores here keep what is written and take a
 * failed transaction back whole, as the database does. The money itself, on the whole API and a real database, is in
 * `receipt-taken-back-replica-set.test.ts`.
 *
 * The receipt of most cases: RC/10 of 10 Nov, 19,000 by cheque with 1,000 of TDS deducted, settling 12,000 of order A
 * and 8,000 of order B.
 */

const NOON = new Date('2026-11-20T06:30:00.000Z'); // 12:00 in India
const ACTOR = { id: 'adm_1', name: 'Rina' };
const NOBODY = { id: null, name: null };
const BOOKS_START = '2026-04-01';
const STAFF = { userId: 'adm_1', permissions: ['business.settle'] } as never;
const LOCKER = { userId: 'adm_1', permissions: ['business.settle', 'accounts.lock'] } as never;

interface Voucher {
	id: string;
	date: string;
	lines: { ledgerId: string; locationId: string; debitPaise: number; creditPaise: number }[];
	totalPaise?: number;
	reversedById?: string;
}

const line = (ledgerId: string, debitPaise: number, creditPaise: number) => ({
	ledgerId,
	locationId: 'loc_1',
	debitPaise,
	creditPaise,
});
const RECEIPT_ENTRY: Voucher = {
	id: 'jv_1',
	date: '2026-11-10',
	totalPaise: 20_000_00,
	lines: [line('led_bank', 19_000_00, 0), line('led_tds', 1_000_00, 0), line('led_debtors', 0, 20_000_00)],
};
const receiptRow = (over: object = {}) =>
	LedgerEntry.parse({
		id: 'led_rc',
		businessId: 'biz_1',
		side: 'receivable',
		kind: 'receipt',
		amountINR: -19_000,
		documentType: 'receipt',
		documentId: 'rcpt_1',
		documentNumber: 'RC/10',
		method: 'cheque',
		at: '2026-11-10T09:00:00.000Z',
		by: 'adm_1',
		...over,
	});
const tdsRow = (over: object = {}) =>
	receiptRow({ id: 'led_rc_tds', kind: 'tdsDeducted', amountINR: -1_000, note: '194Q', method: undefined, ...over });
const share = (id: string, orderId: string, amountINR: number, over: object = {}) =>
	({
		id,
		orderId,
		method: 'onAccount',
		state: 'received',
		amountINR,
		receiptNumber: 'RC/10',
		receivedOn: '2026-11-10',
		recordedAt: '2026-11-10T09:00:00.000Z',
		...over,
	}) as unknown as OrderPayment;
const SHARES = () => [share('pay_a', 'ord_a', 12_000), share('pay_b', 'ord_b', 8_000)];

interface Options {
	rows?: LedgerEntry[];
	payments?: OrderPayment[];
	entries?: Record<string, Voucher>;
	openings?: { id: string; share: BusinessSetOffShare }[];
	hold?: string | null;
	late?: { postOn: string | null; why: string | null };
	/** What is left of the money the receipt left on the account, when some of it was put on an order since. */
	usedOf?: number | null;
	ledgers?: unknown[];
	/** What another run does while this one waits for the account's turn. */
	meanwhile?: (shop: { rows: LedgerEntry[]; vouchers: Map<string, Voucher> }) => void;
	/** What the database answers a write of the account, in place of keeping it. */
	appendFails?: unknown;
}

function harness(options: Options = {}) {
	const rows = [...(options.rows ?? [receiptRow(), tdsRow()])];
	const payments = new Map((options.payments ?? SHARES()).map((one) => [one.id, { ...one }]));
	const vouchers = new Map(
		Object.entries(options.entries ?? { 'businessReceipt:rcpt_1': RECEIPT_ENTRY }).map(([key, voucher]) => [
			key,
			{ ...voucher },
		]),
	);
	let count = 0;
	const calls = {
		turns: [] as string[],
		settled: [] as { orderId: string; detail: Record<string, unknown>; comment: string }[],
		kept: [] as { orderId: string; amountINR: number; receiptNumber: string | null; receivedOn: string }[],
		reopened: [] as string[],
		tdsReversed: [] as string[],
		/** What the bounce leaves on the customer, as the books are asked for it. */
		left: [] as { entry: string; receipt: unknown; what: unknown; on: unknown }[],
		reversed: [] as { key: string; date: string; reason: string; by: string | null; mayPost: boolean }[],
		owedAgain: [] as unknown[][],
		usedAsked: [] as number[],
		unsettled: [] as unknown[][],
		settledOpenings: [] as unknown[][],
		lateAsked: [] as unknown[][],
	};
	const service = new ReceiptUndoService(
		{ get: async (id: string) => ({ id }) } as never,
		{
			get: async (id: string) => ({ id, revision: 4, orderNumber: `ST/${id}` }),
			settle: async (
				order: { id: string },
				_revision: number,
				_actor: unknown,
				_at: string,
				_context: unknown,
				event: { comment: string; detail: Record<string, unknown> },
			) => void calls.settled.push({ orderId: order.id, comment: event.comment, detail: event.detail }),
			settleFromReceipt: async (orderId: string, money: (typeof calls.kept)[number]) =>
				void calls.kept.push({
					orderId,
					amountINR: money.amountINR,
					receiptNumber: money.receiptNumber,
					receivedOn: money.receivedOn,
				}),
		} as never,
		{
			forDocument: async (id: string) => rows.filter((row) => row.documentId === id),
			append: async (row: LedgerEntry) => {
				if (options.appendFails) throw options.appendFails;
				if (rows.some((each) => each.id === row.id)) throw Object.assign(new Error('E11000'), { code: 11000 });
				rows.push(row);
				return row;
			},
		} as never,
		{
			findById: async (id: string) => payments.get(id) ?? null,
			listByReceiptNumber: async (number: string) =>
				[...payments.values()].filter((one) => one.receiptNumber === number),
			voidPayment: async (id: string, voided: OrderPayment['voided']) => {
				const found = payments.get(id);
				if (found?.state !== 'received') return null;
				const next = { ...found, state: 'void' as const, voided };
				payments.set(id, next);
				return next;
			},
		} as never,
		{ reverseReceivables: async (id: string) => void calls.tdsReversed.push(id) } as never,
		{ reopenCredit: async (id: string) => void calls.reopened.push(id) } as never,
		{
			voucherByKey: async (key: string) => vouchers.get(key) ?? null,
			chart: async () => ({
				ledgers: options.ledgers ?? [
					{ id: 'led_bank', systemKey: null, roles: [], handPosting: true },
					{ id: 'led_tds', systemKey: 'tds_receivable', roles: ['tds_receivable'], handPosting: false },
					{ id: 'led_debtors', systemKey: 'debtors_control', roles: [], handPosting: false },
					{ id: 'led_charges', systemKey: null, roles: [], handPosting: true },
					{ id: 'led_old', systemKey: null, roles: [], handPosting: true, active: false },
				],
			}),
			beforeBooks: async (day: string) => day < BOOKS_START,
			undoHold: async () => options.hold ?? null,
			reverseByKey: async (
				key: string,
				write: { date: string; reason: string; idempotencyKey: string },
				_context: unknown,
				by: string | null,
				mayPost: boolean,
			) => {
				const original = vouchers.get(key);
				if (!original) return null;
				calls.reversed.push({ key, date: write.date, reason: write.reason, by, mayPost });
				const reversal = { id: `jv_r${++count}`, number: `JV/${count}`, date: write.date, lines: [] };
				vouchers.set(write.idempotencyKey, reversal);
				vouchers.set(key, { ...original, reversedById: reversal.id });
				return reversal;
			},
			lateDayFor: async (...asked: unknown[]) => {
				calls.lateAsked.push(asked);
				return options.late ?? { postOn: asked[0], why: null };
			},
		} as never,
		{
			// A transaction that fails is taken back whole.
			withTransaction: async (work: (context: unknown) => Promise<unknown>) => {
				const before = { payments: new Map(payments), vouchers: new Map(vouchers) };
				try {
					return await work({});
				} catch (error) {
					for (const [id, one] of before.payments) payments.set(id, one);
					vouchers.clear();
					for (const [key, voucher] of before.vouchers) vouchers.set(key, voucher);
					throw error;
				}
			},
		} as never,
		{
			owedAgain: async (...args: unknown[]) => void calls.owedAgain.push(args),
			takesDay: async (day: string) => day >= BOOKS_START,
			bouncedTds: async (receipt: unknown, what: number, on: unknown) =>
				void calls.left.push({ entry: 'tds', receipt, what, on }),
			bounceCharge: async (receipt: unknown, what: object, on: unknown) =>
				void calls.left.push({ entry: 'charge', receipt, what, on }),
		} as never,
		{
			settledBy: async () => options.openings ?? [],
			settle: async (...args: unknown[]) => void calls.settledOpenings.push(args.slice(0, 3)),
			unsettle: async (...args: unknown[]) => void calls.unsettled.push(args.slice(0, 4)),
		} as never,
		{
			takeTurn: async (id: string) => {
				calls.turns.push(id);
				options.meanwhile?.({ rows, vouchers });
			},
			usedOf: async (_id: string, amountINR: number) => {
				calls.usedAsked.push(amountINR);
				return options.usedOf ?? null;
			},
		} as never,
		dayChecks({ booksStartOn: BOOKS_START }),
	);
	const added = () => rows.slice((options.rows ?? [1, 2]).length);
	return { service, rows, added, payments, vouchers, calls };
}

const wrongly = (over: object = {}) => ReceiptEnteredWrongly.parse({ reason: 'Typed twice', ...over });
const bounced = (over: object = {}) =>
	ReceiptBounced.parse({ returnedOn: '2026-11-18', reason: 'Funds insufficient', ...over });
/** A refusal's own code, with the values its words use. */
const refusal = async (work: Promise<unknown>) => {
	const error = (await work.then(
		() => null,
		(raised: unknown) => raised,
	)) as { getResponse?: () => { issues: { code: string; params?: unknown }[] } } | null;
	const issue = error?.getResponse?.().issues[0];
	return issue?.params ? [issue.code, issue.params] : issue?.code;
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOON });
});
afterEach(() => {
	vi.useRealTimers();
});

describe('a business receipt entered wrongly', () => {
	it('takes everything of it back on the day asked: its entry, its orders, the account, the TDS', async () => {
		const { service, added, calls, payments } = harness();
		const answer = await service.receiptEnteredWrongly(
			'biz_1',
			'rcpt_1',
			wrongly({ on: '2026-11-19' }),
			STAFF,
			ACTOR,
		);
		expect(answer).toEqual({
			way: 'entered_wrongly',
			on: '2026-11-19',
			bookedOn: '2026-11-19',
			voucherId: 'jv_r1',
			orderIds: ['ord_a', 'ord_b'],
		});
		expect(calls.turns).toEqual(['biz_1']);
		expect(calls.reversed).toEqual([
			{
				key: 'businessReceipt:rcpt_1',
				date: '2026-11-19',
				reason: 'Receipt RC/10 entered wrongly: Typed twice',
				by: 'adm_1',
				mayPost: false,
			},
		]);
		// Each order asks for its part again; no TDS stays on any of them.
		expect(calls.settled.map((row) => [row.orderId, row.detail['amountINR'], row.detail['undone']])).toEqual([
			['ord_a', -12_000, 'entered_wrongly'],
			['ord_b', -8_000, 'entered_wrongly'],
		]);
		expect(calls.kept).toEqual([]);
		expect(calls.reopened).toEqual(['ord_a', 'ord_b']);
		expect(payments.get('pay_a')).toMatchObject({
			state: 'void',
			voided: { why: 'entered_wrongly', on: '2026-11-19', reason: 'Typed twice', voucherId: 'jv_r1' },
		});
		// The account: the money and the TDS owed again, each on the receipt's own document.
		expect(added()).toEqual([
			expect.objectContaining({
				id: 'led_rcpt_1_reversed',
				kind: 'receiptReversed',
				amountINR: 19_000,
				documentNumber: 'RC/10',
				reversalOf: 'led_rc',
				by: 'adm_1',
			}),
			expect.objectContaining({
				id: 'led_rcpt_1_reversed_tds',
				kind: 'reversal',
				amountINR: 1_000,
				note: 'TDS 194Q: Typed twice',
				reversalOf: 'led_rc_tds',
			}),
		]);
		expect(calls.tdsReversed).toEqual(['rcpt_1']);
	});

	it('is dated today when no day is typed, and turns round the TDS booked apart too', async () => {
		const { service, calls } = harness({
			entries: {
				'businessReceipt:rcpt_1:tds': { id: 'jv_2', date: '2026-11-10', lines: [] },
			},
		});
		const answer = await service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), LOCKER, ACTOR);
		// The receipt itself never reached the books: the TDS leg's entry is the one that turned it round.
		expect(answer).toMatchObject({ on: '2026-11-20', bookedOn: '2026-11-20', voucherId: 'jv_r1' });
		expect(calls.reversed).toEqual([
			expect.objectContaining({ key: 'businessReceipt:rcpt_1:tds', date: '2026-11-20', mayPost: true }),
		]);
	});

	it('of a receipt with no number, no TDS, no entry and nobody signed in: only its account row goes back', async () => {
		const { service, added, calls } = harness({
			rows: [receiptRow({ documentNumber: null })],
			payments: [],
			entries: {},
		});
		expect(await service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), undefined, NOBODY)).toEqual({
			way: 'entered_wrongly',
			on: '2026-11-20',
			bookedOn: '2026-11-20',
			voucherId: null,
			orderIds: [],
		});
		expect(added()).toEqual([
			expect.objectContaining({ kind: 'receiptReversed', amountINR: 19_000, by: 'system' }),
		]);
		expect(calls.settled).toEqual([]);
	});

	it('names no section for TDS kept without one, and no number for a receipt that has none', async () => {
		const { service, added, calls } = harness({
			rows: [receiptRow({ documentNumber: null }), tdsRow({ note: null })],
			payments: [],
		});
		await service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR);
		expect(calls.reversed[0]?.reason).toBe('Receipt  entered wrongly: Typed twice');
		expect(added()[1]).toMatchObject({ note: 'TDS : Typed twice' });
	});

	it('takes its part of the customer’s opening bills off again, with nothing kept on them', async () => {
		const part = { setOffId: 'rcpt_1', number: 'RC/10', date: '2026-11-10', amountINR: 5_000 };
		const { service, calls } = harness({
			openings: [{ id: 'open_1', share: part }],
			payments: [share('pay_a', 'ord_a', 15_000)],
		});
		await service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR);
		expect(calls.unsettled).toEqual([
			[
				'open_1',
				'rcpt_1',
				{ on: '2026-11-20', reason: 'Typed twice', at: NOON.toISOString(), by: 'adm_1', number: null },
				NOON.toISOString(),
			],
		]);
		expect(calls.settledOpenings).toEqual([]);
		// Everything the receipt brought was on papers, so none of it lies on the account.
		expect(calls.usedAsked).toEqual([0]);
	});

	it('is refused for a receipt that is not on this business’s account', async () => {
		const other = harness({ rows: [receiptRow({ businessId: 'biz_2' })] });
		expect(await refusal(other.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR))).toBe(
			'receipt_not_found',
		);
	});

	it('is refused while something holds its entry, or money it left was put on an order since', async () => {
		const held = harness({ hold: 'undo_bank_matched' });
		expect(await refusal(held.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR))).toBe(
			'undo_bank_matched',
		);
		// 12,000 of the 20,000 settled order A; the 8,000 left over is on another order now, all but 500 of it.
		const used = harness({ payments: [share('pay_a', 'ord_a', 12_000)], usedOf: 500 });
		expect(await refusal(used.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR))).toEqual([
			'receipt_left_over_used',
			{ leftINR: 500 },
		]);
		expect(used.calls.usedAsked).toEqual([8_000]);
		expect(used.added()).toEqual([]);
	});

	it('is refused when a refund has reached a payment of it, and passes over those that no longer count', async () => {
		const refunded = harness({ payments: [share('pay_a', 'ord_a', 12_000, { refundedINR: 100 })] });
		expect(await refusal(refunded.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR))).toBe(
			'payment_refunded',
		);
		const passed = harness({
			payments: [share('pay_a', 'ord_a', 12_000), share('pay_x', 'ord_x', 50, { state: 'void' })],
		});
		expect(await passed.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR)).toMatchObject({
			orderIds: ['ord_a'],
		});
	});

	it('asked again answers what the first one did; a receipt that bounced is not taken back this way too', async () => {
		const again = harness();
		const first = await again.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR);
		expect(await again.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR)).toEqual({
			...first,
			orderIds: [],
		});
		expect(again.calls.reversed).toHaveLength(1);
		const other = harness();
		await other.service.receiptBounced('biz_1', 'rcpt_1', bounced(), STAFF, ACTOR);
		expect(await refusal(other.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR))).toBe(
			'receipt_already_bounced',
		);
	});
});

describe('two runs at once on one receipt', () => {
	const reversedRow = () =>
		receiptRow({ id: 'led_rcpt_1_reversed', kind: 'receiptReversed', amountINR: 19_000, reversalOf: 'led_rc' });
	const bouncedRow = () =>
		receiptRow({ id: 'led_rcpt_1_bounced', kind: 'receiptBounced', amountINR: 19_000, reversalOf: 'led_rc' });

	it('the second, once it has the account’s turn, answers what the first did and writes nothing', async () => {
		const wrong = harness({
			meanwhile: ({ rows, vouchers }) => {
				rows.push(reversedRow());
				vouchers.set('businessReceipt:rcpt_1', { ...RECEIPT_ENTRY, reversedById: 'jv_9' });
			},
		});
		expect(await wrong.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR)).toEqual({
			way: 'entered_wrongly',
			on: '2026-11-20',
			bookedOn: '2026-11-20',
			voucherId: 'jv_9',
			orderIds: [],
		});
		expect(wrong.calls.reversed).toEqual([]);
		const cheque = harness({ meanwhile: ({ rows }) => void rows.push(bouncedRow()) });
		expect(await cheque.service.receiptBounced('biz_1', 'rcpt_1', bounced(), STAFF, ACTOR)).toMatchObject({
			way: 'bounced',
			voucherId: null,
			orderIds: [],
		});
		expect(cheque.calls.settled).toEqual([]);
	});

	it('the second is refused when the first took the receipt back in the other way', async () => {
		const { service, calls } = harness({ meanwhile: ({ rows }) => void rows.push(bouncedRow()) });
		expect(await refusal(service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR))).toBe(
			'receipt_already_bounced',
		);
		expect(calls.reversed).toEqual([]);
	});

	it('a run whose account row is already there is taken back whole and answers the first one', async () => {
		// The other copy's row arrives between this run's reading and its writing.
		const { service, rows, payments } = harness();
		const settle = vi.fn(async () => {
			if (!rows.some((row) => row.kind === 'receiptReversed')) rows.push(reversedRow());
		});
		Object.assign(service, {
			orders: { get: async (id: string) => ({ id, revision: 1 }), settle, settleFromReceipt: vi.fn() },
		});
		expect(await service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR)).toMatchObject({
			way: 'entered_wrongly',
			orderIds: [],
		});
		expect(payments.get('pay_a')?.state).toBe('received');
	});

	it('a bounce that meets another bounce the same way answers that one', async () => {
		const { service, rows, payments } = harness();
		const settle = async () => {
			if (!rows.some((row) => row.kind === 'receiptBounced')) rows.push(bouncedRow());
		};
		Object.assign(service, {
			orders: { get: async (id: string) => ({ id, revision: 1 }), settle, settleFromReceipt: vi.fn() },
		});
		expect(await service.receiptBounced('biz_1', 'rcpt_1', bounced(), STAFF, ACTOR)).toMatchObject({
			way: 'bounced',
			on: '2026-11-18',
			orderIds: [],
		});
		expect(payments.get('pay_a')?.state).toBe('received');
	});

	it('is refused by name when that first one was a bounce', async () => {
		const { service, rows } = harness();
		Object.assign(service, {
			orders: {
				get: async (id: string) => ({ id, revision: 1 }),
				settle: async () => {
					rows.push(bouncedRow());
					throw new Error('voucher already_reversed');
				},
			},
		});
		expect(await refusal(service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR))).toBe(
			'receipt_already_bounced',
		);
	});

	it('passes on a payment that changed while nobody took the receipt back, and any other fault', async () => {
		const changed = harness();
		Object.assign(changed.service, {
			payments: {
				listByReceiptNumber: async () => SHARES(),
				voidPayment: async () => null,
			},
		});
		expect(await refusal(changed.service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR))).toBe(
			'receipt_changed',
		);
		const lost = { reason: 'connection lost' };
		await expect(
			harness({ appendFails: lost }).service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR),
		).rejects.toBe(lost);
	});
});

describe('a cheque on a business’s account that bounced', () => {
	it('is owed again on the bank’s return day, the TDS booked again and kept on the oldest order', async () => {
		const { service, added, calls, payments } = harness();
		const answer = await service.receiptBounced('biz_1', 'rcpt_1', bounced(), STAFF, ACTOR);
		expect(answer).toEqual({
			way: 'bounced',
			on: '2026-11-18',
			bookedOn: '2026-11-18',
			voucherId: 'jv_r1',
			orderIds: ['ord_a', 'ord_b'],
		});
		expect(calls.lateAsked).toEqual([['2026-11-18', 'businessReceipt', false, '2026-11-20']]);
		expect(calls.reversed).toEqual([
			expect.objectContaining({
				date: '2026-11-18',
				reason: 'Cheque bounced on 2026-11-18, receipt RC/10: Funds insufficient',
			}),
		]);
		// The receipt's own entry held the TDS, which went back with it: booked again on the same day, at the same place.
		expect(calls.left).toEqual([
			{
				entry: 'tds',
				receipt: { id: 'rcpt_1', number: 'RC/10' },
				what: 1_000,
				on: { locationId: 'loc_1', mayPostWhenClosed: false, date: '2026-11-18', late: 'never' },
			},
		]);
		expect(calls.kept).toEqual([
			{ orderId: 'ord_a', amountINR: 1_000, receiptNumber: 'RC/10', receivedOn: '2026-11-10' },
		]);
		expect(payments.get('pay_b')).toMatchObject({ state: 'void', voided: { why: 'bounced', on: '2026-11-18' } });
		// The money only: the TDS row stands.
		expect(added()).toEqual([
			expect.objectContaining({
				kind: 'receiptBounced',
				amountINR: 19_000,
				note: 'Returned on 2026-11-18: Funds insufficient',
				reversalOf: 'led_rc',
			}),
		]);
		expect(calls.tdsReversed).toEqual([]);
		// Asked again: the same answer, nothing more written.
		expect(await service.receiptBounced('biz_1', 'rcpt_1', bounced(), STAFF, ACTOR)).toEqual({
			...answer,
			orderIds: [],
		});
		expect(calls.reversed).toHaveLength(1);
	});

	it('keeps the TDS on the opening bill it settled first, with no cash in that part', async () => {
		const part = { setOffId: 'rcpt_1', number: 'RC/10', date: '2026-11-10', amountINR: 5_000, cashINR: 4_750 };
		const { service, calls } = harness({
			openings: [
				{ id: 'open_1', share: part },
				{ id: 'open_2', share: { ...part, amountINR: 3_000, cashINR: 2_850 } },
			],
			payments: [share('pay_a', 'ord_a', 12_000)],
		});
		await service.receiptBounced('biz_1', 'rcpt_1', bounced(), STAFF, ACTOR);
		expect(calls.unsettled.map((args) => [args[0], (args[2] as { number: string }).number])).toEqual([
			['open_1', 'JV/1'],
			['open_2', 'JV/1'],
		]);
		expect(calls.settledOpenings).toEqual([
			[
				'open_1',
				{ setOffId: 'rcpt_1', number: 'RC/10', date: '2026-11-10', amountINR: 1_000 },
				NOON.toISOString(),
			],
		]);
		expect(calls.kept).toEqual([]);
	});

	it('passes the bank’s charge on, in the books and on the account, to the ledger picked', async () => {
		const { service, calls, added } = harness();
		const charge = { amountINR: 354, ledgerId: 'led_charges' };
		await service.receiptBounced('biz_1', 'rcpt_1', bounced({ charge }), LOCKER, ACTOR);
		expect(calls.left[1]).toEqual({
			entry: 'charge',
			receipt: { id: 'rcpt_1', number: 'RC/10' },
			what: { ...charge, returnedOn: '2026-11-18' },
			on: { locationId: 'loc_1', mayPostWhenClosed: true, date: '2026-11-18', late: 'never' },
		});
		expect(added()[1]).toMatchObject({
			id: 'led_rcpt_1_bounce_charge',
			kind: 'bounceCharge',
			amountINR: 354,
			note: "Bank's charge, cheque returned on 2026-11-18",
			reversalOf: null,
			// "Post them" books it by these when the books don't take it now.
			charge: { ledgerId: 'led_charges', returnedOn: '2026-11-18', postOn: '2026-11-18' },
		});
	});

	it('refuses a charge on a ledger that is unknown, switched off or not posted to by hand', async () => {
		for (const ledgerId of ['led_none', 'led_old', 'led_debtors']) {
			const { service, calls } = harness();
			const write = bounced({ charge: { amountINR: 354, ledgerId } });
			expect(await refusal(service.receiptBounced('biz_1', 'rcpt_1', write, STAFF, ACTOR))).toBe(
				'bounce_charge_ledger',
			);
			expect(calls.reversed).toEqual([]);
		}
	});

	it('is refused for a day after today or before the receipt', async () => {
		const { service } = harness();
		const on = (returnedOn: string) =>
			service.receiptBounced('biz_1', 'rcpt_1', bounced({ returnedOn }), STAFF, ACTOR);
		await expect(on('2026-11-21')).rejects.toMatchObject(dayRefusal('bounce_in_future'));
		await expect(on('2026-11-09')).rejects.toMatchObject(dayRefusal('bounce_before_receipt'));
	});

	it('in a shut month offers the first open day once, and takes it when it is sent back', async () => {
		const late = { postOn: '2026-11-19', why: 'period_locked' };
		const ask = (options: Options, over: object = {}) =>
			harness(options).service.receiptBounced('biz_1', 'rcpt_1', bounced(over), STAFF, ACTOR);
		expect(await refusal(ask({ late }))).toEqual(['voucher_problem:period_locked', { bookOn: '2026-11-19' }]);
		expect(await refusal(ask({ late }, { bookOn: '2026-11-20' }))).toEqual([
			'voucher_problem:period_locked',
			{ bookOn: '2026-11-19' },
		]);
		expect(await ask({ late }, { bookOn: '2026-11-19' })).toMatchObject({
			on: '2026-11-18',
			bookedOn: '2026-11-19',
		});
		// Every month up to today is shut: there is no day to offer.
		expect(await refusal(ask({ late: { postOn: null, why: 'period_locked' } }))).toBe(
			'voucher_problem:period_locked',
		);
	});

	it('of a receipt booked late is never dated before its entry', async () => {
		const { service, calls } = harness({
			entries: { 'businessReceipt:rcpt_1': { ...RECEIPT_ENTRY, date: '2026-11-19' } },
		});
		// The cheque came back on the 19th; the first open day answered is before the receipt's own entry.
		Object.assign(service, {
			books: {
				...(service as unknown as { books: object }).books,
				lateDayFor: async () => ({ postOn: '2026-11-15', why: 'period_locked' }),
			},
		});
		const write = bounced({ returnedOn: '2026-11-19', bookOn: '2026-11-15' });
		expect(await service.receiptBounced('biz_1', 'rcpt_1', write, STAFF, ACTOR)).toMatchObject({
			bookedOn: '2026-11-19',
		});
		expect(calls.reversed[0]?.date).toBe('2026-11-19');
	});

	it('of a receipt with no entry in the books posts nothing there, and still owes it on the account', async () => {
		const { service, calls, added } = harness({ rows: [receiptRow({ documentNumber: null })], entries: {} });
		expect(await service.receiptBounced('biz_1', 'rcpt_1', bounced(), undefined, NOBODY)).toEqual({
			way: 'bounced',
			on: '2026-11-18',
			bookedOn: '2026-11-18',
			voucherId: null,
			orderIds: [],
		});
		expect(calls.left).toEqual([]);
		expect(added()).toEqual([expect.objectContaining({ kind: 'receiptBounced', by: 'system' })]);
		// It has no number, so the day it was taken is read from its row: before that day nothing bounces.
		const early = harness({ rows: [receiptRow()], entries: {} });
		await expect(
			early.service.receiptBounced('biz_1', 'rcpt_1', bounced({ returnedOn: '2026-11-09' }), STAFF, ACTOR),
		).rejects.toMatchObject(dayRefusal('bounce_before_receipt'));
	});

	it('is not taken back this way when it was entered wrongly', async () => {
		const { service } = harness();
		await service.receiptEnteredWrongly('biz_1', 'rcpt_1', wrongly(), STAFF, ACTOR);
		expect(await refusal(service.receiptBounced('biz_1', 'rcpt_1', bounced(), STAFF, ACTOR))).toBe(
			'receipt_already_reversed',
		);
	});
});

describe('a payment on one order, typed in by hand', () => {
	const typed = (over: object = {}) =>
		share('pay_1', 'ord_a', 5_000, { method: 'bankTransfer', receiptNumber: 'RC/21', ...over });
	const ENTRY = { 'receipt:pay_1': { id: 'jv_5', date: '2026-11-10', lines: [] } };
	const one = (options: Options = {}) => harness({ rows: [], payments: [typed()], entries: ENTRY, ...options });

	it('entered wrongly: its entry goes back, what its money paid is owed again, the order asks for it', async () => {
		const { service, calls, payments } = one();
		expect(await service.paymentEnteredWrongly('ord_a', 'pay_1', wrongly(), LOCKER, ACTOR)).toEqual({
			way: 'entered_wrongly',
			on: '2026-11-20',
			bookedOn: '2026-11-20',
			voucherId: 'jv_r1',
			orderIds: ['ord_a'],
		});
		expect(calls.reversed).toEqual([
			{
				key: 'receipt:pay_1',
				date: '2026-11-20',
				reason: 'Payment entered wrongly: Typed twice',
				by: 'adm_1',
				mayPost: true,
			},
		]);
		expect(calls.owedAgain).toEqual([
			[expect.objectContaining({ id: 'pay_1' }), 'ST/ord_a', '2026-11-20', {}, 'adm_1', true],
		]);
		expect(calls.settled).toEqual([
			{
				orderId: 'ord_a',
				comment: 'Typed twice',
				detail: { undone: 'entered_wrongly', amountINR: -5_000, receipt: 'RC/21', on: '2026-11-20' },
			},
		]);
		expect(payments.get('pay_1')?.state).toBe('void');
		// Asked again: the day and the entry of the first one.
		expect(
			await service.paymentEnteredWrongly('ord_a', 'pay_1', wrongly({ on: '2026-11-12' }), STAFF, ACTOR),
		).toMatchObject({ on: '2026-11-20', voucherId: 'jv_r1', orderIds: ['ord_a'] });
		expect(await refusal(service.paymentBounced('ord_a', 'pay_1', bounced(), STAFF, ACTOR))).toBe(
			'receipt_already_reversed',
		);
	});

	it('bounced: owed again from the return day, or from its entry’s day when that is later', async () => {
		const { service, calls } = one({
			entries: { 'receipt:pay_1': { ...ENTRY['receipt:pay_1'], date: '2026-11-19' } },
		});
		expect(await service.paymentBounced('ord_a', 'pay_1', bounced(), STAFF, ACTOR)).toMatchObject({
			way: 'bounced',
			on: '2026-11-18',
			bookedOn: '2026-11-19',
		});
		expect(calls.lateAsked).toEqual([['2026-11-18', 'orderPayment', false, '2026-11-20']]);
		expect(calls.reversed[0]).toMatchObject({
			date: '2026-11-19',
			reason: 'Cheque bounced on 2026-11-18: Funds insufficient',
			mayPost: false,
		});
		expect(await service.paymentBounced('ord_a', 'pay_1', bounced(), STAFF, ACTOR)).toMatchObject({
			on: '2026-11-18',
			bookedOn: '2026-11-19',
			orderIds: ['ord_a'],
		});
		expect(await refusal(service.paymentEnteredWrongly('ord_a', 'pay_1', wrongly(), STAFF, ACTOR))).toBe(
			'receipt_already_bounced',
		);
	});

	it('with no day of its own and no entry is read by the day it was recorded, and posts nothing', async () => {
		const options = { payments: [typed({ receivedOn: null, receiptNumber: null })], entries: {} };
		const early = bounced({ returnedOn: '2026-11-09' });
		await expect(one(options).service.paymentBounced('ord_a', 'pay_1', early, STAFF, ACTOR)).rejects.toMatchObject(
			dayRefusal('bounce_before_receipt'),
		);
		const { service, payments } = one(options);
		expect(await service.paymentBounced('ord_a', 'pay_1', bounced(), undefined, NOBODY)).toMatchObject({
			bookedOn: '2026-11-18',
			voucherId: null,
		});
		expect(payments.get('pay_1')).toMatchObject({ voided: { by: null, voucherId: null } });
	});

	it('is refused for another order’s payment, one a refund reached, one held by the bank and a charge passed on', async () => {
		const { service } = one();
		expect(await refusal(service.paymentEnteredWrongly('ord_b', 'pay_1', wrongly(), STAFF, ACTOR))).toBe(
			'payment_not_found',
		);
		expect(await refusal(service.paymentBounced('ord_a', 'pay_none', bounced(), STAFF, ACTOR))).toBe(
			'payment_not_found',
		);
		const charge = { amountINR: 354, ledgerId: 'led_charges' };
		expect(await refusal(service.paymentBounced('ord_a', 'pay_1', bounced({ charge }), STAFF, ACTOR))).toBe(
			'bounce_charge_needs_account',
		);
		const gone = one({ payments: [typed({ state: 'refunded' })] });
		expect(await refusal(gone.service.paymentEnteredWrongly('ord_a', 'pay_1', wrongly(), STAFF, ACTOR))).toBe(
			'payment_refunded',
		);
		expect(await refusal(gone.service.paymentBounced('ord_a', 'pay_1', bounced(), STAFF, ACTOR))).toBe(
			'payment_refunded',
		);
		// Void without having been taken back (a payment that failed): there is nothing to take back.
		const failed = one({ payments: [typed({ state: 'void' })] });
		expect(await refusal(failed.service.paymentBounced('ord_a', 'pay_1', bounced(), STAFF, ACTOR))).toBe(
			'payment_not_received',
		);
		const held = one({ hold: 'undo_bank_matched' });
		expect(await refusal(held.service.paymentEnteredWrongly('ord_a', 'pay_1', wrongly(), undefined, ACTOR))).toBe(
			'undo_bank_matched',
		);
	});

	it('met by another run in the middle: the same way answers that run, no run at all passes the fault on', async () => {
		const met = one();
		const voided = { why: 'bounced', on: '2026-11-18', reason: 'x', at: '', by: null, voucherId: null } as const;
		const store = { voided: false };
		Object.assign(met.service, {
			payments: {
				findById: async () => (store.voided ? typed({ state: 'void', voided }) : typed()),
				voidPayment: async () => {
					store.voided = true;
					return null;
				},
			},
		});
		expect(await met.service.paymentBounced('ord_a', 'pay_1', bounced(), STAFF, ACTOR)).toMatchObject({
			way: 'bounced',
			on: '2026-11-18',
			orderIds: [],
		});
		const alone = one();
		Object.assign(alone.service, { payments: { findById: async () => typed(), voidPayment: async () => null } });
		expect(await refusal(alone.service.paymentBounced('ord_a', 'pay_1', bounced(), STAFF, ACTOR))).toBe(
			'receipt_changed',
		);
	});
});
