import type { BiometricPreview } from '@saha-textile/contracts';

import { isRealDay } from '../days/days';
import { lateMinutes, markedStatus, type Shift } from './attendance-days';

/**
 * Brief 26 B1: a store's biometric machine report read into days. Each person's first punch in and last punch out of a
 * day are marked against their own shift, exactly as if they had marked the day on their phone. Machine IDs nobody
 * has, and days outside the month, are listed and skipped; a day already marked by hand is kept unless replaced.
 */

/** One row of the report: a person's day by their machine ID, its first in and last out ("09:58"). */
export interface PunchRow {
	machineId: string;
	day: string;
	firstIn: string | null;
	lastOut: string | null;
}

const two = (n: number) => String(n).padStart(2, '0');

/** A report cell as a day (`YYYY-MM-DD`): Excel's own date, or text in the machine's order. */
export function readDay(value: unknown, order: 'dmy' | 'ymd' | 'mdy'): string | null {
	if (value instanceof Date) return value.toISOString().slice(0, 10);
	const parts = String(value ?? '')
		.trim()
		.split(/[^0-9]+/)
		.filter(Boolean)
		.map(Number);
	if (parts.length < 3) return null;
	const [a, b, c] = parts as [number, number, number];
	const [y, m, d] = order === 'ymd' ? [a, b, c] : order === 'mdy' ? [c, a, b] : [c, b, a];
	const year = y < 100 ? 2000 + y : y;
	const day = `${year}-${two(m)}-${two(d)}`;
	return isRealDay(day) ? day : null;
}

/** A report cell as a clock time (`HH:MM`): Excel's own time, or text such as "9:58", "09:58:12" or "6:05 PM". */
export function readTime(value: unknown): string | null {
	if (value instanceof Date) return `${two(value.getUTCHours())}:${two(value.getUTCMinutes())}`;
	const text = String(value ?? '').trim();
	const match = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?$/i.exec(text);
	if (!match) return null;
	let hours = Number(match[1]);
	const pm = /^p/i.test(match[3] ?? '');
	if (match[3] && hours === 12) hours = 0;
	if (pm) hours += 12;
	return hours > 23 ? null : `${two(hours)}:${match[2]}`;
}

/** India's clock time on a day as an instant; `nextDay` for an out punch after midnight. */
export function punchInstant(day: string, time: string, nextDay = false): string {
	const at = Date.parse(`${day}T${time}:00+05:30`) + (nextDay ? 86_400_000 : 0);
	return new Date(at).toISOString();
}

export interface BiometricPerson {
	employeeId: string;
	name: string;
	machineId: string;
	shift: Shift;
	/** Their first and last day here (null: still here): a number may pass to somebody else after them. */
	joinedOn: string;
	leftOn: string | null;
}

/** A day to mark from the machine. */
export interface BiometricDay {
	employeeId: string;
	day: string;
	inAt: string | null;
	outAt: string | null;
	status: 'present' | 'half' | 'absent' | 'incomplete';
	lateMinutes: number;
}

export function biometricPlan(input: {
	rows: readonly PunchRow[];
	month: string;
	people: readonly BiometricPerson[];
	/** Days somebody marked already, `<employeeId>_<day>`: whether each came from the machine. */
	saved: ReadonlyMap<string, { biometric: boolean }>;
	replaceHand: boolean;
}): {
	days: BiometricDay[];
	people: BiometricPreview['people'];
	unknown: BiometricPreview['unknown'];
	outsideMonth: number;
} {
	type Row = BiometricPreview['people'][number];
	const rows: Row[] = [];
	const numbered = new Map<string, { person: BiometricPerson; row: Row }[]>();
	for (const person of input.people) {
		const row: Row = {
			employeeId: person.employeeId,
			name: person.name,
			machineId: person.machineId,
			days: 0,
			late: 0,
			problems: [],
		};
		rows.push(row);
		const number = person.machineId.trim();
		numbered.set(number, [...(numbered.get(number) ?? []), { person, row }]);
	}
	const unknown = new Map<string, number>();
	let outsideMonth = 0;
	// A person's day once: the earliest in and the latest out of its rows.
	const merged = new Map<
		string,
		{ person: BiometricPerson; row: Row; day: string; firstIn: string | null; lastOut: string | null }
	>();
	const earlier = (a: string | null, b: string | null) => (a && (!b || a < b) ? a : b);
	const later = (a: string | null, b: string | null) => (a && (!b || a > b) ? a : b);
	for (const punch of input.rows) {
		if (!punch.day.startsWith(input.month)) {
			outsideMonth += 1;
			continue;
		}
		// Whose number it was that day: nobody's, before they joined and after their last day.
		const known = numbered
			.get(punch.machineId.trim())
			?.find(({ person }) => person.joinedOn <= punch.day && (!person.leftOn || person.leftOn >= punch.day));
		if (!known) {
			unknown.set(punch.machineId, (unknown.get(punch.machineId) ?? 0) + 1);
			continue;
		}
		const key = `${known.person.employeeId}_${punch.day}`;
		const found = merged.get(key);
		merged.set(key, {
			...known,
			day: punch.day,
			firstIn: earlier(punch.firstIn, found?.firstIn ?? null),
			lastOut: later(punch.lastOut, found?.lastOut ?? null),
		});
	}
	const days: BiometricDay[] = [];
	for (const [key, m] of [...merged].sort(([a], [b]) => a.localeCompare(b))) {
		const saved = input.saved.get(key);
		if (saved && !saved.biometric && !input.replaceHand) {
			m.row.problems.push({ day: m.day, kind: 'hand_kept' });
			continue;
		}
		const inAt = m.firstIn ? punchInstant(m.day, m.firstIn) : null;
		// An out punch earlier than the in is the next morning (a shift past midnight); the same one is no out at all.
		const out = m.lastOut && m.lastOut !== m.firstIn ? m.lastOut : null;
		const outAt = out ? punchInstant(m.day, out, !!m.firstIn && out < m.firstIn) : null;
		// Only an out punch: the in was missed, for the manager to settle like a day with no out.
		const status = !inAt && outAt ? 'incomplete' : markedStatus(inAt, outAt, m.person.shift);
		const late = inAt ? lateMinutes(inAt, m.person.shift) : 0;
		if (!inAt && outAt) m.row.problems.push({ day: m.day, kind: 'no_in' });
		else if (status === 'incomplete') m.row.problems.push({ day: m.day, kind: 'no_out' });
		m.row.days += 1;
		if (late > 0) m.row.late += 1;
		days.push({ employeeId: m.person.employeeId, day: m.day, inAt, outAt, status, lateMinutes: late });
	}
	return {
		days,
		people: rows.filter((r) => r.days || r.problems.length),
		unknown: [...unknown].map(([machineId, count]) => ({ machineId, days: count })),
		outsideMonth,
	};
}
