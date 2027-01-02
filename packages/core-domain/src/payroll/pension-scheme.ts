import type { Employee } from '@saha-textile/contracts';

import { dayAfter, dayBefore, monthEnd } from '../days/days';
import { agedOn } from './employee-days';

/** What the labour law rule set says of the pension scheme (EPS) in a month; null where no rule in force names it. */
export interface PensionLaw {
	/** The age somebody stops being a member of the scheme at. */
	age: number | null;
	/** The age somebody who puts the pension off may go on paying in to. */
	putOffAge: number | null;
	/**
	 * How the month of either birthday is worked: `whole_month` (the pension share is paid for all of it), `none` (for
	 * none of it), and by the days before the birthday for anything else, as for no rule.
	 */
	month: string | null;
}

export const NO_PENSION_LAW: PensionLaw = { age: null, putOffAge: null, month: null };

/** A person as the pension scheme asks about them. */
export type PensionPerson = Pick<Employee, 'dateOfBirth' | 'inPensionScheme' | 'pensionPutOff' | 'joinedOn' | 'leftOn'>;

/** Whether somebody's birth date has to be known: the pay run ends their pension share by it. */
export const birthDateNeeded = (person: {
	pfOn?: boolean;
	inPensionScheme?: boolean;
	dateOfBirth?: string | null;
}): boolean => !!person.pfOn && person.inPensionScheme !== false && !person.dateOfBirth;

/**
 * Somebody's last day in the pension scheme in a month, for a member of PF: a day while the scheme ends for them inside
 * it, null when none of it is in the scheme, undefined when all of it is. The last day is the one they reach the age on,
 * or the later age for somebody who has put the pension off. An age is reached on the day before the birthday, the general
 * rule named at `ageOn` (`state-rules.ts`): born on 10 January 1969, 58 on 9 January 2027. A birth date nobody has filled
 * in ends nothing.
 *
 * Only days they were employed count: somebody who left before the birthday was in the scheme to their last day, and
 * somebody who joined after it for none.
 */
export function pensionToOf(person: PensionPerson, month: string, law: PensionLaw): string | null | undefined {
	if (person.inPensionScheme === false) return null;
	const years = person.pensionPutOff ? (law.putOffAge ?? law.age) : law.age;
	if (!person.dateOfBirth || years === null) return undefined;
	const aged = agedOn(person.dateOfBirth, years);
	// Born on 29 February: in a year without one the birthday is 1 March, so the age is reached on 28 February, as `ageOn` says.
	const birthday = aged.slice(8) === person.dateOfBirth.slice(8) ? aged : dayAfter(aged);
	const [start, end] = [`${month}-01`, monthEnd(month)];
	if (birthday > end) return undefined;
	if (birthday >= start) {
		if (law.month === 'whole_month') return undefined;
		if (law.month === 'none') return null;
	}
	const last = dayBefore(birthday);
	const from = person.joinedOn > start ? person.joinedOn : start;
	const to = person.leftOn && person.leftOn < end ? person.leftOn : end;
	if (last < from) return null;
	return last < to ? last : undefined;
}
