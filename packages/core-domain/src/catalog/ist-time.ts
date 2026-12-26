import { endMoment } from '../days/days';

/**
 * India time for shoppers (owner, 2026-11-09): the moment shows as fixed IST text, the same for
 * everyone in the world, and the countdown is a remaining time, which needs no time zone.
 * India keeps +05:30 all year, so this is exact arithmetic on the UTC instant.
 */
const IST_OFFSET_MS = 330 * 60_000;

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_BN = [
	'জানুয়ারি',
	'ফেব্রুয়ারি',
	'মার্চ',
	'এপ্রিল',
	'মে',
	'জুন',
	'জুলাই',
	'আগস্ট',
	'সেপ্টেম্বর',
	'অক্টোবর',
	'নভেম্বর',
	'ডিসেম্বর',
];

/** The Bengali part of the day that goes before a 12-hour time. */
function bengaliDayPart(hour: number): string {
	if (hour >= 4 && hour < 12) return 'সকাল';
	if (hour >= 12 && hour < 16) return 'দুপুর';
	if (hour >= 16 && hour < 18) return 'বিকেল';
	if (hour >= 18 && hour < 20) return 'সন্ধ্যা';
	return 'রাত';
}

/**
 * The fixed India-time text every shopper sees, wherever they are: `27 Sep 2027, 11:59 PM IST`,
 * or in Bengali `27 সেপ্টেম্বর 2027, রাত 11:59 IST` (English digits, per the Bengali rules).
 */
export function formatIst(iso: string, locale: string): string {
	const shifted = new Date(new Date(iso).getTime() + IST_OFFSET_MS);
	const day = shifted.getUTCDate();
	const year = shifted.getUTCFullYear();
	const hour = shifted.getUTCHours();
	const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
	const twelve = hour % 12 === 0 ? 12 : hour % 12;
	if (locale === 'bn') {
		return `${day} ${MONTHS_BN[shifted.getUTCMonth()]} ${year}, ${bengaliDayPart(hour)} ${twelve}:${minute} IST`;
	}
	return `${day} ${MONTHS_EN[shifted.getUTCMonth()]} ${year}, ${twelve}:${minute} ${hour < 12 ? 'AM' : 'PM'} IST`;
}

/** The last moment something with this end still runs: an end at midnight belongs to the day before it. */
const stillRunning = (end: string): string => new Date(endMoment(end).getTime() - 1).toISOString();

interface IstDay {
	day: number;
	month: number;
	year: number;
}

/** The India-time calendar day a moment falls on. */
function istDay(iso: string): IstDay {
	const shifted = new Date(new Date(iso).getTime() + IST_OFFSET_MS);
	return { day: shifted.getUTCDate(), month: shifted.getUTCMonth(), year: shifted.getUTCFullYear() };
}

/** From one India-time day to another, naming the month and year once where they are shared. */
function dayRange(from: IstDay, to: IstDay, months: readonly string[]): string {
	const end = `${to.day} ${months[to.month]} ${to.year}`;
	if (from.year !== to.year) return `${from.day} ${months[from.month]} ${from.year} – ${end}`;
	if (from.month !== to.month) return `${from.day} ${months[from.month]} – ${end}`;
	return from.day === to.day ? end : `${from.day}–${end}`;
}

/**
 * The days a sale or launch runs, in India time, as its email's `when_line` shows them (template sample
 * `25–30 Nov 2026`): one day `25 Nov 2026`; across months `28 Nov – 3 Dec 2026`; across years
 * `28 Dec 2026 – 3 Jan 2027`. An end at midnight names the day it closes, not the next one. Only an end:
 * `Until 30 Nov 2026`; only a start: `From 25 Nov 2026`; neither: nothing. Bengali writes its month names with English
 * digits, and `পর্যন্ত` (until) or `থেকে` (from) after the day.
 */
export function istDayRange(startsAt: string | null, endsAt: string | null, locale: string): string {
	const bn = locale === 'bn';
	const months = bn ? MONTHS_BN : MONTHS_EN;
	const day = (iso: string) => dayRange(istDay(iso), istDay(iso), months);
	const last = endsAt && stillRunning(endsAt);
	if (startsAt && last) return dayRange(istDay(startsAt), istDay(last), months);
	if (last) return bn ? `${day(last)} পর্যন্ত` : `Until ${day(last)}`;
	if (startsAt) return bn ? `${day(startsAt)} থেকে` : `From ${day(startsAt)}`;
	return '';
}

/** Days, hours, minutes and seconds left. Long waits stay in days: months differ in length. */
export function countdownParts(remainingMs: number): { days: number; hours: number; minutes: number; seconds: number } {
	const total = Math.max(0, Math.floor(remainingMs / 1000));
	return {
		days: Math.floor(total / 86_400),
		hours: Math.floor((total % 86_400) / 3_600),
		minutes: Math.floor((total % 3_600) / 60),
		seconds: total % 60,
	};
}
