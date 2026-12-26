import { NgTemplateOutlet } from '@angular/common';
import {
	Component,
	DestroyRef,
	computed,
	effect,
	inject,
	input,
	output,
	signal,
	untracked,
	viewChild,
	type TemplateRef,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia, addDays, monthEnd, monthPlus } from '@saha-textile/core-domain/days';
import { tallyDay } from '@saha-textile/core-domain/payroll-rules';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ATTENDANCE_KEYS, AttendanceGateway } from '@core/accounts/attendance.gateway';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { AuthStore } from '@core/state/auth.store';

import { rangeWords, weekdayDate } from '../attendance-words';
import { monthLabel, monthShortLabel } from '../payroll-format';
import { CalHeader, type CalPerson, type CalView } from './cal-header';
import { CalLegend, dimmed } from './cal-legend';
import {
	dayChips,
	dayOf,
	dayRow,
	daysThrough,
	firstOf,
	frameFromGrid,
	fyMonths,
	istClock,
	istMinutes,
	legendChip,
	legendLeave,
	legendRows,
	monthFoot,
	monthOf,
	monthPanel,
	monthWeeks,
	orgCell,
	rateDot,
	recordOf,
	shiftLine,
	shortDay,
	shortMonth,
	shortSeason,
	sixWeeks,
	tallyPills,
	trackHours,
	weekCell,
	weekdayOf,
	weeksOf,
	type DayRow,
	type GridPerson,
	type LegendRow,
	type OverviewDay,
	type Pill,
	type Season,
	type Translate,
} from './calendar-model';

import type { AttendanceMonthGrid } from '@saha-textile/contracts';

/** What the organisation calendar asks the attendance page to do with a person's day or a store's day. */
export interface CalAction {
	kind: 'mark' | 'leave' | 'change' | 'everyone' | 'closed' | 'extra' | 'unmark';
	locationId: string;
	day: string;
	employeeId?: string;
	/** L A (P14b): the days dragged along a person's row in the week roster, for Apply leave. */
	days?: readonly string[];
	from?: 'roster' | 'day';
}

/** L A (P14b): the days picked along one person's row of the week roster. */
export interface RosterPick {
	employeeId: string;
	name: string;
	locationId: string;
	days: readonly string[];
}

/** Staff-code order (ST-001 first), then names. */
export const byCode = (a: Pick<GridPerson, 'code' | 'name'>, b: Pick<GridPerson, 'code' | 'name'>) =>
	(a.code ?? '').localeCompare(b.code ?? '') || a.name.localeCompare(b.name);
/** The day's rows: not marked first, then in, starting later, the rest; each in staff-code order. */
export const byRow = (a: DayRow, b: DayRow) =>
	a.order - b.order || a.sub.localeCompare(b.sub) || a.name.localeCompare(b.name);
/** The panel's stores: those with days to answer first. */
export const unmarkedFirst = (a: { unmarked: number }, b: { unmarked: number }) => b.unmarked - a.unmarked;
/** The financial year's quarter a day is in (April to June first), as its three months. */
export function quarterMonths(day: string): string[] {
	const m = Number(day.slice(5, 7));
	const into = (m + 8) % 12;
	const first = monthPlus(monthOf(day), -(into % 3));
	return [first, monthPlus(first, 1), monthPlus(first, 2)];
}

/** The quarter's and year's dots by the share who came in, and by the share on leave (P05, P06). */
const RATE_COLOURS = ['#146c43', '#198754', '#75b798', '#ffc107'] as const;
const LOAD_COLOURS = ['#0a58ca', '#3d8bfd', '#9ec5fe', '#e7f1ff'] as const;

/** The kinds each view's legend lists (P01-P06), leave types added in their place. */
const KINDS: Record<'month' | 'week', readonly string[]> = {
	month: [
		'present',
		'extra',
		'absent',
		'unmarked',
		'*leave',
		'off',
		'holiday',
		'closed',
		'today',
		'upcoming',
		'locked',
	],
	week: [
		'present',
		'late',
		'half',
		'absent',
		'unmarked',
		'*leave',
		'asked',
		'off',
		'holiday',
		'closed',
		'today',
		'upcoming',
		'locked',
	],
};

/**
 * The organisation calendar (Portal Animation Brief section 14, K A; P01-P06, P10): all locations → one store → one
 * day. Month: each day's people in of those expected with a bar, leave by type, absences, days not answered, holidays,
 * closures and extra working days, the season picked as a band, and for the owner the day's sales from Insights; the
 * "This month" panel. Week: the store's roster, the person column fixed. Day: the timeline. A month's day opens its
 * roster panel. Quarter and Year: a dot per day by attendance rate or leave load. Custom: the month's look over any
 * range. The attendance page does what a day's buttons ask (`act`).
 */
@Component({
	selector: 'app-org-calendar',
	imports: [TranslocoModule, NgTemplateOutlet, CalHeader, CalLegend],
	templateUrl: './org-calendar.html',
	host: { '(document:pointerup)': 'endPick()' },
})
export class OrgCalendar {
	private readonly gateway = inject(AttendanceGateway);
	private readonly insights = inject(InsightsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly router = inject(Router);
	private readonly offcanvas = inject(NgbOffcanvas);

	/** The attendance page's month: the calendar opens at it and follows it. */
	readonly month = input('');
	readonly mayAsk = input(false);
	readonly mayEdit = input(false);
	readonly monthChange = output<string>();
	readonly act = output<CalAction>();

	/** The language's words, so everything worked out here reads again once they arrive. */
	private readonly words = toSignal(this.transloco.selectTranslation(), { initialValue: {} });
	readonly t: Translate = (key, params) => this.transloco.translate(key, params);

	readonly view = signal<CalView>('month');
	readonly anchor = signal(todayInIndia());
	readonly picked = signal<string[]>([]);
	readonly team = signal('');
	/** The season picked: an id, '' for every season, null until one is picked (the season of the dates shown). */
	readonly seasonPick = signal<string | null>(null);
	readonly custom = signal<{ from: string; to: string } | null>(null);
	readonly colourBy = signal<'rate' | 'leave'>('rate');
	readonly hidden = signal<readonly string[]>([]);
	readonly rosterDay = signal('');
	/** The clock, read again each minute for today's not marked and the timeline's red line. */
	readonly now = signal(new Date());

	private readonly rosterPanel = viewChild<TemplateRef<unknown>>('rosterPanel');

	constructor() {
		effect(() => {
			const month = this.month();
			if (!/^\d{4}-\d{2}$/.test(month)) return;
			untracked(() => {
				if (monthOf(this.anchor()) !== month)
					this.anchor.set(month === monthOf(todayInIndia()) ? todayInIndia() : firstOf(month));
			});
		});
		const tick = setInterval(() => this.now.set(new Date()), 60_000);
		inject(DestroyRef).onDestroy(() => clearInterval(tick));
	}

	/* ----------------------------------------------------------------------------------------- what is shown */

	/** The days the view covers (the month's whole weeks for the month). */
	readonly range = computed(() => {
		const a = this.anchor();
		switch (this.view()) {
			case 'day':
				return { from: a, to: a };
			case 'week': {
				const from = addDays(a, -weekdayOf(a));
				return { from, to: addDays(from, 6) };
			}
			case 'quarter': {
				const [first, , last] = quarterMonths(a) as [string, string, string];
				return { from: firstOf(first), to: monthEnd(last) };
			}
			case 'year': {
				const months = fyMonths(a);
				return { from: firstOf(months[0] as string), to: monthEnd(months[11] as string) };
			}
			case 'custom':
				return this.custom() ?? { from: firstOf(monthOf(a)), to: monthEnd(monthOf(a)) };
			default: {
				const weeks = monthWeeks(monthOf(a));
				return { from: (weeks[0] as string[])[0] as string, to: (weeks.at(-1) as string[])[6] as string };
			}
		}
	});

	readonly stores = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.stores,
		queryFn: () => firstValueFrom(this.gateway.stores()),
	}));
	readonly overview = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.overview({ ...this.range(), locationIds: this.picked(), department: this.team() }),
		queryFn: () =>
			firstValueFrom(
				this.gateway.overview({ ...this.range(), locationIds: this.picked(), department: this.team() }),
			),
	}));
	/** The stores read for the roster, the day and the panel: those picked, else every one in charge. */
	readonly storeIds = computed(() =>
		this.picked().length ? this.picked() : (this.stores.data() ?? []).map((s) => s.id),
	);
	/** The week and the day read each store's month (two months for a week across them); the panel its day's. */
	readonly gridMonths = computed(() => {
		const day = this.rosterDay();
		if (day) return [monthOf(day)];
		if (this.view() !== 'week' && this.view() !== 'day') return [];
		const { from, to } = this.range();
		return [...new Set([monthOf(from), monthOf(to)])];
	});
	readonly grids = injectQuery(() => ({
		queryKey: [...ATTENDANCE_KEYS.all, 'grids', this.gridMonths(), this.storeIds()],
		queryFn: async () =>
			Promise.all(
				this.gridMonths().flatMap((month) =>
					this.storeIds().map((locationId) => firstValueFrom(this.gateway.grid(month, locationId))),
				),
			),
		enabled: this.gridMonths().length > 0 && this.storeIds().length > 0,
	}));
	/** The oldest day whoever reads it may change (Settings › Date rules), the same at every location. */
	private readonly changeFrom = computed(() => this.grids.data()?.[0]?.changeFrom ?? '');
	readonly mayTouch = (day: string): boolean => this.mayAsk() && day >= this.changeFrom();
	/** On a day too old to change: from which day on they may. */
	readonly tooOldNote = (day: string): string | null =>
		this.mayAsk() && !this.mayTouch(day)
			? this.t('cal_change_from', { day: weekdayDate(this.changeFrom()) })
			: null;
	/** The owner's mark: each day's sales from Insights (only those who may read Insights). */
	readonly salesShown = computed(() => this.auth.permissions().includes('insights.index'));
	readonly salesRead = injectQuery(() => ({
		queryKey: INSIGHT_KEYS.read('sales/calendar'),
		queryFn: () => firstValueFrom(this.insights.read('sales/calendar')),
		enabled: this.salesShown(),
	}));

	readonly today = computed(() => this.overview.data()?.today ?? todayInIndia());
	readonly places = computed(() => new Map((this.stores.data() ?? []).map((s) => [s.id, s.name] as const)));
	readonly leaveNames = computed(
		() => new Map((this.overview.data()?.leaveTypes ?? []).map((l) => [l.key, l.name] as const)),
	);
	readonly seasons = computed<Season[]>(() => {
		const lang = this.lang();
		return (this.overview.data()?.seasons ?? []).map((s) => ({
			id: s.id,
			name: (s.name as Record<string, string>)[lang] ?? (s.name as Record<string, string>)['en'] ?? '',
			from: s.from,
			to: s.to,
		}));
	});
	/** The season picked, or the first the dates shown fall in (a year shows every season). */
	readonly season = computed(() => {
		const picked = this.seasonPick();
		if (picked !== null) return picked;
		if (this.view() === 'year') return '';
		const { from, to } = this.range();
		return this.seasons().find((s) => s.from <= to && s.to >= from)?.id ?? '';
	});
	readonly bands = computed(() => {
		const id = this.season();
		return id ? this.seasons().filter((s) => s.id === id) : this.seasons();
	});
	readonly people = computed<CalPerson[]>(() =>
		(this.overview.data()?.people ?? []).map((p) => ({
			id: p.id,
			name: p.name,
			sub: [this.places().get(p.locationId), p.code].filter(Boolean).join(' · '),
		})),
	);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly label = computed(() => {
		this.words();
		const lang = this.lang();
		const { from, to } = this.range();
		const a = this.anchor();
		switch (this.view()) {
			case 'day':
				return weekdayDate(a);
			case 'week':
			case 'custom':
				return rangeWords(from, to);
			case 'quarter':
				return `${this.short(monthOf(from)).replace(/\s\d{4}$/, '')} – ${this.short(monthOf(to))}`;
			case 'year':
				return `${this.short(monthOf(from))} – ${this.short(monthOf(to))}`;
			default:
				return monthLabel(monthOf(a), lang);
		}
	});

	private readonly byDay = computed(
		() => new Map((this.overview.data()?.days ?? []).map((d) => [d.day, d] as const)),
	);
	readonly dayOfOverview = (day: string): OverviewDay | undefined => this.byDay().get(day);
	private readonly lockedMonths = computed(
		() => new Set((this.overview.data()?.months ?? []).filter((m) => m.locked).map((m) => m.month)),
	);
	private readonly sales = computed(() => {
		const read = this.salesShown() ? this.salesRead.data() : undefined;
		return read ? new Map(read.days.map((d) => [d.day, d.sales] as const)) : null;
	});

	/** The legend's rows for the view: the month's, the week's, or (day) the kinds the day shows. */
	readonly legend = computed<LegendRow[]>(() => {
		this.words();
		const view = this.view();
		const types = this.overview.data()?.leaveTypes ?? [];
		const used = new Set(Object.keys(Object.assign({}, ...(this.overview.data()?.days ?? []).map((d) => d.leave))));
		const leave = legendLeave(types, used);
		if (view === 'day') {
			const kinds = [
				...new Set(this.dayRows().map((r) => (r.ks === 'early' || r.ks === 'half' ? 'present' : r.ks))),
			];
			const order = ['present', 'late', 'unmarked', ...leave, 'absent', 'off', 'holiday', 'closed', 'upcoming'];
			return legendRows(
				order.filter((k) => kinds.includes(k)),
				this.leaveNames(),
				this.t,
			);
		}
		const list = (view === 'week' ? KINDS.week : KINDS.month).flatMap((k) => (k === '*leave' ? leave : [k]));
		return legendRows(list, this.leaveNames(), this.t);
	});
	readonly hid = (ks: string) => dimmed(ks, this.hidden());
	/** "Sep 2026". */
	private readonly short = (month: string) =>
		shortMonth(month, monthLabel(month, this.lang()), monthShortLabel(month, this.lang()), this.lang());
	/** Monday first: the weekday keys 1 to 6, then 0 (Sunday). */
	readonly weekdays = [1, 2, 3, 4, 5, 6, 0] as const;
	readonly dayName = (day: string) => weekdayDate(day);
	readonly seasonShort = (name: string) => shortSeason(name);

	/* --------------------------------------------------------------------------------------------- month */

	private readonly cellOptions = computed(() => {
		const sales = this.sales();
		const { from, to } = this.range();
		const inView = sales ? [...sales].filter(([d]) => d >= from && d <= to).map(([, v]) => v) : [];
		return {
			today: this.today(),
			lockedMonths: this.lockedMonths(),
			bands: this.bands(),
			places: this.places(),
			sales,
			maxSales: Math.max(0, ...inView),
			month: this.view() === 'custom' ? null : monthOf(this.anchor()),
			from,
			to,
		};
	});
	readonly monthGrid = computed(() => {
		this.words();
		const o = this.cellOptions();
		const weeks = this.view() === 'custom' ? weeksOf(o.from, o.to) : monthWeeks(monthOf(this.anchor()));
		return weeks.map((w) => w.map((day) => orgCell(day, this.dayOfOverview(day), o, this.t)));
	});
	readonly panel = computed(() => {
		this.words();
		const data = this.overview.data();
		if (!data) return null;
		const month = monthOf(this.anchor());
		const info = data.months.find((m) => m.month === month);
		return {
			...monthPanel(data.days, month, this.today(), this.places(), this.t),
			locked: info?.locked
				? this.t('cal_locked_note', {
						month: monthLabel(month, this.lang()).split(' ')[0],
						state: this.t(`cal_run_state_${info.run ?? 'none'}`, {
							on: info.paidOn ? shortDay(info.paidOn) : '',
						}),
					})
				: '',
		};
	});

	/* ------------------------------------------------------------------------------- week, day and the panel */

	/** Each store's people, with their month's grid for each day of the range. */
	private readonly rosterPeople = computed(() => {
		const grids = this.grids.data() ?? [];
		const minutes = istMinutes(this.now());
		const team = this.team();
		return this.storeIds().map((locationId) => {
			const mine = grids.filter((g) => g.locationId === locationId);
			const people = new Map<
				string,
				{ p: GridPerson; byMonth: Map<string, { grid: AttendanceMonthGrid; p: GridPerson }> }
			>();
			for (const grid of mine)
				for (const p of grid.people.filter((x) => !team || x.department === team)) {
					const known = people.get(p.employeeId) ?? { p, byMonth: new Map() };
					known.byMonth.set(grid.month, { grid, p });
					people.set(p.employeeId, known);
				}
			return {
				locationId,
				name: this.places().get(locationId) ?? '',
				locked: (month: string) => !!mine.find((g) => g.month === month)?.lockedAt,
				people: [...people.values()],
				minutes,
			};
		});
	});
	readonly weekDays = computed(() => daysThrough(this.range().from, this.range().to));
	readonly weekRows = computed(() => {
		this.words();
		const days = this.weekDays();
		return this.rosterPeople()
			.map((store) => {
				// The roster in staff-code order (P02), as the attendance grid lists the staff.
				const people = [...store.people].sort((a, b) => byCode(a.p, b.p));
				const rows = people.map(({ p, byMonth }) => ({
					p,
					sub: [p.code, shiftLine(p.shift)].filter(Boolean).join(' · '),
					cells: days.map((day) => {
						const at = byMonth.get(monthOf(day));
						if (!at) return { day, cell: null };
						const frame = frameFromGrid(at.grid, at.p, day === this.today() ? store.minutes : null);
						return {
							day,
							cell: weekCell(
								day,
								recordOf(at.p, day),
								frame,
								store.locked(monthOf(day)),
								this.leaveNames(),
								this.t,
							),
						};
					}),
				}));
				const foot = days.map((day) => {
					const kinds = store.people.flatMap(({ byMonth }) => {
						const at = byMonth.get(monthOf(day));
						return at
							? [
									dayOf(
										day,
										recordOf(at.p, day),
										frameFromGrid(at.grid, at.p, day === this.today() ? store.minutes : null),
									),
								]
							: [];
					});
					const tally = tallyDay(kinds);
					if (!tally.expected) return { day, cls: 'text-center text-muted', text: '—' };
					if (day === this.today())
						return {
							day,
							cls: 'cal-today',
							text: this.t('cal_in_so_far', { in: tally.in, of: tally.expected }),
						};
					if (day > this.today())
						return { day, cls: 'cal-upcoming', text: this.t('cal_on_roster', { n: tally.expected }) };
					return { day, cls: '', text: this.t('cal_in_of', { in: tally.in, of: tally.expected }) };
				});
				return { ...store, rows, foot };
			})
			.filter((store) => store.rows.length);
	});
	readonly weekHead = (day: string) => {
		const name = this.t(`payroll_weekday_${new Date(`${day}T00:00:00Z`).getUTCDay()}`);
		const first = this.weekDays()[0] as string;
		const month = monthOf(day) === monthOf(first) && monthOf(first) !== monthOf(this.weekDays().at(-1) as string);
		return `${name} ${Number(day.slice(8))}${month ? ` ${shortDay(day).split(' ')[1]}` : ''}`;
	};

	/** The day's timeline: every person at the stores picked, not marked first. */
	readonly hours = computed(() =>
		trackHours(this.rosterPeople().flatMap((s) => s.people.flatMap(({ p }) => (p.shift ? [p.shift] : [])))),
	);
	readonly hourMarks = computed(() => {
		const { from, to } = this.hours();
		return Array.from({ length: to - from + 1 }, (_, i) => ({
			left: (i / (to - from)) * 100,
			text: `${String(from + i).padStart(2, '0')}:00`,
		}));
	});
	readonly nowClock = computed(() => istClock(this.now().toISOString()));
	readonly nowAt = computed(() => {
		const { from, to } = this.hours();
		const [h, m] = this.nowClock().split(':').map(Number) as [number, number];
		return Math.max(0, Math.min(100, ((h * 60 + m - from * 60) / ((to - from) * 60)) * 100));
	});
	readonly dayRows = computed<DayRow[]>(() => this.rowsOf(this.anchor()));
	readonly dayChipList = computed<Pill[]>(() => {
		this.words();
		return dayChips(this.dayRows(), this.t);
	});

	private rowsOf(day: string): DayRow[] {
		this.words();
		const now = this.nowClock();
		return this.rosterPeople()
			.flatMap((store) =>
				store.people.flatMap(({ byMonth }) => {
					const at = byMonth.get(monthOf(day));
					if (!at) return [];
					const frame = frameFromGrid(at.grid, at.p, day === this.today() ? store.minutes : null);
					const row = dayRow(
						at.p,
						store.locationId,
						day,
						frame,
						now,
						this.hours(),
						this.leaveNames(),
						this.t,
					);
					return row.ks === 'not_employed' ? [] : [row];
				}),
			)
			.sort(byRow);
	}

	/** The panel's day (P04): each store's people, not marked first, the stores with days to answer first. */
	readonly roster = computed(() => {
		const day = this.rosterDay();
		if (!day) return null;
		this.words();
		const rows = this.rowsOf(day);
		const d = this.dayOfOverview(day);
		const stores = this.storeIds()
			.map((locationId) => {
				// Not marked first, then everyone else by name (P04).
				const mine = rows
					.filter((r) => r.locationId === locationId)
					.sort((a, b) => Number(a.order !== 0) - Number(b.order !== 0) || a.name.localeCompare(b.name));
				// Today's calendar actions stay with the day: an extra working day on a day off, a mark taken off.
				const marked = d?.closures.some((c) => c.locationId === locationId)
					? 'closed'
					: d?.extraDays.some((x) => x.locationId === locationId)
						? 'extra'
						: null;
				return {
					locationId,
					name: this.places().get(locationId) ?? '',
					rows: mine,
					unmarked: mine.filter((r) => r.order === 0).length,
					marked,
					off: !marked && mine.every((r) => r.ks === 'off' || r.ks === 'holiday'),
				};
			})
			.filter((s) => s.rows.length)
			.sort(unmarkedFirst);
		return {
			day,
			title: weekdayDate(day),
			chips: [
				{ cls: 'bg-success', text: this.t('cal_in_of', { in: d?.in ?? 0, of: d?.expected ?? 0 }) },
				...(d?.unmarked ? [{ cls: 'cal-unmarked', text: this.t('cal_n_not_marked', { n: d.unmarked }) }] : []),
				...(d ? tallyPills({ leave: d.leave, absent: 0 }, this.t) : []),
			] as Pill[],
			stores,
		};
	});

	/* ------------------------------------------------------------------------------------- quarter and year */

	readonly quarter = computed(() => {
		this.words();
		const data = this.overview.data();
		return quarterMonths(this.anchor()).map((month) => ({
			month,
			name: monthLabel(month, this.lang()),
			season: this.seasonLine(month),
			weeks: this.dots(month),
			foot: data
				? monthFoot(
						data.days,
						month,
						this.today(),
						data.months.find((m) => m.month === month),
						this.t,
					)
				: null,
		}));
	});
	readonly year = computed(() => {
		this.words();
		return fyMonths(this.anchor()).map((month) => ({
			month,
			name: this.short(month),
			season: this.seasonLine(month),
			weeks: this.dots(month),
		}));
	});
	readonly rateLegend = computed<LegendRow[]>(() => {
		this.words();
		const rate = this.colourBy() === 'rate';
		const colours = rate ? RATE_COLOURS : LOAD_COLOURS;
		const chips = colours.map((colour, i) => ({
			kind: rate ? 'present' : 'leave',
			words: this.t(`${rate ? 'cal_rate_' : 'cal_load_'}${i + 1}`),
			swatch: `background:${colour}`,
		}));
		const days = (
			rate ? ['holiday', 'closed', 'off', 'today', 'upcoming'] : ['holiday', 'off', 'today', 'upcoming']
		).map((k) => legendChip(k, new Map(), this.t));
		return [
			{ label: this.t(rate ? 'cal_group_came_in' : 'cal_group_on_leave'), items: chips },
			{ label: this.t('cal_group_days'), items: days },
		];
	});

	/** Under a small month's name, the month's own season, whichever is picked (P05, P06). */
	private seasonLine(month: string): Season | null {
		return this.seasons().find((s) => s.to >= firstOf(month) && s.from <= monthEnd(month)) ?? null;
	}

	private dots(month: string) {
		const mode = this.colourBy();
		return sixWeeks(month).map((week) =>
			week.map((day) =>
				day && monthOf(day) === month
					? {
							day,
							num: Number(day.slice(8)),
							...rateDot(day, this.dayOfOverview(day), this.today(), mode, this.t),
						}
					: null,
			),
		);
	}

	/* ------------------------------------------------------------------------------------------- actions */

	setView(view: CalView): void {
		this.view.set(view);
		this.rosterDay.set('');
	}

	/** ‹ and › move by the view's length; Today comes back to today. */
	move(step: -1 | 0 | 1): void {
		const a = this.anchor();
		if (!step) {
			this.anchor.set(this.today());
			if (this.view() === 'custom') this.custom.set(null);
		} else {
			const view = this.view();
			if (view === 'day') this.anchor.set(addDays(a, step));
			else if (view === 'week') this.anchor.set(addDays(a, 7 * step));
			else if (view === 'quarter') this.anchor.set(firstOf(monthPlus(monthOf(a), 3 * step)));
			else if (view === 'year') this.anchor.set(firstOf(monthPlus(monthOf(a), 12 * step)));
			else if (view === 'custom') {
				const { from, to } = this.range();
				const length = daysThrough(from, to).length;
				this.custom.set({ from: addDays(from, length * step), to: addDays(to, length * step) });
				this.anchor.set(addDays(from, length * step));
			} else this.anchor.set(firstOf(monthPlus(monthOf(a), step)));
		}
		this.monthChange.emit(monthOf(this.anchor()));
	}

	setRange(range: { from: string; to: string }): void {
		this.custom.set(range);
		this.anchor.set(range.from);
	}

	/** Find a person opens their own calendar (Employees › person › Calendar). */
	openPerson(id: string): void {
		if (id) void this.router.navigate(['/payroll/employees', id, 'calendar']);
	}

	/** A month's day opens its roster panel (P04). */
	openDay(day: string): void {
		this.rosterDay.set(day);
		const panel = this.rosterPanel();
		if (!panel) return;
		const ref = this.offcanvas.open(panel, {
			position: 'end',
			panelClass: 'cal-roster',
			ariaLabelledBy: 'cal_roster_title',
		});
		void ref.result.catch(() => undefined).finally(() => this.rosterDay.set(''));
	}

	/** A quarter's or year's day, or a year's month, opens in the Month view. */
	openMonth(day: string): void {
		this.anchor.set(day);
		this.view.set('month');
		this.monthChange.emit(monthOf(day));
	}

	/* ---------------------------------------------------------- L A (P14b): days dragged along a person's row */

	readonly rosterPick = signal<RosterPick | null>(null);
	private drag: { p: RosterPick; from: string; to: string } | null = null;

	/** A press on a person's day in the roster starts a drag along their row (a click alone still opens the day). */
	startPick(locationId: string, employeeId: string, name: string, day: string, event: PointerEvent): void {
		if (!this.mayTouch(day)) return;
		// No text is selected while dragging; touch lets the cells under the finger see it pass.
		event.preventDefault();
		(event.target as Element | null)?.releasePointerCapture?.(event.pointerId);
		this.drag = { p: { employeeId, name, locationId, days: [] }, from: day, to: day };
	}

	overPick(employeeId: string, day: string): void {
		if (this.drag?.p.employeeId === employeeId) this.drag.to = day;
	}

	/** Let go on another day of the same row: the days between are picked for Apply leave. */
	endPick(): void {
		const drag = this.drag;
		this.drag = null;
		if (!drag || drag.from === drag.to) return;
		const [from, to] = drag.from < drag.to ? [drag.from, drag.to] : [drag.to, drag.from];
		this.rosterPick.set({
			...drag.p,
			days: this.weekDays().filter((d) => d >= from && d <= to && this.mayTouch(d)),
		});
	}

	readonly isRosterPicked = (employeeId: string, day: string) =>
		this.rosterPick()?.employeeId === employeeId && !!this.rosterPick()?.days.includes(day);

	/** Apply leave for the person over the days picked, in the leave panel with them picked (P14b). */
	applyPicked(): void {
		const pick = this.rosterPick();
		if (!pick) return;
		this.act.emit({
			kind: 'leave',
			locationId: pick.locationId,
			day: pick.days[0] as string,
			employeeId: pick.employeeId,
			days: pick.days,
			from: 'roster',
		});
	}

	ask(kind: CalAction['kind'], locationId: string, day: string, employeeId?: string): void {
		this.offcanvas.dismiss();
		this.act.emit({ kind, locationId, day, ...(employeeId ? { employeeId } : {}) });
	}
}
