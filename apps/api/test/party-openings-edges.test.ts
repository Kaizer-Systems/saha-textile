import type { PartyOpening } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AccountMoneyService } from '../src/party-openings/account-money.service';
import { AdvanceUsesService } from '../src/party-openings/advance-uses.service';
import { OpeningBills } from '../src/party-openings/opening-bills';
import { AdvanceUsesController, PartyOpeningsController } from '../src/party-openings/party-openings.controller';
import { PartyOpeningsService } from '../src/party-openings/party-openings.service';

import { dayChecks, dayRefusal } from './day-checks';

/**
 * What the opening balances' services do when a step meets something the whole-API suite can't stage: nobody signed in,
 * no location or bank, a paper changed at the same moment. The money cases are in `party-openings-replica-set.test.ts`.
 */
const NOW = new Date('2026-11-20T06:00:00.000Z');
const CONTEXT = {} as never;
const code = async (work: Promise<unknown>): Promise<string> => {
	const error = (await work.then(
		() => null,
		(raised: unknown) => raised,
	)) as { getResponse?: () => { error?: { issues?: { message: string }[] } }; message?: string } | null;
	const text = JSON.stringify(error?.getResponse?.() ?? error?.message ?? null);
	return /"(?:code|message)":"([a-z0-9]+(?:_[a-z0-9]+)+)"/.exec(text)?.[1] ?? text;
};
const transactions = { withTransaction: (work: (context: never) => unknown) => work(CONTEXT) };
const opening = (over: object = {}): PartyOpening =>
	({
		id: 'open_1',
		businessId: 'biz_1',
		partyName: 'Nila Traders',
		side: 'payable',
		kind: 'bill',
		number: 'NT/118',
		date: '2026-02-10',
		dueOn: '2026-02-25',
		amountINR: 1_000,
		paidINR: 0,
		note: null,
		bookedOn: '2026-03-31',
		locationId: 'loc_1',
		paymentVouchers: [],
		status: 'standing',
		version: 0,
		...over,
	}) as unknown as PartyOpening;

describe('an opening bill settled', () => {
	const bills = (found: PartyOpening | null, save: () => Promise<unknown> = async () => found) =>
		new OpeningBills({ get: async () => found, forBusiness: async () => [found], save } as never);
	const share = { setOffId: 'so_1', number: 'JV/1', date: '2026-11-20', amountINR: 100 };

	it('is refused when it was undone, is an advance, or is gone', async () => {
		for (const found of [null, opening({ status: 'undone' }), opening({ kind: 'advance' })])
			expect(await code(bills(found).settle('open_1', share, 'now', CONTEXT))).toBe('opening_changed');
	});

	it('is refused when someone else saved it at the same moment; any other fault is passed on', async () => {
		const failing = (message: string) =>
			bills(opening(), async () => {
				throw new Error(message);
			}).settle('open_1', share, 'now', CONTEXT);
		expect(await code(failing('opening_changed'))).toBe('opening_changed');
		await expect(failing('connection lost')).rejects.toThrow('connection lost');
	});

	it('names no share on a bill nothing was settled on', async () => {
		expect(await bills(opening()).settledBy('biz_1', 'so_1')).toEqual([]);
	});
});

describe('a supplier’s advance set against a bill', () => {
	const entry = (over: object = {}) => ({
		id: 'pe_1',
		supplierId: 'biz_1',
		status: 'posted',
		number: 'PE/1',
		billDate: '2026-11-10',
		goodsReceivedOn: '2026-11-05',
		locationId: 'loc_1',
		totals: { totalINR: 500 },
		paidINR: 0,
		version: 2,
		...over,
	});
	const made = (over: Record<string, unknown> = {}) => {
		const kept = {
			find: vi.fn(async () => entry() as unknown),
			save: vi.fn(async () => undefined),
			post: vi.fn(async () => ({ id: 'jv_1', number: 'JV/1' })),
			hold: vi.fn(async () => null as string | null),
			undoByKeys: vi.fn(async () => null as unknown),
			view: vi.fn(async () => ({ uses: [] as unknown[] })),
			locations: vi.fn(async () => [] as unknown[]),
			append: vi.fn(async () => undefined),
			opening: vi.fn(async () => null as PartyOpening | null),
			settle: vi.fn(async () => undefined),
			...over,
		};
		const service = new AdvanceUsesService(
			{ findById: kept.find, save: kept.save } as never,
			{ get: kept.opening } as never,
			{ settle: kept.settle } as never,
			{ of: async () => ({ heldINR: 900 }) } as never,
			{ view: kept.view } as never,
			{
				ensureRoleLedger: async () => 'led_advances',
				voucherByKey: async () => null,
				post: kept.post,
				undoHold: kept.hold,
				undoByKeys: kept.undoByKeys,
			} as never,
			{ append: kept.append } as never,
			{ claimPrepayments: async () => undefined } as never,
			{ list: kept.locations } as never,
			transactions as never,
			dayChecks(),
		);
		return { kept, service };
	};
	const write = { requestKey: 'k1', kind: 'purchaseEntry' as const, id: 'pe_1', amountINR: 100, date: '2026-11-12' };

	it('is dated from the day the entry was in the books: the later of the bill’s day and the goods’', async () => {
		const { service, kept } = made();
		expect(await code(service.use('biz_1', { ...write, date: '2026-11-09' }, undefined, NOW))).toBe(
			'advance_before_bill',
		);
		await service.use('biz_1', write, undefined, NOW);
		// Nobody signed in: the entry is posted by no one, and never into a closed month.
		expect(kept.post).toHaveBeenCalledWith(expect.objectContaining({ mayPostWhenClosed: false }), CONTEXT, null);
		expect(kept.save).toHaveBeenCalledWith(expect.objectContaining({ updatedBy: null }), 2, CONTEXT);
	});

	it('is set against a bill of the opening balances too, its entry saying with whom and how late it was keyed', async () => {
		const { service, kept } = made({ opening: vi.fn(async () => opening()) });
		await service.use('biz_1', { ...write, kind: 'openingBill', id: 'open_1' }, undefined, NOW);
		expect(kept.post).toHaveBeenCalledWith(
			expect.objectContaining({
				narration: 'Set against the advance · NT/118',
				stamp: expect.objectContaining({ date: '2026-11-12' }),
				about: { party: 'Nila Traders' },
			}),
			CONTEXT,
			null,
		);
		expect(kept.settle).toHaveBeenCalledWith(
			'open_1',
			expect.objectContaining({ setOffId: 'adv_k1', number: 'JV/1', amountINR: 100, from: 'advance' }),
			NOW.toISOString(),
			CONTEXT,
		);
		expect(kept.save).not.toHaveBeenCalled();
	});

	it('is booked where stock is kept when the entry names no place, and refused with no place at all', async () => {
		const find = vi.fn(async () => entry({ locationId: null }));
		expect(await code(made({ find }).service.use('biz_1', write, undefined, NOW))).toBe('books_need_a_location');
	});

	it('is refused when the entry went between the two readings', async () => {
		const find = vi.fn(async (_id: string, context?: unknown) => (context ? null : entry()));
		expect(await code(made({ find }).service.use('biz_1', write, undefined, NOW))).toBe('purchase_entry_changed');
	});

	it('is undone by nobody signed in too, keeps no number when nothing was turned round, and waits on a matched bank line', async () => {
		const use = { useId: 'adv_k1', kind: 'purchaseEntry', id: 'pe_1', number: 'PE/1', amountINR: 100 };
		const { service, kept } = made({ view: vi.fn(async () => ({ uses: [use] })) });
		// The entry no longer holds the use: it is kept as it is.
		await service.undo('biz_1', 'adv_k1', { reason: 'Wrong bill' }, undefined, NOW);
		expect(kept.undoByKeys).toHaveBeenCalledWith(['advanceUse:adv_k1'], expect.anything(), CONTEXT, null, false);
		expect(kept.save).toHaveBeenCalledWith(expect.objectContaining({ id: 'pe_1', paidINR: 0 }), 2, CONTEXT);
		const matched = made({ hold: vi.fn(async () => 'undo_bank_matched') });
		expect(await code(matched.service.undo('biz_1', 'adv_k1', { reason: 'Wrong bill' }, undefined, NOW))).toBe(
			'undo_bank_matched',
		);
	});
});

describe('a customer’s account money', () => {
	const used = {
		id: 'led_use_1',
		businessId: 'biz_1',
		side: 'receivable',
		kind: 'accountMoneyUsed',
		amountINR: 0,
		documentType: 'accountMoney',
		documentId: 'use_1',
		used: {
			on: '2026-11-20',
			orders: [{ orderId: 'ord_1', orderNumber: 'ORD/1', paymentId: 'pay_1', amountINR: 40 }],
			openings: [],
		},
	};
	const made = (
		payment: unknown,
		voidPayment: () => Promise<unknown> = async () => payment,
		rows: unknown[] = [used],
	) => {
		const append = vi.fn(async (row: unknown) => row);
		const settle = vi.fn(async () => undefined);
		const service = new AccountMoneyService(
			{ get: async () => ({}) } as never,
			{
				get: async (id: string) => ({ id, revision: 7 }),
				settle,
				settleFromReceipt: async () => undefined,
			} as never,
			{ unpaid: async () => [], unsettle: async () => undefined } as never,
			{
				listOpenOnAccount: async () => [
					{
						orderId: 'ord_1',
						orderNumber: 'ORD/1',
						placedAt: '2026-11-01T06:00:00.000Z',
						dueOn: null,
						dueINR: 40,
					},
				],
			} as never,
			{ findById: async () => payment, voidPayment } as never,
			{ reopenCredit: async () => undefined } as never,
			{
				append,
				balance: async () => 0,
				forDocument: async (id: string) => (id === 'use_1' ? [used] : []),
				findReversalOf: async () => null,
				list: async () => ({ rows }),
			} as never,
			{ takeTurns: async () => undefined } as never,
			transactions as never,
			{ append: async () => undefined, record: async () => undefined } as never,
		);
		return { service, append, settle };
	};

	it('put on by no one signed in is the system’s', async () => {
		const { service, append } = made(null);
		await service.use('biz_1', { requestKey: 'k9', amountINR: 40, allocations: [] }, { id: null } as never, NOW);
		expect(append).toHaveBeenCalledWith(expect.objectContaining({ by: 'system', amountINR: 0 }), CONTEXT);
	});

	it('says which use holds money back, and nothing when none does', async () => {
		expect(await made(null).service.usedOf('biz_1', 100)).toBe(40);
		expect(await made(null).service.usedOf('biz_1', 0)).toBeNull();
	});

	it('holds no money back for a use that was taken back since', async () => {
		const undone = { id: 'led_use_1_undone', kind: 'reversal', reversalOf: 'led_use_1' };
		expect(await made(null, undefined, [used, undone]).service.usedOf('biz_1', 100)).toBeNull();
	});

	it('taken back by no one signed in is the system’s', async () => {
		const standing = { id: 'pay_1', orderId: 'ord_1', state: 'received', method: 'setOff', amountINR: 40 };
		const { service, append, settle } = made(standing);
		await service.undo('biz_1', 'use_1', 'Wrong order', { id: null } as never, NOW);
		expect(append).toHaveBeenCalledWith(
			expect.objectContaining({ kind: 'reversal', amountINR: 0, reversalOf: 'led_use_1', by: 'system' }),
			CONTEXT,
		);
		// The order asks for its 40 again.
		expect(settle).toHaveBeenCalledWith(
			{ id: 'ord_1', revision: 7 },
			7,
			{ id: null },
			NOW.toISOString(),
			CONTEXT,
			expect.objectContaining({ detail: expect.objectContaining({ amountINR: -40 }) }),
		);
	});

	it('stays on an order whose payment is gone', async () => {
		expect(await code(made(null).service.undo('biz_1', 'use_1', 'Wrong order', { id: null } as never, NOW))).toBe(
			'account_money_payment_not_received',
		);
	});

	it('stays when its payment changed in the middle of being taken back', async () => {
		const standing = { id: 'pay_1', orderId: 'ord_1', state: 'received', method: 'setOff', amountINR: 40 };
		const { service, append } = made(standing, async () => null);
		expect(await code(service.undo('biz_1', 'use_1', 'Wrong order', { id: null } as never, NOW))).toBe(
			'account_money_payment_not_received',
		);
		expect(append).not.toHaveBeenCalled();
	});
});

describe('entering, undoing and paying an opening balance', () => {
	const made = (over: Record<string, unknown> = {}) => {
		const kept = {
			get: vi.fn(async () => null as PartyOpening | null),
			insert: vi.fn(async () => undefined),
			save: vi.fn(async (next: PartyOpening) => next),
			profile: { booksStartOn: '2026-04-01' } as unknown,
			locations: [
				{ id: 'loc_1', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-04-01' },
			] as unknown[],
			years: vi.fn(async (_context?: unknown) => [] as unknown[]),
			append: vi.fn(async (row: unknown) => row),
			record: vi.fn(async () => undefined),
			post: vi.fn(async () => ({ id: 'jv_1', number: 'JV/1' })),
			bank: 'led_bank' as string | null,
			leaves: vi.fn(async () => ({ role: 'cash' }) as unknown),
			vouchers: vi.fn(async () => undefined),
			pay: vi.fn(async () => opening({ paidINR: 10 })),
			...over,
		};
		const service = new PartyOpeningsService(
			{
				get: kept.get,
				insert: kept.insert,
				save: kept.save,
				forBusiness: async () => [],
				fromImports: async () => [],
			} as never,
			{ pay: kept.pay } as never,
			{
				get: async () => ({
					legalName: 'Nila Traders',
					gstin: null,
					roles: { supplier: {}, customer: {} },
					registeredAddress: { line: '1 Loom Lane', city: 'Kolkata', pin: '' },
				}),
			} as never,
			{ of: async () => ({ heldINR: 0 }) } as never,
			{ usedOf: async () => null } as never,
			{
				ensureRoleLedger: async () => 'led_diff',
				post: kept.post,
				undoByKeys: async () => null,
				chart: async () => ({ ledgers: [] }),
				ledgerName: async (id: string | null) => (id ? `${id} by name` : null),
			} as never,
			{ supplierBank: async () => kept.bank } as never,
			{
				issueMoney: async () => ({ number: 'SP/1', paper: 'supplierPayment', gstRegistrationId: null }),
			} as never,
			{
				paperKeys: async () => [],
				refuseIfSeen: async () => undefined,
				guarded: (_holder: unknown, work: () => unknown) => work(),
				release: async () => undefined,
			} as never,
			{ leaves: kept.leaves, answerFor: async () => null } as never,
			{ append: async () => undefined } as never,
			{ append: kept.append } as never,
			{ insert: kept.vouchers } as never,
			{ claimPrepayments: async () => undefined } as never,
			{ getProfile: async () => kept.profile } as never,
			{ list: kept.years } as never,
			{ list: async () => [] } as never,
			{ list: async () => kept.locations } as never,
			{ takeTurns: async () => undefined } as never,
			transactions as never,
			{ append: kept.record, record: kept.record } as never,
			dayChecks(),
		);
		return { kept, service };
	};
	const write = {
		requestKey: 'k1',
		side: 'receivable' as const,
		kind: 'bill' as const,
		number: 'ST/9',
		date: '2026-02-10',
		dueOn: '2026-02-25',
		amountINR: 1_000,
		note: null,
		broughtIn: null,
	};
	const pay = {
		amountINR: 10,
		paidOn: '2026-11-20',
		mode: 'bank_transfer' as const,
		reference: null,
		paidFromLedgerId: null,
		version: 0,
	};

	it('waits for the day the books start', async () => {
		for (const profile of [null, { booksStartOn: null }]) {
			const { service } = made({ profile });
			expect(await service.list('biz_1')).toMatchObject({
				booksStartOn: null,
				closed: 'opening_needs_books_start',
			});
			expect(await code(service.add('biz_1', write, undefined, NOW))).toBe('opening_needs_books_start');
		}
	});

	it('asks again in the step that saves it whether the first year is still open', async () => {
		const reason = { reason: 'Typed on the wrong party' };
		for (const work of ['add', 'undo'] as const) {
			const years = vi.fn(async (context?: unknown) =>
				context === CONTEXT ? [{ year: '2026-27', closedAt: '2027-04-20T06:00:00.000Z' }] : [],
			);
			const get = vi.fn(async () => (work === 'add' ? null : opening({ side: 'receivable' })));
			const { service, kept } = made({ years, get });
			const answer =
				work === 'add'
					? service.add('biz_1', write, undefined, NOW)
					: service.undo('biz_1', 'open_1', reason, undefined, NOW);
			expect(await code(answer)).toBe('opening_year_closed');
			for (const saved of [kept.insert, kept.save, kept.post, kept.append]) expect(saved).not.toHaveBeenCalled();
		}
	});

	it('falls due on the bill’s own day at the earliest; money paid ahead has no due day', async () => {
		const { service } = made();
		const due = (dueOn: string | null, over: object = {}) =>
			service.add('biz_1', { ...write, dueOn, ...over }, undefined, NOW);
		await expect(due('2026-02-09')).rejects.toMatchObject(dayRefusal('opening_due_before_bill'));
		expect(await due('2026-02-10')).toMatchObject({ dueOn: '2026-02-10' });
		expect(await due('2026-02-09', { kind: 'advance' })).toMatchObject({ dueOn: null });
	});

	it('is entered by the system when no one is signed in, and needs a place to be booked at', async () => {
		const { service, kept } = made();
		expect(await service.add('biz_1', write, undefined, NOW)).toMatchObject({ createdBy: null });
		expect(kept.append).toHaveBeenCalledWith(expect.objectContaining({ by: 'system', amountINR: 1_000 }), CONTEXT);
		expect(await code(made({ locations: [] }).service.add('biz_1', write, undefined, NOW))).toBe(
			'books_need_a_location',
		);
	});

	it('undone by two at once: the second finds it undone and says so without another entry', async () => {
		const get = vi
			.fn(async () => opening({ status: 'undone', side: 'receivable' }) as PartyOpening | null)
			.mockResolvedValueOnce(opening({ side: 'receivable' }));
		const { service, kept } = made({ get });
		expect(await service.undo('biz_1', 'open_1', { reason: 'Twice' }, undefined, NOW)).toMatchObject({
			status: 'undone',
		});
		expect(kept.save).not.toHaveBeenCalled();
		expect(kept.record).not.toHaveBeenCalled();
	});

	it('is paid from the cash box named or the one bank, and refused with no bank at all', async () => {
		const get = vi.fn(async () => opening());
		expect(await code(made({ get, bank: null }).service.pay('biz_1', 'open_1', pay, undefined, NOW))).toBe(
			'payment_needs_a_bank_ledger',
		);
		const { service } = made({ get, leaves: vi.fn(async () => ({ id: 'led_box' })) });
		const { voucher } = await service.pay('biz_1', 'open_1', { ...pay, mode: 'cash' }, undefined, NOW);
		expect(voucher).toMatchObject({
			paidFromLedgerId: 'led_box',
			createdBy: null,
			payeeAddress: '1 Loom Lane, Kolkata',
		});
	});

	it('is booked on the first open day the person agreed to, when its own day is shut', async () => {
		const { service, kept } = made({ get: vi.fn(async () => opening()) });
		await service.pay('biz_1', 'open_1', { ...pay, bookOn: '2026-11-21' } as never, undefined, NOW);
		expect(kept.post).toHaveBeenCalledWith(
			expect.objectContaining({ date: '2026-11-20', late: { bookOn: '2026-11-21' } }),
			CONTEXT,
			null,
		);
	});
});

describe('the two pages’ routes', () => {
	it('hand each call to the service that answers it', async () => {
		const spy = () => vi.fn(async (...args: unknown[]) => args);
		const openings = { list: spy(), add: spy(), undo: spy(), pay: spy() };
		const money = { of: spy(), use: spy(), undo: spy() };
		const uses = { use: spy(), undo: spy() };
		const page = new PartyOpeningsController(openings as never, money as never);
		const who = { userId: 'adm_1', permissions: [] } as never;
		const body = { reason: 'Wrong party' } as never;
		expect(await page.list('b')).toEqual(['b']);
		expect(await page.add('b', body, who)).toEqual(['b', body, who]);
		expect(await page.undo('b', 'o', body, who)).toEqual(['b', 'o', body, who]);
		expect(await page.pay('b', 'o', body, who)).toEqual(['b', 'o', body, who]);
		expect(await page.accountMoney('b')).toEqual(['b']);
		expect(await page.useAccountMoney('b', body, who)).toEqual(['b', body, expect.anything()]);
		expect(await page.undoAccountMoney('b', 'u', body, who)).toEqual(['b', 'u', 'Wrong party', expect.anything()]);
		const supplier = new AdvanceUsesController(uses as never);
		expect(await supplier.use('b', body, who)).toEqual(['b', body, who]);
		expect(await supplier.undo('b', 'u', body, who)).toEqual(['b', 'u', body, who]);
	});
});
