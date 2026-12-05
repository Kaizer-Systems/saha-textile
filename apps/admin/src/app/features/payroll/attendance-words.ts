import { dateWords } from '@core/i18n/date-language';

/**
 * Payfix (REQUEST-24, G4): the attendance screens' dates and choices in the admin's words: days as "Thu, 19 Nov 2026"
 * (English digits; month and weekday names in the admin's language, BN-3: "বৃহস্পতি, 19 নভেঃ 2026"), ranges as
 * "18–19 Dec 2026", the months a page offers, and a leave type with the person's days left.
 */

const at = (day: string) => new Date(`${day}T12:00:00+05:30`);
const IST = { timeZone: 'Asia/Kolkata' } as const;

/** "Thu, 19 Nov 2026"; nothing for no day. */
export function weekdayDate(day: string): string {
	if (!day) return '';
	const parts = new Intl.DateTimeFormat('en-IN', {
		...IST,
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		year: 'numeric',
	}).formatToParts(at(day));
	const part: Partial<Record<string, string>> = Object.fromEntries(parts.map((p) => [p.type, p.value]));
	return dateWords(`${part['weekday']}, ${part['day']} ${part['month']} ${part['year']}`);
}

/** "Tue 1 Dec": a day in a list of the month's days, on one line. */
export function weekdayShort(day: string): string {
	return dateWords(
		at(day)
			.toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' })
			.replace(',', ''),
	);
}

/** "19 Nov 2026", "18–19 Dec 2026", "30 Nov – 2 Dec 2026", "28 Dec 2026 – 3 Jan 2027". */
export function rangeWords(from: string, to: string): string {
	if (!from) return '';
	const day = (d: string, parts: Intl.DateTimeFormatOptions) =>
		dateWords(at(d).toLocaleDateString('en-IN', { ...IST, ...parts }));
	const whole = (d: string) => day(d, { day: 'numeric', month: 'short', year: 'numeric' });
	if (!to || to === from) return whole(from);
	if (from.slice(0, 4) !== to.slice(0, 4)) return `${whole(from)} – ${whole(to)}`;
	if (from.slice(0, 7) !== to.slice(0, 7)) return `${day(from, { day: 'numeric', month: 'short' })} – ${whole(to)}`;
	return `${Number(from.slice(8))}–${whole(to)}`;
}

/** The months a page offers, the newest first: `ahead` months after `month` and `back` months before it. */
export function monthChoices(month: string, back: number, ahead: number): string[] {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return Array.from({ length: back + ahead + 1 }, (_, i) => {
		const d = new Date(Date.UTC(y, m - 1 + ahead - i, 1));
		return d.toISOString().slice(0, 7);
	});
}

/** What the API says of a person's leave of one type: days left (none kept: null) and days already asked for. */
export interface LeaveLeft {
	left?: number | null;
	waiting: number;
}

/**
 * "Casual leave (CL) · 5 left · 1.5 waiting": a type with the person's leave of it; a type with no balance kept says
 * so, and a type nobody has read yet shows its name alone.
 */
export function leaveChoice(
	type: { key: string; name: string },
	leave: LeaveLeft | null,
	t: (key: string, params: Record<string, unknown>) => string,
): string {
	const name = `${type.name} (${type.key})`;
	if (!leave) return name;
	const left = typeof leave.left === 'number' ? t('att_left_n', { n: leave.left }) : t('att_no_balance', {});
	return [name, left, ...(leave.waiting ? [t('att_waiting_n', { n: leave.waiting })] : [])].join(' · ');
}
