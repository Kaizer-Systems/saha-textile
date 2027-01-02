import { indiaClockOf, istDay } from '@saha-textile/core-domain/days';

const QUARTER_MS = 15 * 60_000;
const two = (value: number): string => String(value).padStart(2, '0');

/** Every quarter hour of a day: "00:00" to "23:45". */
export const QUARTERS: readonly string[] = Array.from(
	{ length: 96 },
	(_, n) => `${two(Math.floor(n / 4))}:${two((n % 4) * 15)}`,
);

/** "8:00 am" of a time of day. */
export const timeWords = (time: string): string =>
	new Date(`2026-01-01T${time}:00Z`)
		.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
		.toLowerCase();

/** The next quarter hour still to come after a moment, as India's day and clock: at 11:50 pm it is tomorrow's midnight. */
export function nextQuarter(now: number): { day: string; time: string } {
	const at = new Date((Math.floor(now / QUARTER_MS) + 1) * QUARTER_MS);
	return { day: istDay(at), time: indiaClockOf(at) };
}
