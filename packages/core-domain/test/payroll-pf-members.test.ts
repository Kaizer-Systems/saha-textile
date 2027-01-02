import { describe, expect, it } from 'vitest';

import { pfCeilingSince, pfToJoin, type PfPerson } from '../src/payroll/pf-members';
import { PAYROLL_RULES_2026 } from '../src/payroll/payroll-rules';
import { PF_CEILING_SEPT_2026 } from '../src/templates/pf-wage-ceilings';

/**
 * Who the wage ceiling of 17 September 2026 (₹25,000 in place of ₹15,000) puts in PF, and who in PF it puts in the
 * pension scheme, until the tick is on.
 */
const rs = (rupees: number) => rupees * 100;
const FIRST = { from: '2026-04-01', pfWageCapPaise: rs(15_000) };
const RAISED = { from: '2026-09-17', pfWageCapPaise: rs(25_000) };
const TODAY = '2026-12-31';
const AT_58 = { pensionAge: 58, today: TODAY };
const SEPTEMBER = { from: '2026-09-17', capPaise: rs(25_000), beforePaise: rs(15_000) };

const person = (name: string, wages: number, over: Partial<PfPerson> = {}): PfPerson => ({
	name,
	joinedOn: '2025-04-01',
	leftOn: null,
	pfOn: false,
	dateOfBirth: null,
	pfWagesPaise: rs(wages),
	...over,
});

describe('the ceiling in force and the day it came', () => {
	it('is the first version that holds it without a break, with the one before it', () => {
		const later = { from: '2026-11-01', pfWageCapPaise: rs(25_000) };
		expect(pfCeilingSince([FIRST, RAISED, later], TODAY)).toEqual(SEPTEMBER);
		expect(pfCeilingSince([FIRST, RAISED], '2026-09-16')).toEqual({
			from: '2026-04-01',
			capPaise: rs(15_000),
			beforePaise: null,
		});
		expect(pfCeilingSince([FIRST, RAISED], '2026-03-31')).toBeNull();
		expect(pfCeilingSince([PAYROLL_RULES_2026, { ...PAYROLL_RULES_2026, ...PF_CEILING_SEPT_2026 }], TODAY)).toEqual(
			SEPTEMBER,
		);
	});
});

describe('who has to join PF by the new ceiling', () => {
	it('is somebody outside it whose wages were above the old ceiling and are within the new one', () => {
		const people = [
			person('Rafiq Ali', 25_000),
			person('Asha Das', 15_001),
			// Had to be in PF before this ceiling, or has wages above it, or is in PF.
			person('Below', 15_000),
			person('Above', 25_001),
			person('Member', 20_000, { pfOn: true }),
		];
		expect(pfToJoin(people, SEPTEMBER, AT_58)).toEqual({ pf: ['Asha Das', 'Rafiq Ali'], pension: [] });
	});

	it('was here on the day it came, and still is', () => {
		const people = [
			person('Joined that day', 20_000, { joinedOn: '2026-09-17' }),
			person('Joined the day after', 20_000, { joinedOn: '2026-09-18' }),
			person('Leaves today', 20_000, { leftOn: TODAY }),
			person('Left yesterday', 20_000, { leftOn: '2026-12-30' }),
		];
		expect(pfToJoin(people, SEPTEMBER, AT_58).pf).toEqual(['Joined that day', 'Leaves today']);
	});

	it('is nobody while the ceiling is the first one known', () => {
		const people = [person('Asha Das', 20_000), person('Member', 20_000, { pfOn: true, inPensionScheme: false })];
		expect(pfToJoin(people, { ...SEPTEMBER, beforePaise: null }, AT_58)).toEqual({ pf: [], pension: [] });
	});
});

describe('who in PF has to be in the pension scheme', () => {
	const outside = (name: string, wages: number, over: Partial<PfPerson> = {}) =>
		person(name, wages, { pfOn: true, inPensionScheme: false, ...over });

	it('is a member whose tick is off and whose wages were within the new ceiling that day', () => {
		const people = [
			outside('Dipa Sen', 25_000),
			outside('Binu Roy', 9_000),
			outside('Above', 25_001),
			person('Ticked', 20_000, { pfOn: true, inPensionScheme: true }),
			person('Never asked', 20_000, { pfOn: true }),
			person('Not in PF', 9_000, { inPensionScheme: false }),
		];
		expect(pfToJoin(people, SEPTEMBER, AT_58)).toEqual({ pf: [], pension: ['Binu Roy', 'Dipa Sen'] });
	});

	it('is nobody who has reached the scheme’s age, from the birthday on', () => {
		const people = [
			outside('58 today', 20_000, { dateOfBirth: '1968-12-31' }),
			outside('58 tomorrow', 20_000, { dateOfBirth: '1969-01-01' }),
			outside('No birth date', 20_000),
		];
		expect(pfToJoin(people, SEPTEMBER, AT_58).pension).toEqual(['58 tomorrow', 'No birth date']);
		// No rule names an age: nobody can be left out for theirs.
		expect(pfToJoin(people, SEPTEMBER, { ...AT_58, pensionAge: null }).pension).toHaveLength(3);
	});
});
