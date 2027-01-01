import { indiaClockOf, indiaMoment, isRealDay, istDay } from '@saha-textile/core-domain/days';

/**
 * Event times in the admin are India time only (owner, 2026-11-09). A date-and-time box normally
 * follows the computer's own zone; these read and write it as IST whatever that zone is. India
 * keeps +05:30 all year, so the conversion is exact arithmetic.
 */

/** `2027-09-27T23:59` typed as India time → the UTC instant. Null when it isn't a valid time. */
export function istInputToUtc(local: string): string | null {
	const [, day = '', time = ''] = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(local.trim()) ?? [];
	return isRealDay(day) ? indiaMoment(day, time) : null;
}

/** A UTC instant → `2027-09-27T23:59` in India time, for a date-and-time input. */
export function utcToIstInput(iso: string): string {
	return `${istDay(iso)}T${indiaClockOf(iso)}`;
}

/** What a box says as its moment: the one it was given, to the second, while it still says that one; null for none. */
export function istInputKept(local: string, given: string | null | undefined): string | null {
	return given && utcToIstInput(given) === local ? given : istInputToUtc(local);
}
