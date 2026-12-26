import { describe, expect, it } from 'vitest';

import { bonusPaidIn, bonusPaymentOf, bonusPayments } from '../src/payroll/bonus';

/** A year's bonus paid in parts: each payment pays the rest, and the books come out as one payment would have. */
const paid = (paidOn: string, paise: number, fromPayablePaise = paise, undone = false) => ({
	paymentId: `form-${paidOn}`,
	year: '2026-27',
	paidOn,
	paise,
	fromPayablePaise,
	...(undone
		? { undone: { on: paidOn, reason: 'Wrong bank', at: '2026-10-11T06:00:00.000Z', by: null, voucherId: null } }
		: {}),
});

describe('a payment of a year’s bonus', () => {
	it('pays what is due less what was paid, off the money set aside first', () => {
		const table: [string, Parameters<typeof bonusPaymentOf>[0], [number, number, number]][] = [
			['provided what is due', { duePaise: 600, providedPaise: 600, paid: [], yearOver: true }, [600, 600, 0]],
			['provided nothing', { duePaise: 600, providedPaise: 0, paid: [], yearOver: true }, [600, 0, 600]],
			['provided less', { duePaise: 600, providedPaise: 400, paid: [], yearOver: true }, [600, 400, 200]],
			[
				'provided more, year over',
				{ duePaise: 600, providedPaise: 800, paid: [], yearOver: true },
				[600, 800, -200],
			],
			[
				'provided more, year open',
				{ duePaise: 600, providedPaise: 800, paid: [], yearOver: false },
				[600, 600, 0],
			],
			['nothing earned yet, year open', { duePaise: 0, providedPaise: 90, paid: [], yearOver: false }, [0, 0, 0]],
			['nothing earned, year over', { duePaise: 0, providedPaise: 90, paid: [], yearOver: true }, [0, 90, -90]],
			[
				'the rest after a part',
				{ duePaise: 1_200, providedPaise: 1_200, paid: [paid('2026-10-10', 600)], yearOver: true },
				[600, 600, 0],
			],
			[
				'the same again',
				{ duePaise: 600, providedPaise: 600, paid: [paid('2026-10-10', 600)], yearOver: false },
				[0, 0, 0],
			],
			[
				'paid more than is due by now',
				{ duePaise: 500, providedPaise: 600, paid: [paid('2026-10-10', 600)], yearOver: true },
				[0, 0, 0],
			],
		];
		for (const [name, input, [paise, fromPayablePaise, expensePaise]] of table)
			expect(bonusPaymentOf(input), name).toEqual({ paise, fromPayablePaise, expensePaise });
	});

	it('comes to the same books in one payment or in three', () => {
		// Due and provided by October, by January and by March; provided at a lower rate than the year ends on.
		const stages = [
			{ duePaise: 700, providedPaise: 500 },
			{ duePaise: 1_000, providedPaise: 800 },
			{ duePaise: 1_200, providedPaise: 950 },
		];
		const parts: ReturnType<typeof bonusPaymentOf>[] = [];
		for (const [i, stage] of stages.entries())
			parts.push(bonusPaymentOf({ ...stage, paid: [...parts], yearOver: i === 2 }));
		const sum = (pick: (p: (typeof parts)[number]) => number) => parts.reduce((total, p) => total + pick(p), 0);
		const once = bonusPaymentOf({ ...(stages[2] as (typeof stages)[number]), paid: [], yearOver: true });
		expect([sum((p) => p.paise), sum((p) => p.fromPayablePaise), sum((p) => p.expensePaise)]).toEqual([
			once.paise,
			once.fromPayablePaise,
			once.expensePaise,
		]);
	});

	it('is salary of the month it was paid, and counts nowhere once undone', () => {
		const person = {
			bonusPaid: [paid('2026-10-10', 600), paid('2026-10-20', 100, 100, true), paid('2027-04-05', 300)],
		};
		expect(bonusPayments(person).map((p) => p.paidOn)).toEqual(['2026-10-10', '2027-04-05']);
		expect(bonusPaidIn(person, '2026-10', '2026-10')).toBe(600);
		expect(bonusPaidIn(person, '2026-04', '2027-03')).toBe(600);
		expect(bonusPaidIn(person, '2027-04', '2028-03')).toBe(300);
		expect([bonusPaidIn({}, '2026-04', '2027-03'), bonusPayments({})]).toEqual([0, []]);
	});
});
