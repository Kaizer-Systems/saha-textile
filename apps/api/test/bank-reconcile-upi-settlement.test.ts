import type { BankLine } from '@saha-textile/contracts';
import { EVERY_PLACE } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ReconcileService } from '../src/banks/reconcile.service';

/**
 * Brief 26 B13: counter UPI payments land in UPI and card clearing; the bank line carrying a payment's UPI reference
 * is suggested as a UPI settlement, and accepting it posts the money from the clearing (at the store that took it) to
 * the bank, holding the counter payment so no other line is offered it.
 */

const at = '2026-11-28T06:00:00.000Z';
const period = { from: '2026-11-01', to: '2026-11-30' };
const owner = { userId: 'adm_acc', permissions: [] } as never;
const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
const confirmAsDrafted = { ...period, lines: null, narration: null };

const line = (id: string, over: Partial<BankLine> = {}): BankLine => ({
	id,
	bankAccountId: 'bank_1',
	date: '2026-11-21',
	description: 'UPI SETTLEMENT 402112345678',
	reference: '',
	outPaise: 0,
	inPaise: 250_000,
	balancePaise: null,
	key: `k_${id}`,
	importId: 'imp_1',
	status: 'unmatched',
	match: null,
	rejectedKeys: [],
	createdAt: at,
	...over,
});

interface VoucherLine {
	ledgerId: string;
	debitPaise: number;
	creditPaise: number;
	locationId: string;
}
interface Voucher {
	id: string;
	number: string;
	date: string;
	narration: string;
	source: { type: string; id: string; number: string | null } | null;
	lines: VoucherLine[];
}
/** ₹2,500 by UPI at the Gariahat counter (its order payment carries the UPI reference), into the clearing. */
const COUNTER: Voucher = {
	id: 'rv_counter',
	number: 'RV/26-27/000101',
	date: '2026-11-20',
	narration: 'Counter payment',
	source: { type: 'orderPayment', id: 'opay_1', number: null },
	lines: [
		{ ledgerId: 'led_upi', debitPaise: 250_000, creditPaise: 0, locationId: 'loc_gariahat' },
		{ ledgerId: 'led_debtors', debitPaise: 0, creditPaise: 250_000, locationId: 'loc_gariahat' },
	],
};
/** A counter payment of an amount no bank line has, and money already moved out of the clearing. */
const OTHERS: Voucher[] = [
	{
		...COUNTER,
		id: 'rv_small',
		number: 'RV/26-27/000102',
		source: { type: 'orderPayment', id: 'opay_2', number: null },
		lines: [{ ledgerId: 'led_upi', debitPaise: 99_900, creditPaise: 0, locationId: 'loc_gariahat' }],
	},
	{
		...COUNTER,
		id: 'jv_out',
		number: 'JV/26-27/000040',
		source: null,
		lines: [{ ledgerId: 'led_upi', debitPaise: 0, creditPaise: 250_000, locationId: 'loc_gariahat' }],
	},
];
/** UPI and card clearing, an old clearing ledger switched off, and a ledger with no role. */
const CHART = {
	groups: [],
	ledgers: [
		{ id: 'led_cash', active: true, systemKey: null },
		{ id: 'led_upi_old', active: false, systemKey: 'upi_card_clearing' },
		{ id: 'led_upi', active: true, systemKey: null, roles: ['upi_card_clearing'] },
	],
};

interface Options {
	lines?: BankLine[];
	chart?: typeof CHART;
	/** What the books give for the counter payment once it is being settled (its earlier reads are as posted). */
	atAccept?: Voucher | null;
}

function build(options: Options = {}) {
	const lines = new Map((options.lines ?? [line('l_upi')]).map((l) => [l.id, l]));
	const vouchers = new Map([COUNTER, ...OTHERS].map((v) => [v.id, v]));
	let counterReads = 0;
	const books = {
		statementLines: vi.fn(async (ledgerId: string, from: string, to: string, _locations: string[]) =>
			[...vouchers.values()]
				.filter((v) => v.date >= from && v.date <= to)
				.flatMap((v) =>
					v.lines
						.filter((l) => l.ledgerId === ledgerId)
						.map((l) => ({
							voucherId: v.id,
							number: v.number,
							date: v.date,
							narration: v.narration,
							...l,
						})),
				),
		),
		getVoucher: vi.fn(async (id: string) => {
			if (id === COUNTER.id && options.atAccept !== undefined && ++counterReads > 1) return options.atAccept;
			return vouchers.get(id) ?? null;
		}),
		claimForBankLine: vi.fn(async (_ids: string[], _context: unknown) => true),
		balanceBefore: async () => 0,
	};
	const payments = {
		findById: vi.fn(async (id: string) =>
			id === 'opay_1' ? { reference: '402112345678' } : { reference: 'UPI-OTHER-99' },
		),
	};
	const ledger = {
		chart: vi.fn(async () => options.chart ?? CHART),
		post: vi.fn(async (_request: unknown, _context: unknown, _by: string | null) => ({ id: 'rv_settle' })),
		voucherByKey: async () => null,
	};
	const service = new ReconcileService(
		{
			rules: async () => [],
			inPeriod: async (accountId: string, from: string, to: string) =>
				[...lines.values()].filter((l) => l.bankAccountId === accountId && l.date >= from && l.date <= to),
			heldVoucherIds: async () =>
				new Set(
					[...lines.values()]
						.filter((l) => l.status === 'accepted')
						.flatMap((l) => l.match?.voucherIds ?? []),
				),
			heldByAnother: async () => false,
			line: async (id: string) => lines.get(id) ?? null,
			saveLine: vi.fn(async (next: BankLine) => void lines.set(next.id, next)),
		} as never,
		{
			get: async (id: string) =>
				id === 'bank_1' ? { id, ledgerId: 'led_hdfc', locationId: 'loc_office' } : null,
		} as never,
		books as never,
		payments as never,
		{ list: async () => [] } as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		{ append: vi.fn(async () => undefined) } as never,
		ledger as never,
	);
	return { service, lines, books, payments, ledger };
}

describe('a counter UPI payment waiting in UPI and card clearing (B13)', () => {
	it('is suggested as a UPI settlement for the bank line carrying its UPI reference', async () => {
		const { service, books, payments } = build();
		const view = await service.view('bank_1', { ...period, tab: 'suggested' });
		expect(view.counts).toEqual({ suggested: 1, unmatched: 0, accepted: 0 });
		expect(view.items[0]?.match).toMatchObject({ why: 'upi_ref', entry: 'upi_settlement', sure: false });
		// The clearing is read a week either side; only the payment of an amount a line has is looked up.
		expect(books.statementLines).toHaveBeenCalledWith('led_upi', '2026-10-25', '2026-12-07', EVERY_PLACE);
		expect(payments.findById.mock.calls).toEqual([['opay_1']]);
	});

	it('posts the money from the clearing, where the counter took it, to the bank on Confirm, holding both', async () => {
		const { service, lines, ledger, books } = build();
		// Refunds brief D1: the entry is a draft, posted by Confirm only.
		expect(await service.accept('bank_1', 'l_upi', period, owner).catch(code)).toBe(
			'bank_line_draft_needs_confirm',
		);
		const accepted = await service.confirm('bank_1', 'l_upi', confirmAsDrafted, owner);
		expect(ledger.post).toHaveBeenCalledWith(
			{
				kind: 'receipt',
				date: '2026-11-21',
				narration: 'UPI SETTLEMENT 402112345678 (bank statement)',
				source: { type: 'bankLine', id: 'l_upi', number: null },
				idempotencyKey: 'bankLine:l_upi',
				mayPostWhenClosed: false,
				lines: [
					{
						ledger: { role: 'upi_card_clearing' },
						debitPaise: 0,
						creditPaise: 250_000,
						locationId: 'loc_gariahat',
					},
					{ ledger: { id: 'led_hdfc' }, debitPaise: 250_000, creditPaise: 0, locationId: 'loc_office' },
				],
			},
			{ session: 'tx' },
			'adm_acc',
		);
		expect(accepted).toMatchObject({
			status: 'accepted',
			match: { voucherIds: ['rv_settle', 'rv_counter'], entry: 'upi_settlement', by: 'adm_acc' },
		});
		expect(lines.get('l_upi')?.status).toBe('accepted');
		// The counter payment it clears is taken for this line in the same step, so no second line clears it too.
		expect(books.claimForBankLine.mock.calls).toEqual([[['rv_counter'], { session: 'tx' }]]);
	});

	it('is never offered to another line once settled', async () => {
		const { service } = build({ lines: [line('l_upi'), line('l_again', { date: '2026-11-24' })] });
		await service.confirm('bank_1', 'l_upi', confirmAsDrafted, owner);
		const view = await service.view('bank_1', { ...period, tab: 'unmatched' });
		expect(view.counts).toEqual({ suggested: 0, unmatched: 1, accepted: 1 });
		expect(await service.accept('bank_1', 'l_again', period, owner).catch(code)).toBe(
			'bank_line_nothing_to_accept',
		);
	});

	it('posts the clearing’s side at the account’s location when the payment’s receipt has no money line or is gone', async () => {
		const noDebit = { ...COUNTER, lines: COUNTER.lines.map((l) => ({ ...l, debitPaise: 0 })) };
		for (const atAccept of [noDebit, null]) {
			const { service, ledger } = build({ atAccept });
			await service.confirm('bank_1', 'l_upi', confirmAsDrafted, owner);
			const posted = ledger.post.mock.calls[0]?.[0] as { lines: { locationId: string }[] };
			expect(posted.lines.map((l) => l.locationId)).toEqual(['loc_office', 'loc_office']);
		}
	});
});

describe('what the clearing never offers (B13)', () => {
	it('offers nothing without an active UPI and card clearing ledger', async () => {
		const { service, books, payments } = build({
			chart: { groups: [], ledgers: CHART.ledgers.filter((l) => l.id !== 'led_upi') },
		});
		const view = await service.view('bank_1', { ...period, tab: 'unmatched' });
		expect(view.counts).toEqual({ suggested: 0, unmatched: 1, accepted: 0 });
		expect(books.statementLines.mock.calls.map(([id]) => id)).toEqual(['led_hdfc']);
		expect(payments.findById).not.toHaveBeenCalled();
	});

	it('skips money out of the clearing and payments of an amount no line has', async () => {
		const { service, books } = build({ lines: [line('l_small', { inPaise: 99_900 })] });
		// The ₹999 payment's reference is not on the line, and the ₹2,500 rows are no line's amount.
		const view = await service.view('bank_1', { ...period, tab: 'unmatched' });
		expect(view.counts).toEqual({ suggested: 0, unmatched: 1, accepted: 0 });
		expect(books.getVoucher.mock.calls.map(([id]) => id)).toEqual(['rv_small']);
	});
});

describe('two bank lines with the same UPI reference (B13)', () => {
	it('offers the counter payment to the first only, before either is accepted', async () => {
		const { service } = build({ lines: [line('l_upi'), line('l_again', { date: '2026-11-24' })] });
		const suggested = await service.view('bank_1', { ...period, tab: 'suggested' });
		expect(suggested.counts).toEqual({ suggested: 1, unmatched: 1, accepted: 0 });
		expect(suggested.items.map((i) => [i.id, i.match?.entry])).toEqual([['l_upi', 'upi_settlement']]);
		const unmatched = await service.view('bank_1', { ...period, tab: 'unmatched' });
		expect(unmatched.items.map((i) => i.id)).toEqual(['l_again']);
	});
});
