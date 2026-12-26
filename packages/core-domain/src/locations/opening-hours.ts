import type { LocationHours } from '@saha-textile/contracts';

/**
 * The weekdays (0 Sunday) a location would be open on without closing later than it opens. A row saved that way in the
 * time when hours were typed holds nothing up: it is judged once it is changed (date rules, ruling 28). A closed day's
 * hours say nothing.
 */
export function closesTooEarly(hours: readonly LocationHours[], saved: readonly LocationHours[] = []): number[] {
	const untouched = (row: LocationHours) =>
		saved.some((was) => was.day === row.day && was.open && was.from === row.from && was.to === row.to);
	return hours.filter((row) => row.open && row.to <= row.from && !untouched(row)).map((row) => row.day);
}
