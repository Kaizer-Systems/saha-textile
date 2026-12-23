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

/** The entry in force on the India date of `at`, or null when none is. */
export function promotionalHoursOn(
	at: Date,
	entries: readonly PromotionalHoursEntry[] = PROMOTIONAL_SMS_HOURS,
): PromotionalHoursEntry | null {
	const day = new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
	return entries.find((entry) => entry.from <= day && (entry.to === null || day <= entry.to)) ?? null;
}

/** Whether a promotional SMS may be delivered at `at`. No entry in force: never (fail closed). */
export function withinPromotionalHours(
	at: Date,
	entries: readonly PromotionalHoursEntry[] = PROMOTIONAL_SMS_HOURS,
): boolean {
	const entry = promotionalHoursOn(at, entries);
	if (!entry) return false;
	const shifted = new Date(at.getTime() + IST_OFFSET_MS);
	const minute = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
	return minute >= entry.startMinute && minute < entry.endMinute;
}
