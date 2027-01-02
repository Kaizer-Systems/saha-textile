import type { Employee, EmployeeDayRules, WorkingAge } from '@saha-textile/contracts';

import type { DateNeighbours } from '../date-rules/check';
import { youngestAgeFor } from '../date-rules/settings';
import { addDays, addMonths } from '../days/days';

/** The days of a person that limit one another, as a form holds them or as they are saved. */
export type EmployeeDays = Pick<Employee, 'joinedOn' | 'leftOn' | 'dateOfBirth'>;
export type AgeRules = Pick<EmployeeDayRules, 'youngest' | 'adult' | 'own'>;

/** The day a person completes so many years: their birthday, or 28 February for a 29th the year doesn't have. */
export const agedOn = (bornOn: string, years: number): string => addMonths(bornOn, years * 12);

const onDay = (ages: readonly WorkingAge[], day: string): WorkingAge | undefined =>
	ages.find(({ from, to }) => from <= day && (to === null || day <= to));

/** The years an age rule names on a day; null when none is in force on it. */
export const ageOnDay = (ages: readonly WorkingAge[], day: string): number | null => onDay(ages, day)?.years ?? null;

/** Whether somebody has completed so many years by a day; no for somebody whose birth date isn't known. */
export const reachedAge = (bornOn: string | null, years: number, day: string): boolean =>
	!!bornOn && agedOn(bornOn, years) <= day;

/**
 * The youngest age asked of a joining day: the law's in force on it or the company's own, whichever is more. Before the
 * law data begins only somebody too young on its first day is asked: `from` is the day the age is counted from at the
 * earliest. Null where nothing is asked.
 */
function ageAsked(joinedOn: string, ages: AgeRules): { years: number; from: string } | null {
	const start = [...ages.youngest].sort((a, b) => a.from.localeCompare(b.from))[0];
	const law = onDay(ages.youngest, joinedOn) ?? (start && joinedOn < start.from ? start : undefined);
	const years = law && youngestAgeFor({ youngestAge: ages.own }, law.years);
	return law && years ? { years, from: law.from } : null;
}

/** The first day a person born then may join, judged by the law of the joining day asked about; null: nothing is asked. */
export function mayJoinFrom(bornOn: string, joinedOn: string, ages: AgeRules): string | null {
	const asked = ageAsked(joinedOn, ages);
	const day = asked && agedOn(bornOn, asked.years);
	return asked && day && day > asked.from ? day : null;
}

/** The latest birth date of somebody who may join on that day; null: nothing is asked. */
export function bornBy(joinedOn: string, ages: AgeRules): string | null {
	const asked = ageAsked(joinedOn, ages);
	if (!asked) return null;
	const day = joinedOn < asked.from ? asked.from : joinedOn;
	const latest = addMonths(day, -12 * asked.years);
	// Somebody born on 29 February completes the year on the 28th of a common one.
	const next = addDays(latest, 1);
	return agedOn(next, asked.years) <= day ? next : latest;
}

/** The law's adult age, for somebody who joins before reaching it: the rules for adolescents apply. Null for an adult. */
export function adolescentUnder({ dateOfBirth, joinedOn }: EmployeeDays, ages: AgeRules): number | null {
	const adult = joinedOn ? onDay(ages.adult, joinedOn) : undefined;
	return dateOfBirth && adult && joinedOn < agedOn(dateOfBirth, adult.years) ? adult.years : null;
}

/**
 * What a person's own days say about one another: nobody joins before they were born or too young, or leaves before they
 * joined. The form hands these to its boxes and the API to its check, so both refuse the same day.
 */
export function employeeDays(
	person: EmployeeDays,
	ages: AgeRules,
	today: string,
): Record<'joinedOn' | 'leftOn' | 'dateOfBirth', DateNeighbours> & {
	joinedOn: Required<Pick<DateNeighbours, 'precedes'>>;
} {
	const { joinedOn, leftOn, dateOfBirth } = person;
	const oldEnough = dateOfBirth && mayJoinFrom(dateOfBirth, joinedOn || today, ages);
	const latestBirth = joinedOn && bornBy(joinedOn, ages);
	return {
		joinedOn: {
			follows: [{ event: 'birth', on: dateOfBirth }],
			precedes: [{ event: 'leaving', on: leftOn }],
			first: oldEnough ? [{ on: oldEnough, why: 'under_age' }] : [],
		},
		leftOn: { follows: [{ event: 'joining', on: joinedOn }] },
		dateOfBirth: {
			precedes: [{ event: 'joining', on: joinedOn }],
			last: latestBirth ? [{ on: latestBirth, why: 'under_age' }] : [],
		},
	};
}
