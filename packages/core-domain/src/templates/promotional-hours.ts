/**
 * When promotional SMS may be delivered (consent brief, logic card, approved 23 Dec 2026: "Offer SMS go only to Indian
 * mobiles, in the hours operators allow (kept as dated rule data, not in code)").
 *
 * Dated rule data, the same shape as the other rule sets: each entry has its own law-effective from/to dates and its
 * source, and is looked up by the moment of sending. A change of the window is a new entry here (with the old one's
 * `to` set), never a change of the code that reads it.
 */
export interface PromotionalHoursEntry {
	/** First day the window applies (India date), inclusive. */
	from: string;
	/** Last day it applies, inclusive; null while in force. */
	to: string | null;
	/** Minutes after midnight, India time: delivery may start at this minute… */
	startMinute: number;
	/** …and must end before this minute. */
	endMinute: number;
	source: string;
}

export const PROMOTIONAL_SMS_HOURS: readonly PromotionalHoursEntry[] = [
	{
		from: '2018-07-19',
		to: null,
		startMinute: 9 * 60,
		endMinute: 21 * 60,
		source: 'TRAI, Telecom Commercial Communications Customer Preference Regulations, 2018 (notified 19 July 2018): promotional commercial communications are delivered between 09:00 and 21:00 hours; operators enforce it on DLT. To confirm with MSG91 when the two offer SMS are onboarded.',
	},
];

/** India keeps +05:30 all year. */
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** The India date of `at`, as YYYY-MM-DD. */
const indiaDay = (at: Date): string => new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** Minutes after midnight, India time, of `at`. */
const indiaMinute = (at: Date): number => {
	const shifted = new Date(at.getTime() + IST_OFFSET_MS);
	return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
};

/** The moment a minute of an India date falls on. */
const indiaMoment = (day: string, minute: number): Date =>
	new Date(Date.parse(`${day}T00:00:00.000Z`) + minute * 60_000 - IST_OFFSET_MS);

/** The entry in force on the India date of `at`, or null when none is. */
export function promotionalHoursOn(
	at: Date,
	entries: readonly PromotionalHoursEntry[] = PROMOTIONAL_SMS_HOURS,
): PromotionalHoursEntry | null {
	const day = indiaDay(at);
	return entries.find((entry) => entry.from <= day && (entry.to === null || day <= entry.to)) ?? null;
}

/** Whether a promotional SMS may be delivered at `at`. No entry in force: never (fail closed). */
export function withinPromotionalHours(
	at: Date,
	entries: readonly PromotionalHoursEntry[] = PROMOTIONAL_SMS_HOURS,
): boolean {
	const entry = promotionalHoursOn(at, entries);
	if (!entry) return false;
	const minute = indiaMinute(at);
	return minute >= entry.startMinute && minute < entry.endMinute;
}

/**
 * When an offer SMS that could not go at `at` may go (owner, 23 Dec 2026: an offer SMS outside the hours is held and
 * sent when they next open): `at` itself inside the hours; the same day's opening before it; otherwise the opening of
 * the next day an entry is in force. Each day's opening is read from that day's own entry, so a change of the window
 * applies from its own date. Null when no entry is in force on any later day (fail closed: nothing is held for ever).
 */
export function nextPromotionalHoursStart(
	at: Date,
	entries: readonly PromotionalHoursEntry[] = PROMOTIONAL_SMS_HOURS,
): Date | null {
	if (withinPromotionalHours(at, entries)) return at;
	const today = promotionalHoursOn(at, entries);
	if (today && indiaMinute(at) < today.startMinute) return indiaMoment(indiaDay(at), today.startMinute);
	// The first later day with an entry in force is tomorrow or the first day of a later entry.
	const tomorrow = indiaDay(new Date(at.getTime() + DAY_MS));
	const days = [tomorrow, ...entries.map((entry) => entry.from).filter((from) => from > tomorrow)].sort();
	for (const day of days) {
		const entry = promotionalHoursOn(indiaMoment(day, 0), entries);
		if (entry) return indiaMoment(day, entry.startMinute);
	}
	return null;
}
