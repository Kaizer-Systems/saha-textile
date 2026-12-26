import type { CashExplained, CashSettlement, CashSettlementHow, CashSheet } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	cashLeft,
	countedOn,
	expectedWithLate,
	lateCash,
	type LateCash,
	settledAs,
	settlementAnswers,
	settlementsOf,
	suspenseEnded,
	takeLate,
	turnBackLines,
} from '../src/cash/late-cash';
import { shortageAdvanceId, wasGiven } from '../src/payroll/staff-advance';

/** Rupees in paise: every case below is worked in rupees by hand. */
const rs = (rupees: number) => Math.round(rupees * 100);

const settled = (how: CashSettlementHow, over: Partial<CashSettlement> = {}): CashSettlement => ({
	how,
	note: '',
	at: '2026-05-01T05:00:00.000Z',
	by: 'usr_1',
	voucherId: `jv_${how}`,
	recount: null,
	ledgerId: null,
	bankLedgerId: null,
	depositSlip: null,
	depositDate: null,
	staffUserId: null,
	staffName: null,
	repayBy: null,
	policeReport: null,
	insured: false,
	noteDetails: null,
	suspenseUntil: null,
	releaseVoucherId: null,
	...over,
});
type Closed = Pick<
	CashSheet,
	'status' | 'differencePaise' | 'expectedAtClosePaise' | 'explained' | 'settlement' | 'earlierSettlements'
>;
/** The sheet of 29 April: what the books expected at the close, and what was counted. */
const sheet = (expected: number, counted: number, settlement: CashSettlement | null = null): Closed => ({
	status: settlement ? 'settled' : 'difference',
	expectedAtClosePaise: rs(expected),
	differencePaise: rs(counted - expected),
	settlement,
});
const entry = (id: string, net: number): CashExplained => ({
	voucherId: id,
	ref: id.toUpperCase(),
	what: 'Entered late',
	inPaise: net > 0 ? rs(net) : 0,
	outPaise: net < 0 ? rs(-net) : 0,
	enteredOn: '2026-04-30',
	by: 'usr_1',
	reason: null,
});
/** The sheet once a late entry of that many rupees (in is above nothing, out below) is on it, and what it did. */
function enter(on: Closed, id: string, net: number): [Closed, LateCash] {
	const done = lateCash(on, rs(net));
	return [{ ...on, ...done.next, explained: [...(on.explained ?? []), entry(id, net)] }, done];
}
const said = (done: LateCash) => [done.before / 100, done.after / 100, done.fits];

describe('a cash entry of a day whose sheet is closed', () => {
	it('a receipt explains what was over: nothing is left, and the box is expected to hold what was counted', () => {
		// Books 12,000, counted 17,000. The receipt of 5,000 brings the books to 17,000.
		const open = sheet(12_000, 17_000);
		expect(cashLeft(open)).toBe(rs(5_000));
		expect(expectedWithLate(open)).toBe(rs(12_000));
		const [after, done] = enter(open, 'rv_1', 5_000);
		expect(said(done)).toEqual([5_000, 0, true]);
		expect([after.status, cashLeft(after), done.turnedBack]).toEqual(['settled', 0, []]);
		expect(expectedWithLate(after)).toBe(rs(17_000));
	});

	it('two that don’t fit alone come to nothing together: 2,000 short, 5,000 paid out and 3,000 taken in', () => {
		const [paid, first] = enter(sheet(14_000, 12_000), 'pv_1', -5_000);
		expect(said(first)).toEqual([-2_000, 3_000, false]);
		expect([paid.status, cashLeft(paid)]).toEqual(['difference', rs(3_000)]);
		// A recount that finds the box right matches what the payment left of the books: 14,000 less 5,000.
		expect(expectedWithLate(paid)).toBe(rs(9_000));
		const [both, second] = enter(paid, 'rv_1', 3_000);
		expect(said(second)).toEqual([3_000, 0, true]);
		expect([both.status, cashLeft(both), expectedWithLate(both)]).toEqual(['settled', 0, rs(12_000)]);
	});

	it('a part of what was short leaves the rest, and one on the other side makes it larger', () => {
		const [part, done] = enter(sheet(14_000, 12_000), 'pv_1', -500);
		expect(said(done)).toEqual([-2_000, -1_500, true]);
		expect([part.status, cashLeft(part)]).toEqual(['difference', rs(-1_500)]);
		expect(said(lateCash(sheet(14_000, 12_000), rs(100)))).toEqual([-2_000, -2_100, false]);
	});

	it('nothing was short or over: no entry fits, in or out', () => {
		const level: Closed = { ...sheet(12_000, 12_000), status: 'closed' };
		expect(said(lateCash(level, rs(700)))).toEqual([0, -700, false]);
		expect(said(lateCash(level, rs(-700)))).toEqual([0, 700, false]);
		expect(lateCash(level, rs(-700)).next).toEqual({
			status: 'difference',
			settlement: null,
			earlierSettlements: [],
		});
	});
});

describe('a difference a manager had settled already', () => {
	it('written off, then the payment turns up: all of it is turned back before the payment takes the cash', () => {
		const [after, done] = enter(sheet(14_000, 9_000, settled('write_off')), 'pv_1', -5_000);
		expect(said(done)).toEqual([-5_000, 0, true]);
		expect(done.turnedBack.map(({ paise }) => paise)).toEqual([rs(-5_000)]);
		expect(turnBackLines(done.turnedBack, 'led_till')).toEqual([
			{ ledger: { id: 'led_till' }, debitPaise: rs(5_000), creditPaise: 0 },
			{ ledger: { role: 'cash_short_over' }, debitPaise: 0, creditPaise: rs(5_000) },
		]);
		expect([after.status, after.settlement, cashLeft(after)]).toEqual(['settled', null, 0]);
	});

	it('a part explained turns that part back, and the rest stays as it was settled', () => {
		const [after, done] = enter(sheet(14_000, 9_000, settled('write_off')), 'pv_1', -3_000);
		expect(said(done)).toEqual([-5_000, -2_000, true]);
		expect(done.turnedBack.map(({ paise }) => paise)).toEqual([rs(-3_000)]);
		expect([after.status, after.settlement?.answersPaise, cashLeft(after)]).toEqual(['settled', rs(-2_000), 0]);
		// The other 2,000 turn up too.
		const [all, last] = enter(after, 'pv_2', -2_000);
		expect([last.fits, last.turnedBack[0]?.paise, all.settlement]).toEqual([true, rs(-2_000), null]);
	});

	it('more than was written off: the write-off goes back whole, and what is over is open again', () => {
		const [after, done] = enter(sheet(14_000, 12_000, settled('write_off')), 'pv_1', -5_000);
		expect(said(done)).toEqual([-2_000, 3_000, false]);
		expect(done.turnedBack.map(({ paise }) => paise)).toEqual([rs(-2_000)]);
		expect([after.status, after.settlement, cashLeft(after)]).toEqual(['difference', null, rs(3_000)]);
	});

	it('an entry on the other side leaves the settlement whole and opens a difference of its own', () => {
		const [after, done] = enter(sheet(14_000, 9_000, settled('write_off')), 'rv_1', 1_000);
		expect([said(done), done.turnedBack]).toEqual([[-5_000, -6_000, false], []]);
		expect([after.status, after.settlement?.answersPaise, cashLeft(after)]).toEqual([
			'difference',
			undefined,
			rs(-1_000),
		]);
	});

	it('takes the difference back out of where each way had put it', () => {
		const from = (how: CashSettlementHow, over: Partial<CashSettlement> = {}, paise = rs(-100)) =>
			turnBackLines([{ settlement: settled(how, over), paise }], 'led_till').map((line) => [
				line.ledger,
				line.debitPaise,
			]);
		const till = { id: 'led_till' };
		expect(from('theft')).toEqual([
			[till, rs(100)],
			[{ role: 'loss_by_theft' }, 0],
		]);
		expect(from('theft', { insured: true })[1]).toEqual([{ role: 'insurance_claim_receivable' }, 0]);
		expect(from('counterfeit')[1]).toEqual([{ role: 'counterfeit_loss' }, 0]);
		expect(from('auto_accepted')[1]).toEqual([{ role: 'cash_short_over' }, 0]);
		// An excess goes out of the box again: from suspense, or from other income once it was let go there.
		expect(from('excess_suspense', {}, rs(100))).toEqual([
			[{ role: 'cash_over_suspense' }, rs(100)],
			[till, 0],
		]);
		expect(from('excess_suspense', { releaseVoucherId: 'jv_9' }, rs(100))[0]).toEqual([
			{ role: 'other_income' },
			rs(100),
		]);
	});

	it.each([
		'missed_payment_out',
		'banked_not_recorded',
		'cash_found',
		'counting_mistake',
		'recover_from_staff',
	] as const)(
		'settled as %s it had its reason, so an entry finds nothing short, and the settlement stands',
		(how) => {
			const [after, done] = enter(sheet(14_000, 9_000, settled(how)), 'pv_1', -5_000);
			expect([said(done), done.turnedBack]).toEqual([[0, 5_000, false], []]);
			expect([after.status, after.settlement?.how, cashLeft(after)]).toEqual(['difference', how, rs(5_000)]);
		},
	);

	it('settled twice, the last one is turned back first', () => {
		// 5,000 short written off; a receipt of 3,000 opened 3,000 more, which was reported stolen.
		const twice: Closed = {
			...sheet(14_000, 9_000, settled('theft', { answersPaise: rs(-3_000) })),
			explained: [entry('rv_1', 3_000)],
			earlierSettlements: [settled('write_off', { answersPaise: rs(-5_000) })],
		};
		expect(cashLeft(twice)).toBe(0);
		const [after, done] = enter(twice, 'pv_1', -4_000);
		expect(said(done)).toEqual([-8_000, -4_000, true]);
		expect(done.turnedBack.map(({ settlement, paise }) => [settlement.how, paise])).toEqual([
			['write_off', rs(-1_000)],
			['theft', rs(-3_000)],
		]);
		expect([after.status, after.settlement?.how, after.settlement?.answersPaise]).toEqual([
			'settled',
			'write_off',
			rs(-4_000),
		]);
		expect([after.earlierSettlements, cashLeft(after)]).toEqual([[], 0]);
	});

	it('one whose entry a person turned round has nothing to turn back', () => {
		const done = lateCash(sheet(14_000, 9_000, settled('write_off')), rs(-3_000), new Set(['jv_write_off']));
		expect([said(done), done.turnedBack]).toEqual([[-5_000, -2_000, true], []]);
		expect(done.next).toMatchObject({ status: 'difference', settlement: null });
		// One that posted nothing is never asked about.
		const none = lateCash(
			sheet(14_000, 9_000, settled('write_off', { voucherId: null })),
			rs(-5_000),
			new Set(['x']),
		);
		expect(none.turnedBack).toHaveLength(1);
	});
});

describe('an entry that explained a difference, undone or edited', () => {
	it('undone, the difference is there again; edited, the change is what counts', () => {
		const [explained] = enter(sheet(14_000, 9_000), 'pv_1', -5_000);
		// Undone: the payment's 5,000 come back in.
		const undone = lateCash(explained, rs(5_000));
		expect(said(undone)).toEqual([0, -5_000, false]);
		expect(cashLeft({ ...explained, ...undone.next, explained: [] })).toBe(rs(-5_000));
		// Edited to 4,500: 500 less went out.
		const edited = lateCash(explained, rs(500));
		expect(cashLeft({ ...explained, ...edited.next, explained: [entry('pv_2', -4_500)] })).toBe(rs(-500));
	});
});

describe('what one press does to a closed sheet', () => {
	const on = (sheetNow: Closed, undoes: string | null, adds: CashExplained[], reversed?: ReadonlySet<string>) => {
		const taken = takeLate(sheetNow, { undoes, adds }, reversed);
		if (!taken) throw new Error('the sheet should have changed');
		return taken;
	};
	const rows = (closed: Closed) => (closed.explained ?? []).map((row) => [row.voucherId, row.reason]);

	it('an entry that fits is added; the next one is judged on what is left', () => {
		const first = on(sheet(14_000, 9_000), null, [entry('pv_1', -3_000)]);
		expect([first.before, first.after, first.fits]).toEqual([rs(-5_000), rs(-2_000), true]);
		const second = on(first.sheet, null, [entry('pv_2', -2_500)]);
		expect([second.before, second.after, second.fits]).toEqual([rs(-2_000), rs(500), false]);
		expect(rows(second.sheet)).toEqual([
			['pv_1', null],
			['pv_2', null],
		]);
		expect([second.sheet.status, cashLeft(second.sheet)]).toEqual(['difference', rs(500)]);
	});

	it('an entry undone goes off, and nobody is asked: the difference is there as it was counted', () => {
		const first = on(sheet(14_000, 9_000), null, [entry('pv_1', -5_000)]);
		const undone = on(first.sheet, 'pv_1', []);
		expect([undone.fits, undone.after, undone.turnedBack]).toEqual([true, rs(-5_000), []]);
		expect([rows(undone.sheet), undone.sheet.status, cashLeft(undone.sheet)]).toEqual([
			[],
			'difference',
			rs(-5_000),
		]);
	});

	it('undone after a manager had written off what it left: that goes back too', () => {
		// Nothing was short. A receipt went on with a reason and left 3,000 short, which was written off.
		const level: Closed = { ...sheet(12_000, 12_000), status: 'closed' };
		const short = on(level, null, [entry('rv_1', 3_000)]).sheet;
		expect(cashLeft(short)).toBe(rs(-3_000));
		const off: Closed = {
			...short,
			status: 'settled',
			settlement: settled('write_off', { answersPaise: rs(-3_000) }),
		};
		const undone = on(off, 'rv_1', []);
		expect(undone.turnedBack.map(({ paise }) => paise)).toEqual([rs(-3_000)]);
		expect([undone.sheet.status, undone.sheet.settlement, cashLeft(undone.sheet)]).toEqual(['settled', null, 0]);
	});

	it('an edited entry takes its old place and is judged as if the old one had never been there', () => {
		const first = on(sheet(14_000, 9_000), null, [entry('pv_1', -5_000)]).sheet;
		const both = on(first, null, [entry('rv_9', 100)]).sheet;
		const edited = on(both, 'pv_1', [entry('pv_2', -4_000)]);
		// Without the old one 5,100 were short, with the new one 1,100.
		expect([edited.before, edited.after, edited.fits]).toEqual([rs(-5_100), rs(-1_100), true]);
		expect(rows(edited.sheet).map(([id]) => id)).toEqual(['pv_2', 'rv_9']);
		expect(cashLeft(edited.sheet)).toBe(rs(-1_100));
		expect(on(first, 'pv_1', [entry('pv_2', -5_200)]).fits).toBe(false);
	});

	it('edited in its words alone it keeps its reason, and what a manager settled since stands', () => {
		const level: Closed = { ...sheet(12_000, 12_000), status: 'closed' };
		const over = on(level, null, [{ ...entry('pv_1', -3_000), reason: 'Paid from the drawer' }]).sheet;
		const kept: Closed = {
			...over,
			status: 'settled',
			settlement: settled('excess_suspense', { answersPaise: rs(3_000) }),
		};
		const edited = on(kept, 'pv_1', [entry('pv_2', -3_000)]);
		expect([edited.fits, edited.turnedBack, rows(edited.sheet)]).toEqual([
			true,
			[],
			[['pv_2', 'Paid from the drawer']],
		]);
		expect([edited.sheet.status, edited.sheet.settlement?.how]).toEqual(['settled', 'excess_suspense']);
		// One that fitted had no reason, and has none after either.
		const fitted = on(sheet(14_000, 9_000), null, [entry('pv_1', -5_000)]).sheet;
		expect(on(fitted, 'pv_1', [entry('pv_2', -5_000)]).sheet.explained).toMatchObject([
			{ voucherId: 'pv_2', reason: null },
		]);
	});

	it('an entry that wasn’t on it and moves nothing leaves it alone', () => {
		expect(takeLate(sheet(14_000, 9_000), { undoes: null, adds: [entry('a', 500), entry('b', -500)] })).toBeNull();
		expect(takeLate(sheet(14_000, 9_000), { undoes: 'pv_7', adds: [] })).toBeNull();
	});
});

describe('a sheet settled more than once', () => {
	it('lists its settlements oldest first, each answering for its own part', () => {
		const first = settled('write_off', { answersPaise: rs(-2_000) });
		const last = settled('theft');
		expect(settlementsOf({ settlement: last, earlierSettlements: [first] })).toEqual([first, last]);
		expect(settlementsOf({ settlement: null })).toEqual([]);
		expect(settlementAnswers({ differencePaise: rs(-5_000) }, first)).toBe(rs(-2_000));
		expect(settlementAnswers({ differencePaise: rs(-5_000) }, last)).toBe(rs(-5_000));
	});

	it('each settlement has a key of its own once a late entry changed the sheet', () => {
		expect(settledAs({ id: 'sh_1', version: 3 })).toBe('sh_1');
		const again = settledAs({ id: 'sh_1', version: 5, explained: [] });
		expect(again).toBe('sh_1:5');
		// The shortage's advance follows it, and is still told from one given by hand.
		expect(shortageAdvanceId(again)).toBe('adv_short_sh_1:5');
		expect(wasGiven({ id: shortageAdvanceId(again) })).toBe(false);
	});

	it('an excess in suspense ends on its day, once', () => {
		const held = settled('excess_suspense', { suspenseUntil: '2026-05-10' });
		expect(suspenseEnded(held, '2026-05-09')).toBe(false);
		expect(suspenseEnded(held, '2026-05-10')).toBe(true);
		expect(suspenseEnded({ ...held, releaseVoucherId: 'jv_1' }, '2026-05-10')).toBe(false);
		expect(suspenseEnded({ ...held, suspenseUntil: null }, '2026-05-10')).toBe(false);
		expect(suspenseEnded(settled('write_off'), '2026-05-10')).toBe(false);
	});
});

describe('the sheet a day’s cash was counted on', () => {
	const closed = (date: string, closedAt: string) => ({ status: 'closed' as const, date, closedAt });

	it('is the day’s own, or an earlier one that was left open past it', () => {
		// Closed at 9 pm on the 29th in India.
		const own = closed('2026-04-29', '2026-04-29T15:30:00.000Z');
		expect([countedOn(own, '2026-04-29'), countedOn(own, '2026-04-30'), countedOn(own, '2026-04-28')]).toEqual([
			true,
			false,
			false,
		]);
		// Opened on the 27th and closed at 00:30 on the 30th in India: it counted the 28th and the 29th too.
		const long = closed('2026-04-27', '2026-04-29T19:00:00.000Z');
		expect(['2026-04-28', '2026-04-29', '2026-04-30'].map((day) => countedOn(long, day))).toEqual([
			true,
			true,
			false,
		]);
	});

	it('is none while it is open', () => {
		expect(countedOn({ status: 'open', date: '2026-04-29', closedAt: null }, '2026-04-29')).toBe(false);
	});
});
