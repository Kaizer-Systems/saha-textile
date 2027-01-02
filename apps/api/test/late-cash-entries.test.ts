import {
	CASH_SHEET_REASON_HEADER,
	CashBox,
	CashSettleWrite,
	type CashSheet,
	type JournalVoucher,
	type PayrollAdvance,
	type VoucherSourceType,
} from '@saha-textile/contracts';
import type { TransactionContext } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { CashService } from '../src/cash/cash.service';
import { LateCashEntries } from '../src/cash/late-cash-entries';
import { StaffOwed } from '../src/cash/staff-owed';
import { currentRequest, runWithRequest, runWithRequestId } from '../src/common/request-context';
import { MemoryCash, MemoryLedger } from './cash-memory';
import { memoryStores, person } from './payroll-desk';

/**
 * Cash entered for a day whose cash sheet is closed (developer, 26 Dec 2026): it goes on that day's sheet and explains
 * what the count found, over the cash service, the books and the store in memory. Every case is worked in rupees by
 * hand.
 */

const rs = (rupees: number) => Math.round(rupees * 100);
/** Days of November 2026, at 10:30 in India. */
const at = (day: number) => `2026-11-${day}T05:00:00.000Z`;
const on = (day: number) => new Date(at(day));

const someone = (userId: string, permissions: string[], audience = 'admin') =>
	({ userId, sessionId: 's', audience, role: null, permissions }) as never;
const cashier = someone('adm_priya', ['cash.index', 'cash.count']);
const manager = someone('adm_meera', ['cash.index', 'cash.count', 'cash.manage']);
const owner = someone('adm_owner', []);

const PEOPLE: Record<string, { id: string; displayName: string }> = {
	adm_priya: { id: 'adm_priya', displayName: 'Priya Sen' },
	adm_meera: { id: 'adm_meera', displayName: 'Meera Sharma' },
	adm_owner: { id: 'adm_owner', displayName: 'Anil Shah' },
};
const box = (id: string, name: string): CashBox =>
	CashBox.parse({
		id,
		name,
		locationId: 'loc_gar',
		kind: 'day_sheet',
		floatPaise: 0,
		countedBy: 'cashier',
		reviewedBy: 'location_manager',
		active: true,
		ledgerId: `led_${id}`,
		createdAt: at(20),
		updatedAt: at(20),
	});
const TILL = box('till', 'Counter till');
const SAFE = box('safe', 'Back safe');

function world(options: { holders?: string[]; late?: boolean } = {}) {
	const repo = new MemoryCash();
	repo.boxMap.set(TILL.id, TILL).set(SAFE.id, SAFE);
	const ledger = new MemoryLedger();
	repo.posted = () => ledger.vouchers;
	const logged: { action: string; diffs: unknown; meta: Record<string, unknown> }[] = [];
	const log = {
		append: async (_by: string | null, action: string, _type: string, _id: string, diffs: unknown, meta = {}) =>
			void logged.push({ action, diffs, meta }),
	};
	const admins = { findById: async (id: string) => PEOPLE[id] ?? null, list: async () => ({ items: [], meta: {} }) };
	const staff = memoryStores([person('emp_priya', { userId: 'adm_priya' })], []);
	const advances: PayrollAdvance[] = [];
	const late = new LateCashEntries(
		repo,
		ledger,
		ledger as never,
		{
			holdersOf: async () =>
				(options.holders ?? ['adm_owner', 'adm_meera']).map((userId) => ({
					userId,
					administrator: false,
					roleLabel: null,
				})),
		},
		admins as never,
		log,
	);
	const cash = new CashService(
		repo,
		{ withTransaction: <T>(work: (context: TransactionContext) => Promise<T>) => work({} as TransactionContext) },
		admins as never,
		{ list: async () => [{ id: 'loc_gar', name: 'Gariahat store', active: true }] } as never,
		{
			balanceBefore: async (id: string) => ledger.balance(id),
			ledgersIn: (groupIds: readonly string[]) => ledger.ledgersIn(groupIds),
			ledgerInUse: async () => false,
			ledgersOf: async () => [],
		},
		ledger as never,
		{ scope: async () => ({ all: true, ids: [] }) } as never,
		log as never,
		null,
		null,
		null,
		null,
		new StaffOwed(staff.employees, { insert: async (advance) => void advances.push(advance) }),
		null,
		options.late === false ? null : late,
	);
	cash.onModuleInit();

	/** Cash in (above nothing) or out, dated a day of November and entered on one. */
	const enter = (
		rupees: number,
		dated: number,
		entered: number,
		more: { source?: VoucherSourceType; kind?: string; by?: string; ownDate?: string } = {},
	) => {
		ledger.at = at(entered);
		const paise = rs(Math.abs(rupees));
		const [debit, credit] = rupees > 0 ? [TILL.ledgerId, 'led_debtors'] : ['led_debtors', TILL.ledgerId];
		const n = ledger.vouchers.length + 1;
		return ledger.post(
			{
				kind: more.kind ?? (rupees > 0 ? 'receipt' : 'payment'),
				date: `2026-11-${dated}`,
				narration: rupees > 0 ? 'Receipt from a buyer' : 'Paid a supplier',
				lines: [
					{ ledger: { id: debit }, locationId: 'loc_gar', debitPaise: paise },
					{ ledger: { id: credit }, locationId: 'loc_gar', creditPaise: paise },
				],
				source: { type: more.source ?? 'supplierPayment', id: `doc_${n}`, number: `DOC/${n}` },
				idempotencyKey: `doc:${n}`,
				...(more.ownDate ? { ownDate: more.ownDate } : {}),
			},
			{} as TransactionContext,
			more.by ?? 'adm_priya',
		);
	};
	/** The same as the work of a signed-in person's request, with the reason they gave. */
	const as = <T>(principal: unknown, work: () => Promise<T>, reason?: string | string[]): Promise<T> =>
		runWithRequest({ id: 'req_1', principal, headers: { [CASH_SHEET_REASON_HEADER]: reason } } as never, work);
	const count = (rupees: number) => ({
		rows: [
			{ valuePaise: 10_000, kind: 'note' as const, count: Math.floor(rupees / 100) },
			{ valuePaise: 100, kind: 'coin' as const, count: rupees % 100 },
		],
	});
	repo.stored = {
		denominations: [
			{ valuePaise: 10_000, kind: 'note', on: true },
			{ valuePaise: 100, kind: 'coin', on: true },
		] as never,
		rules: { autoAcceptUpToPaise: 0, suspenseDays: 7 } as never,
		updatedAt: at(20),
	};
	/** A day's sheet: opened, the books take `booked` into the till, and it is closed with `counted` in it. */
	const closeDay = async (day: number, booked: number, counted: number, closedOn = day): Promise<string> => {
		const { expected } = await cash.expectedNow(TILL);
		const { sheet } = await cash.open(
			{ boxId: TILL.id, count: count(expected / 100), carryDifference: true },
			cashier,
			on(day),
		);
		if (booked) await enter(booked, day, day);
		const { result } = await cash.count(sheet.id, count(counted), cashier, on(closedOn));
		if (result !== 'closed') {
			await cash.count(sheet.id, count(counted), cashier, on(closedOn));
			await cash.submitDifference(sheet.id, cashier, on(closedOn));
		}
		return sheet.id;
	};
	const settle = async (id: string, write: Record<string, unknown>, day = 23) =>
		cash.settle(
			id,
			CashSettleWrite.parse({
				note: '',
				recount: null,
				ledgerId: null,
				bankLedgerId: null,
				depositSlip: null,
				depositDate: null,
				staffUserId: null,
				repayBy: null,
				consent: false,
				policeReport: null,
				insured: false,
				noteDetails: null,
				version: (await repo.sheet(id))?.version,
				...write,
			}),
			manager,
			on(day),
		);
	const view = (id: string, who: unknown = manager) => cash.view(id, who as never);
	const sheetNow = async (id: string) => (await repo.sheet(id)) as CashSheet;
	/** What the books hold in the till, and what it should hold with every difference still open. */
	const till = async () => {
		const { expected } = await cash.expectedNow(TILL);
		return { books: ledger.balance(TILL.ledgerId) / 100, expected: expected / 100 };
	};
	/** Every entry's two sides come to the same. */
	const balanced = () =>
		ledger.vouchers.every((v) => v.lines.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0) === 0);
	return {
		repo,
		ledger,
		cash,
		late,
		logged,
		enter,
		as,
		count,
		closeDay,
		settle,
		view,
		sheetNow,
		till,
		balanced,
		advances,
		staff,
	};
}
type World = ReturnType<typeof world>;

const refused = (code: string, params: Record<string, unknown>) => ({
	status: 409,
	response: { issues: [{ code, params }] },
});
/** A voucher's lines on the ledgers named, in rupees: a debit is above nothing. */
const linesOf = (voucher: JournalVoucher | undefined) =>
	voucher?.lines.map((line) => [line.ledgerId, (line.debitPaise - line.creditPaise) / 100]);
const statusOf = async (s: World, id: string) => {
	const v = await s.view(id);
	return [v.sheet.status, v.leftPaise === null ? null : v.leftPaise / 100];
};
const turnedBack = (s: World) => s.ledger.vouchers.filter((v) => v.idempotencyKey?.includes(':back:'));

describe('cash entered for a day whose sheet is closed', () => {
	it('a receipt explains what was over: it stands on that day’s sheet, nothing is carried, and the till is right', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 17_000);
		expect(await s.till()).toEqual({ books: 12_000, expected: 17_000 });
		const today = await s.cash.open(
			{ boxId: TILL.id, count: s.count(17_000), carryDifference: true },
			cashier,
			on(23),
		);
		const receipt = await s.enter(5_000, 22, 23);
		expect(await s.till()).toEqual({ books: 17_000, expected: 17_000 });
		const seen = await s.view(sheet);
		expect([seen.sheet.status, seen.leftPaise]).toEqual(['settled', 0]);
		expect(seen.explained).toEqual([
			{
				voucherId: receipt.id,
				ref: receipt.source?.number,
				what: 'Receipt from a buyer',
				inPaise: rs(5_000),
				outPaise: 0,
				enteredOn: '2026-11-23',
				byName: 'Priya Sen',
				reason: null,
			},
		]);
		// Its row says when it was entered, and the expected runs on from what the books held at the close.
		expect(seen.rows.map((row) => [(row.expectedPaise ?? 0) / 100, row.enteredOn])).toEqual([
			[0, undefined],
			[12_000, undefined],
			[17_000, '2026-11-23'],
		]);
		// The sheet open today has no line of it, and no longer carries the difference.
		const open = await s.view(today.sheet.id);
		expect(open.rows.map((row) => row.kind)).toEqual(['opening']);
		expect((await s.cash.today(TILL.id, manager, on(23))).unsettled).toEqual([]);
		expect(s.logged.at(-1)).toMatchObject({
			action: 'cash.sheet.late_entry',
			diffs: [{ field: 'difference', before: 5_000, after: 0 }],
			meta: {
				box: 'Counter till',
				date: '2026-11-22',
				entry: receipt.source?.number,
				undoes: null,
				reason: null,
			},
		});
	});

	it('a part of it leaves the rest: the open sheet, the list and the settlement go by what is left', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 7_000);
		const today = await s.cash.open(
			{ boxId: TILL.id, count: s.count(7_000), carryDifference: true },
			cashier,
			on(23),
		);
		await s.enter(-3_000, 22, 23);
		expect(await statusOf(s, sheet)).toEqual(['difference', -2_000]);
		expect(await s.till()).toEqual({ books: 9_000, expected: 7_000 });
		expect((await s.view(today.sheet.id)).rows.map((row) => [row.kind, (row.expectedPaise ?? 0) / 100])).toEqual([
			['opening', 9_000],
			['carried', -2_000],
		]);
		const query = { from: '2026-11-01', to: '2026-11-30', chip: 'all', search: '', page: 1, pageSize: 20 } as never;
		const row = (await s.cash.list(query, manager)).items.find((one) => one.id === sheet);
		expect(row?.differencePaise).toBe(rs(-2_000));
		// A cashier reads the entries of a closed sheet, and is never told what is left to settle.
		const read = await s.view(sheet, cashier);
		expect([read.leftPaise, read.explained.length]).toEqual([null, 1]);
		const settled = await s.settle(sheet, { how: 'write_off' });
		expect(settled.sheet.settlement).toMatchObject({ how: 'write_off', answersPaise: rs(-2_000) });
		expect(linesOf(s.ledger.vouchers.at(-1))).toEqual([
			['led_short', 2_000],
			['led_till', -2_000],
		]);
		expect(await statusOf(s, sheet)).toEqual(['settled', 0]);
		expect(await s.till()).toEqual({ books: 7_000, expected: 7_000 });
		expect(s.balanced()).toBe(true);
	});

	it('a recount that finds the box right matches what the late entries left', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 7_000);
		await s.enter(-3_000, 22, 23);
		// The books held 12,000 and 3,000 of it had been paid out: 9,000 is right.
		const recount = (rupees: number) => ({ how: 'counting_mistake', recount: s.count(rupees) });
		await expect(s.settle(sheet, recount(12_000))).rejects.toMatchObject({ status: 400 });
		expect((await s.settle(sheet, recount(9_000))).leftPaise).toBe(0);
	});

	it('the cash of today, of a day with no sheet, and of a day whose sheet is still open goes on the open sheet', async () => {
		const s = world();
		const closed = await s.closeDay(22, 12_000, 12_000);
		// After today's sheet was closed: it waits for the next.
		await s.enter(500, 22, 22);
		expect(s.repo.lines.at(-1)).toMatchObject({ sheetId: null });
		const { sheet } = await s.cash.open(
			{ boxId: TILL.id, count: s.count(12_500), carryDifference: false },
			cashier,
			on(23),
		);
		expect(s.repo.lines.at(-1)).toMatchObject({ sheetId: sheet.id });
		// The 21st had no sheet, and the 23rd's is still open on the 24th.
		await s.enter(100, 21, 23);
		await s.enter(200, 23, 24);
		expect(s.repo.lines.slice(-2).map((line) => [line.sheetId, line.enteredOn])).toEqual([
			[sheet.id, undefined],
			[sheet.id, undefined],
		]);
		expect((await s.sheetNow(closed)).explained).toBeUndefined();
	});

	it('a sheet left open past its day counted the days until it was closed', async () => {
		const s = world();
		const sheet = await s.closeDay(20, 12_000, 13_000, 22);
		await s.enter(1_000, 21, 23);
		expect((await s.sheetNow(sheet)).explained).toHaveLength(1);
		expect(await statusOf(s, sheet)).toEqual(['settled', 0]);
	});

	it('a document whose month was shut goes by its own day, not the day the books took it', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 17_000);
		await s.enter(5_000, 23, 23, { ownDate: '2026-11-22' });
		expect(await statusOf(s, sheet)).toEqual(['settled', 0]);
	});

	it('cash moved between two boxes is judged in each', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 11_000);
		s.ledger.at = at(23);
		await s.ledger.post(
			{
				kind: 'contra',
				date: '2026-11-22',
				narration: 'Cash moved',
				lines: [
					{ ledger: { id: SAFE.ledgerId }, locationId: 'loc_gar', debitPaise: rs(1_000) },
					{ ledger: { id: TILL.ledgerId }, locationId: 'loc_gar', creditPaise: rs(1_000) },
				],
				source: { type: 'cashMove', id: 'mv_1' },
				idempotencyKey: 'mv_1',
			},
			{} as TransactionContext,
		);
		expect(await statusOf(s, sheet)).toEqual(['settled', 0]);
		// The safe has no sheet of that day: its cash waits for the next.
		const moved = s.repo.lines.slice(-2).map((line) => [line.boxId, line.sheetId]);
		expect(new Map(moved as [string, string | null][])).toEqual(
			new Map([
				['safe', null],
				['till', sheet],
			]),
		);
		// It has no document's number, so its own is shown.
		expect((await s.sheetNow(sheet)).explained?.[0]?.ref).toBe(s.ledger.vouchers.at(-1)?.number);
	});

	it('a voucher typed by hand explains it like any other, by its own number', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 11_800);
		s.ledger.at = at(23);
		const tea = await s.ledger.post(
			{
				kind: 'payment',
				date: '2026-11-22',
				narration: 'Tea for the shop',
				lines: [
					{ ledger: { id: 'led_debtors' }, locationId: 'loc_gar', debitPaise: rs(200) },
					{ ledger: { id: TILL.ledgerId }, locationId: 'loc_gar', creditPaise: rs(200) },
				],
				source: null,
				idempotencyKey: 'typed',
			},
			{} as TransactionContext,
			'adm_priya',
		);
		expect(await statusOf(s, sheet)).toEqual(['settled', 0]);
		expect((await s.sheetNow(sheet)).explained).toMatchObject([{ ref: tea.number, what: 'Tea for the shop' }]);
	});

	it('opening balances and imported books are taken as they were kept, and without this service cash is written as before', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 17_000);
		await s.enter(5_000, 22, 23, { kind: 'opening' });
		await s.enter(100, 22, 23, { source: 'import' });
		expect(await statusOf(s, sheet)).toEqual(['difference', 5_000]);
		const old = world({ late: false });
		const before = await old.closeDay(22, 12_000, 17_000);
		await old.enter(5_000, 22, 23);
		expect([await statusOf(old, before), old.repo.lines.at(-1)?.sheetId]).toEqual([['difference', 5_000], null]);
		expect(await s.late.take([], [TILL], {} as TransactionContext)).toEqual(new Map());
	});
});

describe('a difference a manager had settled', () => {
	it('written off, then the payment turns up: the write-off is turned back first, so the till holds what it paid', async () => {
		const s = world();
		// 5,000 came in and 5,000 were short: the till was empty when the payment turned up.
		const sheet = await s.closeDay(22, 5_000, 0);
		await s.settle(sheet, { how: 'write_off' });
		expect(await s.till()).toEqual({ books: 0, expected: 0 });
		const payment = await s.enter(-5_000, 22, 24);
		const [back] = turnedBack(s);
		expect(linesOf(back)).toEqual([
			['led_till', 5_000],
			['led_short', -5_000],
		]);
		expect(back).toMatchObject({
			date: '2026-11-23',
			narration: `Cash short explained by ${payment.source?.number} · Counter till · 2026-11-22`,
			source: { type: 'cashSettlement', id: sheet },
			createdBy: 'adm_priya',
			idempotencyKey: `cashSettlement:${sheet}:back:${payment.id}:0`,
		});
		expect(await s.till()).toEqual({ books: 0, expected: 0 });
		expect(s.ledger.balance('led_short')).toBe(0);
		expect([await statusOf(s, sheet), (await s.sheetNow(sheet)).settlement]).toEqual([['settled', 0], null]);
		expect(s.balanced()).toBe(true);
	});

	it('an excess let go to other income comes back out of it, on the day it went there', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 17_000);
		await s.settle(sheet, { how: 'excess_suspense' });
		expect(await s.cash.releaseSuspense(on(29))).toEqual({ released: 0, failed: [] });
		s.ledger.at = at(30);
		expect(await s.cash.releaseSuspense(on(30))).toEqual({ released: 1, failed: [] });
		await s.enter(5_000, 22, 30);
		const [back] = turnedBack(s);
		expect([back?.date, linesOf(back)]).toEqual([
			'2026-11-30',
			[
				['led_other', 5_000],
				['led_till', -5_000],
			],
		]);
		expect([s.ledger.balance('led_other'), s.ledger.balance('led_susp')]).toEqual([0, 0]);
		expect(await s.till()).toEqual({ books: 17_000, expected: 17_000 });
	});

	it('one whose entry can’t be read goes back on the day it was made; one turned round by hand is left', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 7_000);
		await s.settle(sheet, { how: 'write_off' });
		const { settlement, ...rest } = await s.sheetNow(sheet);
		const written = settlement as NonNullable<CashSheet['settlement']>;
		await s.repo.insertSheet({ ...rest, settlement: { ...written, voucherId: 'jv_gone' } });
		await s.enter(-1_000, 22, 24);
		expect(turnedBack(s).map((v) => v.date)).toEqual(['2026-11-23']);

		// Turned round by hand, the 4,000 left of it are open again once the next entry comes.
		const now = await s.sheetNow(sheet);
		await s.repo.insertSheet({ ...now, settlement: { ...written, answersPaise: rs(-4_000) } });
		await s.ledger.reverse(String(written.voucherId), '2026-11-24', 'adm_meera');
		await s.enter(-1_500, 22, 24);
		expect(turnedBack(s)).toHaveLength(1);
		expect(await statusOf(s, sheet)).toEqual(['difference', -2_500]);
	});

	it('settled a second time, each settlement has its own entry, and each excess leaves suspense on its own day', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 13_000);
		await s.settle(sheet, { how: 'excess_suspense' });
		// 1,000 over held in suspense; a payment nobody was asked about makes it 1,400.
		await s.enter(-400, 22, 24);
		expect(await statusOf(s, sheet)).toEqual(['difference', 400]);
		await s.settle(sheet, { how: 'excess_suspense' }, 25);
		const twice = await s.sheetNow(sheet);
		expect(twice.earlierSettlements?.map((one) => one.answersPaise)).toEqual([undefined]);
		expect(twice.settlement?.answersPaise).toBe(rs(400));
		expect(s.ledger.balance('led_susp')).toBe(rs(-1_400));
		// The first goes on the 30th, the second two days later.
		expect(await s.cash.releaseSuspense(on(30))).toEqual({ released: 1, failed: [] });
		expect([s.ledger.balance('led_susp'), s.ledger.balance('led_other')]).toEqual([rs(-400), rs(-1_000)]);
		expect((await s.sheetNow(sheet)).settlement?.releaseVoucherId).toBeNull();
		expect(await s.cash.releaseSuspense(new Date('2026-12-02T05:00:00.000Z'))).toEqual({ released: 1, failed: [] });
		expect([s.ledger.balance('led_susp'), s.ledger.balance('led_other')]).toEqual([0, rs(-1_400)]);
		const keys = s.ledger.vouchers.map((v) => v.idempotencyKey);
		expect(new Set(keys).size).toBe(keys.length);
		expect(s.balanced()).toBe(true);
	});

	it('recovered from someone twice on one sheet, it is two advances', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 11_000);
		const recover = { how: 'recover_from_staff', staffUserId: 'adm_priya', repayBy: 'cash' };
		await s.settle(sheet, recover);
		// A receipt nobody had entered: 300 more were missing.
		await s.enter(300, 22, 24);
		expect(await statusOf(s, sheet)).toEqual(['difference', -300]);
		await s.settle(sheet, recover, 24);
		expect(s.advances.map((one) => one.amountPaise)).toEqual([rs(1_000), rs(300)]);
		expect(new Set(s.advances.map((one) => one.id)).size).toBe(2);
		expect((await s.staff.employees.get('emp_priya'))?.advanceDueINR).toBe(1_300);
	});
});

describe('an entry that doesn’t fit the closed sheet', () => {
	/** 2,000 short: a payment of 5,000 and a receipt of 3,000 were both forgotten. */
	const short = async (options?: Parameters<typeof world>[0]) => {
		const s = world(options);
		return { s, sheet: await s.closeDay(22, 14_000, 12_000) };
	};

	it('is refused for staff, who are told whom to ask and never how much', async () => {
		const { s, sheet } = await short();
		const lines = s.repo.lines.length;
		await expect(s.as(cashier, () => s.enter(-5_000, 22, 23))).rejects.toMatchObject(
			refused('cash_sheet_shut_ask', { day: '2026-11-22', way: 'out', names: 'Anil Shah, Meera Sharma' }),
		);
		// A reason of their own doesn't help.
		await expect(s.as(cashier, () => s.enter(3_000, 22, 23), 'I know why')).rejects.toMatchObject(
			refused('cash_sheet_shut_ask', { day: '2026-11-22', way: 'in', names: 'Anil Shah, Meera Sharma' }),
		);
		expect([s.repo.lines.length, (await s.sheetNow(sheet)).explained]).toEqual([lines, undefined]);
		const alone = await short({ holders: [] });
		await expect(alone.s.as(cashier, () => alone.s.enter(3_000, 22, 23))).rejects.toMatchObject(
			refused('cash_sheet_shut_ask', { day: '2026-11-22', way: 'in' }),
		);
	});

	it('is asked of a person who may manage cash, and goes on with their reason: the two come to nothing', async () => {
		const { s, sheet } = await short();
		const pay = (reason?: string | string[]) =>
			s.as(manager, () => s.enter(-5_000, 22, 23, { by: 'adm_meera' }), reason);
		const asked = refused('cash_sheet_shut', {
			day: '2026-11-22',
			way: 'out',
			amountINR: 5_000,
			beforeINR: -2_000,
			afterINR: 3_000,
		});
		// No reason, one too short, one sent twice, and one that can't be read.
		for (const none of [undefined, 'ab', ['a reason', 'another'], '%E0%A4%A'])
			await expect(pay(none)).rejects.toMatchObject(asked);
		// Refused, a real transaction leaves nothing; here the books are put back by hand.
		s.ledger.vouchers = s.ledger.vouchers.slice(0, 1);
		await pay(encodeURIComponent('রহিম স্টোর্সের বিল, ড্রয়ার থেকে দেওয়া'));
		expect((await s.sheetNow(sheet)).explained?.map((row) => row.reason)).toEqual([
			'রহিম স্টোর্সের বিল, ড্রয়ার থেকে দেওয়া',
		]);
		expect(await statusOf(s, sheet)).toEqual(['difference', 3_000]);
		expect(await s.till()).toEqual({ books: 9_000, expected: 12_000 });
		// The receipt fits what is over now, so nobody is asked and its reason isn't kept.
		await s.as(cashier, () => s.enter(3_000, 22, 23), 'Not needed');
		expect((await s.sheetNow(sheet)).explained?.at(-1)?.reason).toBeNull();
		expect([await statusOf(s, sheet), await s.till()]).toEqual([
			['settled', 0],
			{ books: 12_000, expected: 12_000 },
		]);
	});

	it('an Administrator may go on too; what no person of ours asked for goes on by itself', async () => {
		const first = await short();
		await first.s.as(owner, () => first.s.enter(-5_000, 22, 23), 'Checked with the till');
		expect((await first.s.sheetNow(first.sheet)).explained?.[0]?.reason).toBe('Checked with the till');
		for (const run of [
			(s: World) => s.as(undefined, () => s.enter(-5_000, 22, 23)),
			(s: World) => s.as(someone('usr_1', [], 'storefront'), () => s.enter(-5_000, 22, 23)),
			(s: World) => runWithRequestId('job_1', () => s.enter(-5_000, 22, 23)),
		]) {
			const { s, sheet } = await short();
			await run(s);
			expect((await s.sheetNow(sheet)).explained?.map((row) => row.reason)).toEqual([null]);
			expect(await statusOf(s, sheet)).toEqual(['difference', 3_000]);
		}
		expect(currentRequest()).toBeUndefined();
	});
});

describe('a late entry undone or edited', () => {
	it('undone on any day, the difference is there again and nobody is asked', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 7_000);
		const payment = await s.enter(-5_000, 22, 23);
		s.ledger.at = at(25);
		const undone = await s.as(cashier, () => s.ledger.reverse(payment.id, '2026-11-25', 'adm_priya'));
		expect([await statusOf(s, sheet), (await s.sheetNow(sheet)).explained]).toEqual([['difference', -5_000], []]);
		expect(s.repo.lines.at(-1)).toMatchObject({ voucherId: undone.id, sheetId: sheet, enteredOn: '2026-11-25' });
		expect(await s.till()).toEqual({ books: 12_000, expected: 7_000 });
	});

	it('edited, it is the change that counts, and its words alone change nothing', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 7_000);
		const payment = await s.enter(-5_000, 22, 23);
		const words = await s.as(cashier, () =>
			s.ledger.edit(payment.id, { narration: 'Paid Rahim Stores' }, 'adm_priya'),
		);
		expect((await s.sheetNow(sheet)).explained).toMatchObject([{ voucherId: words.id, what: 'Paid Rahim Stores' }]);
		expect(await statusOf(s, sheet)).toEqual(['settled', 0]);
		const lines = words.lines.map((line) => ({
			...line,
			debitPaise: line.debitPaise && rs(4_200),
			creditPaise: line.creditPaise && rs(4_200),
		}));
		await s.as(cashier, () => s.ledger.edit(words.id, { lines }, 'adm_priya'));
		expect(await statusOf(s, sheet)).toEqual(['difference', -800]);
		expect(await s.till()).toEqual({ books: 7_800, expected: 7_000 });
		// All of its lines, the reversals too, are on the sheet that counted its day.
		expect(s.repo.lines.filter((line) => line.enteredOn).map((line) => line.sheetId)).toEqual(Array(5).fill(sheet));
	});

	it('moved to another day, it goes off one sheet and onto the other', async () => {
		const s = world();
		const first = await s.closeDay(21, 12_000, 11_000);
		const second = await s.closeDay(22, 0, 10_000);
		const payment = await s.enter(-1_000, 21, 23);
		expect([await statusOf(s, first), await statusOf(s, second)]).toEqual([
			['settled', 0],
			['difference', -1_000],
		]);
		await s.ledger.edit(payment.id, { date: '2026-11-22' }, 'adm_priya');
		expect([await statusOf(s, first), await statusOf(s, second)]).toEqual([
			['difference', -1_000],
			['settled', 0],
		]);
		expect(await s.till()).toEqual({ books: 11_000, expected: 10_000 });
	});

	it('edited into another box, it goes off this one’s sheet and into the other', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 13_000);
		const receipt = await s.enter(1_000, 22, 23);
		expect(await statusOf(s, sheet)).toEqual(['settled', 0]);
		const lines = receipt.lines.map((line) => ({
			...line,
			ledgerId: line.ledgerId === TILL.ledgerId ? SAFE.ledgerId : line.ledgerId,
		}));
		await s.ledger.edit(receipt.id, { lines }, 'adm_priya');
		expect(await statusOf(s, sheet)).toEqual(['difference', 1_000]);
		expect(await s.till()).toEqual({ books: 12_000, expected: 13_000 });
		// One line in each box: out of the till on the day's sheet, into the safe, which has no sheet of that day.
		expect(s.repo.lines.slice(-2).map((line) => [line.boxId, line.sheetId])).toEqual([
			['till', sheet],
			['safe', null],
		]);
	});

	it('an entry counted on its day and edited without its cash changing leaves the closed sheet alone', async () => {
		const s = world();
		const sheet = await s.closeDay(22, 12_000, 12_000);
		const { version } = await s.sheetNow(sheet);
		s.ledger.at = at(23);
		await s.ledger.edit('jv_1', { narration: 'Another word' }, 'adm_priya');
		expect(await s.sheetNow(sheet)).toMatchObject({ version, status: 'closed' });
		expect((await s.sheetNow(sheet)).explained).toBeUndefined();
		expect(s.repo.lines.slice(-2).map((line) => line.sheetId)).toEqual([null, null]);
	});

	it('an ordinary entry undone goes by the day of its undoing', async () => {
		const s = world();
		const sale = await s.enter(700, 20, 20);
		const sheet = await s.closeDay(22, 12_000, 12_700);
		s.ledger.at = at(23);
		// No sheet counted the 20th. Undone on the 22nd, whose sheet is closed: 700 less went through the till.
		await s.ledger.reverse(sale.id, '2026-11-22', 'adm_priya');
		expect(await statusOf(s, sheet)).toEqual(['difference', 700]);
		// Undone today, before today's sheet is opened: it waits for that one.
		const other = await s.enter(300, 21, 21);
		s.ledger.at = at(23);
		await s.ledger.reverse(other.id, '2026-11-23', 'adm_priya');
		expect(s.repo.lines.at(-1)).toMatchObject({ sheetId: null });
		expect(await statusOf(s, sheet)).toEqual(['difference', 700]);
	});
});
