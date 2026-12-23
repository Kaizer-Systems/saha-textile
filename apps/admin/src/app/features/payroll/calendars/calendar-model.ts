import { calendarDayOf, type CalendarDayOf } from '@saha-textile/core-domain/payroll-rules';

import { dateWords } from '@core/i18n/date-language';

import type {
	AttendanceDay,
	AttendanceMonthGrid,
	AttendanceOverview,
	ExtraDayRule,
	PersonCalendar,
} from '@saha-textile/contracts';

/**
 * The attendance calendars' days and words (Portal Animation Brief section 14, K A; the approved pictures P01-P10b are
 * the spec, drawn by the brief's mk-org, mk-person and mk-lib pages). Pure: each view's cells, chips and dots worked
 * out from what the API reads, in the reader's words (`t`), so the templates only place them.
 */

/** The reader's words: a translation key and its values. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

/* -------------------------------------------------------------------------------------------------------- days */

const MS_DAY = 86_400_000;
export const addDays = (day: string, n: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + n * MS_DAY).toISOString().slice(0, 10);
/** Monday 0 … Sunday 6. */
export const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
export const dayNumber = (day: string) => Number(day.slice(8));
export const monthOf = (day: string) => day.slice(0, 7);
export const firstOf = (month: string) => `${month}-01`;
export function lastOf(month: string): string {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
export function shiftMonth(month: string, n: number): string {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
export function daysBetween(from: string, to: string): string[] {
	const out: string[] = [];
	for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
	return out;
}
/** Monday-first weeks covering a range, with the days either side to fill them. */
export function weeksOf(from: string, to: string): string[][] {
	const list = daysBetween(addDays(from, -weekdayOf(from)), addDays(to, 6 - weekdayOf(to)));
	return Array.from({ length: list.length / 7 }, (_, i) => list.slice(i * 7, i * 7 + 7));
}
export const monthWeeks = (month: string) => weeksOf(firstOf(month), lastOf(month));
/** A month's weeks, always six rows (blanks after), so months side by side line up. */
export function sixWeeks(month: string): string[][] {
	const weeks = monthWeeks(month);
	while (weeks.length < 6) weeks.push(Array<string>(7).fill(''));
	return weeks;
}
/** The financial year (April to March) a day falls in, as its twelve months. */
export function fyMonths(day: string): string[] {
	const [y, m] = day.split('-').map(Number) as [number, number];
	const start = `${m >= 4 ? y : y - 1}-04`;
	return Array.from({ length: 12 }, (_, i) => shiftMonth(start, i));
}
/** "Sep 2026": a month's short name, as the pictures write it in English (the language's own in বাংলা). */
export function shortMonth(month: string, long: string, short: string, lang: string): string {
	return lang === 'en' ? long.replace(/^(\S{3})\S*/, '$1') : short;
}

/** Minutes since midnight in India. */
export function istMinutes(now: Date): number {
	const t = new Date(now.getTime() + 5.5 * 3_600_000);
	return t.getUTCHours() * 60 + t.getUTCMinutes();
}
/** "10:35", India's time of an instant. */
export const istClock = (instant: string) =>
	new Date(Date.parse(instant) + 5.5 * 3_600_000).toISOString().slice(11, 16);
const minutesOf = (hhmm: string) => {
	const [h, m] = hhmm.split(':').map(Number) as [number, number];
	return h * 60 + m;
};

/* -------------------------------------------------------------------------------------- the colour of each day */

/** Each leave type's badge and colour (kept: casual cyan; new: sick purple, earned blue, comp-off pink, LOP brown). */
const LEAVE_LOOK: Record<string, { cls: string; colour: string }> = {
	CL: { cls: 'bg-info text-dark', colour: '#0dcaf0' },
	SL: { cls: 'cal-lv-sl', colour: '#6f42c1' },
	EL: { cls: 'cal-lv-el', colour: '#0d6efd' },
	CO: { cls: 'cal-lv-co', colour: '#d63384' },
	LOP: { cls: 'cal-lv-lop', colour: '#8d6e63' },
	ML: { cls: 'bg-dark', colour: '#212529' },
};
export const leaveLook = (key: string) => LEAVE_LOOK[key] ?? { cls: 'bg-secondary', colour: '#6c757d' };

/** The kinds a legend can list; a leave type is `leave:<key>`. */
export type LegendKind =
	| 'present'
	| 'late'
	| 'early'
	| 'half'
	| 'extra'
	| 'absent'
	| 'unmarked'
	| 'asked'
	| 'change'
	| 'off'
	| 'holiday'
	| 'closed'
	| 'today'
	| 'upcoming'
	| 'not_employed'
	| 'locked'
	| `leave:${string}`;

/** Each kind's swatch in the legend, as the pictures draw it. */
const SWATCH: Record<string, string> = {
	present: 'background:#198754',
	late: 'background:#198754;box-shadow:inset 4px 0 0 #ffc107',
	early: 'background:#198754;box-shadow:inset -4px 0 0 #ffc107',
	half: 'background:#ffc107',
	extra: 'background:#f8f9fa;border:1px dashed #198754',
	absent: 'background:#dc3545',
	unmarked: 'background:repeating-linear-gradient(135deg,#ffe3a3 0 3px,#fff 3px 6px);border:1px dashed #d97805',
	asked: 'background:repeating-linear-gradient(135deg,#0dcaf0 0 3px,#fff 3px 6px);border:1px dashed #0dcaf0',
	off: 'background:#e2e3e5',
	holiday: 'background:#cff4fc;border:1px solid #9eeaf9',
	closed: 'background:#cfe2ff;border:1px solid #9ec5fe',
	today: 'background:#fff;box-shadow:inset 0 0 0 2px #0da487',
	upcoming: 'background:#fff;border:1px solid #dee2e6;opacity:.55',
	not_employed: 'background:repeating-linear-gradient(45deg,#ced4da 0 2px,#fff 2px 6px)',
};

export interface LegendChip {
	kind: string;
	words: string;
	/** The swatch's look; `lock` and `change` draw an icon instead. */
	swatch: string;
}
export interface LegendRow {
	label: string;
	/** The chips, and a second label inside the row (Not worked shares Worked's row). */
	items: ({ label: string } | LegendChip)[];
}

const GROUPS: readonly [string, (k: string) => boolean][] = [
	['cal_group_worked', (k) => ['present', 'late', 'early', 'half', 'extra'].includes(k)],
	['cal_group_not_worked', (k) => ['absent', 'unmarked'].includes(k)],
	['cal_group_leave', (k) => k.startsWith('leave:') || k === 'asked' || k === 'change'],
	['cal_group_days', () => true],
];

/** One chip: a kind's words and swatch; a leave type by its name and colour. */
export function legendChip(kind: string, leaveNames: ReadonlyMap<string, string>, t: Translate): LegendChip {
	if (kind.startsWith('leave:')) {
		const key = kind.slice(6);
		return { kind, words: leaveNames.get(key) ?? key, swatch: `background:${leaveLook(key).colour}` };
	}
	const swatch = kind === 'locked' || kind === 'change' ? kind : (SWATCH[kind] as string);
	return { kind, words: t(`cal_kind_${kind}`), swatch };
}

/**
 * The legend: one row when it is short (eight chips or fewer), otherwise labelled rows: worked and not worked on the
 * first, then leave, then the days.
 */
export function legendRows(
	kinds: readonly string[],
	leaveNames: ReadonlyMap<string, string>,
	t: Translate,
): LegendRow[] {
	const chips = kinds.map((k) => legendChip(k, leaveNames, t));
	if (chips.length <= 8) return [{ label: '', items: chips }];
	const rows: LegendRow[] = [];
	const used = new Set<string>();
	for (const [label, has] of GROUPS) {
		const mine = chips.filter((c) => !used.has(c.kind) && has(c.kind));
		for (const c of mine) used.add(c.kind);
		if (!mine.length) continue;
		const first = rows[0];
		if (label === 'cal_group_not_worked' && first?.label === t('cal_group_worked'))
			first.items.push({ label: t(label) }, ...mine);
		else rows.push({ label: t(label), items: mine });
	}
	return rows;
}

/** The calendars' order of leave types: casual, sick, earned, comp-off, without pay, maternity, then the rest. */
const LEAVE_ORDER = ['CL', 'SL', 'EL', 'CO', 'LOP', 'ML'];
export const leaveRank = (key: string) => (LEAVE_ORDER.includes(key) ? LEAVE_ORDER.indexOf(key) : LEAVE_ORDER.length);

/** The leave types a legend lists: every one in use, and one given on request only once someone takes it. */
export function legendLeave(
	types: readonly { key: string; name: string; onRequest: boolean }[],
	used: ReadonlySet<string>,
): string[] {
	return types
		.filter((t) => !t.onRequest || used.has(t.key))
		.sort((a, b) => leaveRank(a.key) - leaveRank(b.key) || a.key.localeCompare(b.key))
		.map((t) => `leave:${t.key}`);
}

/* ------------------------------------------------------------------------------------------- shared small parts */

/** A pill: a badge's classes, words and (for leave asked) its type's colour. */
export interface Pill {
	cls: string;
	text: string;
	/** The legend kind it shows, so its chip can turn it off. */
	kind?: string;
	colour?: string;
	icon?: string;
}

/** What working an extra day pays, in a few words: "paid 2×", "₹500", "150% of a day", "earns CO 1". */
export function extraPay(rules: readonly ExtraDayRule[], t: Translate): string {
	const rule = rules.find((r) => r.who === 'all') ?? rules[0];
	if (!rule) return '';
	const pay = rule.pay;
	if (pay.kind === 'multiple') return t('cal_paid_times', { n: pay.times });
	if (pay.kind === 'fixed') return t('cal_paid_fixed', { n: pay.amountINR.toLocaleString('en-IN') });
	if (pay.kind === 'percent') return t('cal_paid_percent', { n: pay.percent });
	return t('cal_earns', { key: pay.leaveKey, n: pay.days });
}

/** A location's short name in a day's cell ("Siliguri" for Siliguri store). */
export const shortPlace = (name: string) => name.split(' ')[0] as string;

export interface Season {
	id: string;
	name: string;
	from: string;
	to: string;
}
/** A season's name inside a small cell: the year is already on the page. */
export const shortSeason = (name: string) => name.replace(/\s+20\d\d(–\d\d)?$/, '');

/* --------------------------------------------------------------------------------- the organisation calendar */

export type OverviewDay = AttendanceOverview['days'][number];

export interface OrgCell {
	day: string;
	num: number;
	/** A day of the month before or after, faded. */
	other: boolean;
	cls: string;
	/** The day's own kind (holiday, weekly off, today, upcoming), for the legend's chips. */
	ks: string;
	lock: boolean;
	band: boolean;
	bandLabel: Season | null;
	holiday: string | null;
	off: boolean;
	closures: string[];
	extra: string | null;
	counted: { inn: number; of: number; rate: number; bar: string; chips: Pill[]; unmarked: number } | null;
	roster: number | null;
	sales: { height: number; title: string } | null;
	busy: boolean;
}

export interface OrgOptions {
	today: string;
	lockedMonths: ReadonlySet<string>;
	/** The seasons whose band shows (the season picked, or every one). */
	bands: readonly Season[];
	places: ReadonlyMap<string, string>;
	/** The owner's sales by day (₹), and the highest in view; none for anyone else. */
	sales: ReadonlyMap<string, number> | null;
	maxSales: number;
	/** Draw the days either side of the month (the month view); a custom range draws only its own. */
	month: string | null;
	from: string;
	to: string;
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const barOf = (rate: number) => (rate >= 90 ? 'bg-success' : rate >= 75 ? 'bg-warning' : 'bg-danger');

/** Leave pills by type, then absences: "CL 2", "A 1". */
export function tallyPills(d: Pick<OverviewDay, 'leave' | 'absent'>, t: Translate): Pill[] {
	const pills: Pill[] = Object.entries(d.leave).map(([k, n]) => ({
		cls: leaveLook(k).cls,
		text: `${k} ${n}`,
		kind: `leave:${k}`,
	}));
	if (d.absent) pills.push({ cls: 'bg-danger', text: `${t('cal_absent_letter')} ${d.absent}`, kind: 'absent' });
	return pills;
}

/** One day of the organisation calendar (P01): the people in and expected, leave, banners, band and sales mark. */
export function orgCell(day: string, d: OverviewDay | undefined, o: OrgOptions, t: Translate): OrgCell {
	const other = o.month ? monthOf(day) !== o.month : day < o.from || day > o.to;
	const cls: string[] = [];
	const ks: string[] = [];
	const off = !!d?.off && !d.holiday;
	if (d?.holiday) {
		cls.push('table-info');
		ks.push('holiday');
	} else if (off) {
		cls.push('table-secondary');
		ks.push('off');
	}
	if (day === o.today) {
		cls.push('cal-today');
		ks.push('today');
	} else if (day > o.today) {
		cls.push('cal-upcoming');
		ks.push('upcoming');
	}
	if (other) cls.push('cal-other');
	const band = o.bands.find((s) => day >= s.from && day <= s.to) ?? null;
	const value = o.sales?.get(day) ?? 0;
	const sales =
		o.sales && !other
			? {
					height: o.maxSales ? Math.min(100, Math.round((value / o.maxSales) * 100)) : 0,
					title: t('cal_sales_title', { v: (value / 100_000).toFixed(2) }),
				}
			: null;
	if (sales) cls.push('cal-has-sales');
	let counted: OrgCell['counted'] = null;
	let roster: number | null = null;
	if (d?.expected && day <= o.today) {
		const rate = pct(d.in, d.expected);
		counted = { inn: d.in, of: d.expected, rate, bar: barOf(rate), chips: tallyPills(d, t), unmarked: d.unmarked };
	} else if (d?.expected) roster = d.expected;
	return {
		day,
		num: dayNumber(day),
		other,
		cls: cls.join(' '),
		ks: ks.join(' '),
		lock: !other && o.lockedMonths.has(monthOf(day)),
		band: !!band,
		bandLabel: band && !other && (day === band.from || dayNumber(day) === 1) ? band : null,
		holiday: d?.holiday ?? null,
		off,
		closures: (d?.closures ?? []).map((c) =>
			t('cal_closed_at', { place: shortPlace(o.places.get(c.locationId) ?? '') }),
		),
		extra: d?.extraDays.length
			? d.extraDays.map((x) => shortPlace(o.places.get(x.locationId) ?? '')).join(', ')
			: null,
		counted,
		roster,
		sales,
		busy: !!sales && !!counted && o.maxSales > 0 && value >= o.maxSales * 0.75 && counted.rate < 90,
	};
}

/** The "This month" panel (P01): the present rate, leave by type, days not marked, and the month's marked days. */
export function monthPanel(
	days: readonly OverviewDay[],
	month: string,
	today: string,
	places: ReadonlyMap<string, string>,
	t: Translate,
) {
	const mine = days.filter((d) => monthOf(d.day) === month && d.day <= today);
	const expected = mine.reduce((n, d) => n + d.expected, 0);
	const inn = mine.reduce((n, d) => n + d.in, 0);
	const leave: Record<string, number> = {};
	for (const d of mine) for (const [k, n] of Object.entries(d.leave)) leave[k] = (leave[k] ?? 0) + n;
	const all = days.filter((d) => monthOf(d.day) === month);
	const where = (ids: readonly string[]) => ids.map((id) => shortPlace(places.get(id) ?? '')).join(', ');
	const short = (day: string) => shortDay(day);
	return {
		rate: pct(inn, expected),
		leave: Object.entries(leave).map(([k, n]) => ({ cls: leaveLook(k).cls, text: `${k} ${n}` })),
		unmarked: mine.reduce((n, d) => n + d.unmarked, 0),
		extra: all
			.filter((d) => d.extraDays.length)
			.map((d) =>
				[
					short(d.day),
					where(d.extraDays.map((x) => x.locationId)),
					(d.extraDays[0] as OverviewDay['extraDays'][number]).reason,
					...(d.day <= today ? [t('cal_n_worked', { n: d.in })] : []),
					extraPay((d.extraDays[0] as OverviewDay['extraDays'][number]).rules, t),
				]
					.filter(Boolean)
					.join(' · '),
			),
		closed: all
			.filter((d) => d.closures.length)
			.map((d) => {
				const c = d.closures[0] as OverviewDay['closures'][number];
				return [
					short(d.day),
					where(d.closures.map((x) => x.locationId)),
					c.reason,
					t(c.paid ? 'cal_paid' : 'cal_unpaid'),
				].join(' · ');
			}),
		holidays: all.filter((d) => d.holiday).map((d) => `${short(d.day)} ${d.holiday}`),
	};
}

/** "2 Oct": a day in a list, on one line. */
export function shortDay(day: string): string {
	return dateWords(
		new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', {
			day: 'numeric',
			month: 'short',
			timeZone: 'UTC',
		}),
	);
}

/* -------------------------------------------------------------------------------------- dots: quarter and year */

/** A day as a dot of the quarter and year views: the share who came in (or on leave), holidays, offs, days ahead. */
export function rateDot(
	day: string,
	d: OverviewDay | undefined,
	today: string,
	mode: 'rate' | 'leave',
	t: Translate,
): { cls: string; ks: string; title: string } {
	const title = shortDay(day);
	if (d?.holiday) return { cls: 'cal-dot-holiday', ks: 'holiday', title: `${title} · ${d.holiday}` };
	if (day === today) return { cls: 'cal-today cal-dot-today', ks: 'today', title: t('cal_kind_today') };
	if (day > today)
		return d?.off
			? { cls: 'cal-dot-off cal-dot-later', ks: 'off upcoming', title: `${title} · ${t('cal_kind_off')}` }
			: { cls: 'cal-dot-up', ks: 'upcoming', title };
	if (!d || d.off || (!d.expected && !d.closures.length))
		return { cls: 'cal-dot-off', ks: 'off', title: `${title} · ${t('cal_kind_off')}` };
	if (!d.expected) return { cls: 'cal-dot-closed', ks: 'closed', title: `${title} · ${t('cal_kind_closed')}` };
	if (mode === 'rate') {
		const rate = d.in / d.expected;
		const step = rate >= 0.95 ? 1 : rate >= 0.88 ? 2 : rate >= 0.8 ? 3 : 4;
		return {
			cls: `cal-dot-r${step}`,
			ks: 'present',
			title: `${title} · ${t('cal_rate_in', { n: Math.round(rate * 100) })}`,
		};
	}
	const load = Object.values(d.leave).reduce((a, b) => a + b, 0) / d.expected;
	const step = load >= 0.15 ? 1 : load >= 0.08 ? 2 : load > 0.02 ? 3 : 4;
	return {
		cls: `cal-dot-l${step}`,
		ks: 'leave',
		title: `${title} · ${t('cal_load_on', { n: Math.round(load * 100) })}`,
	};
}

/** A month's line under a mini month (P05): the share who came in and leave days, its run's state; or so far. */
export function monthFoot(
	days: readonly OverviewDay[],
	month: string,
	today: string,
	run: AttendanceOverview['months'][number] | undefined,
	t: Translate,
): { text: string; badge: Pill; lock: boolean } {
	const mine = days.filter((d) => monthOf(d.day) === month);
	const badge = runBadge(run?.run ?? null, t);
	if (lastOf(month) >= today) {
		const so = mine.filter((d) => d.day <= today).length;
		return { text: t('cal_q_progress', { n: so, of: mine.length }), badge, lock: !!run?.locked };
	}
	const expected = mine.reduce((n, d) => n + d.expected, 0);
	const inn = mine.reduce((n, d) => n + d.in, 0);
	const leave = mine.reduce((n, d) => n + Object.values(d.leave).reduce((a, b) => a + b, 0), 0);
	return { text: t('cal_q_in', { rate: pct(inn, expected), n: leave }), badge, lock: !!run?.locked };
}

/** A payroll run's state as a badge: paid, published, approved, a draft, or not run. */
export function runBadge(status: string | null, t: Translate): Pill {
	if (status === 'paid') return { cls: 'bg-success', text: t('cal_run_paid') };
	if (status === 'posted') return { cls: 'bg-success', text: t('cal_run_posted') };
	if (status === 'approved') return { cls: 'bg-info text-dark', text: t('cal_run_approved') };
	if (status === 'draft') return { cls: 'bg-warning text-dark', text: t('cal_run_draft') };
	return { cls: 'bg-light text-dark border', text: t('cal_run_none') };
}

/* --------------------------------------------------------------------------------------------- one person's day */

/** What the calendars need of a person's location calendar and roll to read their day. */
export interface PersonFrame {
	today: string;
	minutesNow: number | null;
	roll: { joinedOn: string; leftOn: string | null };
	shift: { start: string; end: string; graceMinutes: number };
	offDays: readonly string[];
	holidays: readonly { day: string; name: string }[];
	closures: readonly { day: string; reason: string; paid: boolean }[];
	extraDays: readonly { day: string; reason: string; rules?: readonly ExtraDayRule[] }[];
}

/** A person's day read the same way as everywhere (core's `calendarDayOf`). */
export function dayOf(day: string, record: AttendanceDay | null, f: PersonFrame): CalendarDayOf {
	return calendarDayOf({
		day,
		today: f.today,
		minutesNow: f.minutesNow,
		roll: f.roll,
		record,
		calendar: {
			offDays: [...f.offDays],
			holidays: [...f.holidays],
			closures: [...f.closures],
			extraDays: [...f.extraDays],
		},
		shift: { ...f.shift, fullDayHours: 8 },
	});
}

/** A day's pill for a worked day: "Present", "Late +12m", "Left 100m early", "½ day", "Absent". */
export function workedPill(k: CalendarDayOf, t: Translate): Pill | null {
	switch (k.kind) {
		case 'present':
			return { cls: 'bg-success', text: t('cal_present') };
		case 'late':
			return { cls: 'bg-success cal-late', text: t('cal_late_n', { n: k.lateMinutes }) };
		case 'early':
			return { cls: 'bg-success cal-early', text: t('cal_early_n', { n: k.earlyMinutes }) };
		case 'half':
			return { cls: 'bg-warning text-dark', text: t('cal_half_day') };
		case 'incomplete':
			return { cls: 'bg-warning text-dark', text: t('cal_no_out') };
		case 'absent':
			return { cls: 'bg-danger', text: t('cal_absent') };
		default:
			return null;
	}
}

/** Leave asked for and waiting, hatched in its type's colour: "½ CL". */
export const askedPill = (key: string, half: boolean): Pill => ({
	cls: 'cal-asked',
	text: half ? `½ ${key}` : key,
	colour: leaveLook(key).colour,
	icon: 'ri-time-line',
});

export interface PersonCell {
	day: string;
	num: number;
	other: boolean;
	cls: string;
	ks: string;
	lock: boolean;
	/** The change-asked mark, with what was asked on hover. */
	badge: string | null;
	/** A line above the pill: a holiday's flag, a closure, an extra day. */
	head: { icon: string; text: string; cls: string } | null;
	pill: Pill | null;
	lines: string[];
}

/**
 * One day of a person's month (P07): every kind in its own colour or pattern, with its in and out times, its leave
 * type, what waits on it, holidays and closures by name, an extra day and what it earns, and the lock.
 */
export function personCell(
	day: string,
	month: string,
	record: AttendanceDay | null,
	f: PersonFrame,
	locked: ReadonlySet<string>,
	leaveNames: ReadonlyMap<string, string>,
	t: Translate,
	approver: string,
): PersonCell {
	const k = dayOf(day, record, f);
	const other = monthOf(day) !== month;
	const cls: string[] = [];
	const ks: string[] = [];
	const lines: string[] = [];
	let head: PersonCell['head'] = null;
	let pill: Pill | null = null;
	let badge: string | null = null;
	const times = record?.inAt ? `${istClock(record.inAt)}–${record.outAt ? istClock(record.outAt) : ''}` : '';
	const extra = f.extraDays.find((x) => x.day === day);
	if (k.kind === 'not_employed') {
		cls.push('cal-not-employed');
		ks.push('not_employed');
		lines.push(t('cal_not_employed'));
	} else if (k.kind === 'off' && extra) {
		cls.push('table-light');
		ks.push('extra');
		head = { icon: 'ri-add-circle-line', text: t('cal_extra_day'), cls: 'd-block text-success fw-semibold' };
		lines.push(extra.reason);
	} else if (k.kind === 'off') {
		cls.push('table-secondary');
		ks.push('off');
		lines.push(t('cal_kind_off'));
	} else if (k.kind === 'holiday') {
		cls.push('table-info');
		ks.push('holiday');
		head = {
			icon: 'ri-flag-line',
			text: f.holidays.find((h) => h.day === day)?.name ?? t('cal_kind_holiday'),
			cls: 'fw-semibold',
		};
	} else if (k.kind === 'closed') {
		const c = f.closures.find((x) => x.day === day) as PersonFrame['closures'][number];
		cls.push('table-primary');
		ks.push('closed');
		head = { icon: 'ri-door-closed-line', text: t('cal_kind_closed'), cls: 'fw-semibold' };
		lines.push(`${c.reason} · ${t(c.paid ? 'cal_paid' : 'cal_unpaid')}`);
	} else if (k.kind === 'leave') {
		const key = k.leaveKey ?? '';
		ks.push(`leave:${key}`);
		pill = { cls: leaveLook(key).cls, text: k.half ? `½ ${key}` : key };
		lines.push(`${leaveNames.get(key) ?? key}${k.upcoming ? ` · ${t('cal_approved')}` : ''}`);
	} else if (extra && k.kind !== 'unmarked' && k.kind !== 'upcoming') {
		cls.push('table-light');
		ks.push('extra');
		head = { icon: 'ri-add-circle-line', text: t('cal_extra_day'), cls: 'd-block text-success fw-semibold' };
		pill = { cls: 'bg-success', text: t('cal_worked') };
		lines.push([times, extraPay(extra.rules ?? [], t)].filter(Boolean).join(' · '));
	} else if (k.kind === 'unmarked' || k.kind === 'upcoming') {
		if (k.asked?.leave) {
			const key = k.asked.leaveKey as string;
			ks.push('asked');
			pill = askedPill(key, k.asked.half);
			lines.push(t('cal_waiting'));
		} else if (k.kind === 'unmarked') {
			ks.push('unmarked');
			pill = { cls: 'cal-unmarked', text: t('cal_kind_unmarked'), icon: 'ri-error-warning-line' };
		}
		if (k.asked && !k.asked.leave && record?.pending) {
			ks.push('change');
			badge = t('cal_change_asked_title', { what: changeWords(record.pending, t), who: approver });
		}
	} else {
		ks.push(k.kind === 'incomplete' ? 'half' : k.kind);
		pill = workedPill(k, t);
		if (times) lines.push(day === f.today && !record?.outAt ? `${times.replace(/–$/, '')} –` : times);
	}
	if (day === f.today) {
		cls.push('cal-today');
		ks.push('today');
	} else if (k.upcoming) {
		cls.push('cal-upcoming');
		ks.push('upcoming');
	}
	if (other) cls.push('cal-other');
	return {
		day,
		num: dayNumber(day),
		other,
		cls: cls.join(' '),
		ks: ks.join(' '),
		lock: locked.has(monthOf(day)),
		badge,
		head,
		pill,
		lines,
	};
}

/** A change asked, in words: "present, in 10:20, out 19:40". */
export function changeWords(p: NonNullable<AttendanceDay['pending']>, t: Translate): string {
	const parts = [t(`cal_st_${p.status}`)];
	if (p.inAt) parts.push(t('cal_in_time', { time: istClock(p.inAt) }));
	if (p.outAt) parts.push(t('cal_out_time', { time: istClock(p.outAt) }));
	return parts.join(', ');
}

/** A person's frame from their calendar as read (My calendar, the employee's Calendar tab). */
export function frameOf(cal: PersonCalendar, minutesNow: number | null): PersonFrame {
	return {
		today: cal.today,
		minutesNow,
		roll: { joinedOn: cal.employee.joinedOn, leftOn: cal.employee.leftOn },
		shift: cal.employee.shift,
		offDays: cal.offDays,
		holidays: cal.holidays,
		closures: cal.closures,
		extraDays: cal.extraDays,
	};
}

/** A person's frame from their store's month (the week roster and the day). */
export function frameFromGrid(
	grid: Pick<AttendanceMonthGrid, 'offDays' | 'holidays' | 'closures' | 'extraDays' | 'today'>,
	p: AttendanceMonthGrid['people'][number],
	minutesNow: number | null,
): PersonFrame {
	const shift = p.shift ?? { start: '10:00', end: '19:00', graceMinutes: 0 };
	return {
		today: grid.today ?? '',
		minutesNow,
		roll: { joinedOn: p.joinedOn ?? '0000-01-01', leftOn: p.leftOn ?? null },
		shift,
		offDays: grid.offDays,
		holidays: grid.holidays,
		closures: grid.closures,
		extraDays: grid.extraDays,
	};
}

/* --------------------------------------------------------------------------------------- the person's year dots */

/** A person's day as a dot of their year (P08): its kind's colour, a ring for late, hatching for asks. */
export function statusDot(
	day: string,
	record: AttendanceDay | null,
	f: PersonFrame,
): { cls: string; colour: string | null; ks: string } {
	const k = dayOf(day, record, f);
	if (day === f.today) return { cls: 'cal-today cal-dot-today', colour: null, ks: 'today' };
	if (k.kind === 'leave')
		return { cls: 'cal-dot-leave', colour: leaveLook(k.leaveKey ?? '').colour, ks: `leave:${k.leaveKey ?? ''}` };
	if ((k.kind === 'unmarked' || k.kind === 'upcoming') && k.asked?.leave)
		return { cls: 'cal-dot-asked', colour: leaveLook(k.asked.leaveKey as string).colour, ks: 'asked' };
	const extra = f.extraDays.some((x) => x.day === day);
	if (extra && ['present', 'late', 'early', 'half'].includes(k.kind))
		return { cls: 'cal-dot-extra', colour: null, ks: 'extra' };
	const kind = k.kind === 'incomplete' ? 'half' : k.kind === 'not_employed' ? 'off' : k.kind;
	return { cls: `cal-dot-${kind}`, colour: null, ks: kind };
}

/** A person's payslip state under a mini month (P08). */
export function payslipBadge(status: string | null, t: Translate): Pill {
	if (status === 'paid') return { cls: 'bg-success', text: t('cal_payslip_paid') };
	if (status === 'posted') return { cls: 'bg-success', text: t('cal_payslip_posted') };
	return runBadge(status, t);
}

/* --------------------------------------------------------------------------------------------- the day's track */

/** Where a time falls on the day's track, in %, between the first and last hour. */
export function trackAt(time: string, fromHour: number, toHour: number): number {
	const span = (toHour - fromHour) * 60;
	return Math.max(0, Math.min(100, ((minutesOf(time) - fromHour * 60) / span) * 100));
}

/** The hours the day's track covers: 09:00 to 21:00, wider when a shift starts earlier or ends later. */
export function trackHours(shifts: readonly { start: string; end: string }[]): { from: number; to: number } {
	const starts = shifts.map((s) => Math.floor(minutesOf(s.start) / 60));
	const ends = shifts.map((s) => Math.ceil(minutesOf(s.end) / 60));
	return { from: Math.min(9, ...starts), to: Math.max(21, ...ends) };
}

/** Minutes between two clock times (0 when the second is earlier). */
export const minutesBetween = (a: string, b: string) => Math.max(0, minutesOf(b) - minutesOf(a));
export const clockPlus = (time: string, minutes: number) => {
	const m = minutesOf(time) + minutes;
	return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/* ---------------------------------------------------------------------------------- the week roster and the day */

export type GridPerson = AttendanceMonthGrid['people'][number];
/** A person's record of a day in their store's month (set, or asked for). */
export const recordOf = (p: GridPerson, day: string): AttendanceDay | null => p.days.find((d) => d.day === day) ?? null;

/** "Day 10:30–19:30": a shift's name without the word "shift", with its hours. */
export function shiftLine(shift: { name: string; start: string; end: string } | undefined): string {
	if (!shift) return '';
	const name = shift.name.replace(/\s+shift$/i, '');
	return `${name ? `${name} ` : ''}${shift.start}–${shift.end}`;
}

export interface WeekCell {
	cls: string;
	ks: string;
	pill: Pill | null;
	lines: string[];
	lock: boolean;
	/** The day can be opened (a day on the roll). */
	open: boolean;
}

/** One person's day in the week roster (P02): the mark with in and out times, leave, today, the shift to come. */
export function weekCell(
	day: string,
	record: AttendanceDay | null,
	f: PersonFrame,
	locked: boolean,
	leaveNames: ReadonlyMap<string, string>,
	t: Translate,
): WeekCell {
	const k = dayOf(day, record, f);
	const isToday = day === f.today;
	const later = k.upcoming ? ' cal-upcoming' : '';
	const make = (cellCls: string, more: Partial<Omit<WeekCell, 'cls'>>): WeekCell => ({
		cls: [isToday ? 'cal-today' : '', cellCls.trim()].filter(Boolean).join(' '),
		ks: '',
		pill: null,
		lines: [],
		lock: false,
		open: true,
		...more,
	});
	const times = record?.inAt ? `${istClock(record.inAt)}–${record.outAt ? istClock(record.outAt) : ''}` : '';
	const extra = f.extraDays.some((x) => x.day === day);
	if (k.kind === 'not_employed')
		return make('cal-not-employed', { ks: 'not_employed', lines: [t('cal_not_employed')], open: false });
	if (k.kind === 'off' && !extra)
		return make(`text-center table-secondary${later}`, {
			ks: `off${later ? ' upcoming' : ''}`,
			pill: { cls: 'bg-light text-dark border', text: t('cal_kind_off') },
		});
	if (k.kind === 'holiday')
		return make(`table-info${later}`, {
			ks: 'holiday',
			lines: [f.holidays.find((h) => h.day === day)?.name ?? ''],
		});
	if (k.kind === 'closed') return make('table-primary', { ks: 'closed', lines: [t('cal_kind_closed')] });
	if (k.kind === 'leave') {
		const key = k.leaveKey ?? '';
		return make(later, {
			ks: `leave:${key}`,
			pill: { cls: leaveLook(key).cls, text: k.half ? `½ ${key}` : key },
			lines: [leaveNames.get(key) ?? key],
			lock: locked,
		});
	}
	if (k.asked?.leave)
		return make(later, {
			ks: 'asked',
			pill: askedPill(k.asked.leaveKey as string, k.asked.half),
			lines: [t('cal_waiting')],
		});
	if (k.kind === 'off') return make(`table-light${later}`, { ks: 'extra', lines: [t('cal_extra_day')] });
	if (k.kind === 'upcoming')
		return make('cal-upcoming', {
			ks: isToday ? 'upcoming today' : 'upcoming',
			lines: [isToday ? t('cal_starts', { time: f.shift.start }) : `${f.shift.start}–${f.shift.end}`],
		});
	if (k.kind === 'unmarked')
		return make('', {
			ks: 'unmarked',
			pill: { cls: 'cal-unmarked', text: t('cal_kind_unmarked'), icon: 'ri-error-warning-line' },
			lines: isToday ? [t('cal_shift_at', { time: f.shift.start })] : [],
			lock: locked,
		});
	const pill = workedPill(k, t) as Pill;
	const running = isToday && !record?.outAt;
	return make('', {
		ks: k.kind,
		pill: running && k.kind === 'present' ? { ...pill, text: t('cal_in') } : pill,
		lines: times ? [running ? `${times.replace(/–$/, '')} –` : times] : [],
		lock: locked,
	});
}

/** A span on the day's track: where it starts and how wide, in %. */
export interface Span {
	left: number;
	width: number;
}

export interface DayRow {
	employeeId: string;
	locationId: string;
	name: string;
	sub: string;
	/** Not marked first, then those in, those starting later, then the rest. */
	order: number;
	rowCls: string;
	ks: string;
	shift: Span & { faded: number };
	worked: Span | null;
	late: Span | null;
	tick: number | null;
	pill: Pill | null;
	/** The day's own pill in the day's panel: "Present", "Late +12m", the leave (P04). */
	word: Pill | null;
	line: string;
	/** In and out ("11:55–21:18"), and the shift's hours, for the day's panel. */
	times: string;
	hours: string;
	actions: 'mark' | 'change' | 'none';
}

/**
 * One person on the day's timeline (P03): their shift as a bar, the mark in as a tick, the time worked so far, the
 * minutes late after the grace striped; not marked rows a light red with Mark and Apply leave, leave rows greyed.
 */
export function dayRow(
	p: GridPerson,
	locationId: string,
	day: string,
	f: PersonFrame,
	now: string,
	hours: { from: number; to: number },
	leaveNames: ReadonlyMap<string, string>,
	t: Translate,
): DayRow {
	const record = recordOf(p, day);
	const k = dayOf(day, record, f);
	const at = (time: string) => trackAt(time, hours.from, hours.to);
	const span = (a: string, b: string): Span => ({ left: at(a), width: Math.max(0, at(b) - at(a)) });
	const inT = record?.inAt ? istClock(record.inAt) : null;
	const outT = record?.outAt ? istClock(record.outAt) : day === f.today ? now : null;
	const base: DayRow = {
		employeeId: p.employeeId,
		locationId,
		name: p.name,
		sub: [p.code, shiftLine(p.shift)].filter(Boolean).join(' · '),
		order: 3,
		rowCls: '',
		ks: k.kind,
		shift: { ...span(f.shift.start, f.shift.end), faded: 1 },
		worked: null,
		late: null,
		tick: null,
		pill: null,
		word: null,
		line: '',
		times: inT ? `${inT}–${record?.outAt ? istClock(record.outAt) : ''}` : '',
		hours: `${f.shift.start}–${f.shift.end}`,
		actions: 'none',
	};
	if (k.kind === 'unmarked')
		return {
			...base,
			order: 0,
			rowCls: 'cal-row-unmarked',
			pill: { cls: 'cal-unmarked', text: t('cal_kind_unmarked'), icon: 'ri-error-warning-line' },
			word: { cls: 'cal-unmarked', text: t('cal_kind_unmarked') },
			line:
				day === f.today
					? t('cal_past_start', { n: minutesBetween(clockPlus(f.shift.start, f.shift.graceMinutes), now) })
					: '',
			actions: 'mark',
		};
	if (k.kind === 'upcoming')
		return {
			...base,
			order: 2,
			rowCls: 'cal-upcoming',
			shift: { ...base.shift, faded: 0.5 },
			line: t('cal_starts_at', { time: f.shift.start }),
		};
	if (['present', 'late', 'early', 'half', 'incomplete'].includes(k.kind) && inT) {
		const worked = workedPill(k, t) as Pill;
		const out = record?.outAt ? istClock(record.outAt) : null;
		return {
			...base,
			order: 1,
			worked: outT ? span(inT, outT) : null,
			tick: at(inT),
			late: k.lateMinutes > 0 ? span(clockPlus(f.shift.start, f.shift.graceMinutes), inT) : null,
			pill: k.kind === 'present' ? { ...worked, text: t('cal_in_n', { time: inT }) } : worked,
			word: worked,
			line: k.kind === 'late' ? t('cal_in_at', { time: inT }) : out ? `${inT}–${out}` : t('cal_on_time'),
			actions: 'change',
		};
	}
	if (k.kind === 'leave') {
		const key = k.leaveKey ?? '';
		return {
			...base,
			ks: `leave:${key}`,
			rowCls: 'text-muted',
			shift: { ...base.shift, faded: 0.25 },
			pill: { cls: leaveLook(key).cls, text: `${key} · ${leaveNames.get(key) ?? key}` },
			word: { cls: leaveLook(key).cls, text: `${key} · ${leaveNames.get(key) ?? key}` },
			line: t('cal_approved'),
		};
	}
	if (k.kind === 'absent') return { ...base, pill: workedPill(k, t), word: workedPill(k, t), actions: 'change' };
	return { ...base, rowCls: 'text-muted', shift: { ...base.shift, faded: 0.25 }, line: t(`cal_kind_${k.kind}`) };
}

/** The day's chips over the timeline (P03): who is in of those expected, not marked, leave, starting later. */
export function dayChips(rows: readonly DayRow[], t: Translate): Pill[] {
	const expected = rows.filter((r) => r.order < 3 || r.ks.startsWith('leave:') || r.ks === 'absent').length;
	const inn = rows.filter((r) => r.order === 1).length;
	const unmarked = rows.filter((r) => r.order === 0).length;
	const later = rows.filter((r) => r.order === 2).length;
	const leave = new Map<string, number>();
	for (const r of rows) {
		const key = r.ks.startsWith('leave:') ? r.ks.slice(6) : '';
		if (key) leave.set(key, (leave.get(key) ?? 0) + 1);
	}
	return [
		{ cls: 'bg-success', text: t('cal_in_of', { in: inn, of: expected }) },
		...(unmarked ? [{ cls: 'cal-unmarked', text: t('cal_n_not_marked', { n: unmarked }) }] : []),
		...[...leave].map(([key, n]) => ({ cls: leaveLook(key).cls, text: `${key} ${n}` })),
		...(later ? [{ cls: 'bg-light text-dark border', text: t('cal_n_later', { n: later }) }] : []),
	];
}

/* --------------------------------------------------------------------------------------- the phone's month (P09) */

export interface PhoneCell {
	day: string;
	num: number;
	cls: string;
	ks: string;
	/** The leave type of a leave day, or of leave asked for. */
	leaveKey: string | null;
	/** A holiday's flag or an extra day's mark. */
	icon: string | null;
	pill: Pill | null;
	/** A change asked waits on the day. */
	badge: boolean;
}

/** One day of My calendar on a phone: the colour codes in a small cell, a short pill, a flag, the change mark. */
export function phoneCell(day: string, month: string, record: AttendanceDay | null, f: PersonFrame): PhoneCell {
	const k = dayOf(day, record, f);
	const cls: string[] = [];
	let icon: string | null = null;
	let pill: Pill | null = null;
	const extra = f.extraDays.some((x) => x.day === day);
	if (k.kind === 'not_employed') cls.push('cal-not-employed');
	else if (k.kind === 'off' && extra) {
		cls.push('table-light');
		icon = 'ri-add-circle-line text-success';
	} else if (k.kind === 'off') cls.push('table-secondary');
	else if (k.kind === 'holiday') {
		cls.push('table-info');
		icon = 'ri-flag-line';
	} else if (k.kind === 'closed') {
		cls.push('table-primary');
		icon = 'ri-door-closed-line';
	} else if (k.kind === 'leave')
		pill = { cls: leaveLook(k.leaveKey ?? '').cls, text: `${k.half ? '½' : ''}${k.leaveKey ?? ''}` };
	else if (k.asked?.leave) {
		const key = k.asked.leaveKey as string;
		pill = { cls: 'cal-asked', text: `${k.asked.half ? '½' : ''}${key}`, colour: leaveLook(key).colour };
	} else if (k.kind === 'unmarked') pill = { cls: 'cal-unmarked', text: '!' };
	else if (k.kind === 'late') pill = { cls: 'bg-success cal-late', text: `+${k.lateMinutes}` };
	else if (k.kind === 'present' || k.kind === 'early')
		pill = { cls: `bg-success${k.kind === 'early' ? ' cal-early' : ''}`, text: 'P' };
	else if (k.kind === 'half' || k.kind === 'incomplete') pill = { cls: 'bg-warning text-dark', text: '½' };
	else if (k.kind === 'absent') pill = { cls: 'bg-danger', text: 'A' };
	if (day === f.today) cls.push('cal-today');
	else if (k.upcoming) cls.push('cal-upcoming');
	if (monthOf(day) !== month) cls.push('cal-other');
	return {
		day,
		num: dayNumber(day),
		cls: cls.join(' '),
		ks: k.kind === 'leave' ? `leave:${k.leaveKey ?? ''}` : k.asked?.leave ? 'asked' : k.kind,
		leaveKey: k.kind === 'leave' ? k.leaveKey : k.asked?.leave ? k.asked.leaveKey : null,
		icon,
		pill,
		badge: !!k.asked && !k.asked.leave && k.kind !== 'not_employed',
	};
}
