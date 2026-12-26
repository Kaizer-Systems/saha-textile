import { describe, expect, it, vi } from 'vitest';

import { BusinessReceiptsService } from '../src/admin-orders/business-receipts.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

const open = [
	{
		orderId: 'ord_b',
		orderNumber: 'ST-2611-000002',
		dueINR: 30_000,
		placedAt: '2026-11-15T06:00:00.000Z',
		dueOn: '2026-11-30',
	},
	{
		orderId: 'ord_a',
		orderNumber: 'ST-2611-000001',
		dueINR: 20_000,
		placedAt: '2026-11-04T06:00:00.000Z',
		dueOn: '2026-11-19',
	},
];

function harness(
	options: { noNotices?: boolean; methods?: unknown; tds?: unknown; noNumber?: boolean; open?: unknown[] } = {},
) {
	const posted: unknown[][] = [];
	const openings: unknown[][] = [];
	const settled: Array<{ orderId: string; amountINR: number; receiptNumber: string | null }> = [];
	const receipts: Array<{ numbers: string[]; balance: number }> = [];
	const svc = new BusinessReceiptsService(
		{
			get: async () => ({ id: 'biz_1', legalName: 'Ganguly Stores' }),
			recordReceipt: async () => ({
				id: 'led_1',
				documentId: 'rcpt_1',
				documentNumber: options.noNumber ? null : 'RC/26-27/000457',
			}),
			receivableINR: async () => 15_000,
		} as never,
		{
			settleFromReceipt: async (orderId: string, share: { amountINR: number; receiptNumber: string | null }) =>
				void settled.push({ orderId, amountINR: share.amountINR, receiptNumber: share.receiptNumber }),
		} as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{ businessReceipt: async (...args: unknown[]) => void posted.push(args) } as never,
		{ papers: async () => options.open ?? open, takeTurn: async () => undefined } as never,
		{ settle: async (...args: unknown[]) => void openings.push(args) } as never,
		options.noNotices
			? null
			: ({
					sendBusinessReceipt: async (
						_b: unknown,
						_e: unknown,
						_i: unknown,
						numbers: string[],
						balance: number,
					) => void receipts.push({ numbers, balance }),
				} as never),
		(options.methods ?? null) as never,
		(options.tds ?? null) as never,
	);
	return { svc, settled, receipts, posted, openings };
}

const receipt = (over: Record<string, unknown> = {}) => ({
	method: 'bankTransfer' as const,
	amountINR: 35_000,
	reference: 'SBIN52026112000981',
	receivedOn: '2026-11-20',
	note: null,
	allocations: [],
	...over,
});

describe('receipts on a business account (bz06)', () => {
	it('settles the oldest open orders first, each with the receipt’s number', async () => {
		const { svc, settled, receipts } = harness();
		await svc.record('biz_1', receipt() as never, { id: 'adm_1', name: null });
		expect(settled).toEqual([
			{ orderId: 'ord_a', amountINR: 20_000, receiptNumber: 'RC/26-27/000457' },
			{ orderId: 'ord_b', amountINR: 15_000, receiptNumber: 'RC/26-27/000457' },
		]);
		// The receipt email names the orders it paid and the balance left, once saved.
		expect(receipts).toEqual([{ numbers: ['ST-2611-000001', 'ST-2611-000002'], balance: 15_000 }]);
	});

	it('takes a split changed by hand, and refuses one that does not fit', async () => {
		const { svc, settled } = harness();
		await svc.record(
			'biz_1',
			receipt({ amountINR: 18_400, allocations: [{ orderId: 'ord_b', amountINR: 18_400 }] }) as never,
			{
				id: 'adm_1',
				name: null,
			},
		);
		expect(settled).toEqual([{ orderId: 'ord_b', amountINR: 18_400, receiptNumber: 'RC/26-27/000457' }]);
		await expect(
			svc.record(
				'biz_1',
				receipt({ amountINR: 100, allocations: [{ orderId: 'ord_a', amountINR: 200 }] }) as never,
				{
					id: 'adm_1',
					name: null,
				},
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'receipt_moreThanReceipt' }] } });
		// An order that owes less by now, and one that is not on the account.
		for (const [orderId, code] of [
			['ord_a', 'receipt_moreThanDue'],
			['ord_gone', 'receipt_unknownOrder'],
		])
			await expect(
				svc.record(
					'biz_1',
					receipt({ amountINR: 90_000, allocations: [{ orderId, amountINR: 20_001 }] }) as never,
					{ id: 'adm_1', name: null },
				),
			).rejects.toMatchObject({ response: { issues: [{ code }] } });
	});

	it('lists the open orders for the Settles table, oldest first as the account holds them', async () => {
		const { svc } = harness();
		expect((await svc.openOrders('biz_1')).map((row) => row.orderNumber)).toEqual([
			'ST-2611-000002',
			'ST-2611-000001',
		]);
	});

	it('posts the receipt to the books in the same transaction, and sends no email without the notices', async () => {
		const { svc, posted } = harness({ noNotices: true });
		await svc.record('biz_1', receipt() as never, { id: 'adm_1', name: null });
		expect(posted).toEqual([
			[
				{ id: 'rcpt_1', number: 'RC/26-27/000457', businessName: 'Ganguly Stores' },
				expect.objectContaining({ method: 'bankTransfer', amountINR: 35_000 }),
				{},
				'adm_1',
				{ mayPostWhenClosed: undefined, bookOn: undefined },
			],
		]);
	});
});

describe('a receipt taken by a Payment methods row (brief 26 revision 9, F4)', () => {
	const methods = () => ({
		resolve: vi.fn(
			async (_s: string, _l: undefined, kind: string, methodId: string, instrumentId?: string | null) => ({
				methodId,
				instrumentId: instrumentId ?? (kind === 'card' ? 'pm_plutus2' : null),
				methodName: { en: 'Card', bn: '' },
			}),
		),
		markUsed: vi.fn(async () => undefined),
		placeOf: vi.fn(async (_by: string | null, given: string | null | undefined) => ({
			locationId: given ?? null,
			name: given ? 'Behala store' : null,
		})),
	});

	it('checks the machine picked where it was taken, posts with it, and fixes the rows’ kind', async () => {
		const wired = methods();
		const { svc, posted } = harness({ noNotices: true, methods: wired });
		await svc.record('biz_1', receipt({ method: 'card', methodId: 'pm_card', placeLocationId: 'loc_b' }) as never, {
			id: 'adm_1',
			name: null,
		});
		expect(wired.placeOf).toHaveBeenCalledWith('adm_1', 'loc_b');
		expect(wired.resolve).toHaveBeenCalledWith('businessReceipt', 'loc_b', 'card', 'pm_card', undefined);
		expect(posted[0]?.[1]).toMatchObject({ method: 'card', methodId: 'pm_card', instrumentId: 'pm_plutus2' });
		expect(wired.markUsed).toHaveBeenCalledWith(['pm_card', 'pm_plutus2'], {});
	});

	it('takes a cheque as a transfer’s kind, and refuses a card with no machine', async () => {
		const wired = methods();
		const { svc } = harness({ noNotices: true, methods: wired });
		await svc.record(
			'biz_1',
			receipt({ method: 'cheque', methodId: 'pm_cheque', instrumentId: 'bank_sbi' }) as never,
			{
				id: 'adm_1',
				name: null,
			},
		);
		expect(wired.resolve).toHaveBeenCalledWith(
			'businessReceipt',
			undefined,
			'bankTransfer',
			'pm_cheque',
			'bank_sbi',
		);
		await expect(
			harness({ noNotices: true }).svc.record(
				'biz_1',
				receipt({ method: 'card', methodId: 'pm_card' }) as never,
				{
					id: 'adm_1',
					name: null,
				},
			),
		).rejects.toMatchObject({ response: { issues: [{ code: 'receipt_card_needs_machine' }] } });
	});
});

describe('TDS the customer deducted (brief 26 revision 10, H7)', () => {
	it('settles the orders by the amount and the TDS, posts both, and keeps the deduction', async () => {
		const tds = { insertReceivable: vi.fn(async () => undefined) };
		const { svc, settled, posted } = harness({ noNotices: true, tds });
		const deducted = { amountINR: 50, section: '194Q' };
		await svc.record('biz_1', receipt({ amountINR: 19_950, tdsDeducted: deducted }) as never, {
			id: 'adm_1',
			name: null,
		});
		expect(settled).toEqual([{ orderId: 'ord_a', amountINR: 20_000, receiptNumber: 'RC/26-27/000457' }]);
		expect(posted[0]?.[1]).toMatchObject({ amountINR: 19_950, tdsDeducted: deducted });
		expect(tds.insertReceivable).toHaveBeenCalledWith(
			expect.objectContaining({
				date: '2026-11-20',
				businessId: 'biz_1',
				partyName: 'Ganguly Stores',
				section: '194Q',
				amountINR: 50,
				receiptId: 'rcpt_1',
				receiptNumber: 'RC/26-27/000457',
				in26as: false,
				createdBy: 'adm_1',
			}),
			{},
		);
		// A receipt not numbered yet keeps the deduction with no number.
		const unnumbered = { insertReceivable: vi.fn(async () => undefined) };
		await harness({ noNotices: true, tds: unnumbered, noNumber: true }).svc.record(
			'biz_1',
			receipt({ amountINR: 19_950, tdsDeducted: deducted }) as never,
			{ id: 'adm_1', name: null },
		);
		expect(unnumbered.insertReceivable).toHaveBeenCalledWith(expect.objectContaining({ receiptNumber: '' }), {});
		// Without the TDS store wired, the receipt still settles and posts.
		const plain = harness({ noNotices: true });
		await plain.svc.record('biz_1', receipt({ amountINR: 19_950, tdsDeducted: deducted }) as never, {
			id: 'adm_1',
			name: null,
		});
		expect(plain.settled[0]?.amountINR).toBe(20_000);
	});
});
