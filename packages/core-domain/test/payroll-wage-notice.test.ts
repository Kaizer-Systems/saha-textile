import { describe, expect, it } from 'vitest';

import type { SalaryStructure } from '../src/payroll/payroll-rules';
import { wagesInForce, type MinimumWages } from '../src/payroll/salary-revision';
import { belowNotice, wagesWithNotices, type NoticedPerson } from '../src/payroll/wage-notice';

/**
 * The brief's own example (answered 26 Dec 2026): a notice of 20 Feb 2027 raises the least pay from ₹10,000 to ₹10,400
 * from 1 January, and January is already paid.
 */
const r = (rupees: number) => rupees * 100;
const pay = (basic: number, more: Partial<SalaryStructure> = {}): SalaryStructure => ({
	basic: r(basic),
	da: 0,
	hra: 0,
	special: 0,
	conveyance: 0,
	other: 0,
	...more,
});
const BEFORE: MinimumWages = { from: '2026-07-01', levels: { unskilled: r(10_000), skilled: r(12_000) } };
const WAGES = wagesWithNotices([BEFORE], [{ from: '2027-01-01', levels: { unskilled: r(10_400) } }]);
const NOTICE = { from: '2027-01-01', wages: WAGES, nextMonth: '2027-02' };
const month = (name: string, paidDays: number, daysInMonth: number) => ({ month: name, paidDays, daysInMonth });
const JANUARY = month('2027-01', 31, 31);
const person = (more: Partial<NoticedPerson> = {}): NoticedPerson => ({
	level: 'unskilled',
	structure: pay(10_000),
	history: [],
	joinedOn: '2025-06-01',
	leftOn: null,
	paid: [month('2026-12', 31, 31), JANUARY],
	...more,
});

describe('a notice beside the dated rules', () => {
	it('starts on its own day, and a level it leaves out or gives as nothing keeps its figure', () => {
		expect(WAGES).toEqual([BEFORE, { from: '2027-01-01', levels: { unskilled: r(10_400), skilled: r(12_000) } }]);
		expect(
			wagesWithNotices([BEFORE], [{ from: '2027-01-01', levels: { unskilled: r(10_400), skilled: 0 } }]),
		).toEqual(WAGES);
		expect(wagesInForce(WAGES, '2026-12-31')).toEqual(BEFORE);
		expect(wagesInForce(WAGES, '2026-06-30')).toBeUndefined();
	});

	it('takes the place of the wages that start the same day, and stands alone in a State that had none', () => {
		const two = [
			{ from: '2027-07-01', levels: { unskilled: r(10_900) } },
			{ from: '2026-07-01', levels: { unskilled: r(10_100) } },
		];
		expect(wagesWithNotices([BEFORE], two)).toEqual([
			{ from: '2026-07-01', levels: { unskilled: r(10_100), skilled: r(12_000) } },
			{ from: '2027-07-01', levels: { unskilled: r(10_900), skilled: r(12_000) } },
		]);
		expect(wagesWithNotices(undefined, [two[1] as MinimumWages])).toEqual([two[1]]);
		expect(wagesWithNotices(undefined, [])).toEqual([]);
	});
});

describe('who is below a notice', () => {
	it('raises Basic by ₹400 from 1 January; January goes with the next pay, so nothing is left to pay by hand', () => {
		expect(belowNotice(person(), NOTICE)).toEqual({
			nowPaise: r(10_000),
			leastPaise: r(10_400),
			raise: { from: '2027-01-01', structure: pay(10_400), morePaise: r(400) },
			byHand: null,
		});
	});

	it('counts Basic and DA together and leaves the other heads alone', () => {
		const found = belowNotice(person({ structure: pay(8_000, { da: r(2_100), hra: r(5_000) }) }), NOTICE);
		expect(found?.nowPaise).toBe(r(10_100));
		expect(found?.raise?.structure).toEqual(pay(8_300, { da: r(2_100), hra: r(5_000) }));
	});

	it('finds nobody at the least pay or above, or at a skill level without a figure', () => {
		expect(belowNotice(person({ structure: pay(10_400) }), NOTICE)).toBeNull();
		expect(belowNotice(person({ level: 'highly_skilled' }), NOTICE)).toBeNull();
	});

	it('gives somebody who left since what January owes, by hand: 10 days of 31 at ₹10,400 less at ₹10,000', () => {
		// ₹10,400 × 10/31 = ₹3,354.84, paid ₹3,355; ₹10,000 × 10/31 = ₹3,225.81, paid ₹3,226: ₹129.
		const left = person({ leftOn: '2027-01-10', paid: [month('2027-01', 10, 31)] });
		expect(belowNotice(left, NOTICE)).toEqual({
			nowPaise: r(10_000),
			leastPaise: r(10_400),
			raise: null,
			byHand: { why: 'left', on: '2027-01-10', months: ['2027-01'], paise: r(129) },
		});
		// Gone before the notice's day, or without a paid month since: nothing is owed.
		expect(belowNotice(person({ leftOn: '2026-12-31', paid: [] }), NOTICE)).toBeNull();
	});

	it('still raises somebody whose last days are in a month not paid yet', () => {
		expect(belowNotice(person({ leftOn: '2027-02-12' }), NOTICE)?.raise?.from).toBe('2027-01-01');
		// Before any run, only the last day itself counts.
		expect(
			belowNotice(person({ leftOn: '2027-01-05', paid: [] }), { ...NOTICE, nextMonth: null })?.raise,
		).toBeTruthy();
	});

	it('raises somebody who joined since from their second day: their first month is paid whole on it', () => {
		const joined = person({ joinedOn: '2027-01-15', paid: [month('2027-01', 17, 31)] });
		expect(belowNotice(joined, NOTICE)).toMatchObject({ raise: { from: '2027-01-16' }, byHand: null });
	});

	it('leaves the months before a later pay change to be paid by hand', () => {
		const history = [
			{ from: '2025-06-01', structure: pay(10_000) },
			{ from: '2027-02-01', structure: pay(10_500) },
		];
		const since = person({
			structure: pay(10_500),
			history,
			paid: [month('2027-02', 28, 28), JANUARY],
		});
		const march = { ...NOTICE, nextMonth: '2027-03' };
		expect(belowNotice(since, march)).toMatchObject({
			raise: null,
			byHand: { why: 'changed', on: '2027-02-01', months: ['2027-01'], paise: r(400) },
		});
		// Changed, and still ₹200 short: raised from the day after, with January by hand.
		const short = {
			...since,
			structure: pay(10_200),
			history: [history[0], { from: '2027-02-01', structure: pay(10_200) }],
		};
		expect(belowNotice(short as NoticedPerson, march)).toMatchObject({
			raise: { from: '2027-02-02', morePaise: r(200) },
			byHand: { why: 'changed', months: ['2027-01'], paise: r(400) },
		});
	});

	it('counts until the State’s next wages, and lists the months in their order', () => {
		const later = wagesWithNotices(WAGES, [{ from: '2027-03-01', levels: { unskilled: r(11_000) } }]);
		const left = person({
			leftOn: '2027-03-31',
			paid: [month('2027-03', 31, 31), month('2027-02', 28, 28), JANUARY],
		});
		expect(belowNotice(left, { from: '2027-01-01', wages: later, nextMonth: '2027-04' })?.byHand).toEqual({
			why: 'left',
			on: '2027-03-31',
			months: ['2027-01', '2027-02'],
			paise: r(800),
		});
	});
});
