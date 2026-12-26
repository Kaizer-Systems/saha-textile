import { describe, expect, it } from 'vitest';

import type { SalaryStructure } from '../src/payroll/payroll-rules';
import {
	arrears,
	arrearsDue,
	breakup,
	extraDayTopUps,
	payChangeUsedIn,
	payInsideMonth,
	toppedUpBy,
	minimumWageShortfall,
	revisedCtc,
	structureFromCtc,
	structureOn,
	typedOver,
	type CtcComponent,
	type EmployerCost,
} from '../src/payroll/salary-revision';

/** Brief 26 SR1-SR4: the brief's own example, Priya at ₹3,60,000 a year, then revised by 8%. */
const r = (rupees: number) => rupees * 100;
const STORE_STAFF: CtcComponent[] = [
	{ head: 'special', how: 'rest', value: 0 },
	{ head: 'hra', how: 'percent_basic', value: 40 },
	{ head: 'conveyance', how: 'fixed', value: r(1_600) },
	{ head: 'da', how: 'percent_basic', value: 10 },
	{ head: 'basic', how: 'percent', value: 45 },
];
/** PF 12% of code wages up to ₹15,000, gratuity 15/26 of Basic a year, whole rupees. */
const cost: EmployerCost = (s) =>
	Math.round((Math.min(s.basic + s.da + s.special, r(15_000)) * 12) / 100 / 100) * 100 +
	Math.round((s.basic * 15) / 26 / 12 / 100) * 100;

describe('a structure from the CTC (SR1)', () => {
	it('splits the brief’s ₹30,000 a month: Basic, the heads on Basic, the fixed ones, then the rest', () => {
		const split = structureFromCtc(STORE_STAFF, r(30_000), cost);
		expect(split.structure).toEqual({
			basic: r(13_500),
			da: r(1_350),
			hra: r(5_400),
			conveyance: r(1_600),
			special: r(5_701),
			other: 0,
		});
		expect([split.grossPaise, split.employerPaise, split.fits]).toEqual([r(27_551), r(2_449), true]);
	});

	it('settles the rest when the employer’s share moves with it (PF under its ceiling)', () => {
		const split = structureFromCtc(STORE_STAFF, r(12_000), cost);
		expect(split.structure.basic + split.structure.da + split.structure.special).toBeLessThan(r(15_000));
		expect(split.grossPaise + split.employerPaise).toBe(r(12_000));
	});

	it('refuses a structure whose other heads take more than the CTC, and needs no rest', () => {
		const over = structureFromCtc(
			[...STORE_STAFF, { head: 'other', how: 'fixed', value: r(40_000) }],
			r(30_000),
			cost,
		);
		expect([over.fits, over.structure.special]).toEqual([false, 0]);
		const fixed = structureFromCtc([{ head: 'basic', how: 'percent', value: 50 }], r(30_000), () => 0);
		expect(fixed).toMatchObject({ grossPaise: r(15_000), fits: true });
	});
});

describe('revising one person (SR2)', () => {
	const now = structureFromCtc(STORE_STAFF, r(30_000), cost).structure;

	it('gives the same heads by 8% and by a new CTC of ₹3,88,800, as the brief draws', () => {
		const byPct = revisedCtc(r(30_000), { kind: 'percent', pct: 8 }, cost);
		const byCtc = revisedCtc(r(30_000), { kind: 'ctc', yearPaise: r(388_800) }, cost);
		expect([byPct, byCtc]).toEqual([r(32_400), r(32_400)]);
		const next = structureFromCtc(STORE_STAFF, byPct, cost);
		expect(next.structure).toMatchObject({ basic: r(14_580), da: r(1_458), hra: r(5_832), special: r(6_429) });
		expect(next.employerPaise).toBe(r(2_501));
		expect(breakup(now, next.structure)).toEqual([
			{ head: 'basic', now: r(13_500), next: r(14_580), change: r(1_080) },
			{ head: 'da', now: r(1_350), next: r(1_458), change: r(108) },
			{ head: 'hra', now: r(5_400), next: r(5_832), change: r(432) },
			{ head: 'conveyance', now: r(1_600), next: r(1_600), change: 0 },
			{ head: 'special', now: r(5_701), next: r(6_429), change: r(728) },
		]);
	});

	it('takes an amount a month, a decrease, or the heads typed with the CTC following', () => {
		expect(revisedCtc(r(30_000), { kind: 'amount', monthPaise: r(1_500) }, cost)).toBe(r(31_500));
		expect(revisedCtc(r(30_000), { kind: 'percent', pct: -5 }, cost)).toBe(r(28_500));
		expect(revisedCtc(r(30_000), { kind: 'heads', structure: now }, cost)).toBe(r(30_000));
	});

	it('moves the rest to keep a locked CTC when a head is typed over, or lets the CTC follow', () => {
		const lock = { ctcPaise: r(30_000), rest: 'special' as const };
		const locked = typedOver(now, 'hra', r(6_000), lock, cost);
		expect(locked.structure).toMatchObject({ hra: r(6_000), special: r(5_101) });
		expect(locked.grossPaise + locked.employerPaise).toBe(r(30_000));
		const free = typedOver(now, 'hra', r(6_000), null, cost);
		expect(free.grossPaise + free.employerPaise).toBe(r(30_600));
		expect(typedOver(now, 'special', r(6_000), lock, cost).structure.special).toBe(r(6_000));
	});
});

describe('arrears and the minimum wage (SR4)', () => {
	const old: SalaryStructure = {
		basic: r(13_500),
		da: r(1_350),
		hra: r(5_400),
		conveyance: r(1_600),
		special: r(5_701),
		other: 0,
	};
	const next: SalaryStructure = { ...old, basic: r(14_580), da: r(1_458), hra: r(5_832), special: r(6_429) };

	it('pays the difference for the days paid in each month already paid, naming the months', () => {
		const due = arrears(old, next, [
			{ month: '2026-09', paidDays: 30, daysInMonth: 30 },
			{ month: '2026-10', paidDays: 31, daysInMonth: 31 },
			{ month: '2026-11', paidDays: 15, daysInMonth: 30 },
			{ month: '2026-12', paidDays: 0, daysInMonth: 31 },
		]);
		expect(due).toEqual({ paise: r(2_348) * 2 + r(1_174), months: ['2026-09', '2026-10', '2026-11'] });
		// Runs read newest first still name the months oldest first (owner, 5 Dec 2026).
		expect(
			arrears(old, next, [
				{ month: '2026-10', paidDays: 31, daysInMonth: 31 },
				{ month: '2026-09', paidDays: 30, daysInMonth: 30 },
			]).months,
		).toEqual(['2026-09', '2026-10']);
	});

	it('finds basic and DA under the State’s minimum for the skill level in force, and checks nothing without one', () => {
		const wages = [
			{ from: '2026-01-01', levels: { unskilled: r(10_000), skilled: r(16_000) } },
			{ from: '2026-07-01', levels: { unskilled: r(10_500), skilled: r(15_500) } },
			{ from: '2027-01-01', levels: { skilled: r(18_000) } },
		];
		expect(minimumWageShortfall(old, 'skilled', wages, '2026-11-30')).toBe(r(650));
		expect(minimumWageShortfall(old, 'unskilled', wages, '2026-11-30')).toBe(0);
		expect(minimumWageShortfall(old, 'semi_skilled', wages, '2026-11-30')).toBe(0);
		expect(minimumWageShortfall(old, null, wages, '2026-11-30')).toBe(0);
		expect(minimumWageShortfall(old, 'skilled', undefined, '2026-11-30')).toBe(0);
		expect(minimumWageShortfall(old, 'skilled', wages, '2025-12-31')).toBe(0);
	});
});

describe('the structure in force, and arrears paid in a later month (SR2, SR4)', () => {
	const v1: SalaryStructure = { basic: r(10_000), da: 0, hra: r(4_000), conveyance: 0, special: r(6_000), other: 0 };
	const v2: SalaryStructure = { ...v1, basic: r(11_000), special: r(6_600) };
	const now: SalaryStructure = { ...v2, other: r(100) };
	const history = [
		{ from: '2025-01-01', structure: v1 },
		{ from: '2026-09-01', structure: v2 },
	];

	it('takes the version from on or before the day, the latest as the person stands, the first before them all', () => {
		expect(structureOn(now, undefined, '2026-10-31')).toBe(now);
		expect(structureOn(now, [], '2026-10-31')).toBe(now);
		expect(structureOn(now, history, '2026-08-31')).toBe(v1);
		expect(structureOn(now, history, '2026-09-30')).toBe(now);
		expect(structureOn(now, history, '2024-12-31')).toBe(v1);
	});

	it('owes the difference for each month paid on the old structure since the revision, once', () => {
		const months = [
			{ month: '2026-08', paidDays: 31, daysInMonth: 31, paidPaise: r(20_000), paidPfWagesPaise: r(10_000) },
			{ month: '2026-09', paidDays: 30, daysInMonth: 30, paidPaise: r(20_000), paidPfWagesPaise: r(10_000) },
			{ month: '2026-10', paidDays: 15, daysInMonth: 31, paidPaise: 967_742, paidPfWagesPaise: 483_871 },
			{ month: '2026-11', paidDays: 0, daysInMonth: 0, paidPaise: 0, paidPfWagesPaise: 0 },
		];
		const due = arrearsDue({
			since: '2026-09-01',
			months,
			dueOn: (m) => (m >= '2026-09' ? v2 : v1),
			pfHeads: ['basic', 'da'],
			arrearsPaid: (m) => (m === '2026-10' ? r(500) : 0),
		});
		// September: ₹21,600 due, ₹20,000 paid; October: 15 of 31 days of ₹21,600 in whole rupees as the run pays it
		// (₹10,452), less what was paid and ₹500.
		expect(due.byMonth).toEqual([
			{ month: '2026-09', paise: r(1_600) },
			{ month: '2026-10', paise: r(10_452) - 967_742 - r(500) },
		]);
		expect(due.paise).toBe(r(1_600) + r(10_452) - 967_742 - r(500));
		// Months read newest first come out oldest first, so the payslip names them in order.
		expect(
			arrearsDue({
				since: '2026-09-01',
				months: [...months].reverse(),
				dueOn: (m) => (m >= '2026-09' ? v2 : v1),
				pfHeads: ['basic', 'da'],
				arrearsPaid: (m) => (m === '2026-10' ? r(500) : 0),
			}).byMonth.map((m) => m.month),
		).toEqual(['2026-09', '2026-10']);
		// PF wages owed, never more than the arrears themselves (October's are under its PF wages owed).
		expect(due.pfWagesPaise).toBe(r(1_000) + (r(10_452) - 967_742 - r(500)));
		expect(
			arrearsDue({ since: '2026-09-01', months, dueOn: () => v1, pfHeads: ['basic'], arrearsPaid: () => 0 })
				.paise,
		).toBe(0);
	});

	it('agrees with the preview to the paisa on a part month, both in whole rupees as the run pays (2 Dec 2026)', () => {
		// 15 of 31 days: ₹21,600 would have paid ₹10,452, ₹20,000 paid ₹9,677, so ₹775 (not the exact ₹774.19).
		const october = { month: '2026-10', paidDays: 15, daysInMonth: 31 };
		const part = [october];
		expect(arrears(v1, v2, part).paise).toBe(r(775));
		const run = arrearsDue({
			since: '2026-10-01',
			months: [{ ...october, paidPaise: r(9_677), paidPfWagesPaise: 0 }],
			dueOn: () => v2,
			pfHeads: ['basic'],
			arrearsPaid: () => 0,
		});
		expect(run.paise).toBe(r(775));
	});
});

describe('extra days topped up to the new salary (extra-day arrears brief, 3 Dec 2026)', () => {
	// ₹17,000 a month from 1 Oct: November's day is ₹566.67, where ₹16,000 paid ₹533.33.
	const next: SalaryStructure = { basic: r(8_500), da: 0, hra: r(4_250), conveyance: 0, special: r(4_250), other: 0 };
	const months = [
		{
			month: '2026-10',
			daysInMonth: 31,
			worked: [
				{ day: '2026-10-18', reason: 'Stock count', pay: { kind: 'fixed' as const, amountINR: 500 }, share: 1 },
			],
			paid: [{ day: '2026-10-18', paise: r(500) }],
		},
		{
			month: '2026-11',
			daysInMonth: 30,
			worked: [
				{ day: '2026-11-15', reason: 'Festival rush', pay: { kind: 'multiple' as const, times: 2 }, share: 1 },
				{
					day: '2026-11-15',
					reason: 'Festival rush',
					pay: { kind: 'percent' as const, percent: 10 },
					share: 1,
				},
				// Worked but not in what the run paid (attendance changed after it): left as paid.
				{ day: '2026-11-22', reason: 'Inventory', pay: { kind: 'multiple' as const, times: 1 }, share: 1 },
				{ day: '2026-11-29', reason: 'Inventory', pay: { kind: 'multiple' as const, times: 1 }, share: 1 },
			],
			paid: [
				{ day: '2026-11-15', paise: 106_667 },
				{ day: '2026-11-15', paise: 5_333 },
				{ day: '2026-11-21', paise: 53_333 },
			],
		},
	];

	it('tops up a day of a day’s-pay rule, never a fixed amount, and one day with two rules is one day', () => {
		const toppedUp = (month: string, day: string) => (month === '2026-11' && day === '2026-11-15' ? 1_000 : 0);
		expect(extraDayTopUps({ months, dueOn: () => next, toppedUp })).toEqual([
			{
				month: '2026-10',
				day: '2026-10-18',
				reason: 'Stock count',
				pays: [{ kind: 'fixed', amountINR: 500 }],
				paidPaise: r(500),
				nextPaise: r(500),
				paise: 0,
			},
			{
				month: '2026-11',
				day: '2026-11-15',
				reason: 'Festival rush',
				pays: [
					{ kind: 'multiple', times: 2 },
					{ kind: 'percent', percent: 10 },
				],
				// 2 × ₹566.67 = ₹1,133.33 and 10% = ₹56.67, against ₹1,066.67 and ₹53.33 paid, less ₹10 topped up before.
				paidPaise: 112_000,
				nextPaise: 119_000,
				paise: 6_000,
			},
		]);
	});

	it('sorts a month’s days, whatever order the attendance kept them in', () => {
		const days = extraDayTopUps({
			months: [
				{
					month: '2026-11',
					daysInMonth: 30,
					worked: [
						{
							day: '2026-11-22',
							reason: 'Inventory',
							pay: { kind: 'multiple' as const, times: 1 },
							share: 1,
						},
						{
							day: '2026-11-15',
							reason: 'Festival rush',
							pay: { kind: 'multiple' as const, times: 1 },
							share: 1,
						},
					],
					paid: [
						{ day: '2026-11-22', paise: 53_333 },
						{ day: '2026-11-15', paise: 53_333 },
					],
				},
			],
			dueOn: () => next,
			toppedUp: () => 0,
		});
		expect(days.map((d) => [d.day, d.paise])).toEqual([
			['2026-11-15', 3_334],
			['2026-11-22', 3_334],
		]);
	});

	it('owes nothing more once a day was topped up, and lists the oldest month first', () => {
		const done = extraDayTopUps({ months: [...months].reverse(), dueOn: () => next, toppedUp: () => r(1_000) });
		// Months read newest first still come back oldest first.
		expect(done.map((d) => [d.day, d.paise])).toEqual([
			['2026-10-18', 0],
			['2026-11-15', 0],
		]);
	});
});

describe('what earlier runs topped up for a day (3 Dec 2026)', () => {
	it('adds the day’s top-ups from every row, and nothing for a row without any', () => {
		const toppedUp = toppedUpBy([
			{ arrearsExtraDays: [{ month: '2026-11', day: '2026-11-15', paise: 6_666 }] },
			{},
			{
				arrearsExtraDays: [
					{ month: '2026-11', day: '2026-11-15', paise: 1_000 },
					{ month: '2026-11', day: '2026-11-22', paise: 500 },
					{ month: '2026-10', day: '2026-11-15', paise: 9 },
				],
			},
		]);
		expect([toppedUp('2026-11', '2026-11-15'), toppedUp('2026-11', '2026-11-29')]).toEqual([7_666, 0]);
	});
});

describe('a pay change from inside a month (developer, 26 Dec 2026)', () => {
	const pay = (basic: number, special = 0): SalaryStructure => ({
		basic: r(basic),
		da: 0,
		hra: 0,
		special: r(special),
		conveyance: 0,
		other: 0,
	});
	/** On ₹20,000 since 1 April 2025. October 2026 has 31 days: 15 before the 16th, 16 from it on. */
	const change = (over: Partial<Parameters<typeof payInsideMonth>[0]> = {}) =>
		payInsideMonth({
			from: '2026-10-16',
			now: pay(12_000, 8_000),
			next: pay(14_000, 8_000),
			joinedOn: '2025-04-01',
			leftOn: null,
			after: '2025-04-01',
			...over,
		});

	it('pays a rise for the whole month: ₹22,000 where the days give ₹21,032.26', () => {
		// (20,000 × 15 + 22,000 × 16) / 31 = 21,032.258…
		expect(change()).toEqual({
			cut: false,
			daysBefore: 15,
			fullPaise: 2_200_000,
			byDaysPaise: 2_103_226,
			starts: ['2026-10-01', '2026-11-01'],
		});
	});

	it('would lower the days before a cut too: ₹18,000 where the days give ₹18,967.74', () => {
		// (20,000 × 15 + 18,000 × 16) / 31 = 18,967.741…
		expect(change({ next: pay(10_000, 8_000) })).toEqual({
			cut: true,
			daysBefore: 15,
			fullPaise: 1_800_000,
			byDaysPaise: 1_896_774,
			starts: ['2026-10-01', '2026-11-01'],
		});
	});

	it.each([
		['from the 1st', { from: '2026-10-01', next: pay(10_000) }],
		['that only splits the same pay another way', { next: pay(8_000, 12_000) }],
		['from the person’s first day', { joinedOn: '2026-10-16', after: '2026-10-16' }],
		['after the person left', { leftOn: '2026-10-10' }],
	])('says nothing of a change %s', (_, over) => {
		expect(change(over)).toBeNull();
	});

	it('counts only the days on the payroll, and offers no 1st the change can’t start on', () => {
		// Joined on the 10th: 10 days before the 20th, 12 from it. 22,000 × 22 / 31, and (200,000 + 264,000) / 31.
		expect(change({ from: '2026-10-20', joinedOn: '2026-10-10', after: '2026-10-10' })).toMatchObject({
			daysBefore: 10,
			fullPaise: 1_561_290,
			byDaysPaise: 1_496_774,
			starts: ['2026-11-01'],
		});
		// Leaves on the 25th: 10 days from the 16th on. 22,000 × 25 / 31, and (300,000 + 220,000) / 31.
		expect(change({ leftOn: '2026-10-25' })).toMatchObject({
			daysBefore: 15,
			fullPaise: 1_774_194,
			byDaysPaise: 1_677_419,
			starts: ['2026-10-01'],
		});
		expect(change({ leftOn: '2026-11-30' })?.starts).toEqual(['2026-10-01', '2026-11-01']);
		// The last pay change was on the 5th of the same month.
		expect(change({ after: '2026-10-05' })?.starts).toEqual(['2026-11-01']);
	});
});

describe('the first month a pay change has reached', () => {
	const first = { from: '2025-04-01' };
	const run = (month: string, status = 'approved', people = ['arup', 'mita']) => ({
		month,
		status,
		rows: people.map((employeeId) => ({ employeeId })),
	});
	const used = (salaryHistory: { from: string }[] | undefined, ...runs: ReturnType<typeof run>[]) =>
		payChangeUsedIn({ id: 'arup', salaryHistory }, runs);

	it.each([
		['approved', '2026-10'],
		['posted', '2026-10'],
		['paid', '2026-10'],
		['draft', null],
	])('a month %s', (status, month) => {
		expect(used([first, { from: '2026-10-16' }], run('2026-09'), run('2026-10', status))).toBe(month);
	});

	it('is the earliest of them, only from the last change on, and only with the person in it', () => {
		const changes = [first, { from: '2026-04-01' }, { from: '2026-10-01' }];
		expect(used(changes, run('2026-12'), run('2026-11'), run('2026-09'))).toBe('2026-11');
		expect(used(changes, run('2026-09'), run('2026-10', 'paid', ['mita']))).toBeNull();
	});

	it('is none for a first salary, on file or not', () => {
		expect([used(undefined, run('2026-10')), used([], run('2026-10')), used([first], run('2026-10'))]).toEqual([
			null,
			null,
			null,
		]);
	});
});
