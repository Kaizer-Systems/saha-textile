import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { BooksCatchUpController, BooksCatchUpService } from '../src/ledger/books-catch-up';

/** "Post them": documents saved before the books took them, each on its own date, once (AP3, AP-D3). */

type Row = Record<string, unknown>;
const at = '2026-11-10T05:00:00.000Z';

function setup(
	options: {
		superAdmin?: boolean;
		posted?: string[];
		failing?: Record<string, string>;
		notSetUp?: boolean;
		/** Orders whose advance a payment taken back left short, and what owing it again posts (or its refusal). */
		left?: Record<string, { payment: Row; on: string }[]>;
		owedAgain?: (paymentId: string) => unknown[];
		/** More rows of the first business's account, and those a document has once a posting takes the account's turn. */
		rows?: Row[];
		since?: Record<string, Row[]>;
		/** An order's payment as it stands once its posting takes its turn; null: no longer there. */
		paymentNow?: Record<string, Row | null>;
		/** Returns of the second entry, besides the one it always has. */
		returned?: Row[];
	} = {},
) {
	const posted = new Set(options.posted ?? []);
	const calls: string[] = [];
	const record =
		(name: string) =>
		async (...args: unknown[]) => {
			const id = String((args[0] as Row)['id']);
			if (options.failing?.[id]) throw new Error(options.failing[id]);
			calls.push(`${name}:${id}`);
			return null;
		};
	const books = {
		paymentReceived: vi.fn(record('receipt')),
		purchaseEntryPosted: vi.fn(record('entry')),
		supplierPaid: vi.fn(record('payment')),
		purchaseReturnSent: vi.fn(record('return')),
		purchaseReturnSettled: vi.fn(
			async (doc: Row, settlement: Row) => void calls.push(`refund:${String(settlement['id'])}`),
		),
		keptOutWrittenOff: vi.fn(record('written off')),
		businessReceipt: vi.fn(record('business')),
		bouncedOpening: vi.fn(record('money')),
		bouncedTds: vi.fn(record('tds')),
		bounceCharge: vi.fn(record('charge')),
		leftOnAdvances: vi.fn(async (orderId: string) => {
			calls.push(`left:${orderId}`);
			return options.left?.[orderId] ?? [];
		}),
		owedAgain: vi.fn(async (payment: Row) => options.owedAgain?.(String(payment['id'])) ?? [{ id: 'jv_owed' }]),
	};
	const orders = [
		{ id: 'ord_1', orderNumber: 'ST-1' },
		{ id: 'ord_2', orderNumber: 'ST-2' },
		{ id: 'ord_3', orderNumber: 'ST-3' },
	];
	const payments: Record<string, Row[]> = {
		ord_1: [
			{
				id: 'pay_1',
				method: 'gateway',
				state: 'received',
				receivedOn: '2026-11-03',
				receiptNumber: 'RC/1',
				recordedAt: at,
			},
			{ id: 'pay_2', method: 'onAccount', state: 'received', receivedOn: '2026-11-03', recordedAt: at },
			{ id: 'pay_3', method: 'upi', state: 'pending', receivedOn: null, recordedAt: at },
		],
		ord_2: [
			{
				id: 'pay_4',
				method: 'bankTransfer',
				state: 'received',
				receivedOn: null,
				receiptNumber: null,
				recordedAt: at,
			},
		],
		ord_3: [
			{ id: 'pay_5', method: 'cashOnDelivery', state: 'received', receivedOn: '2026-11-01', recordedAt: at },
			// Refunded later: the money still came in, so its receipt is owed to the books too.
			{
				id: 'pay_6',
				method: 'gateway',
				state: 'refunded',
				receivedOn: '2026-11-29',
				receiptNumber: 'RC/6',
				recordedAt: at,
			},
		],
	};
	const entries = [
		{
			id: 'pe_1',
			number: 'PE/1',
			status: 'posted',
			postedAt: '2026-11-02T05:00:00.000Z',
			updatedAt: at,
			itcClaimable: true,
		},
		{ id: 'pe_2', number: 'PE/2', status: 'posted', postedAt: null, updatedAt: at, itcClaimable: false },
		{ id: 'pe_3', number: 'PE/3', status: 'void', postedAt: at, updatedAt: at },
	];
	const supplierPayments: Record<string, Row[]> = {
		pe_1: [
			{ id: 'sp_1', paidOn: '2026-11-04', reversedAt: null },
			{ id: 'sp_2', paidOn: '2026-11-04', reversedAt: at },
		],
	};
	const returns: Record<string, Row[]> = {
		pe_1: [
			{ id: 'prt_0', status: 'draft', settlements: [] },
			// B7-ED5: a cancelled return is never posted late.
			{ id: 'prt_9', status: 'cancelled', settlements: [] },
			{
				id: 'prt_1',
				number: 'DN/1',
				status: 'settled',
				sentAt: '2026-11-05T05:00:00.000Z',
				updatedAt: at,
				settlements: [
					{ id: 'prs_1', how: 'refund', date: '2026-11-06' },
					{ id: 'prs_2', how: 'credit_note', date: '2026-11-06' },
				],
			},
		],
		pe_2: [
			{ id: 'prt_2', number: 'DN/2', status: 'sent', sentAt: null, updatedAt: at, settlements: [] },
			...(options.returned ?? []),
		],
	};
	const accountRows: Record<string, Row[]> = {
		biz_1: [
			{
				kind: 'receipt',
				documentType: 'receipt',
				documentId: 'rcpt_1',
				documentNumber: 'RC/2',
				note: 'bankTransfer · NEFT 1',
				amountINR: -500,
				at,
			},
			{ kind: 'tdsDeducted', documentId: 'rcpt_1', documentNumber: 'RC/2', note: '194Q', amountINR: -5, at },
			{ kind: 'invoice', documentId: 'inv_1', documentNumber: 'X', note: null, amountINR: 500, at },
			{
				kind: 'receipt',
				documentType: 'receipt',
				documentId: 'rcpt_2',
				documentNumber: null,
				note: null,
				amountINR: -50,
				at,
			},
			...(options.rows ?? []),
		],
		biz_2: [],
	};
	const takeTurns = vi.fn(async (turns: string[]) => void calls.push(...turns));
	const claimForPayout = vi.fn(async (_ids: string[]) => undefined);
	const service = new BooksCatchUpService(
		{
			isSuperAdmin: async () => options.superAdmin ?? true,
			voucherByKey: async (key: string) => (posted.has(key) ? { id: key } : null),
			beforeBooks: async (day: string) => day < '2026-04-01',
		} as never,
		books as never,
		{
			// Two pages: the first full, then the rest.
			list: async (query: { page: number; pageSize: number }) => ({
				orders: query.page === 1 ? orders.slice(0, 2) : orders.slice(2),
				total: orders.length,
			}),
		} as never,
		{
			listByOrder: async (id: string) => payments[id] ?? [],
			claimForPayout,
			findById: async (id: string) => {
				const standing = Object.values(payments).flatMap((rows) => rows.filter((row) => row['id'] === id))[0];
				return options.paymentNow && id in options.paymentNow ? options.paymentNow[id] : standing;
			},
		} as never,
		{ list: async () => ({ items: entries, total: entries.length, counts: {} }) } as never,
		{ forEntry: async (id: string) => supplierPayments[id] ?? [] } as never,
		{ forEntry: async (id: string) => returns[id] ?? [] } as never,
		{
			list: async (query: { page: number }) => ({
				// A short page that says more exist ends the paging all the same.
				items:
					query.page === 1
						? [
								{ id: 'biz_1', legalName: 'Ganguly Stores' },
								{ id: 'biz_2', legalName: 'Das' },
							]
						: [],
				total: 5,
				counts: {},
			}),
		} as never,
		{
			list: async (id: string) => ({
				rows: accountRows[id] ?? [],
				total: (accountRows[id] ?? []).length,
				openingINR: 0,
			}),
			forDocument: async (id: string) =>
				options.since?.[id] ??
				Object.values(accountRows).flatMap((rows) => rows.filter((row) => row['documentId'] === id)),
		} as never,
		{ withTransaction: <T>(work: (context: object) => Promise<T>) => work({}) } as never,
		{ booksSetUp: async () => !options.notSetUp } as never,
		{ takeTurns } as never,
	);
	return { service, books, calls, posted, takeTurns, claimForPayout };
}

const owner = { userId: 'adm_owner' } as never;

describe('documents saved before the books took them', () => {
	it('is for the super admin only', async () => {
		const { service } = setup({ superAdmin: false });
		await expect(service.summary(owner)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ message: 'catch_up_super_admin_only' })] },
		});
		await expect(service.run(undefined)).rejects.toThrow();
		await expect(setup({ notSetUp: true }).service.run(owner)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ message: 'books_not_set_up' })] },
		});
	});

	it('counts what has no voucher yet, by kind, leaving out what moves no money or nets to nothing', async () => {
		const { service } = setup({ posted: ['receipt:pay_5', 'purchaseEntry:pe_2'] });
		expect(await service.summary(owner)).toEqual({
			waiting: {
				receipts: 3,
				purchaseEntries: 1,
				supplierPayments: 1,
				purchaseReturns: 2,
				returnRefunds: 1,
				businessReceipts: 2,
				takenBackReceipts: 0,
				bouncedReceipts: 0,
			},
		});
	});

	it('posts each on its own date, oldest first, and lists what the books refused with why', async () => {
		const { service, books, calls } = setup({ failing: { pay_1: 'voucher_problem:period_locked' } });
		const result = await service.run(owner);
		expect(result.posted).toEqual({
			receipts: 3,
			purchaseEntries: 2,
			supplierPayments: 1,
			purchaseReturns: 2,
			returnRefunds: 1,
			businessReceipts: 1,
			takenBackReceipts: 0,
			bouncedReceipts: 0,
		});
		expect(result.skipped).toEqual([
			{ kind: 'receipts', number: 'RC/1', date: '2026-11-03', reason: 'voucher_problem:period_locked' },
			{ kind: 'businessReceipts', number: null, date: '2026-11-10', reason: 'receipt_method_unknown' },
		]);
		expect(calls.slice(0, 3)).toEqual(['receipt:pay_5', 'entry:pe_1', 'payment:sp_1']);
		expect(calls).toContain('receipt:pay_6');
		expect(books.paymentReceived).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'pay_4' }),
			expect.objectContaining({ orderNumber: 'ST-2' }),
			{},
			'adm_owner',
			{ keepCustomerPayment: false },
		);
		expect(books.purchaseReturnSent).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'prt_2' }),
			false,
			{},
			'adm_owner',
		);
		expect(books.businessReceipt).toHaveBeenCalledWith(
			{ id: 'rcpt_1', number: 'RC/2', businessName: 'Ganguly Stores' },
			// F-15: with the TDS the customer deducted, from the receipt's TDS row.
			{
				method: 'bankTransfer',
				amountINR: 500,
				receivedOn: '2026-11-10',
				tdsDeducted: { amountINR: 5, section: '194Q' },
			},
			{},
			'adm_owner',
		);
	});

	it('owes again on Customers what payments taken back left on the advance, once the documents are in', async () => {
		const left = {
			ord_1: [{ payment: { id: 'pay_v1', receiptNumber: 'RC/8' }, on: '2026-11-20' }],
			ord_2: [
				{ payment: { id: 'pay_v2', receiptNumber: null }, on: '2026-11-21' },
				{ payment: { id: 'pay_v3', receiptNumber: 'RC/9' }, on: '2026-11-22' },
			],
		};
		const { service, books, calls } = setup({
			left,
			owedAgain: (id) => {
				if (id === 'pay_v2') throw new Error('voucher_problem:period_locked');
				// Another press had just posted this one: nothing is counted twice.
				return id === 'pay_v3' ? [] : [{ id: 'jv_owed' }];
			},
		});
		expect((await service.summary(owner)).waiting.takenBackReceipts).toBe(3);
		calls.length = 0;
		const result = await service.run(owner);
		expect(result.posted.takenBackReceipts).toBe(1);
		expect(result.skipped).toContainEqual({
			kind: 'takenBackReceipts',
			number: 'ST-2',
			date: '2026-11-21',
			reason: 'voucher_problem:period_locked',
		});
		expect(books.owedAgain).toHaveBeenCalledWith(left.ord_1[0]?.payment, 'ST-1', '2026-11-20', {}, 'adm_owner');
		// A payment posted just now may be what an advance was short of: it is read after every document.
		expect(calls.slice(-3)).toEqual(['left:ord_1', 'left:ord_2', 'left:ord_3']);
	});

	it('an order’s payment taken back, or posted by another press, since it was counted: not posted, not counted', async () => {
		const taken = { id: 'pay_1', method: 'gateway', state: 'void', recordedAt: at };
		const { service, books, posted, claimForPayout } = setup({ paymentNow: { pay_1: taken, pay_4: null } });
		const before = (await service.summary(owner)).waiting.receipts;
		// Another press posts this one while ours waits its turn.
		claimForPayout.mockImplementation(async ([id]) =>
			id === 'pay_5' ? void posted.add('receipt:pay_5') : undefined,
		);
		const result = await service.run(owner);
		expect([before, result.posted.receipts]).toEqual([4, 1]);
		expect(books.paymentReceived.mock.calls.map(([payment]) => (payment as Row)['id'])).toEqual(['pay_6']);
		expect(result.skipped.filter((row) => row.kind === 'receipts')).toEqual([]);
	});

	describe('a business’s receipt taken back before the books took it', () => {
		const receipt = (id: string, over: Row = {}): Row => ({
			kind: 'receipt',
			documentType: 'receipt',
			businessId: 'biz_1',
			documentId: id,
			documentNumber: `RC/${id}`,
			note: 'cheque · 001122',
			amountINR: -10_000,
			at,
			...over,
		});
		const tds = (id: string) => receipt(id, { kind: 'tdsDeducted', note: '194Q', amountINR: -100 });
		const bounced = (id: string) => receipt(id, { kind: 'receiptBounced', note: 'Returned', amountINR: 10_000 });
		const charge = (id: string, over: Row = {}) =>
			receipt(id, {
				kind: 'bounceCharge',
				note: null,
				amountINR: 500,
				at: '2026-11-15T05:00:00.000Z',
				charge: { ledgerId: 'led_charges', returnedOn: '2026-11-14', postOn: '2026-11-15' },
				...over,
			});
		const wrongly = (id: string) =>
			receipt(id, { kind: 'receiptReversed', note: 'Typed twice', amountINR: 10_000 });

		it('entered wrongly: neither counted nor posted; bounced: only its TDS and its charge are', async () => {
			const { service, books, calls } = setup({
				posted: ['businessReceipt:rcpt_1', 'businessReceipt:rcpt_2'],
				rows: [receipt('w'), tds('w'), wrongly('w'), receipt('b'), tds('b'), bounced('b'), charge('b')],
			});
			expect((await service.summary(owner)).waiting).toMatchObject({ businessReceipts: 0, bouncedReceipts: 2 });
			const { posted } = await service.run(owner);
			expect(posted).toMatchObject({ businessReceipts: 0, bouncedReceipts: 2 });
			expect(books.businessReceipt).not.toHaveBeenCalled();
			const ref = { id: 'b', number: 'RC/b' };
			expect(books.bouncedTds).toHaveBeenCalledExactlyOnceWith(ref, 100, { date: '2026-11-10' }, {}, 'adm_owner');
			expect(books.bounceCharge).toHaveBeenCalledExactlyOnceWith(
				ref,
				expect.objectContaining({ amountINR: 500, ledgerId: 'led_charges', returnedOn: '2026-11-14' }),
				{ date: '2026-11-15' },
				{},
				'adm_owner',
			);
			// Each in its account's turn.
			expect(calls.filter((call) => call.startsWith('account:'))).toEqual(['account:biz_1', 'account:biz_1']);
		});

		it('bounced with no TDS and no charge, or once in the books: nothing waits', async () => {
			const { service } = setup({
				posted: ['businessReceipt:rcpt_1', 'businessReceipt:rcpt_2', 'businessReceipt:in'],
				rows: [receipt('plain'), bounced('plain'), receipt('in'), tds('in'), bounced('in')],
			});
			expect((await service.summary(owner)).waiting).toMatchObject({ businessReceipts: 0, bouncedReceipts: 0 });
		});

		it('received before the books start: its money goes back out only when it was returned since', async () => {
			const march = { at: '2026-03-28T05:00:00.000Z' };
			const back = (id: string, note: string) => receipt(id, { kind: 'receiptBounced', note, amountINR: 10_000 });
			const landsBy = { methodId: 'pm_bank', instrumentId: 'b2' };
			const { service, books } = setup({
				posted: ['businessReceipt:rcpt_1', 'businessReceipt:rcpt_2', 'businessReceipt:held'],
				rows: [
					receipt('since', { ...march, method: 'cheque', landsBy }),
					back('since', 'Returned on 2026-04-05: Funds insufficient'),
					receipt('both', march),
					back('both', 'Returned on 2026-03-30: Funds insufficient'),
					receipt('unsaid', march),
					back('unsaid', 'Funds insufficient'),
					// Booked on 1 April as March was shut: its bounce turned its own entry round.
					receipt('held', march),
					back('held', 'Returned on 2026-04-05: Funds insufficient'),
				],
			});
			expect((await service.summary(owner)).waiting).toMatchObject({ businessReceipts: 0, bouncedReceipts: 1 });
			expect((await service.run(owner)).posted.bouncedReceipts).toBe(1);
			expect(books.bouncedOpening).toHaveBeenCalledExactlyOnceWith(
				{ id: 'since', number: 'RC/since' },
				{ amountINR: 10_000, returnedOn: '2026-04-05', way: { method: 'cheque', ...landsBy } },
				{ date: '2026-04-05' },
				{},
				'adm_owner',
			);
		});

		it('a charge whose ledger was not kept is listed with why, on the day it was recorded', async () => {
			const { service, books } = setup({
				rows: [receipt('old'), bounced('old'), charge('old', { charge: undefined })],
			});
			expect((await service.run(owner)).skipped).toContainEqual({
				kind: 'bouncedReceipts',
				number: 'RC/old',
				date: '2026-11-15',
				reason: 'bounce_charge_ledger_unknown',
			});
			expect(books.bounceCharge).not.toHaveBeenCalled();
		});

		it('taken back, or posted by another press, since it was counted: nothing is posted or counted', async () => {
			const { service, books, posted, takeTurns } = setup({
				rows: [receipt('gone'), receipt('done')],
				since: { gone: [receipt('gone'), wrongly('gone')] },
			});
			expect((await service.summary(owner)).waiting.businessReceipts).toBe(4);
			takeTurns.mockImplementation(async () => void posted.add('businessReceipt:done'));
			expect((await service.run(owner)).posted.businessReceipts).toBe(1);
			expect(books.businessReceipt).toHaveBeenCalledTimes(1);
			expect(books.businessReceipt).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'rcpt_1' }),
				expect.anything(),
				{},
				'adm_owner',
			);
		});
	});

	it('posts pieces the supplier did not take back as written off, on that day and once, never as sent', async () => {
		const writtenOff = (n: number, number: string | null) => ({
			id: `prt_${n}`,
			number,
			status: 'cancelled',
			settlements: [],
			writeOff: { id: `prw_${n}`, on: '2026-11-08' },
		});
		// The first was sent and came back; the second never left, so it has no number of its own; the third is posted.
		const returned = [writtenOff(3, 'DN/3'), writtenOff(4, null), writtenOff(5, 'DN/5')];
		const { service, books } = setup({
			returned,
			posted: ['purchaseReturn:prt_5:written_off:prw_5'],
			failing: { prt_4: 'voucher_problem:period_locked' },
		});
		// The two returns that were sent, and the two write-offs not posted yet.
		expect((await service.summary(owner)).waiting.purchaseReturns).toBe(4);
		const result = await service.run(owner);
		expect(result.posted.purchaseReturns).toBe(3);
		expect(result.skipped).toContainEqual({
			kind: 'purchaseReturns',
			number: 'PE/2',
			date: '2026-11-08',
			reason: 'voucher_problem:period_locked',
		});
		expect(books.keptOutWrittenOff.mock.calls).toEqual([
			[returned[0], false, {}, 'adm_owner'],
			[returned[1], false, {}, 'adm_owner'],
		]);
		expect(books.purchaseReturnSent.mock.calls.map(([doc]) => (doc as Row)['id'])).toEqual(['prt_1', 'prt_2']);
	});

	it('posts with no one named when the books let an unnamed caller through', async () => {
		const { service, books } = setup();
		await service.run(undefined);
		expect(books.purchaseEntryPosted).toHaveBeenCalledWith(expect.objectContaining({ id: 'pe_1' }), {}, null);
	});

	it('answers through its routes', async () => {
		const { service } = setup({ posted: [] });
		const routes = new BooksCatchUpController(service);
		expect((await routes.summary(owner)).waiting.receipts).toBe(4);
		expect((await routes.run(owner)).skipped).toHaveLength(1);
	});
});

describe('the F-15 release step: receipts "Post them" posted without the TDS leg (review P11)', () => {
	const TDS_LEDGER = 'led_tds_receivable';
	const receiptVoucher = (lines: { ledgerId: string; debitPaise: number; creditPaise: number }[]) => ({
		date: '2026-04-20',
		lines: lines.map((line) => ({ ...line, locationId: 'loc_shop' })),
	});
	function release(
		options: {
			notSetUp?: boolean;
			noTdsLedger?: boolean;
			vouchers?: Record<string, unknown>;
			refuse?: Record<string, string>;
			rows?: Row[];
			/** The rows a receipt has once its posting takes the account's turn. */
			since?: Row[];
			startup?: { register: (task: { name: string; safeTwice: string; run: () => Promise<void> }) => void };
		} = {},
	) {
		const vouchers: Record<string, unknown> = options.vouchers ?? {
			// Posted by "Post them" before the leg: cash only.
			'businessReceipt:rcpt_old': receiptVoucher([
				{ ledgerId: 'led_bank', debitPaise: 99_000, creditPaise: 0 },
				{ ledgerId: 'led_debtors', debitPaise: 0, creditPaise: 99_000 },
			]),
			// Posted with its leg: nothing to add.
			'businessReceipt:rcpt_new': receiptVoucher([
				{ ledgerId: 'led_bank', debitPaise: 49_500, creditPaise: 0 },
				{ ledgerId: TDS_LEDGER, debitPaise: 500, creditPaise: 0 },
				{ ledgerId: 'led_debtors', debitPaise: 0, creditPaise: 50_000 },
			]),
			// Its leg was added by an earlier run.
			'businessReceipt:rcpt_done': receiptVoucher([{ ledgerId: 'led_bank', debitPaise: 1, creditPaise: 0 }]),
			'businessReceipt:rcpt_done:tds': { id: 'jv_done' },
			// In a locked month: the books refuse it.
			'businessReceipt:rcpt_locked': receiptVoucher([{ ledgerId: 'led_bank', debitPaise: 1, creditPaise: 0 }]),
		};
		const rows: Record<string, Row[]> = {
			biz_1: [
				{
					kind: 'receipt',
					documentType: 'receipt',
					documentId: 'rcpt_old',
					documentNumber: 'RC/7',
					amountINR: -990,
					at,
				},
				{ kind: 'tdsDeducted', documentId: 'rcpt_old', documentNumber: 'RC/7', amountINR: -10, at },
				{ kind: 'tdsDeducted', documentId: 'rcpt_new', documentNumber: 'RC/8', amountINR: -5, at },
				{ kind: 'tdsDeducted', documentId: 'rcpt_done', documentNumber: 'RC/9', amountINR: -1, at },
				// Not posted yet: "Post them" posts it with its leg.
				{ kind: 'tdsDeducted', documentId: 'rcpt_waiting', documentNumber: 'RC/10', amountINR: -2, at },
				...(options.rows ?? []),
			],
			biz_2: [{ kind: 'tdsDeducted', documentId: 'rcpt_locked', documentNumber: 'RC/11', amountINR: -3, at }],
		};
		const post = vi.fn(async (request: Row, _context: unknown, _by: string | null) => {
			const why = options.refuse?.[String(request['idempotencyKey'])];
			if (why) throw new Error(why);
			return { id: 'jv_leg' };
		});
		const ensureRoleLedger = vi.fn(async () => TDS_LEDGER);
		const ledger = {
			chart: async () => ({
				groups: [],
				ledgers: options.noTdsLedger ? [] : [{ id: TDS_LEDGER, systemKey: 'tds_receivable', active: true }],
			}),
			voucherByKey: async (key: string) => vouchers[key] ?? null,
			post,
			ensureRoleLedger,
		};
		const service = new BooksCatchUpService(
			ledger as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{
				list: async (query: { page: number }) => ({
					items:
						query.page === 1
							? [
									{ id: 'biz_1', legalName: 'Ganguly Stores' },
									{ id: 'biz_2', legalName: 'Das Sarees' },
								]
							: [],
					total: 2,
				}),
			} as never,
			{
				list: async (id: string) => ({ rows: rows[id] ?? [], total: (rows[id] ?? []).length, openingINR: 0 }),
				forDocument: async () => options.since ?? [],
			} as never,
			{ withTransaction: <T>(work: (context: object) => Promise<T>) => work({ session: 'tx' }) } as never,
			{ booksSetUp: async () => !options.notSetUp } as never,
			{ takeTurns: async () => undefined } as never,
			(options.startup ?? null) as never,
		);
		return { service, post, ensureRoleLedger };
	}

	it('posts the missing leg on the receipt’s own day and place, once, and lists what the books refuse', async () => {
		const { service, post, ensureRoleLedger } = release({
			refuse: { 'businessReceipt:rcpt_locked:tds': 'voucher_problem:period_locked' },
		});
		const result = await service.releaseReceiptTdsLegs();
		expect(result).toEqual({
			posted: ['RC/7'],
			held: [{ number: 'RC/11', date: '2026-04-20', reason: 'voucher_problem:period_locked' }],
		});
		expect(post).toHaveBeenCalledWith(
			{
				date: '2026-04-20',
				narration: 'TDS deducted by Ganguly Stores on receipt RC/7, left out of its voucher (audit F-15)',
				lines: [
					{ ledger: { id: TDS_LEDGER }, debitPaise: 1_000, locationId: 'loc_shop' },
					{ ledger: { role: 'debtors_control' }, creditPaise: 1_000, locationId: 'loc_shop' },
				],
				source: { type: 'businessReceipt', id: 'rcpt_old', number: 'RC/7' },
				idempotencyKey: 'businessReceipt:rcpt_old:tds',
				late: 'automatic',
			},
			{ session: 'tx' },
			null,
		);
		expect(ensureRoleLedger).toHaveBeenCalledWith('tds_receivable', 'TDS receivable', 'loans_and_advances', null);
	});

	it('finds every receipt lacking the leg while no TDS receivable ledger exists yet, and nothing before the books', async () => {
		const none = release({ noTdsLedger: true });
		expect((await none.service.releaseReceiptTdsLegs()).posted).toEqual(['RC/7', 'RC/8', 'RC/11']);
		const before = release({ notSetUp: true });
		expect(await before.service.releaseReceiptTdsLegs()).toEqual({ posted: [], held: [] });
		expect(before.post).not.toHaveBeenCalled();
	});

	it('gives none to a receipt entered wrongly, whenever it was taken back; one that bounced keeps its own', async () => {
		const back = (kind: string, documentId: string) => ({
			kind,
			documentId,
			documentNumber: 'RC/7',
			amountINR: 990,
			at,
		});
		const refuse = { 'businessReceipt:rcpt_locked:tds': 'voucher_problem:period_locked' };
		const wrong = release({ refuse, rows: [back('receiptReversed', 'rcpt_old')] });
		expect((await wrong.service.releaseReceiptTdsLegs()).posted).toEqual([]);
		const since = release({ refuse, since: [back('receiptReversed', 'rcpt_old')] });
		expect(await since.service.releaseReceiptTdsLegs()).toEqual({ posted: [], held: [] });
		const bounced = [back('receiptBounced', 'rcpt_old')];
		const returned = release({ refuse, rows: bounced, since: bounced });
		expect((await returned.service.releaseReceiptTdsLegs()).posted).toEqual(['RC/7']);
	});

	it('is registered as start-up work every copy may do, as each leg has its key', async () => {
		const register = vi.fn();
		const { service, post } = release({ startup: { register } });
		service.onModuleInit();
		expect(register).toHaveBeenCalledExactlyOnceWith({
			name: 'ledger-receipt-tds-legs',
			safeTwice: 'keyed',
			run: expect.any(Function),
		});
		expect(post).not.toHaveBeenCalled();
		const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		await register.mock.calls[0]?.[0].run();
		expect(log).toHaveBeenCalledWith('F-15: the TDS leg posted for receipts RC/7, RC/11');
		vi.restoreAllMocks();
		// Without the start-up list (a script), nothing is registered and nothing fails.
		expect(() => release().service.onModuleInit()).not.toThrow();
	});

	it('runs at every start and logs what it posted and what waits, never stopping the start', async () => {
		const logged = release({ refuse: { 'businessReceipt:rcpt_locked:tds': 'voucher_problem:gst_filed' } });
		const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		await logged.service.postMissingTdsLegsAtStart();
		expect(log).toHaveBeenCalledWith('F-15: the TDS leg posted for receipts RC/7');
		expect(warn).toHaveBeenCalledWith(
			'F-15: receipt RC/11 of 2026-04-20 has no TDS leg in the books and was not posted: voucher_problem:gst_filed',
		);
		log.mockClear();
		// Nothing to do: nothing logged.
		await release({ vouchers: {} }).service.postMissingTdsLegsAtStart();
		expect(log).not.toHaveBeenCalled();
		const broken = release();
		vi.spyOn(broken.service, 'releaseReceiptTdsLegs').mockRejectedValue(new Error('database down'));
		await broken.service.postMissingTdsLegsAtStart();
		expect(error).toHaveBeenCalledWith("F-15: receipts' TDS legs not checked: database down");
		vi.restoreAllMocks();
	});
});
