import type { VoucherDraft } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { claimKey, type PostingRequest } from '../src/ledger/ledger.service';

import {
	accountant,
	administrator,
	BOOK_GROUPS,
	entry,
	filed,
	ledgerBench,
	line,
	lock,
	refusal,
	stale,
	type BenchOptions,
} from './api-books-ledger';

/**
 * The general ledger where a month is shut or someone else was first: a late document's entry on its true day, on the
 * first open day, or refused with that day; what holds a document's undo; drafts used once; month locks, filings
 * taken back, and what the grid shows of a month someone reopened.
 */

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T06:30:00.000Z') }));
afterAll(() => void vi.useRealTimers());

const TX = { session: 'tx' } as never;
/** A supplier's bill of ₹10,000 and 5% GST, saved in December for a day in October. */
const BILL = [
	{ ledger: { role: 'purchases' }, debitPaise: 10_000_00, locationId: 'loc_shop' },
	{ ledger: { role: 'input_cgst' }, debitPaise: 250_00, locationId: 'loc_shop' },
	{ ledger: { role: 'input_sgst' }, debitPaise: 250_00, locationId: 'loc_shop' },
	{ ledger: { role: 'sundry_creditors' }, creditPaise: 10_500_00, locationId: 'loc_shop' },
];
/** Tax the business pays itself on a service of ₹1,000: it can't wait on a ledger. */
const REVERSE_CHARGE = [
	{ ledger: { id: 'led_rent' }, debitPaise: 180_00, locationId: 'loc_shop' },
	{ ledger: { role: 'rcm_payable' }, creditPaise: 180_00, locationId: 'loc_shop' },
];
const bill = (over: Partial<PostingRequest> = {}): PostingRequest =>
	({
		date: '2026-10-05',
		narration: 'Bill MW/118 · Mahalaxmi Weaves',
		lines: BILL,
		source: { type: 'purchaseEntry', id: 'pe_1', number: 'PE/26-27/000031' },
		idempotencyKey: 'purchaseEntry:pe_1',
		...over,
	}) as PostingRequest;
const post = async (options: BenchOptions, over: Partial<PostingRequest> = {}) => {
	const made = ledgerBench(options);
	const answer = await refusal(made.service.post(bill(over), TX, 'adm_ca'));
	return { ...made, answer };
};

describe('a document saved after its month was shut (owner, 23 Dec 2026)', () => {
	const shutPurchases = { locks: [lock('2026-10', 'purchases', 'locked')] };

	it('is refused with the first open day until the person takes that day', async () => {
		const refused = (code: string) => [`voucher_problem:${code}`, { bookOn: '2026-11-01' }];
		expect((await post(shutPurchases)).answer).toEqual(refused('period_locked'));
		expect((await post({ locks: [lock('2026-10', 'purchases', 'closed_for_staff')] })).answer).toEqual(
			refused('period_closed_for_staff'),
		);
		// October is open in the books, but its return is filed, and this tax can't wait on a ledger.
		expect(
			(await post({ filings: [filed('GSTR-3B', '2026-10')] }, { lines: REVERSE_CHARGE } as never)).answer,
		).toEqual(refused('gst_filed'));
		// The day accepted is another one: asked again.
		const other = await post(shutPurchases, { late: { bookOn: '2026-12-01' } });
		expect(other.answer).toEqual(refused('period_locked'));
		expect(other.vouchers).toEqual([]);
	});

	it('goes on the first open day once accepted, or by itself for an automatic posting, keeping its own day', async () => {
		for (const late of [{ bookOn: '2026-11-01' }, 'automatic'] as const) {
			const { answer, vouchers } = await post(shutPurchases, { late });
			expect(answer).toBe('done');
			expect(vouchers.map((v) => [v.date, v.ownDate, v.narration, v.totalPaise])).toEqual([
				[
					'2026-11-01',
					'2026-10-05',
					'Bill MW/118 · Mahalaxmi Weaves · dated 2026-10-05, booked on the first open day',
					10_500_00,
				],
			]);
		}
	});

	it('keeps its true day when only the return is filed: its input tax waits, and is claimed in the first open return', async () => {
		const { answer, vouchers, ledgers } = await post({ filings: [filed('GSTR-3B', '2026-10')] });
		expect(answer).toBe('done');
		const waiting = ledgers.find((l) => l['name'] === 'GST input awaiting claim')?.['id'];
		const moved = (index: number) =>
			vouchers[index]?.lines.map((l) => [l.ledgerId, (l.debitPaise - l.creditPaise) / 100]);
		expect(vouchers.map((v) => [v.date, v.idempotencyKey, v.ownDate])).toEqual([
			['2026-10-05', 'purchaseEntry:pe_1', undefined],
			['2026-11-01', claimKey('purchaseEntry:pe_1'), undefined],
		]);
		expect(moved(0)).toEqual([
			['led_purchases', 10_000],
			[waiting, 250],
			[waiting, 250],
			['led_creditors', -10_500],
		]);
		expect(moved(1)).toEqual([
			['led_cgst_in', 250],
			[waiting, -250],
			['led_sgst_in', 250],
			[waiting, -250],
		]);
		expect(vouchers[1]?.narration).toBe(
			'Input tax claimed in the return for 2026-11 · Bill MW/118 · Mahalaxmi Weaves (dated 2026-10-05)',
		);
	});

	it('waits for a month that takes the voucher it goes with, and says that part is shut', async () => {
		const sale = {
			source: { type: 'taxInvoice', id: 'ti_1', number: 'HB/0041' },
			alongside: 'stockAdjustment',
		} as const;
		// October's sales are open; the pieces found for the sale can't go into its stock.
		const locks = [lock('2026-10', 'stock', 'locked'), lock('2026-11', 'stock', 'closed_for_staff')];
		expect((await post({ locks }, sale)).answer).toEqual([
			'voucher_problem:period_locked',
			{ bookOn: '2026-12-01' },
		]);
		const { answer, vouchers } = await post({ locks }, { ...sale, late: { bookOn: '2026-12-01' } });
		expect(answer).toBe('done');
		expect(vouchers.map((v) => [v.date, v.ownDate])).toEqual([['2026-12-01', '2026-10-05']]);
		// The sale alone asks nothing of the stock's months.
		expect((await post({ locks }, { source: sale.source })).vouchers[0]?.date).toBe('2026-10-05');
	});

	it('is refused as before when no month up to today’s takes it, and returns its first voucher when sent again', async () => {
		const locks = ['2026-10', '2026-11', '2026-12'].map((month) => lock(month, 'purchases', 'locked'));
		expect((await post({ locks }, { late: 'automatic' })).answer).toBe('voucher_problem:period_locked');
		const { service, vouchers } = await post({});
		// Locked since: the same step sent again is no new posting.
		expect(await service.post(bill(), TX)).toBe(vouchers[0]);
		expect(vouchers).toHaveLength(1);
		expect(await service.vouchersOfSource('purchaseEntry', 'pe_1')).toEqual(vouchers);
	});
});

describe('new ledgers made with the entry that needs them', () => {
	const inGroup = (id: string) => BOOK_GROUPS.find((g) => g.id === id) as never;
	const names = [
		{ name: ' Tea and snacks ', group: inGroup('g_costs') },
		{ name: 'Old loan', group: inGroup('g_loans') },
	];

	it('are saved in one go in its step, each with its line in the edit log; asked for none, nothing is read', async () => {
		const { service, books, audit } = ledgerBench();
		const { ids, made } = await service.ledgersFor([null, ...names], 'adm_ca', TX);
		expect(ids).toEqual([null, ...made.map((l) => l.id)]);
		expect(made.map((l) => [l.name, l.groupId, l.nature, l.systemKey, l.roles, l.active, l.updatedBy])).toEqual([
			['Tea and snacks', 'g_costs', 'expense', null, [], true, 'adm_ca'],
			['Old loan', 'g_loans', 'asset', null, [], true, 'adm_ca'],
		]);
		expect(books.ledgersIn.mock.calls).toEqual([[['g_costs', 'g_loans'], TX]]);
		expect(books.addLedgers.mock.calls).toEqual([[made, TX]]);
		const inLog = made.map((l) =>
			expect.objectContaining({
				actorUserId: 'adm_ca',
				action: 'accounts.ledger.create',
				entityType: 'ledger',
				entityId: l.id,
				diffs: [{ field: 'name', after: l.name }],
			}),
		);
		expect(audit.appendAll.mock.calls).toEqual([[inLog, TX]]);
		expect(await service.ledgersFor([null], 'adm_ca', TX)).toEqual({ ids: [null], made: [] });
		expect(books.ledgersIn).toHaveBeenCalledTimes(1);
	});

	it('are one for each name in a group, and none for a name an active ledger there has', async () => {
		const { service, books, audit, ledgers } = ledgerBench();
		const [costs, loans] = [inGroup('g_costs'), inGroup('g_loans')];
		const asked = (...given: [string, never][]) =>
			service.ledgersFor(
				given.map(([name, group]) => ({ name, group })),
				null,
				TX,
			);
		const { ids, made } = await asked(['Tea', costs], ['RENT', costs], [' tea', costs], ['Rent', loans]);
		expect(made.map((l) => [l.name, l.groupId])).toEqual([
			['Tea', 'g_costs'],
			['Rent', 'g_loans'],
		]);
		expect(ids).toEqual([made[0]?.id, 'led_rent', made[0]?.id, made[1]?.id]);
		// All of them stand already: nothing is written.
		expect(await asked(['rent', costs])).toEqual({ ids: ['led_rent'], made: [] });
		expect([books.addLedgers, audit.appendAll].map((write) => write.mock.calls.length)).toEqual([1, 1]);
		// One switched off takes no entry.
		Object.assign(ledgers, [...ledgers.map((l) => ({ ...l, active: l['id'] !== 'led_rent' }))]);
		expect((await asked(['Rent', costs])).made).toHaveLength(1);
	});

	it('take the entry though the chart doesn’t show them yet, on its own day and on a later one', async () => {
		const { service, vouchers } = ledgerBench({ locks: [lock('2026-10', 'journal', 'locked')] });
		const { ids, made } = await service.ledgersFor(names, 'adm_ca', TX);
		const [tea, loan] = ids as [string, string];
		const opening = (date: string, idempotencyKey: string): PostingRequest => ({
			date,
			kind: 'journal',
			narration: 'Opening balances',
			lines: [
				{ ledger: { id: tea }, debitPaise: 50_00, locationId: 'loc_shop' },
				{ ledger: { id: loan }, creditPaise: 50_00, locationId: 'loc_shop' },
			],
			source: { type: 'import', id: 'imp_1', number: null },
			idempotencyKey,
			late: 'automatic',
		});
		await service.post(opening('2026-11-05', 'booksImport:1'), TX, 'adm_ca', made);
		await service.post(opening('2026-10-05', 'booksImport:2'), TX, 'adm_ca', made);
		expect(vouchers.map((v) => [v.date, v.lines.map((l) => l.ledgerId)])).toEqual([
			['2026-11-05', [tea, loan]],
			['2026-11-01', [tea, loan]],
		]);
		expect(await refusal(service.post(opening('2026-11-05', 'booksImport:3'), TX, 'adm_ca'))).toBe(
			'voucher_problem:ledger_unknown',
		);
	});

	it('take the entries that follow it too, and stand beside one its waiting tax makes', async () => {
		const { service, vouchers, ledgers } = ledgerBench({ filings: [filed('GSTR-3B', '2026-10')] });
		const { ids, made } = await service.ledgersFor([{ name: 'Cloth', group: inGroup('g_costs') }], null, TX);
		const cloth = ids[0] as string;
		const [, ...taxAndSupplier] = BILL;
		const lines = [{ ledger: { id: cloth }, debitPaise: 10_000_00, locationId: 'loc_shop' }, ...taxAndSupplier];
		const then = {
			date: '2026-11-10',
			narration: 'Paid before it came',
			lines: [
				{ ledger: { id: 'led_creditors' }, debitPaise: 100_00, locationId: 'loc_shop' },
				{ ledger: { id: cloth }, creditPaise: 100_00, locationId: 'loc_shop' },
			],
		};
		await service.post(bill({ lines, then } as never), TX, 'adm_ca', made);
		const waiting = ledgers.find((l) => l['name'] === 'GST input awaiting claim')?.['id'];
		expect(vouchers.map((v) => [v.date, v.lines.map((l) => l.ledgerId)])).toEqual([
			['2026-10-05', [cloth, waiting, waiting, 'led_creditors']],
			['2026-11-01', ['led_cgst_in', waiting, 'led_sgst_in', waiting]],
			['2026-11-10', ['led_creditors', cloth]],
		]);
	});
});

describe('the day an entry with no GST is dated when its month is shut (audit A-31)', () => {
	const day = (locks: BenchOptions['locks'], ...more: [boolean?, string?]) =>
		ledgerBench({ locks }).service.lateDayFor('2026-10-14', 'supplierPayment', ...more);

	it('is the day itself, the first day of the next month that takes it, or none', async () => {
		const locked = (month: string) => lock(month, 'purchases', 'locked');
		const closed = lock('2026-10', 'purchases', 'closed_for_staff');
		expect(await day([])).toEqual({ postOn: '2026-10-14', why: null });
		expect(await day([locked('2026-10'), locked('2026-11')])).toEqual({
			postOn: '2026-12-01',
			why: 'period_locked',
		});
		expect(await day([closed])).toEqual({ postOn: '2026-11-01', why: 'period_closed_for_staff' });
		expect(await day([closed], true)).toEqual({ postOn: '2026-10-14', why: null });
		// Asked in October itself, there is no later month yet.
		expect(await day([locked('2026-10')], false, '2026-10-30')).toEqual({ postOn: null, why: 'period_locked' });
	});

	it('is asked ahead of a step the posting follows: why the books would take no entry, or nothing', async () => {
		const hold = (options: BenchOptions, ...more: [boolean?, string?]) =>
			ledgerBench(options).service.postingHold('2026-10-31', 'payroll', ...more);
		const locked = { locks: [lock('2026-10', 'payroll', 'locked')] };
		const closed = { locks: [lock('2026-10', 'payroll', 'closed_for_staff')] };
		expect(await hold({})).toBeNull();
		expect(await hold(locked, false, '2026-10-31')).toBe('voucher_problem:period_locked');
		// From November on it goes to the first open day, as the posting itself does.
		expect(await hold(locked, false, '2026-11-02')).toBeNull();
		expect(await hold(closed, false, '2026-10-31')).toBe('voucher_problem:period_closed_for_staff');
		expect(await hold(closed, true, '2026-10-31')).toBeNull();
		const profile = { kind: 'proprietorship', booksStartOn: '2026-12-01' };
		expect(await hold({ profile })).toBe('voucher_problem:before_books_start');
	});

	it('is open for a source that restates nothing a return reported, though the month’s return is filed', async () => {
		const { service } = ledgerBench({
			filings: [filed('GSTR-3B', '2026-10')],
			locks: [lock('2026-09', 'journal', 'locked')],
		});
		expect(await service.dayOpenFor('2026-10-14', 'gstSetOff', 'reg_wb')).toBe(true);
		expect(await service.dayOpenFor('2026-09-30', 'gstSetOff', 'reg_wb')).toBe(false);
		expect(await service.dayOpenFor('2026-10-14', 'purchaseEntry', 'reg_wb')).toBe(false);
		expect(await service.dayOpenFor('2026-10-14', 'purchaseEntry', 'reg_other')).toBe(true);
	});
});

describe('the day the books take a sale from a paper book, and the pieces found for it', () => {
	const day = (options: BenchOptions, sources = ['taxInvoice'], ...more: [boolean?, string?]) =>
		ledgerBench(options).service.bookDayFor('2026-10-14', sources as never, 'reg_wb', ...more);

	it('is the day on the paper, or the first day of the first later month that takes them all', async () => {
		const found = ['taxInvoice', 'stockAdjustment'];
		expect(await day({})).toEqual({ postOn: '2026-10-14', why: null });
		// October's GSTR-1 is filed, and November's sales are closed for staff.
		const filings = [filed('GSTR-1', '2026-10')];
		const locks = [lock('2026-11', 'sales', 'closed_for_staff'), lock('2026-10', 'stock', 'locked')];
		expect(await day({ filings, locks })).toEqual({ postOn: '2026-12-01', why: 'gst_filed' });
		expect(await day({ filings, locks }, undefined, true)).toEqual({ postOn: '2026-11-01', why: 'gst_filed' });
		// The stock's month counts only when pieces were found.
		expect(await day({ locks })).toEqual({ postOn: '2026-10-14', why: null });
		expect(await day({ locks }, found)).toEqual({ postOn: '2026-12-01', why: 'period_locked' });
		expect(await day({ locks: [lock('2026-10', 'sales', 'closed_for_staff')] })).toEqual({
			postOn: '2026-11-01',
			why: 'period_closed_for_staff',
		});
		// Another GSTIN's return is none of this sale's, and in October itself there is no later month yet.
		expect(await ledgerBench({ filings }).service.bookDayFor('2026-10-14', ['taxInvoice'], 'reg_other')).toEqual({
			postOn: '2026-10-14',
			why: null,
		});
		expect(await day({ filings }, undefined, false, '2026-10-30')).toEqual({ postOn: null, why: 'gst_filed' });
	});
});

describe('a voucher typed from a draft (B-21)', () => {
	const typed = (draftId: string) =>
		({
			kind: 'payment',
			date: '2026-12-05',
			narration: 'December rent',
			lines: [line('led_rent', 15_000), line('led_bank', -15_000)],
			reverseOn: null,
			attachments: [],
			draftId,
			idempotencyKey: `from-${draftId}`,
		}) as never;
	const draft = (id: string, over: Partial<VoucherDraft> = {}) =>
		({ id, date: '2026-12-05', postedVoucherId: null, postedNumber: null, key: null, ...over }) as VoucherDraft;

	it('is refused when the draft is gone, or was posted meanwhile, naming the voucher it became', async () => {
		const drafts = [
			draft('vd_taken', { postedVoucherId: 'jv_1', postedNumber: 'JV/26-27/000071' }),
			draft('vd_old', { postedVoucherId: 'jv_2' }),
		];
		const { service } = ledgerBench({ drafts });
		const answer = (id: string) => refusal(service.postByHand(typed(id), administrator));
		expect(await answer('vd_gone')).toBe('draft_not_found');
		expect(await answer('vd_taken')).toEqual(['draft_already_posted', { number: 'JV/26-27/000071' }]);
		// One posted before its number was kept on the draft.
		expect(await answer('vd_old')).toEqual(['draft_already_posted', { number: '' }]);
		expect(await refusal(service.draft('vd_taken'))).toEqual([
			'draft_already_posted',
			{ number: 'JV/26-27/000071' },
		]);
		expect(await refusal(service.draft('vd_old'))).toEqual(['draft_already_posted', { number: '' }]);
	});
});

describe('an entry reversed on its own page', () => {
	const back = { date: '2026-12-10', reason: 'Paid twice', idempotencyKey: 'reverse-rent' };

	it('asks the one resolver who is an Administrator, and without it nobody is', async () => {
		const isAdministrator = vi.fn(async (id: string) => id === 'adm_owner');
		const { service } = ledgerBench({ parts: { access: { isAdministrator } } });
		const known = (userId: string) => ({ userId, permissions: [] }) as never;
		expect([await service.isSuperAdmin(known('adm_owner')), await service.isSuperAdmin(known('adm_ca'))]).toEqual([
			true,
			false,
		]);
		expect(await ledgerBench().service.isSuperAdmin(known('adm_owner'))).toBe(false);
	});

	it('names a member of staff who has left by their record when their advance rests on it', async () => {
		const shortage = entry({ source: { type: 'cashSettlement', id: 'cs_1', number: null } as never });
		const { service } = ledgerBench({
			vouchers: [shortage],
			parts: {
				staffAdvances: { onVoucher: async () => ({ employeeId: 'emp_gone', amountPaise: 450_00 }) },
				employees: { get: async () => null },
			},
		});
		expect(await refusal(service.reverseEntry('jv_rent', back, administrator))).toEqual([
			'voucher_is_staff_advance',
			{ name: 'emp_gone', owedINR: 450 },
		]);
	});

	it('is refused for a document’s entry, naming the document', async () => {
		const { service } = ledgerBench({
			vouchers: [entry({ source: { type: 'expenseBill', id: 'eb_1', number: 'EB/1' } as never })],
		});
		expect(await refusal(service.reverseEntry('jv_rent', back, administrator))).toEqual([
			'voucher_posted_by_document',
			{ document: 'expenseBill' },
		]);
	});

	it('has no day to offer when the books began this month and the month is shut', async () => {
		const { service } = ledgerBench({
			vouchers: [entry()],
			profile: { kind: 'proprietorship', booksStartOn: '2026-12-01' },
			locks: [lock('2026-11', 'bank', 'locked'), lock('2026-12', 'bank', 'locked')],
		});
		expect(await refusal(service.reverse('jv_rent', { ...back, date: '2026-11-30' }, administrator))).toEqual([
			'books_eve_shut',
			{ eve: '2026-11-30' },
		]);
	});

	it('goes on the books’ eve only in the first month’s turn, judged in the step that posts it', async () => {
		const taken: string[] = [];
		const takeTurns = async ([name]: string[]) => void taken.push(String(name));
		const yearCloses = { list: vi.fn(async (_context?: unknown) => []) };
		const profile = { kind: 'proprietorship', booksStartOn: '2026-12-01' };
		const { service, periods, gstReturns } = ledgerBench({
			vouchers: [entry()],
			profile,
			parts: { yearCloses, turns: { takeTurns } },
		});
		await service.reverse('jv_rent', { ...back, date: '2026-11-30' }, administrator);
		expect(taken).toEqual(['books-month:2026-12', 'books-month:2026-11']);
		for (const { list } of [yearCloses, periods, gstReturns]) expect(list).toHaveBeenCalledWith(TX);
		// Without the years (a test by hand) every one reads as open.
		const bare = ledgerBench({ vouchers: [entry()], profile });
		expect(await refusal(bare.service.reverse('jv_rent', { ...back, date: '2026-11-30' }, administrator))).toBe(
			'done',
		);
	});

	it('gives the books’ eve no opening entry once their first year is closed, judged in the step that posts it', async () => {
		const closed = { year: '2026-27', closedAt: '2026-12-10T06:00:00.000Z' };
		const yearCloses = { list: vi.fn(async (_context?: unknown) => [closed]) };
		const profile = { kind: 'proprietorship', booksStartOn: '2026-12-01' };
		const { service, vouchers } = ledgerBench({ profile, parts: { yearCloses } });
		const opening = (date: string) =>
			refusal(service.post(bill({ kind: 'opening', date, idempotencyKey: `opening:${date}` }), TX));
		expect(await opening('2026-11-30')).toBe('opening_year_closed');
		expect(yearCloses.list).toHaveBeenLastCalledWith(TX);
		expect(vouchers).toEqual([]);
		// Asked beforehand: for a day before the books, and with no day for a whole set of balances brought in.
		const asked = (on: string | null) => refusal(service.refuseOpeningOnceFinal(on));
		expect(await asked('2026-11-30')).toBe('opening_year_closed');
		expect(await asked(null)).toBe('opening_year_closed');
		expect(await asked('2026-12-01')).toBe('done');
		expect(await opening('2026-12-15')).toBe('done');
		// Books without a start day, or whose first year is open, take it.
		for (const bench of [ledgerBench({ profile: null }), ledgerBench({ profile })])
			expect(await refusal(bench.service.refuseOpeningOnceFinal(null))).toBe('done');
	});

	it('answers the reversal another click made at the same moment, and passes any other failure on', async () => {
		const theirs = entry({ id: 'jv_back', reversalOfId: 'jv_rent', idempotencyKey: 'reverse-rent' });
		const { service, books } = ledgerBench({ vouchers: [entry()] });
		const clash = (key: string | null) => {
			books.insertVoucher.mockRejectedValueOnce(new Error('duplicate_voucher_key'));
			// Not there before the work, nor inside it; there once the insert was refused.
			books.findVoucherByKey.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
			books.findVoucherByKey.mockResolvedValueOnce(key ? theirs : null);
			return refusal(service.reverse('jv_rent', back, administrator));
		};
		expect(await clash('reverse-rent')).toBe('done');
		// Someone else reversed it under another key: this one is told so.
		expect(await clash(null)).toBe('voucher_problem:already_reversed');
		for (const failure of [new Error('db down'), 'db down']) {
			books.insertVoucher.mockRejectedValueOnce(failure);
			await expect(service.reverse('jv_rent', back, administrator)).rejects.toBe(failure);
		}
		expect(books.markReversed).not.toHaveBeenCalled();
	});
});

describe('a document’s entry undone with its late claim (NB-01)', () => {
	const source = { type: 'purchaseEntry', id: 'pe_1', number: 'PE/1' } as never;
	const own = (over = {}) =>
		entry({
			id: 'jv_bill',
			kind: 'document',
			date: '2026-10-05',
			source,
			idempotencyKey: 'purchaseEntry:pe_1',
			lines: [line('led_purchases', 1_000), line('led_creditors', -1_000)],
			...over,
		});
	const claim = (over = {}) =>
		entry({
			id: 'jv_claim',
			kind: 'document',
			date: '2026-11-01',
			source,
			idempotencyKey: claimKey('purchaseEntry:pe_1'),
			lines: [line('led_cgst_in', 25), line('led_creditors', -25)],
			...over,
		});
	const undo = (vouchers: ReturnType<typeof entry>[], date: string) => {
		const made = ledgerBench({ vouchers });
		return made.service
			.reverseByKey(
				'purchaseEntry:pe_1',
				{ date, reason: 'Entered twice', idempotencyKey: 'undo-the-bill' },
				TX,
				'adm_ca',
			)
			.then((last) => ({ last, ...made }));
	};

	it('turns both round, the claim never before its own day, and neither a second time', async () => {
		const early = await undo([own(), claim()], '2026-10-20');
		expect(early.vouchers.slice(2).map((v) => [v.reversalOfId, v.date, v.idempotencyKey])).toEqual([
			['jv_bill', '2026-10-20', 'undo-the-bill'],
			['jv_claim', '2026-11-01', claimKey('undo-the-bill')],
		]);
		const later = await undo([own(), claim()], '2026-12-10');
		expect(later.vouchers.slice(2).map((v) => [v.reversalOfId, v.date])).toEqual([
			['jv_bill', '2026-12-10'],
			['jv_claim', '2026-12-10'],
		]);
		const back = entry({ id: 'jv_back', reversalOfId: 'jv_bill', idempotencyKey: 'undone-before' });
		const again = await undo(
			[own({ reversedById: 'jv_back' }), claim({ reversedById: 'jv_claim_back' }), back],
			'2026-12-10',
		);
		expect(again.last?.id).toBe('jv_back');
		expect(again.vouchers).toHaveLength(3);
	});

	it('is held by a day to come, a matched bank line, a closed cash sheet or a filed return, the claim’s too', async () => {
		const hold = (options: BenchOptions, on = '2026-12-20') =>
			ledgerBench(options).service.undoHold(['purchaseEntry:pe_1'], on);
		const both = [own(), claim()];
		expect(await hold({ vouchers: both }, '2026-12-21')).toBe('undo_in_future');
		expect(await hold({ vouchers: both })).toBeNull();
		expect(
			await hold({
				vouchers: both,
				parts: { bankLines: { linesHolding: async (id: string) => (id === 'jv_claim' ? ['bl_1'] : []) } },
			}),
		).toBe('undo_bank_matched');
		const cashRent = { lines: [line('led_rent', 500), line('led_cash', -500)] };
		const paidInCash = [own(cashRent)];
		const cash = (status: string, explained?: { voucherId: string }[]) => ({
			cash: {
				boxes: async () => [{ id: 'box_1', ledgerId: 'led_cash' }],
				sheetOn: async () => ({ status }),
				lastSheetOn: vi.fn(async (_box: string, _day: string) => ({ status, explained })),
			},
		});
		expect(await hold({ vouchers: paidInCash, parts: cash('closed') })).toBe('undo_cash_sheet_closed');
		// Entered after that sheet was closed, it was not counted: it only explains it, and may be undone. Another may not.
		expect(await hold({ vouchers: paidInCash, parts: cash('closed', [{ voucherId: own().id }]) })).toBeNull();
		expect(await hold({ vouchers: paidInCash, parts: cash('closed', [{ voucherId: 'jv_late' }]) })).toBe(
			'undo_cash_sheet_closed',
		);
		expect(await hold({ vouchers: paidInCash, parts: cash('open') })).toBeNull();
		// Booked on a later day than its own: the sheet it explains is the one that counted its own day.
		const late = cash('closed', [{ voucherId: own().id }]);
		expect(await hold({ vouchers: [own({ ...cashRent, ownDate: '2026-10-02' })], parts: late })).toBeNull();
		expect(late.cash.lastSheetOn).toHaveBeenLastCalledWith('box_1', '2026-10-02');
		// The claim stands in November, whose return is filed; reversed already, it holds nothing.
		const filings = [filed('GSTR-3B', '2026-11')];
		expect(await hold({ vouchers: both, filings })).toBe('undo_gst_filed');
		expect(await hold({ vouchers: [own(), claim({ reversedById: 'jv_x' })], filings })).toBeNull();
	});
});

describe('planned reversals (IB-3)', () => {
	it('answers with why the books refused one, whatever was thrown, and goes on with the rest', async () => {
		const gone = entry({
			id: 'jv_gone',
			number: 'JV/26-27/000011',
			reverseOn: '2026-12-01',
			idempotencyKey: 'gone',
			lines: [line('led_removed', 900), line('led_bank', -900)],
		});
		const { service, books, vouchers } = ledgerBench({ vouchers: [gone, entry({ reverseOn: '2026-12-01' })] });
		expect(await service.runDueReversals()).toEqual({
			done: 1,
			refused: [{ number: 'JV/26-27/000011', why: 'voucher_problem:ledger_unknown' }],
		});
		expect(vouchers.at(-1)).toMatchObject({ date: '2026-12-01', reversalOfId: 'jv_rent' });
		books.insertVoucher.mockRejectedValueOnce('the store hung up');
		gone.lines = [line('led_rent', 900), line('led_bank', -900)];
		expect((await service.runDueReversals()).refused).toEqual([
			{ number: 'JV/26-27/000011', why: 'the store hung up' },
		]);
	});

	it('waits on the worklist only once its day has gone by, at the places the person may see', async () => {
		const due = (id: string, reverseOn: string, locationId = 'loc_shop') =>
			entry({
				id,
				number: id,
				reverseOn,
				lines: [line('led_rent', 10, { locationId }), line('led_bank', -10, { locationId })],
			});
		const { service, books } = ledgerBench({
			vouchers: [due('late', '2026-12-01'), due('today', '2026-12-20'), due('away', '2026-12-01', 'loc_godown')],
			locks: [lock('2026-12', 'bank', 'locked')],
		});
		const seen = async (userId: string) =>
			(await service.reversalsWaiting({ userId } as never)).map((v) => [v.id, v.day, v.why]);
		expect(await seen('adm_shop')).toEqual([['late', '2026-12-01', 'no_open_month']]);
		expect(await seen('adm_owner')).toHaveLength(2);
		// One with no day of its own is not late.
		books.dueReversals.mockResolvedValueOnce([due('undated', null as never)]);
		expect(await seen('adm_owner')).toEqual([]);
	});
});

describe('what a person reads', () => {
	it('is the places the request’s guard gives them, before where they work', async () => {
		const { service, books } = ledgerBench();
		const see = { every: false, ids: ['loc_godown'] };
		await service.balances('2026-12-20', { userId: 'adm_shop', reach: { see } } as never);
		expect(books.balancesAt).toHaveBeenLastCalledWith('2026-12-20', see);
		await service.balances('2026-12-20', { userId: 'adm_shop' } as never);
		expect(books.balancesAt).toHaveBeenLastCalledWith('2026-12-20', { every: false, ids: ['loc_shop'] });
	});

	it('says how a document’s entry is undone, and nothing of it for one typed by hand', async () => {
		const { service } = ledgerBench({
			vouchers: [
				entry(),
				entry({ id: 'jv_eb', source: { type: 'expenseBill', id: 'eb_1', number: 'EB/1' } as never }),
				entry({ id: 'jv_line', source: { type: 'bankLine', id: 'bl_1', number: 'NEFT' } as never }),
			],
		});
		const read = async (id: string) => {
			const { postedByDocument, undoWay } = await service.voucher(id);
			return [postedByDocument, undoWay];
		};
		expect([await read('jv_rent'), await read('jv_eb'), await read('jv_line')]).toEqual([
			[false, null],
			[true, 'undo'],
			[false, null],
		]);
	});
});

describe('month locks and filings', () => {
	const REGISTRATION = {
		id: 'reg_wb',
		active: true,
		terms: [{ from: '2026-04-01', kind: 'regular', scheme: 'monthly' }],
	};
	const parts = {
		gstDrafts: {
			listForRegistration: async () => [
				{ gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-10', status: 'approved' },
			],
		},
	};

	it('shows who reopened a month today, and offers a return only when its figures are approved', async () => {
		const options = {
			registrations: [REGISTRATION],
			locks: [
				lock('2026-09', 'cash', 'open', { reopenedOn: '2026-12-20' }),
				lock('2026-08', 'cash', 'closed_for_staff', { reopenedOn: '2026-12-20', by: null }),
				lock('2026-07', 'cash', 'open', { reopenedOn: '2026-12-19' }),
				lock('2026-06', 'cash', 'locked', { reopenedOn: '2026-12-20' }),
			],
		};
		const grid = await ledgerBench({ ...options, parts }).service.periodGrid();
		expect(grid.reopened).toEqual([
			{ month: '2026-09', part: 'cash', byName: 'Rina Ghosh', reopenedOn: '2026-12-20' },
			{ month: '2026-08', part: 'cash', byName: '', reopenedOn: '2026-12-20' },
		]);
		// Reopened yesterday: locked itself again at the end of that day.
		expect(grid.locks.map((l) => l.state)).toEqual(['open', 'closed_for_staff', 'locked', 'locked']);
		expect(grid.gstr3bToFile).toEqual([{ gstRegistrationId: 'reg_wb', month: '2026-10' }]);
		expect((await ledgerBench(options).service.periodGrid()).gstr3bToFile).toEqual([]);
	});

	it('says what holds each month shut: its filed returns and the parts they shut, and its year once closed', async () => {
		const grid = await ledgerBench({
			profile: { kind: 'proprietorship', booksStartOn: '2024-04-01' },
			locks: [lock('2024-06', 'cash', 'locked')],
			filings: [
				filed('GSTR-3B', '2026-03', { filedOn: '2026-04-20' }),
				filed('GSTR-1', '2026-03', { filedOn: '2026-04-11' }),
				// The second GSTIN filed the same return on the same day: named once.
				filed('GSTR-1', '2026-03', { filedOn: '2026-04-11', gstRegistrationId: 'reg_tr' }),
				// A payment made during a quarter shuts nothing.
				filed('PMT-06', '2026-10', { filedOn: '2026-11-25' }),
				// A quarter's return shuts each of its three months, here of a year the grid no longer shows.
				filed('GSTR-1', '2024-09', { months: ['2024-07', '2024-08', '2024-09'], filedOn: '2024-10-12' }),
			],
			parts: {
				yearCloses: {
					list: async () => [
						{ year: '2024-25', closedAt: '2025-09-30', finalised: { on: '2025-10-31' } },
						{ year: '2025-26', closedAt: '2026-09-30' },
						{ year: '2026-27', closedAt: null },
					],
				},
			},
		}).service.periodGrid();
		expect(grid.booksStartMonth).toBe('2024-04');
		expect(grid.held.map(({ month, yearStanding }) => `${month} ${yearStanding}`)).toEqual([
			...['2024-06', '2024-07', '2024-08', '2024-09'].map((month) => `${month} finalised`),
			...grid.months.slice(0, 12).map((month) => `${month} closed`),
		]);
		expect(grid.held.find(({ month }) => month === '2024-08')).toEqual({
			month: '2024-08',
			parts: ['sales'],
			returns: [{ returnType: 'GSTR-1', filedOn: '2024-10-12' }],
			year: '2024-25',
			yearStanding: 'finalised',
		});
		expect(grid.held.at(-1)).toEqual({
			month: '2026-03',
			parts: ['sales', 'purchases'],
			returns: [
				{ returnType: 'GSTR-1', filedOn: '2026-04-11' },
				{ returnType: 'GSTR-3B', filedOn: '2026-04-20' },
			],
			year: '2025-26',
			yearStanding: 'closed',
		});
	});

	it('says a filed month of a running year, and nothing where no return is filed and no year is closed', async () => {
		const running = await ledgerBench({ filings: [filed('CMP-08', '2026-09')] }).service.periodGrid();
		expect(running.held).toEqual([
			{
				month: '2026-09',
				parts: ['sales', 'purchases'],
				returns: [{ returnType: 'CMP-08', filedOn: '2026-12-11' }],
				year: '2026-27',
				yearStanding: 'open',
			},
		]);
		const bare = await ledgerBench({ profile: null }).service.periodGrid();
		expect([bare.held, bare.booksStartMonth]).toEqual([[], null]);
	});

	it('takes a month out of locked for today only, never of a finalised year, and says when another saved first', async () => {
		const change = (month: string, state: string) =>
			({ months: [month], parts: ['cash'], state, reason: 'Till recount' }) as never;
		const { service, periods, audit } = ledgerBench({
			locks: [lock('2026-09', 'cash', 'locked'), lock('2026-02', 'cash', 'locked')],
			parts: {
				yearCloses: { list: async () => [{ year: '2025-26', closedAt: '2026-09-30', finalised: { on: 'x' } }] },
			},
		});
		expect(await service.lockPeriods(change('2026-09', 'open'), administrator)).toEqual([
			expect.objectContaining({ month: '2026-09', state: 'open', by: 'adm_owner', reopenedOn: '2026-12-20' }),
		]);
		expect(periods.save.mock.calls[0]?.[1]).toEqual(new Map([['2026-09:cash', '2026-12-01T05:00:00.000Z']]));
		expect((await service.lockPeriods(change('2026-10', 'locked'), administrator))[0]?.reopenedOn).toBeNull();
		expect(await refusal(service.lockPeriods(change('2026-02', 'open'), administrator))).toEqual([
			'year_finalised',
			{ month: '2026-02', part: 'cash', year: '2025-26' },
		]);
		audit.append.mockClear();
		periods.save.mockRejectedValueOnce(stale());
		expect(await refusal(service.lockPeriods(change('2026-10', 'locked'), accountant))).toBe('period_lock_changed');
		const down = new Error('db down');
		periods.save.mockRejectedValueOnce(down);
		await expect(service.lockPeriods(change('2026-10', 'locked'), accountant)).rejects.toBe(down);
		expect(audit.append).not.toHaveBeenCalled();
	});

	it('takes the turn of the month with an entry, a lock and a filing, in the step that saves it', async () => {
		const turns = {
			takeTurns: vi.fn(async (_names: readonly string[], _day: string | null, _context: unknown) => undefined),
			turnsTaken: vi.fn(async (_name: string, _context?: unknown) => 0),
		};
		const months = () => turns.takeTurns.mock.calls.splice(0).map(([names, day]) => [names, day]);
		const company = { getRegistration: async () => ({ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', terms: [] }) };
		const { service, periods, gstReturns, audit } = ledgerBench({ parts: { turns } });
		await service.post(bill(), TX, 'adm_ca');
		expect(months()).toEqual([[['books-month:2026-10'], null]]);

		await service.lockPeriods(
			{ months: ['2026-09', '2026-10'], parts: ['cash'], state: 'locked', reason: 'Checked' } as never,
			administrator,
			TX,
		);
		expect(months()).toEqual([[['books-month:2026-09', 'books-month:2026-10'], null]]);
		expect([periods.list.mock.lastCall, periods.save.mock.lastCall?.[2]]).toEqual([[TX], TX]);
		expect(audit.append.mock.lastCall?.[1]).toEqual(TX);

		Object.assign(service, { company: { getProfile: async () => null, ...company } });
		const write = {
			gstRegistrationId: 'reg_wb',
			returnType: 'PMT-06',
			month: '2026-11',
			arn: 'AA1912260012345',
			filedOn: '2026-12-15',
		};
		await service.markFiled(write as never, administrator);
		expect(months()).toEqual([[['books-month:2026-11'], null]]);
		expect(gstReturns.insert).toHaveBeenCalledWith(expect.objectContaining({ month: '2026-11' }), TX);

		// A year's close: saved in the turns of its months; without them (a test by hand) nobody is beside it.
		const save = vi.fn(async () => 'saved');
		expect(await service.savedUnlessPosted(['2026-09'], async () => save)).toEqual({ saved: 'saved' });
		expect(months()).toEqual([[['books-month:2026-09'], null]]);
		expect(await ledgerBench().service.savedUnlessPosted(['2026-09'], async () => save)).toEqual({
			saved: 'saved',
		});
	});

	it('takes the turn of a role before it looks who plays it, in the step that gives it to a ledger', async () => {
		const turns = {
			takeTurns: vi.fn(async (_names: readonly string[], _day: string | null, _context: unknown) => undefined),
			turnsTaken: async () => 0,
		};
		const { service, books, audit } = ledgerBench({ parts: { turns } });
		const write = { name: 'Made', groupId: BOOK_GROUPS[0]!.id, active: true, expectedUpdatedAt: null };
		const made = await service.addLedger(write, 'adm_ca', ['new_role', 'shared_role']);
		// Given to that ledger since somebody else read the chart: theirs is the answer, and none is made.
		expect(await service.addLedger({ ...write, name: 'Second' }, 'adm_ca', ['new_role'])).toBe(made);
		expect([books.addLedger.mock.calls.length, audit.append.mock.calls.length]).toEqual([1, 1]);
		// A ledger of no role has nobody to wait for.
		await service.addLedger({ ...write, name: 'Third' }, 'adm_ca');
		// A chart template's ledgers, each by its key until it names its roles.
		const ledger = { groupKey: BOOK_GROUPS[0]!.systemKey, name: 'Freight', handPosting: true };
		const content = {
			kind: 'chart',
			groups: [],
			ledgers: [
				{ ...ledger, key: 'freight_in', roles: [] },
				{ ...ledger, key: 'freight_out', roles: ['freight_role'] },
			],
		};
		await service.addToChart(content as never, new Date(), TX);
		expect(turns.takeTurns.mock.calls).toEqual([
			[['ledger-role:new_role'], null, TX],
			[['ledger-role:new_role'], null, TX],
			[['ledger-role:freight_in', 'ledger-role:freight_role'], null, TX],
		]);
	});

	it('takes the turn of the books’ eve with their first month, where what stood before them stands', async () => {
		const taken: string[][] = [];
		const takeTurns = async (names: string[]) => void taken.push(names);
		const { service } = ledgerBench({
			profile: { kind: 'proprietorship', booksStartOn: '2026-04-01' },
			parts: { turns: { takeTurns, turnsTaken: async () => 0 } },
		});
		for (const months of [['2026-04', '2026-05'], ['2027-04']])
			await service.savedUnlessPosted(months, async () => async () => undefined);
		expect(taken).toEqual([
			['books-month:2026-03', 'books-month:2026-04', 'books-month:2026-05'],
			['books-month:2027-04'],
		]);
	});

	it('sets the books up in the turn of the kind of business, again when another kind was saved meanwhile', async () => {
		/** The books of a company whose kind is saved anew `changes` times while the set-up is being put together. */
		const settingUp = (changes: number) => {
			let count = 0;
			const taken: unknown[][] = [];
			const templates = {
				booksSetUp: async () => false,
				startingChart: vi.fn(async () => {
					if (count < changes) count += 1;
					return { chart: { groups: [], ledgers: [] } };
				}),
				installUnlocked: vi.fn(async () => undefined),
				library: async () => 'library',
			};
			const takeTurns = async (...turn: unknown[]) => void taken.push(turn);
			const { service } = ledgerBench({
				parts: { templates, turns: { takeTurns, turnsTaken: async () => count } },
			});
			return { service, templates, taken };
		};
		const once = settingUp(1);
		expect(await once.service.setUpBooks('adm_owner')).toBe('library');
		// Put together for the first kind and again for the one that was saved: installed once, for that one.
		expect(once.templates.startingChart).toHaveBeenCalledTimes(2);
		expect(once.templates.installUnlocked.mock.calls).toEqual([
			['adm_owner', expect.any(Date), TX, 'proprietorship'],
		]);
		expect(once.taken).toEqual([[['companyKind'], null, TX]]);
		// Saved anew every time: nothing is set up, and the page asks to read again.
		const always = settingUp(9);
		expect(await refusal(always.service.setUpBooks('adm_owner'))).toBe('company_profile_changed');
		expect([always.templates.installUnlocked.mock.calls, always.taken]).toEqual([[], []]);
	});

	it('saves a company with its books in one step, for the kind being saved, or by itself once it has them', async () => {
		const saving = (booksSetUp: boolean, moves = 0) => {
			let count = 0;
			const order: unknown[] = [];
			const templates = {
				booksSetUp: async () => booksSetUp,
				startingChart: async (kind: string) => {
					order.push(['chart of', kind]);
					return { chart: { groups: [], ledgers: [] } };
				},
				installUnlocked: async (by: string, _now: Date, context: unknown, kind: string) =>
					void order.push(['installed by', by, kind, context]),
			};
			const turns = {
				takeTurns: async (names: string[]) => void order.push(['turn', ...names]),
				turnsTaken: async () => (count < moves ? (count += 1) : count),
			};
			const { service } = ledgerBench({ parts: { templates, turns } });
			const profile = { kind: 'private_limited' };
			const asSaved = { ...profile, detailsFrom: '2027-01-02' };
			const company = async () => {
				order.push('judged');
				// The profile as it is saved, with the day a new name holds from.
				const save = async () => {
					order.push('saved');
					return asSaved;
				};
				return { profile, save };
			};
			return { save: () => service.saveWithBooks(company as never, 'adm_owner'), asSaved, order };
		};
		const first = saving(false);
		expect(await first.save()).toBe(first.asSaved);
		expect(first.order).toEqual([
			'judged',
			['chart of', 'private_limited'],
			['turn', 'companyKind'],
			'saved',
			['installed by', 'adm_owner', 'private_limited', TX],
		]);
		const later = saving(true);
		expect(await later.save()).toBe(later.asSaved);
		expect(later.order).toEqual(['judged', ['turn', 'companyKind'], 'saved']);
		// The company is saved anew every time it is judged: nothing is saved, and the page asks to read again.
		const always = saving(false, 99);
		expect(await refusal(always.save())).toBe('company_profile_changed');
		expect(always.order).not.toContain('saved');
	});

	it('takes the turns when the save is written, for one that nobody else should wait for', async () => {
		const order: string[] = [];
		const takeTurns = async () => void order.push('turns');
		const { service } = ledgerBench({ parts: { turns: { takeTurns, turnsTaken: async () => 0 } } });
		await service.savedUnlessPosted(['2026-09'], async () => async () => order.push('save'), 'last');
		expect(order).toEqual(['save', 'turns']);
	});

	it('names the eve of books that start inside a year with the months of that year', async () => {
		const taken: string[][] = [];
		const takeTurns = async (names: string[]) => void taken.push(names);
		const { service } = ledgerBench({
			profile: { kind: 'proprietorship', booksStartOn: '2026-07-01' },
			parts: { turns: { takeTurns, turnsTaken: async () => 0 } },
		});
		await service.savedUnlessPosted(['2026-06', '2026-07'], async () => async () => undefined);
		// June twice: the store takes each name once (`takeTurns`), and `savedUnlessMoved` counts it alike before and after.
		expect(taken).toEqual([['books-month:2026-06', 'books-month:2026-06', 'books-month:2026-07']]);
	});

	it('takes a filing back only for an Administrator, once, and only one that is there', async () => {
		const write = { gstRegistrationId: 'reg_wb', returnType: 'GSTR-3B', month: '2026-10', reason: 'Wrong month' };
		const { service, gstReturns, audit } = ledgerBench({ filings: [filed('GSTR-3B', '2026-10')] });
		for (const person of [undefined, accountant])
			expect(await refusal(service.takeBackFiling(write as never, person))).toBe('gst_filing_administrator_only');
		expect(await refusal(service.takeBackFiling({ ...write, month: '2026-09' } as never, administrator))).toBe(
			'gst_filing_not_found',
		);
		// Pressed twice: the second finds nothing to take back, and is not logged.
		gstReturns.remove.mockResolvedValueOnce(false);
		expect(await refusal(service.takeBackFiling(write as never, administrator))).toBe('gst_filing_not_found');
		expect(audit.append).not.toHaveBeenCalled();
		expect(await service.takeBackFiling(write as never, administrator)).toEqual({ takenBack: true });
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ actorUserId: 'adm_owner', action: 'accounts.gst.filing_taken_back' }),
			{ session: 'tx' },
		);
	});
});
