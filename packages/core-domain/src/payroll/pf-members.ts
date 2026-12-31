import type { Employee } from '@saha-textile/contracts';

import { reachedAge } from './employee-days';
import type { PayrollRules } from './payroll-rules';

/**
 * Who the law puts in PF and in its pension scheme by a wage ceiling: the people "Setup to finish" names until their tick
 * is on. Pure; the ceilings, the age and the days all come from dated rules.
 */

/** A PF wage ceiling as it came: its first day, what it is, and the one it took the place of (null for the first known). */
export interface PfCeilingChange {
	from: string;
	capPaise: number;
	beforePaise: number | null;
}

/** The ceiling in force on a day, and since when: the first of the versions (oldest first) that hold it unbroken. */
export function pfCeilingSince(
	versions: readonly Pick<PayrollRules, 'from' | 'pfWageCapPaise'>[],
	day: string,
): PfCeilingChange | null {
	return versions
		.filter(({ from }) => from <= day)
		.reduce<PfCeilingChange | null>(
			(since, { from, pfWageCapPaise: capPaise }) =>
				since?.capPaise === capPaise ? since : { from, capPaise, beforePaise: since?.capPaise ?? null },
			null,
		);
}

/** Somebody as the ceiling is asked about, with a full month's PF wages on the salary of the day it came. */
export type PfPerson = Pick<Employee, 'name' | 'joinedOn' | 'leftOn' | 'pfOn' | 'inPensionScheme' | 'dateOfBirth'> & {
	pfWagesPaise: number;
};

/** The people a new ceiling brings in whose tick is still off, by name. */
export interface PfToJoin {
	/** Not in PF: their wages were above the ceiling before and are within the new one. */
	pf: string[];
	/** In PF without the pension scheme, their wages within the new ceiling. */
	pension: string[];
}

/**
 * Who has to join by a ceiling that took another's place: only somebody employed on the day it came and still here.
 * Somebody whose wages were within the ceiling before had to be in PF already, whatever the new one says, so its day isn't
 * theirs. Somebody who has reached the pension scheme's age stays out of it (`pensionAge`, null when no rule names one).
 */
export function pfToJoin(
	people: readonly PfPerson[],
	{ from, capPaise, beforePaise }: PfCeilingChange,
	{ pensionAge, today }: { pensionAge: number | null; today: string },
): PfToJoin {
	if (beforePaise === null) return { pf: [], pension: [] };
	const within = people.filter(
		(e) => e.joinedOn <= from && (!e.leftOn || e.leftOn >= today) && e.pfWagesPaise <= capPaise,
	);
	const past = (e: PfPerson) => pensionAge !== null && reachedAge(e.dateOfBirth, pensionAge, today);
	const names = (list: PfPerson[]) => list.map(({ name }) => name).sort((a, b) => a.localeCompare(b));
	return {
		pf: names(within.filter((e) => !e.pfOn && e.pfWagesPaise > beforePaise)),
		pension: names(within.filter((e) => e.pfOn && e.inPensionScheme === false && !past(e))),
	};
}
