import { Component, computed, effect, inject, signal, viewChild, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { dayLetter, daysOfMonth, istTime } from '@saha-textile/core-domain/payroll-rules';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ATTENDANCE_KEYS, AttendanceGateway } from '@core/accounts/attendance.gateway';
import { PAYROLL_KEYS } from '@core/accounts/payroll.gateway';
import { apiProblem, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { askReason } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';
import { ToolChoice, ToolItemDirective, ToolRow, type ToolEntry } from '@shared/ui/tool-row/tool-row';

import { type CalendarCell } from './attendance-calendar';
import { AttendancePenalties } from './attendance-penalties';
import { leaveChoice, monthChoices, rangeWords, weekdayDate } from './attendance-words';
import { OrgCalendar, type CalAction } from './calendars/org-calendar';
import { monthLabel, monthShortLabel } from './payroll-format';

import type {
	AttendanceDay,
	AttendanceMonthGrid,
	BiometricColumns,
	BiometricPreview,
	CalendarDayWrite,
	DayStatus,
} from '@saha-textile/contracts';

/** Brief 26 N3: the pop-up for leave applied for someone else. */
export interface LeaveForm {
	employeeId: string;
	leaveKey: string;
	from: string;
	to: string;
	half: boolean;
	reason: string;
}

/** Brief 26 N7: the closure pop-up's fields. */
export interface ClosureForm {
	day: string;
	reason: string;
	paid: boolean;
	locationIds: string[];
}

/** Brief 26 N6: one pay rule as the pop-up edits it. */
export interface ExtraRuleForm {
	kind: 'multiple' | 'fixed' | 'percent' | 'comp_off';
	value: number;
	leaveKey: string;
	who: 'all' | 'only' | 'except';
	employeeIds: string[];
}

export interface ExtraForm {
	day: string;
	reason: string;
	rules: ExtraRuleForm[];
}

/** N6: a new pay rule: twice a day's pay, for everyone at the location. */
export const blankRule = (): ExtraRuleForm => ({
	kind: 'multiple',
	value: 2,
	leaveKey: '',
	who: 'all',
	employeeIds: [],
});

/** This month in India, `YYYY-MM`. */
export function currentMonth(now = new Date()): string {
	return new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 7);
}

type Person = AttendanceMonthGrid['people'][number];

/**
 * One day's cell in the month grid: its letter, its colour, whether a change waits on it, and (payfix) whether it can
 * be opened: a day before someone joined or after they left is not theirs.
 */
export interface GridCell {
	day: string;
	letter: string;
	tone: string;
	waiting: boolean;
	record: AttendanceDay | null;
	/** Payfix (T A, bugs 2 and 8): what the day is, for its hover name and the legend. */
	kind: GridKind;
	open: boolean;
}

/** Payfix: a cell's kind beyond the day's own status: closed, not marked (past), still to come, not on the roll. */
export type GridKind = DayStatus | 'waiting' | 'closed' | 'unmarked' | 'upcoming' | 'not_employed';

/** The theme's badge colours for each kind of day (AT2's legend). */
const TONES: Record<GridKind, string> = {
	present: 'bg-success',
	half: 'bg-warning text-dark',
	absent: 'bg-danger',
	leave: 'bg-info text-dark',
	weekly_off: 'bg-light text-dark border',
	// The theme's bg-secondary has no fill: a holiday reads as an outlined H in the calendar's holiday colour.
	holiday: 'bg-light text-info border border-info',
	// Marked in, not out yet: filled amber, apart from a change waiting (outlined).
	incomplete: 'bg-warning text-dark',
	waiting: 'bg-light text-dark border border-warning',
	closed: 'bg-dark',
	unmarked: 'bg-light text-danger border border-danger',
	upcoming: '',
	not_employed: '',
};

/** Payfix (G6): the grid's legend: each kind's letter in its own colour, and its words. */
export const GRID_LEGEND: readonly { kind: GridKind; letter: string; words: string; tone: string }[] = (
	[
		{ kind: 'present', letter: 'P', words: 'att_status_present' },
		{ kind: 'half', letter: '½', words: 'att_status_half' },
		{ kind: 'absent', letter: 'A', words: 'att_status_absent' },
		{ kind: 'leave', letter: 'CL', words: 'att_legend_leave' },
		{ kind: 'weekly_off', letter: 'WO', words: 'att_status_weekly_off' },
		{ kind: 'holiday', letter: 'H', words: 'att_status_holiday' },
		{ kind: 'closed', letter: 'C', words: 'att_cal_kind_closed' },
		{ kind: 'incomplete', letter: '?', words: 'att_status_incomplete' },
		{ kind: 'waiting', letter: '?', words: 'att_legend_waiting' },
		{ kind: 'unmarked', letter: '·', words: 'att_not_marked' },
	] as const
).map((l) => ({ ...l, tone: TONES[l.kind] }));

/** The reports the Export menu writes from the month (AT2). */
export const ATTENDANCE_REPORTS = ['grid', 'late', 'absences', 'leave'] as const;
export type AttendanceReport = (typeof ATTENDANCE_REPORTS)[number];

/** AT3: what the day pop-up sets. */
export interface DayForm {
	person: Person;
	day: string;
	status: DayStatus;
	leaveKey: string;
	inTime: string;
	outTime: string;
	reason: string;
	was: string;
}

/** Today in India, `YYYY-MM-DD`. */
const istToday = (now = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** "10:05" on a day in India, as the instant the API keeps. */
const instantOf = (day: string, time: string) => (time ? new Date(`${day}T${time}:00+05:30`).toISOString() : null);

/**
 * Payroll › Attendance (brief 26 AT2, AT3; approved 2026-11-26): a store's month day by day for the stores in the
 * user's charge, each person's totals, the reports in the Export menu, and Lock the month. A day opens its pop-up:
 * someone who may edit changes it at once; a manager asks for the change, which waits for approval.
 */
/** Brief 26 B1: a picked file's bytes as base64, for the report upload. */
export function fileBase64(file: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});
}

@Component({
	selector: 'app-attendance-page',
	imports: [
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		ExportMenu,
		AttendancePenalties,
		OrgCalendar,
		AdvancedDropdown,
		PeriodPicker,
		Select2,
		ToolRow,
		ToolItemDirective,
		ToolChoice,
	],
	templateUrl: './attendance-page.html',
})
export class AttendancePage {
	private readonly gateway = inject(AttendanceGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly modals = inject(NgbModal);
	private readonly auth = inject(AuthStore);
	private modal: NgbModalRef | null = null;

	readonly month = signal(currentMonth());
	readonly locationId = signal('');
	readonly report = signal<AttendanceReport>('grid');
	/** Brief 26 PN3: the month as a grid of days, or its penalties. */
	readonly view = signal<'grid' | 'calendar' | 'penalties'>('grid');
	readonly views = ['grid', 'calendar', 'penalties'] as const;
	readonly reports = ATTENDANCE_REPORTS;
	readonly statuses: readonly DayStatus[] = ['present', 'half', 'absent', 'leave', 'weekly_off', 'holiday'];
	readonly busy = signal(false);

	/**
	 * AC A (owner, 5 Dec 2026): who may see the page: those in charge of a store (`attendance.index`, who may also ask
	 * for changes and apply leave) and, read only, those with `attendance.export` (the accountant, for payroll). Anyone
	 * else gets one clean line, and nothing is asked of the API.
	 */
	readonly mayView = computed(() =>
		this.auth.permissions().some((code) => code === 'attendance.index' || code === 'attendance.export'),
	);
	readonly mayAsk = computed(() => this.auth.permissions().includes('attendance.index'));

	readonly stores = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.stores,
		queryFn: () => firstValueFrom(this.gateway.stores()),
		enabled: this.mayView(),
	}));
	readonly grid = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.grid(this.month(), this.locationId()),
		queryFn: () => firstValueFrom(this.gateway.grid(this.month(), this.locationId())),
		enabled: this.mayView() && /^\d{4}-\d{2}$/.test(this.month()) && !!this.locationId(),
	}));

	private readonly route = inject(ActivatedRoute);
	private readonly dayModal = viewChild<TemplateRef<unknown>>('dayModal');
	private readonly leaveModal = viewChild<TemplateRef<unknown>>('leaveModal');
	private readonly bioModal = viewChild<TemplateRef<unknown>>('bioModal');
	private readonly closureModal = viewChild<TemplateRef<unknown>>('closureModal');
	private readonly extraModal = viewChild<TemplateRef<unknown>>('extraModal');
	/** K A: leave to apply for someone, opened once their store's month is read (a calendar's day, or a link). */
	private readonly wantedLeave = signal<{ employeeId: string; from: string; to: string } | null>(null);
	private readonly exporter = viewChild(ExportMenu);
	/** Brief 26 WL1: a worklist row's day, opened once the month is read. */
	private readonly wanted = signal<{ employeeId: string; day: string } | null>(null);

	constructor() {
		// Opened from the worklist: the month, the store, and the day to open.
		const q = this.route.snapshot?.queryParamMap;
		if (q?.get('month')) this.month.set(q.get('month') as string);
		if (q?.get('locationId')) this.locationId.set(q.get('locationId') as string);
		if (q?.get('tab') === 'penalties') this.view.set('penalties');
		if (q?.get('employeeId') && q.get('day'))
			this.wanted.set({ employeeId: q.get('employeeId') as string, day: q.get('day') as string });
		// K A: from a person's calendar: the calendar view, or leave for them over the days picked.
		if (q?.get('view') === 'calendar') this.view.set('calendar');
		if (q?.get('leaveFor') && q.get('from'))
			this.wantedLeave.set({
				employeeId: q.get('leaveFor') as string,
				from: q.get('from') as string,
				to: q.get('to') ?? (q.get('from') as string),
			});
		// The first store in the user's charge until they pick another.
		effect(() => {
			const first = this.stores.data()?.[0]?.id;
			if (first && !this.locationId()) this.locationId.set(first);
		});
		effect(() => {
			const want = this.wanted();
			const grid = this.grid.data();
			const template = this.dayModal();
			if (!want || !grid || !template) return;
			// The first month read settles the link: the day opens when the person is in it, and never later.
			this.wanted.set(null);
			const person = grid.people.find((p) => p.employeeId === want.employeeId);
			if (person) this.openDay(template, person, want.day);
		});
		effect(() => {
			const want = this.wantedLeave();
			const grid = this.grid.data();
			const template = this.leaveModal();
			if (!want || !grid || !template) return;
			this.wantedLeave.set(null);
			if (!grid.people.some((p) => p.employeeId === want.employeeId)) return;
			// Filled before it opens, so the pop-up is drawn once with the person and days.
			this.openLeave(template, want);
		});
	}

	/**
	 * K A: what a calendar's day asks for, at that day's store and month: open the person's day (to mark or change
	 * it), apply leave for them, mark everyone present, close the day, make it an extra working day, or take its mark
	 * off. The page moves to the store and month first, so the pop-ups work on them.
	 */
	calAct(a: CalAction): void {
		this.locationId.set(a.locationId);
		this.month.set(a.day.slice(0, 7));
		if (a.kind === 'mark' || a.kind === 'change') this.wanted.set({ employeeId: a.employeeId ?? '', day: a.day });
		else if (a.kind === 'leave') this.wantedLeave.set({ employeeId: a.employeeId ?? '', from: a.day, to: a.day });
		else if (a.kind === 'everyone') void this.everyonePresent(a.day);
		else if (a.kind === 'unmark') void this.unmark(a.day);
		else if (a.kind === 'closed') this.openFrom(this.closureModal(), (t) => this.openClosure(t, a.day));
		else this.openFrom(this.extraModal(), (t) => this.openExtra(t, a.day));
	}

	readonly days = computed(() => (/^\d{4}-\d{2}$/.test(this.month()) ? daysOfMonth(this.month()) : []));
	readonly locked = computed(() => !!this.grid.data()?.lockedAt);
	readonly mayEdit = computed(() => this.auth.permissions().includes('attendance.edit'));
	readonly unmarked = computed(() => (this.grid.data()?.people ?? []).reduce((n, p) => n + p.unmarked, 0));
	/** Payfix: the day the month was counted to (the server's), else today here. */
	readonly today = computed(() => this.grid.data()?.today ?? istToday());
	readonly legend = GRID_LEGEND;
	/** Payfix (REQUEST-24): a month picked from a list, the newest first: a year back and the month ahead. */
	readonly monthChoices = computed(() => monthChoices(this.today().slice(0, 7), 12, 1));
	readonly monthName = (month: string) => monthLabel(month, this.transloco.getActiveLang());
	/** K2 A: "Nov 2026", when the toolbar is short of room. */
	readonly monthShort = (month: string) => monthShortLabel(month, this.transloco.getActiveLang());
	/** K2 A: the report list's choices; its longest reads "Totals and leave" so the row fits (the export keeps it all). */
	readonly reportWords = (report: AttendanceReport) =>
		report === 'leave' ? 'att_report_leave_short' : `att_report_${report}`;

	/* ------------------------------------------------- K2 A: what each part of the toolbar lists when it is in More */

	readonly storeEntries = computed<ToolEntry[]>(() =>
		(this.stores.data() ?? []).map((s) => ({
			id: `att_more_store_${s.id}`,
			text: s.name,
			active: s.id === this.locationId(),
			run: () => this.locationId.set(s.id),
		})),
	);
	readonly reportEntries = computed<ToolEntry[]>(() =>
		this.reports.map((r) => ({
			id: `att_more_report_${r}`,
			label: this.reportWords(r),
			active: r === this.report(),
			run: () => this.report.set(r),
		})),
	);
	readonly viewEntries = computed<ToolEntry[]>(() =>
		this.views.map((v) => ({
			id: `att_more_view_${v}`,
			label: `att_view_${v}`,
			active: v === this.view(),
			run: () => this.view.set(v),
		})),
	);
	/** The Export menu's own three, as a group of their own in More. */
	readonly exportEntries = computed<ToolEntry[]>(() =>
		(['csv', 'xlsx', 'pdf'] as const).map((format) => ({
			id: `att_more_export_${format}`,
			label: `export_as_${format}`,
			run: () => void this.exporter()?.run(format),
		})),
	);
	readonly leaveEntries = computed<ToolEntry[]>(() => [
		{
			id: 'att_more_leave_for',
			label: 'att_leave_for',
			icon: 'ri-user-add-line',
			disabled: !this.grid.data()?.people.length,
			run: () => this.openFrom(this.leaveModal(), (t) => this.openLeave(t)),
		},
	]);
	readonly bioEntries = computed<ToolEntry[]>(() => [
		{
			id: 'att_more_bio',
			label: 'att_bio_open',
			icon: 'ri-fingerprint-line',
			disabled: this.busy() || !this.locationId(),
			run: () => this.openFrom(this.bioModal(), (t) => this.openBiometric(t)),
		},
	]);
	/** Lock the month in More, greyed until every day is answered, its hover saying why. */
	readonly lockEntries = computed<ToolEntry[]>(() => [
		{
			id: 'att_more_lock',
			label: 'att_lock',
			icon: 'ri-lock-line',
			disabled: this.busy() || !this.lockable(),
			title: this.lockWhy() || undefined,
			titleParams: { day: this.lastDay() },
			run: () => void this.lock(),
		},
	]);

	/** A pop-up opened from More, once its template is there. */
	private openFrom(template: TemplateRef<unknown> | undefined, open: (t: TemplateRef<unknown>) => void): void {
		if (template) open(template);
	}

	/**
	 * AT2: a person's day: their record (a waiting change shown as "?"), else a closure, a holiday or a weekly off;
	 * payfix (bugs 2 and 8): a closure reads "C", a past day nobody answered "·", a day to come stays blank, and a
	 * day before the person joined or after they left is not theirs.
	 */
	cell(person: Person, day: string): GridCell {
		const grid = this.grid.data();
		const record = person.days.find((d) => d.day === day) ?? null;
		const set = record && (record.inAt || record.markedBy || record.changedBy) ? record : null;
		const plain = (kind: GridKind, letter: string, open = true): GridCell => ({
			day,
			letter,
			tone: TONES[kind],
			waiting: false,
			record: null,
			kind,
			open,
		});
		if ((person.joinedOn && day < person.joinedOn) || (person.leftOn && day > person.leftOn))
			return plain('not_employed', '', false);
		if (record?.pending)
			return { day, letter: '?', tone: TONES.waiting, waiting: true, record, kind: 'waiting', open: true };
		if (set)
			return {
				day,
				letter: dayLetter(set),
				tone: TONES[set.status],
				waiting: false,
				record: set,
				kind: set.status,
				open: true,
			};
		if (grid?.closures.some((c) => c.day === day)) return plain('closed', 'C');
		if (grid?.holidays.some((h) => h.day === day)) return plain('holiday', 'H');
		if (grid?.offDays.includes(day) || grid?.extraDays.some((x) => x.day === day)) return plain('weekly_off', 'WO');
		if (person.unmarkedDays.includes(day)) return plain('unmarked', '·');
		return plain('upcoming', '');
	}

	/** "Thu 19 Nov 2026 · Not marked": a cell's hover name. */
	cellTitle(person: Person, c: GridCell): string {
		const t = (key: string) => this.transloco.translate(key);
		const what = c.waiting
			? t('att_waiting')
			: c.record
				? t(`att_status_${c.record.status}`)
				: c.kind === 'closed'
					? t('att_cal_kind_closed')
					: c.kind === 'upcoming'
						? t('att_cal_kind_upcoming')
						: c.kind === 'not_employed'
							? t('att_not_employed')
							: t(c.kind === 'unmarked' ? 'att_not_marked' : `att_status_${c.kind}`);
		return `${person.name} · ${weekdayDate(c.day)} · ${what}`;
	}

	/** "Mon": the weekday under a day's number in the grid's header. */
	readonly weekday = (day: string) =>
		this.transloco.translate(`payroll_weekday_${new Date(`${day}T00:00:00Z`).getUTCDay()}`);

	/** "CL 1 · SL 2". */
	leaveLine(person: Person): string {
		return Object.entries(person.leaveByType)
			.map(([key, n]) => `${key} ${n}`)
			.join(' · ');
	}

	readonly dayNumber = (day: string) => Number(day.slice(8));
	readonly storeName = (id: string) => this.stores.data()?.find((s) => s.id === id)?.name ?? id;
	/** "November 2026", as the biometric pop-up's title names the month (brief 26 B1). */
	readonly monthText = (month: string) => monthLabel(month, this.transloco.getActiveLang());

	/** AT2's reports, from the month on screen. */
	readonly exportSource = (): ExportSource | null => {
		const grid = this.grid.data();
		if (!grid) return null;
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const report = this.report();
		const base = {
			fileName: `attendance-${report}-${grid.month}-${grid.locationId}`,
			title: `${t('payroll_attendance')}: ${t(`att_report_${report}`)}`,
			area: 'accounts' as const,
			filters: [
				{ label: t('att_month'), value: grid.month },
				{ label: t('location'), value: this.storeName(grid.locationId) },
			],
		};
		if (report === 'grid')
			return {
				...base,
				header: [t('payroll_col_name'), ...this.days().map((d) => String(this.dayNumber(d)))],
				rows: grid.people.map((p) => [p.name, ...this.days().map((d) => this.cell(p, d).letter)]),
			};
		if (report === 'late')
			return {
				...base,
				header: [t('payroll_col_name'), t('date'), t('att_in'), t('att_late_minutes')],
				rows: grid.people.flatMap((p) =>
					p.days
						.filter((d) => d.lateMinutes > 0)
						.map((d) => [p.name, d.day, d.inAt ? istTime(d.inAt) : '', d.lateMinutes]),
				),
			};
		if (report === 'absences') {
			// Days marked absent, and days on the person's roll nobody marked, up to today (none still to come).
			const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
			return {
				...base,
				header: [t('payroll_col_name'), t('date'), t('att_day')],
				rows: grid.people.flatMap((p) =>
					this.days()
						.filter((d) => this.cell(p, d).kind === 'absent' || (p.unmarkedDays.includes(d) && d <= today))
						.map((d) => [
							p.name,
							d,
							this.cell(p, d).kind === 'absent' ? t('att_status_absent') : t('att_not_marked'),
						]),
				),
			};
		}
		return {
			...base,
			header: [
				t('payroll_col_name'),
				t('att_paid_days'),
				t('att_leave_by_type'),
				t('att_without_pay'),
				t('att_late_marks'),
				t('att_unmarked'),
			],
			rows: grid.people.map((p) => [
				p.name,
				p.paidDays,
				this.leaveLine(p),
				p.withoutPay,
				p.lateMarks,
				p.unmarked,
			]),
		};
	};

	/** AT2: lock the month from the days; days nobody marked are named first, as they count absent. */
	/**
	 * Brief 26 N8: the days that need an answer before the lock: a day nobody marked, or the people not marked on a
	 * day; the lock waits until none is left.
	 */
	readonly blockers = computed(() => {
		const g = this.grid.data();
		if (!g) return [];
		return this.days().flatMap((day) => {
			const missing = g.people.filter((p) => p.unmarkedDays.includes(day));
			if (!missing.length) return [];
			return [
				{
					day,
					nobody: missing.length === g.people.length,
					people: missing,
					names: missing.map((p) => p.name).join(', '),
				},
			];
		});
	});

	/**
	 * Payfix (T A, bug 6): the lock is the whole company's month, so the page offers it only when no location holds it:
	 * the other locations with days still to answer, changes waiting or days incomplete, each a link to its month.
	 */
	readonly elsewhere = computed(() =>
		(this.grid.data()?.lockBlockers ?? []).filter(
			(b) => b.locationId !== this.locationId() && b.unmarked + b.waiting + b.incomplete > 0,
		),
	);
	/** Days with no answer yet still to come anywhere: the month locks once each has one (after its last day). */
	readonly upcoming = computed(() => (this.grid.data()?.lockBlockers ?? []).reduce((n, b) => n + b.upcoming, 0));
	readonly lockable = computed(() => {
		const g = this.grid.data();
		return (
			!!g &&
			!g.lockedAt &&
			!this.blockers().length &&
			g.lockBlockers.every((b) => b.unmarked + b.upcoming + b.waiting + b.incomplete === 0)
		);
	});
	/** Why Lock is off, for its hover name. */
	readonly lockWhy = computed(() => {
		if (this.lockable()) return '';
		const g = this.grid.data();
		const here = g?.lockBlockers.find((b) => b.locationId === this.locationId());
		if (this.blockers().length || here?.waiting || here?.incomplete) return 'att_lock_why_here';
		return this.elsewhere().length ? 'att_lock_why_elsewhere' : 'att_lock_why_upcoming';
	});
	readonly lastDay = computed(() => weekdayDate(this.days().at(-1) ?? ''));

	/** "1 day not marked · 2 changes waiting" for another location. */
	elsewhereLine(b: AttendanceMonthGrid['lockBlockers'][number]): string {
		const t = (key: string, n: number) => this.transloco.translate(key, { n });
		return [
			b.unmarked ? t('att_elsewhere_unmarked', b.unmarked) : '',
			b.waiting ? t('att_elsewhere_waiting', b.waiting) : '',
			b.incomplete ? t('att_elsewhere_incomplete', b.incomplete) : '',
		]
			.filter(Boolean)
			.join(' · ');
	}

	async lock(): Promise<void> {
		if (!this.lockable()) return;
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.lock(this.month()));
			this.notifier.showSuccess(this.transloco.translate('payroll_attendance_locked'));
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		} catch (error) {
			this.notifier.showError(this.transloco.translate(`payroll_problem_${apiProblem(error, 'failed')}`));
		} finally {
			this.busy.set(false);
		}
	}

	/* ------------------------------------------------------------ brief 26 N3: leave for someone else */

	readonly leave = signal<LeaveForm | null>(null);
	/** Payfix (REQUEST-23): the person picked's leave left by type, for the type list. */
	readonly personLeave = injectQuery(() => {
		const id = this.leave()?.employeeId ?? '';
		return {
			queryKey: ATTENDANCE_KEYS.personLeave(id),
			queryFn: () => firstValueFrom(this.gateway.personLeave(id)),
			enabled: !!id,
		};
	});
	/** Payfix (REQUEST-24): the people of the store, for the theme's searchable select. */
	readonly peopleChoices = computed(() =>
		(this.grid.data()?.people ?? []).map((p) => ({
			value: p.employeeId,
			label: p.code ? `${p.name} · ${p.code}` : p.name,
		})),
	);
	/** The store's leave types, each with the person's days left and what already waits. */
	readonly typeChoices = computed(() => {
		const left = this.personLeave.data()?.leave ?? [];
		const t = (key: string, params: Record<string, unknown>) => this.transloco.translate(key, params);
		return (this.grid.data()?.leaveTypes ?? []).map((type) => ({
			value: type.key,
			label: leaveChoice(type, left.find((l) => l.key === type.key) ?? null, t),
		}));
	});
	/** Whether the type picked takes half days (unknown until the person's leave is read: offered). */
	readonly leaveHalfDays = computed(() => {
		const l = this.leave();
		return this.personLeave.data()?.leave.find((x) => x.key === l?.leaveKey)?.halfDays ?? true;
	});
	readonly rangeText = (from: string, to: string) => rangeWords(from, to);

	openLeave(template: TemplateRef<unknown>, start: Partial<LeaveForm> = {}): void {
		const g = this.grid.data();
		// The first day of the month, or today in the month still running.
		const today = this.today();
		const first = today.slice(0, 7) === this.month() ? today : (this.days()[0] ?? '');
		this.leave.set({
			employeeId: '',
			leaveKey: g?.leaveTypes[0]?.key ?? '',
			from: first,
			to: first,
			half: false,
			reason: '',
			...start,
		});
		this.modal = this.modals.open(template, { centered: true });
	}

	/** Payfix: a person or type picked in the searchable select. */
	pickLeave(field: 'employeeId' | 'leaveKey', event: Select2UpdateEvent): void {
		this.setLeave({ [field]: event.value === null || event.value === undefined ? '' : String(event.value) });
	}

	/** Payfix: the days picked in the admin's date-range calendar (one day for a half day). */
	setLeaveDates(choice: PeriodChoice): void {
		this.setLeave({ from: choice.from ?? '', to: choice.to ?? '' });
	}

	/* ------------------------------------------------------------------ brief 26 B1: the biometric machine's report */

	readonly bio = signal<{
		fileName: string;
		fileBase64: string;
		columns: BiometricColumns | null;
		replaceHand: boolean;
		preview: BiometricPreview | null;
	} | null>(null);
	readonly columnKeys = ['machineId', 'day', 'firstIn', 'lastOut'] as const;
	readonly dateOrders = ['dmy', 'ymd', 'mdy'] as const;
	/** All four columns matched. */
	readonly columnsReady = computed(() => {
		const columns = this.bio()?.columns;
		return !!columns && this.columnKeys.every((key) => !!columns[key]);
	});

	openBiometric(template: TemplateRef<unknown>): void {
		this.bio.set({ fileName: '', fileBase64: '', columns: null, replaceHand: false, preview: null });
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	/** B1: the report picked: read as base64 and previewed with the location's saved columns, if any. */
	async pickReport(file: File | undefined): Promise<void> {
		if (!file) return;
		const base64 = await fileBase64(file);
		if (base64.length > 990_000) {
			this.notifier.showError(this.transloco.translate('att_bio_too_big'));
			return;
		}
		this.bio.update((b) => (b ? { ...b, fileName: file.name, fileBase64: base64, preview: null } : b));
		await this.readReport(false);
	}

	setColumn(key: keyof BiometricColumns, value: string): void {
		this.bio.update((b) =>
			b
				? {
						...b,
						columns: {
							...(b.columns ?? { machineId: '', day: '', firstIn: '', lastOut: '', dateOrder: 'dmy' }),
							[key]: value,
						},
					}
				: b,
		);
	}

	setReplaceHand(replace: boolean): void {
		this.bio.update((b) => (b ? { ...b, replaceHand: replace } : b));
		void this.readReport(false);
	}

	/** B1: preview the report, or (confirm) mark its days; the columns typed are sent once all four are matched. */
	async readReport(confirm: boolean): Promise<void> {
		const b = this.bio();
		if (!b?.fileBase64) return;
		this.busy.set(true);
		try {
			const preview = await firstValueFrom(
				this.gateway.biometric({
					locationId: this.locationId(),
					month: this.month(),
					fileName: b.fileName,
					fileBase64: b.fileBase64,
					columns: this.columnsReady() ? b.columns : null,
					replaceHand: b.replaceHand,
					confirm,
				}),
			);
			this.bio.update((now) => (now ? { ...now, preview, columns: now.columns ?? preview.columns } : now));
			if (confirm) {
				this.modal?.close();
				this.notifier.showSuccess(this.transloco.translate('att_bio_done', { count: preview.marked }));
				await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			}
		} catch (error) {
			const code = apiProblem(error, 'failed');
			const [what, column = ''] = code.split(':');
			this.notifier.showError(this.transloco.translate(`payroll_problem_${what}`, { column }));
		} finally {
			this.busy.set(false);
		}
	}

	setLeave(patch: Partial<LeaveForm>): void {
		this.leave.update((l) => {
			if (!l) return l;
			const next = { ...l, ...patch };
			// A half day is one day; a type without half days takes whole days.
			if (next.half) next.to = next.from;
			return next;
		});
	}

	async saveLeave(): Promise<void> {
		const l = this.leave();
		if (!l) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.leaveFor(l.employeeId, {
					leaveKey: l.leaveKey,
					from: l.from,
					to: l.half ? l.from : l.to,
					half: l.half,
					reason: l.reason.trim(),
				}),
			);
			this.notifier.showSuccess(
				this.transloco.translate(this.mayEdit() ? 'att_leave_applied' : 'att_leave_asked_for'),
			);
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(this.transloco.translate(`payroll_problem_${apiProblem(error, 'failed')}`));
		} finally {
			this.busy.set(false);
		}
	}

	/* ------------------------------------------------------------ brief 26 N5-N8: the calendar's days */

	readonly picked = signal<CalendarCell | null>(null);
	readonly closure = signal<ClosureForm | null>(null);
	readonly extra = signal<ExtraForm | null>(null);
	readonly payKinds = ['multiple', 'fixed', 'percent', 'comp_off'] as const;
	readonly whoChoices = ['all', 'only', 'except'] as const;
	/** N6: the people at the location, for "only these" and "everyone except". */
	readonly peopleOptions = computed(() =>
		(this.grid.data()?.people ?? []).map((p) => ({ id: p.employeeId, name: p.name })),
	);

	/** N5: a day clicked on the calendar: what can be done with it. */
	pickDay(template: TemplateRef<unknown>, cell: CalendarCell): void {
		// AC A: read only, the calendar's days only show.
		if (!this.mayAsk()) return;
		this.picked.set(cell);
		this.modal = this.modals.open(template, { centered: true });
	}

	/** N5: the day in the grid, with the first person who still needs an answer opened. */
	openInGrid(day: string): void {
		this.modal?.close();
		this.view.set('grid');
		const g = this.grid.data();
		const template = this.dayModal();
		const person = g?.people.find((p) => p.unmarkedDays.includes(day)) ?? g?.people[0];
		if (person && template) this.openDay(template, person, day);
	}

	/** N7: closed by the company: paid as a holiday by default, at this store (more can be ticked). */
	openClosure(template: TemplateRef<unknown>, day: string): void {
		this.modal?.close();
		this.closure.set({ day, reason: '', paid: true, locationIds: [this.locationId()] });
		this.modal = this.modals.open(template, { centered: true });
	}

	toggleClosureStore(id: string): void {
		this.closure.update((c) =>
			c
				? {
						...c,
						locationIds: c.locationIds.includes(id)
							? c.locationIds.filter((x) => x !== id)
							: [...c.locationIds, id],
					}
				: c,
		);
	}

	setClosure(patch: Partial<ClosureForm>): void {
		this.closure.update((c) => (c ? { ...c, ...patch } : c));
	}

	async saveClosure(): Promise<void> {
		const c = this.closure();
		if (!c) return;
		await this.markDay(c.day, {
			kind: 'closed',
			locationIds: c.locationIds,
			reason: c.reason.trim(),
			paid: c.paid,
		});
	}

	/** N6: an extra working day with one pay rule to start: twice a day's pay for everyone here. */
	openExtra(template: TemplateRef<unknown>, day: string): void {
		this.modal?.close();
		this.extra.set({ day, reason: '', rules: [blankRule()] });
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	setExtra(patch: Partial<ExtraForm>): void {
		this.extra.update((x) => (x ? { ...x, ...patch } : x));
	}

	addExtraRule(): void {
		this.extra.update((x) => (x ? { ...x, rules: [...x.rules, blankRule()] } : x));
	}

	removeExtraRule(index: number): void {
		this.extra.update((x) =>
			x && x.rules.length > 1 ? { ...x, rules: x.rules.filter((_, i) => i !== index) } : x,
		);
	}

	setExtraRule(index: number, patch: Partial<ExtraRuleForm>): void {
		this.extra.update((x) =>
			x ? { ...x, rules: x.rules.map((r, i) => (i === index ? { ...r, ...patch } : r)) } : x,
		);
	}

	/** N6: the people picked for a rule ("only these" or "everyone except"). */
	pickPeople(index: number, ids: unknown[]): void {
		this.setExtraRule(index, { employeeIds: ids.map(String) });
	}

	async saveExtra(): Promise<void> {
		const x = this.extra();
		if (!x) return;
		await this.markDay(x.day, {
			kind: 'extra',
			locationId: this.locationId(),
			reason: x.reason.trim(),
			rules: x.rules.map((r) => ({
				pay:
					r.kind === 'multiple'
						? { kind: 'multiple', times: r.value }
						: r.kind === 'fixed'
							? { kind: 'fixed', amountINR: r.value }
							: r.kind === 'percent'
								? { kind: 'percent', percent: r.value }
								: { kind: 'comp_off', leaveKey: r.leaveKey, days: r.value },
				who: r.who,
				employeeIds: r.who === 'all' ? [] : r.employeeIds,
			})),
		});
	}

	private async markDay(day: string, write: CalendarDayWrite): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.markDay(day, write));
			this.notifier.showSuccess(this.transloco.translate('att_cal_saved'));
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(this.transloco.translate(`payroll_problem_${apiProblem(error, 'failed')}`));
		} finally {
			this.busy.set(false);
		}
	}

	/** N6, N7: take the mark off a day. */
	async unmark(day: string): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.unmarkDay(this.locationId(), day));
			this.notifier.showSuccess(this.transloco.translate('att_cal_unmarked'));
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(this.transloco.translate(`payroll_problem_${apiProblem(error, 'failed')}`));
		} finally {
			this.busy.set(false);
		}
	}

	/** N8: everyone not yet marked that day marked present, with a reason. */
	async everyonePresent(day: string): Promise<void> {
		await askReason(this.modals, {
			title: 'att_everyone_title',
			body: 'att_everyone_body',
			params: { day: shortDate(day) },
			label: 'att_reason',
			confirm: 'att_everyone_confirm',
			act: async (reason) => {
				await firstValueFrom(this.gateway.markEveryone(this.locationId(), day, { status: 'present', reason }));
				await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			},
		});
	}

	readonly shortDay = (day: string) => shortDate(day);
	/** "Thu, 19 Nov 2026": a day in the pop-ups' titles. */
	readonly dayWords = (day: string) => weekdayDate(day);

	readonly form = signal<DayForm | null>(null);

	/** AT3: open a day; a locked month opens only for someone who may edit. */
	openDay(template: TemplateRef<unknown>, person: Person, day: string): void {
		if (!this.mayAsk() || (this.locked() && !this.mayEdit())) return;
		const c = this.cell(person, day);
		if (!c.open) return;
		const r = c.record;
		this.form.set({
			person,
			day,
			status: r?.status === 'incomplete' || !r ? 'present' : r.status,
			leaveKey: r?.leaveKey ?? this.grid.data()?.leaveTypes[0]?.key ?? '',
			inTime: r?.inAt ? istTime(r.inAt) : '',
			outTime: r?.outAt ? istTime(r.outAt) : '',
			reason: '',
			// What the grid shows: the day's own status, else its closure, holiday or weekly off, else not marked.
			was: this.transloco.translate(
				r
					? `att_status_${r.status}`
					: c.kind === 'closed'
						? 'att_cal_kind_closed'
						: c.kind === 'holiday' || c.kind === 'weekly_off'
							? `att_status_${c.kind}`
							: c.kind === 'upcoming'
								? 'att_cal_kind_upcoming'
								: 'att_not_marked',
			),
		});
		this.modal = this.modals.open(template, { centered: true });
	}

	setForm(patch: Partial<DayForm>): void {
		this.form.update((f) => (f ? { ...f, ...patch } : f));
	}

	/** A leave day or half day carries its type; in and out times only for days worked. */
	readonly needsLeave = (status: DayStatus) => status === 'leave' || status === 'half';
	readonly worked = (status: DayStatus) => status === 'present' || status === 'half';

	async saveDay(): Promise<void> {
		const f = this.form();
		if (!f) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.change(f.person.employeeId, f.day, {
					status: f.status,
					leaveKey: this.needsLeave(f.status) ? f.leaveKey || null : null,
					inAt: this.worked(f.status) ? instantOf(f.day, f.inTime) : null,
					outAt: this.worked(f.status) ? instantOf(f.day, f.outTime) : null,
					reason: f.reason.trim(),
				}),
			);
			this.notifier.showSuccess(this.transloco.translate(this.mayEdit() ? 'att_day_saved' : 'att_change_asked'));
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(this.transloco.translate(`payroll_problem_${apiProblem(error, 'failed')}`));
		} finally {
			this.busy.set(false);
		}
	}
}
