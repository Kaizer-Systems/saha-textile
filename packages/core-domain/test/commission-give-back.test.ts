import type { CommissionEntry, Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	entriesOfPresentSalesman,
	levelCommission,
	minusLinesOf,
	salesmanChangedAt,
	takeFromEntries,
} from '../src/commission/index';

/**
 * A credit note undone on a bill that changed hands: whose entries they are, and how the present salesman's are brought
 * to what the bill earns now. Two pieces of ₹1,000 at 5% earn ₹100; the note took one of them.
 */

const NOTE = 'cn_1';
const entry = (over: Partial<CommissionEntry> = {}): CommissionEntry => ({
	id: 'ce_1',
	kind: 'earned',
	key: 'earn:change:sc_1:cotton:each',
	employeeId: 'emp_bijoy',
	employeeName: 'Bijoy Das',
	employeeCode: 'E002',
	locationId: 'loc_mad',
	orderId: 'ord_1',
	orderNumber: 'ST-2611-000001',
	invoiceId: 'ti_1',
	invoiceNumber: 'TI/26-27/000381',
	lineId: 'cotton',
	stepId: 'each',
	itemTitle: 'Cotton saree',
	saleDate: '2026-11-02',
	taxableINR: 1_000,
	amountINR: 50,
	earnedINR: 50,
	ruleSetId: 'crs_1',
	ruleSetName: 'Shop',
	ruleSetVersion: 1,
	trace: null,
	saleFacts: null,
	payDate: '2026-11-09',
	paidMonth: null,
	paidRunId: null,
	cuts: [],
	takesBack: null,
	recovered: [],
	status: 'open',
	writtenOffBy: null,
	createdAt: '2026-11-05T08:00:00.000Z',
	createdBy: null,
	version: 0,
	...over,
});
const cut = (creditNoteId: string, amountINR: number): CommissionEntry['cuts'][number] => ({
	at: '2026-11-06T08:00:00.000Z',
	by: null,
	amountINR,
	creditNoteId,
	creditNoteNumber: null,
	reason: 'return',
});
const minus = (over: Partial<CommissionEntry> = {}, creditNoteId = NOTE): CommissionEntry =>
	entry({
		id: 'ce_back',
		kind: 'takeBack',
		amountINR: -50,
		earnedINR: -50,
		takesBack: { entryId: 'ce_1', creditNoteId, creditNoteNumber: null, reason: 'return', paidMonth: '2026-11' },
		...over,
	});
/** The bill worked out with both pieces: ₹100 on ₹2,000. */
const now = (over: Partial<CommissionEntry> = {}): CommissionEntry =>
	entry({
		id: 'ce_new',
		key: 'earn:restore:cn_1:cotton:each',
		taxableINR: 2_000,
		amountINR: 100,
		earnedINR: 100,
		...over,
	});
const paid = { paidMonth: '2026-11', paidRunId: 'pay_1' };
const NONE = { save: [], fresh: [], back: [], paise: 0 };

describe('whose entries they are', () => {
	const changed = (at: string) => ({ at, by: null, byName: null, kind: 'salesman' as const });
	const order = (history: unknown[], employeeId: string | null = 'emp_bijoy') =>
		({ history, salesman: employeeId && { employeeId } }) as unknown as Pick<Order, 'history' | 'salesman'>;

	it('reads the last change of salesman from the order’s history, whatever was written after it', () => {
		expect(salesmanChangedAt(order([{ at: '2026-11-02T00:00:00.000Z', kind: 'created' }]))).toBeNull();
		const history = [
			changed('2026-11-04T00:00:00.000Z'),
			changed('2026-11-05T00:00:00.000Z'),
			{ at: '2026-11-06T00:00:00.000Z', kind: 'comment' },
		];
		expect(salesmanChangedAt(order(history))).toBe('2026-11-05T00:00:00.000Z');
	});

	it('takes the present salesman’s own, and of someone put back on the bill only those since then', () => {
		const before = entry({ id: 'before', createdAt: '2026-11-02T06:30:00.000Z' });
		const since = entry({ id: 'since' });
		const other = entry({ id: 'other', employeeId: 'emp_asha' });
		const all = [before, since, other];
		expect(entriesOfPresentSalesman(order([]), all).map((e) => e.id)).toEqual(['before', 'since']);
		const backOn = order([changed('2026-11-04T00:00:00.000Z'), changed(since.createdAt)]);
		expect(entriesOfPresentSalesman(backOn, all).map((e) => e.id)).toEqual(['since']);
		expect(entriesOfPresentSalesman(order([], null), all)).toEqual([]);
	});
});

describe('an entry not yet paid', () => {
	it('is worked again as it stands: the whole line, its rule and its pay date', () => {
		const later = now({ payDate: '2026-12-02', trace: { percent: 5 } as CommissionEntry['trace'] });
		expect(levelCommission([entry()], [later], NOTE)).toEqual({
			...NONE,
			save: [
				entry({ taxableINR: 2_000, amountINR: 100, earnedINR: 100, payDate: '2026-12-02', trace: later.trace }),
			],
			paise: 5_000,
		});
	});

	it('loses the undone note’s cut and keeps another’s, with what it earned before that one', () => {
		const held = entry({ taxableINR: 3_000, earnedINR: 150, cuts: [cut(NOTE, 50), cut('cn_2', 50)] });
		expect(levelCommission([held], [now()], NOTE).save).toEqual([
			{ ...held, amountINR: 100, earnedINR: 150, cuts: [cut('cn_2', 50)] },
		]);
	});

	it('opens again when it had been cut to nothing, and closes when it is cut to nothing now', () => {
		const gone = entry({ amountINR: 0, status: 'cancelled', cuts: [cut(NOTE, 50)] });
		expect(levelCommission([gone], [now()], NOTE).save).toMatchObject([{ status: 'open', amountINR: 100 }]);
		const nothing = now({ amountINR: 0 });
		const other = entry({ cuts: [cut('cn_2', 50)] });
		expect(levelCommission([other], [nothing], NOTE)).toMatchObject({
			save: [{ status: 'cancelled', amountINR: 0 }],
			paise: -5_000,
		});
		// With no cut left it simply earns nothing: it still counts as a sale.
		expect(levelCommission([entry()], [nothing], NOTE).save).toMatchObject([{ status: 'open', earnedINR: 0 }]);
	});

	it('is left alone when it already earns what the line earns', () => {
		const right = entry({ taxableINR: 2_000, amountINR: 100, earnedINR: 100 });
		expect(levelCommission([right], [now()], NOTE)).toEqual(NONE);
	});
});

describe('an entry already paid', () => {
	it('stays, and what is missing becomes a new entry with the taxable value it does not show', () => {
		expect(levelCommission([entry(paid)], [now()], NOTE)).toEqual({
			...NONE,
			fresh: [now({ taxableINR: 1_000, amountINR: 50, earnedINR: 50 })],
			paise: 5_000,
		});
	});

	it('is brought up by the entry made for it before, while that one is unpaid', () => {
		const second = entry({ id: 'ce_2', amountINR: 20, earnedINR: 20, taxableINR: 400 });
		expect(levelCommission([entry(paid), second], [now()], NOTE)).toEqual({
			...NONE,
			save: [{ ...second, taxableINR: 1_000, amountINR: 50, earnedINR: 50 }],
			paise: 3_000,
		});
	});

	const whole = entry({ ...paid, taxableINR: 2_000, amountINR: 100, earnedINR: 100 });

	it('has the note’s own minus line dropped first, as far as payroll has not recovered it', () => {
		expect(levelCommission([whole, minus()], [now()], NOTE)).toEqual({
			...NONE,
			save: [minus({ status: 'cancelled' })],
			paise: 5_000,
		});
		const partly = minus({ recovered: [{ month: '2026-12', amountINR: 20, runId: 'pay_2' }] });
		expect(levelCommission([whole, partly], [now()], NOTE)).toEqual({
			...NONE,
			save: [{ ...partly, amountINR: -20 }],
			fresh: [now({ taxableINR: 0, amountINR: 20, earnedINR: 20 })],
			paise: 5_000,
		});
	});

	it('gets nothing again for what was written off: that money stayed with them', () => {
		expect(levelCommission([whole, minus({ status: 'writtenOff' })], [now()], NOTE)).toEqual({
			...NONE,
			save: [minus({ status: 'cancelled' })],
		});
	});

	it('keeps another note’s minus line, and this one’s where the line earns no more than it holds', () => {
		const other = minus({ id: 'ce_other' }, 'cn_2');
		// Three pieces paid, two taken back: with the note undone the line earns ₹100 again, and cn_2 stays.
		const three = entry({ ...paid, taxableINR: 3_000, amountINR: 150, earnedINR: 150 });
		expect(levelCommission([three, minus(), other], [now()], NOTE)).toEqual({
			...NONE,
			save: [minus({ status: 'cancelled' })],
			paise: 5_000,
		});
		expect(levelCommission([three, minus(), other], [now({ amountINR: 50 })], NOTE)).toEqual(NONE);
	});

	it('gives back what the line no longer earns, shared over the entries paid for it', () => {
		const two = entry({ ...paid, id: 'ce_2' });
		const level = levelCommission([entry(paid), two], [now({ amountINR: 70 })], NOTE);
		expect(level).toMatchObject({ save: [], fresh: [], paise: 0 });
		expect(level.back.map((item) => [item.entry.id, item.amountINR, item.paid])).toEqual([
			['ce_1', 15, true],
			['ce_2', 15, true],
		]);
	});
});

describe('a line the salesman has no entry for', () => {
	it('gets one, even when it earns nothing: it counts in their sales of the month', () => {
		expect(levelCommission([], [now()], NOTE)).toEqual({ ...NONE, fresh: [now()], paise: 10_000 });
		const nothing = now({ amountINR: 0, earnedINR: 0 });
		expect(levelCommission([], [nothing], NOTE)).toEqual({ ...NONE, fresh: [nothing] });
	});
});

describe('taking an amount from some entries', () => {
	it('shares it by what each still earns after its own minus lines', () => {
		const all = [entry(), entry({ id: 'ce_2', amountINR: 100 }), minus({ amountINR: -30 })];
		expect(minusLinesOf(all, 'ce_1')).toHaveLength(1);
		expect(minusLinesOf([minus({ status: 'cancelled' })], 'ce_1')).toEqual([]);
		// ₹20 left on the first, ₹100 on the second: ₹12 is shared as ₹2 and ₹10.
		const items = takeFromEntries(all, all.slice(0, 2), 12);
		expect(items.map((item) => [item.entry.id, item.amountINR, item.paid])).toEqual([
			['ce_1', 2, false],
			['ce_2', 10, false],
		]);
	});
});
