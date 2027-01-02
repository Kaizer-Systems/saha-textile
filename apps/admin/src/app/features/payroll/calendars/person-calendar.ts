import {
	Component,
	DestroyRef,
	computed,
	inject,
	input,
	model,
	output,
	signal,
	viewChild,
	type TemplateRef,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, NgbOffcanvas, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia, monthEnd, monthPlus } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ATTENDANCE_KEYS, AttendanceGateway } from '@core/accounts/attendance.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { TimeBox } from '@shared/ui/time-box/time-box';

import { rangeWords, weekdayDate } from '../attendance-words';
import { dayList, shortRange, together } from '../leave/leave-model';
import { monthLabel, monthShortLabel, payrollRefusal } from '../payroll-format';
import { CalLegend, dimmed } from './cal-legend';
import {
	changeWords,
	firstOf,
	frameOf,
	fyMonths,
	istMinutes,
	leaveLook,
	leaveRank,
	legendChip,
	legendLeave,
	legendRows,
	monthOf,
	monthWeeks,
	payslipBadge,
	personCell,
	phoneCell,
	shortDay,
	shortMonth,
	sixWeeks,
	statusDot,
	type LegendRow,
	type Translate,
} from './calendar-model';

import type { AttendanceDay, DayChange, DayStatus } from '@saha-textile/contracts';

/** What a person's calendar asks its page to do with the days picked. */
export interface PickedDays {
	from: string;
	to: string;
	/** L A: the days picked one by one, when they are not a run from the first to the last. */
	days?: readonly string[];
}

/** Every kind a person's month can show (P07), leave types added in their place. */
const MONTH_KINDS = [
	'present',
	'late',
	'early',
	'half',
	'extra',
	'absent',
	'unmarked',
	'*leave',
	'asked',
	'change',
	'off',
	'holiday',
	'closed',
	'today',
	'upcoming',
	'not_employed',
	'locked',
] as const;
/** The phone's legend lists the kinds its month shows, in this order (P09). */
const PHONE_ORDER = [
	'present',
	'late',
	'early',
	'half',
	'absent',
	'unmarked',
	'*leave',
	'asked',
	'change',
	'off',
	'holiday',
	'closed',
	'extra',
	'today',
	'upcoming',
];

/** The kinds a phone cell shows, for the phone's legend (leave asked shows its type too). */
export function phoneKinds(c: {
	cls: string;
	ks: string;
	badge: boolean;
	icon: string | null;
	leaveKey: string | null;
}): string[] {
	const extra = c.icon?.includes('add-circle') ? ['extra'] : [];
	const when = c.cls.includes('cal-today') ? ['today'] : c.cls.includes('cal-upcoming') ? ['upcoming'] : [];
	const asked = c.ks === 'asked' && c.leaveKey ? [`leave:${c.leaveKey}`] : [];
	return [c.ks, ...asked, ...(c.badge ? ['change'] : []), ...when, ...extra];
}
const phoneQuery = '(max-width: 575.98px)';

/** The day-change form (a copy of the attendance day pop-up's fields, `cal_day_` names). */
export interface AskForm {
	day: string;
	status: DayStatus;
	leaveKey: string;
	inTime: string;
	outTime: string;
	reason: string;
}

/**
 * One person's calendar (Portal Animation Brief section 14, K A; P07-P09b): the month with every kind of day in its own
 * colour or pattern, the legend's chips turning kinds on and off, and the side panel (leave taken, waiting and left by
 * type, the month's summary and its payslip, holidays ahead); the year as twelve mini months by status with each
 * month's payslip; on a phone the month compact, a day opening a sheet (P09b) where the person asks for a change to a
 * past day, withdraws what waits, or asks for leave. The same component serves My calendar and the employee's tab.
 */
@Component({
	selector: 'app-person-calendar',
	imports: [TranslocoModule, FormsModule, RouterLink, CalLegend, TimeBox, Select2, Select2OptionDirective],
	templateUrl: './person-calendar.html',
})
export class PersonCalendar {
	private readonly gateway = inject(AttendanceGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly offcanvas = inject(NgbOffcanvas);
	private readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly auth = inject(AuthStore);

	/** The person; none is the signed-in person (My calendar). */
	readonly employeeId = input('');
	/** My calendar draws its own dates row; the employee's tab has the shared header above it. */
	readonly ownNav = input(false);
	readonly anchor = model(todayInIndia());
	readonly view = model<'month' | 'year'>('month');
	/** The days picked on a manager's calendar, for Apply leave and Ask for a change. */
	readonly picked = model<readonly string[]>([]);
	readonly applyLeave = output<PickedDays>();

	private readonly words = toSignal(this.transloco.selectTranslation(), { initialValue: {} });
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly t: Translate = (key, params) => this.transloco.translate(key, params);
	readonly hidden = signal<readonly string[]>([]);
	readonly phone = signal(false);
	readonly now = signal(new Date());
	readonly busy = signal(false);
	readonly sheetDay = signal('');
	readonly form = signal<AskForm | null>(null);
	private modal: NgbModalRef | null = null;
	private readonly sheet = viewChild<TemplateRef<unknown>>('daySheet');
	private readonly askModal = viewChild<TemplateRef<unknown>>('askModal');

	constructor() {
		const media = typeof matchMedia === 'function' ? matchMedia(phoneQuery) : null;
		this.phone.set(!!media?.matches);
		const onChange = (event: MediaQueryListEvent) => this.phone.set(event.matches);
		media?.addEventListener('change', onChange);
		const tick = setInterval(() => this.now.set(new Date()), 60_000);
		inject(DestroyRef).onDestroy(() => {
			media?.removeEventListener('change', onChange);
			clearInterval(tick);
		});
	}

	readonly mine = computed(() => !this.employeeId());
	readonly month = computed(() => monthOf(this.anchor()));
	readonly range = computed(() => {
		if (this.view() === 'year') {
			const months = fyMonths(this.anchor());
			return { from: firstOf(months[0] as string), to: monthEnd(months[11] as string) };
		}
		const weeks = monthWeeks(this.month());
		return { from: (weeks[0] as string[])[0] as string, to: (weeks.at(-1) as string[])[6] as string };
	});
	readonly cal = injectQuery(() => {
		const { from, to } = this.range();
		const id = this.employeeId();
		return {
			queryKey: id ? ATTENDANCE_KEYS.person(id, from, to) : ATTENDANCE_KEYS.myCalendar(from, to),
			queryFn: () =>
				firstValueFrom(id ? this.gateway.personCalendar(id, from, to) : this.gateway.myCalendar(from, to)),
		};
	});

	private readonly frame = computed(() => {
		const cal = this.cal.data();
		return cal ? frameOf(cal, istMinutes(this.now())) : null;
	});
	private readonly records = computed(() => new Map((this.cal.data()?.days ?? []).map((d) => [d.day, d] as const)));
	readonly recordOf = (day: string): AttendanceDay | null => this.records().get(day) ?? null;
	readonly leaveNames = computed(
		() => new Map((this.cal.data()?.leaveTypes ?? []).map((l) => [l.key, l.name] as const)),
	);
	private readonly locked = computed(() => new Set(this.cal.data()?.lockedMonths ?? []));
	readonly approver = computed(() => this.cal.data()?.approvers[0] ?? '');
	readonly hid = (ks: string) => dimmed(ks, this.hidden());
	readonly weekdays = [1, 2, 3, 4, 5, 6, 0] as const;

	/* ---------------------------------------------------------------------------------------------- month */

	readonly weeks = computed(() => {
		this.words();
		const f = this.frame();
		if (!f) return [];
		return monthWeeks(this.month()).map((w) =>
			w.map((day) =>
				personCell(
					day,
					this.month(),
					this.recordOf(day),
					f,
					this.locked(),
					this.leaveNames(),
					this.t,
					this.approverWords(),
				),
			),
		);
	});
	readonly phoneWeeks = computed(() => {
		const f = this.frame();
		if (!f) return [];
		return monthWeeks(this.month()).map((w) => w.map((day) => phoneCell(day, this.month(), this.recordOf(day), f)));
	});
	private readonly approverWords = computed(() => this.approver() || this.t('cal_approval'));
	private readonly usedLeave = computed(
		() =>
			new Set(
				(this.cal.data()?.days ?? []).flatMap((d) =>
					[d.leaveKey, d.pending?.leaveKey].filter((k): k is string => !!k),
				),
			),
	);
	readonly legend = computed<LegendRow[]>(() => {
		this.words();
		const leave = legendLeave(this.cal.data()?.leaveTypes ?? [], this.usedLeave());
		if (this.phone()) {
			const shown = new Set(
				this.phoneWeeks()
					.flat()
					.flatMap((c) => phoneKinds(c)),
			);
			const kinds = PHONE_ORDER.flatMap((k) => (k === '*leave' ? leave : [k])).filter((k) => shown.has(k));
			// The phone lists the kinds its month shows in one wrapping row, however many.
			return [{ label: '', items: kinds.map((k) => legendChip(k, this.leaveNames(), this.t)) }];
		}
		const kinds = MONTH_KINDS.flatMap((k) => (k === '*leave' ? leave : [k]));
		return legendRows(
			this.view() === 'year' ? kinds.filter((k) => !['early', 'change', 'not_employed'].includes(k)) : kinds,
			this.leaveNames(),
			this.t,
		);
	});

	/**
	 * The side panel's leave: each type taken, waiting and left, those with nothing to say left out. L A (P07, P11):
	 * left after what already waits, as the leave form shows it (Taken · Waiting · Left add up to the year's).
	 */
	readonly leaveRows = computed(() =>
		(this.cal.data()?.leave ?? [])
			.filter((l) => (l.left ?? 0) > 0 || l.taken > 0 || l.waiting > 0)
			.sort((a, b) => leaveRank(a.key) - leaveRank(b.key) || a.key.localeCompare(b.key))
			.map((l) => ({ ...l, left: l.left === null ? null : l.left - l.waiting, cls: leaveLook(l.key).cls })),
	);
	/** The month the panel sums: the one shown once it is over, else the last month over. */
	readonly summary = computed(() => {
		const cal = this.cal.data();
		if (!cal) return null;
		const current = monthOf(cal.today);
		const month = this.month() < current ? this.month() : monthPlus(current, -1);
		const info = cal.months.find((m) => m.month === month);
		return info ? { ...info, name: monthLabel(month, this.lang()).split(' ')[0] as string } : null;
	});
	readonly netPay = (paise: number) =>
		`₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
	readonly payslipBadgeOf = (status: string) => payslipBadge(status, this.t);
	readonly mayOpenPayslip = computed(() => this.auth.permissions().includes('payroll.index'));
	readonly shortDay = shortDay;

	/* ----------------------------------------------------------------------------------------------- year */

	readonly yearLabel = computed(() => {
		const months = fyMonths(this.anchor());
		return `${this.short(months[0] as string)} – ${this.short(months[11] as string)}`;
	});
	readonly revision = computed(() => {
		const { from, to } = this.range();
		return (this.cal.data()?.revisions ?? []).filter((r) => r.from >= from && r.from <= to).at(-1) ?? null;
	});
	readonly money = (rupees: number) => rupees.toLocaleString('en-IN');
	/** "Sep 2026". */
	private readonly short = (month: string) =>
		shortMonth(month, monthLabel(month, this.lang()), monthShortLabel(month, this.lang()), this.lang());
	readonly year = computed(() => {
		this.words();
		const f = this.frame();
		const cal = this.cal.data();
		if (!f || !cal) return [];
		const marks = new Set(cal.revisions.map((r) => r.from));
		return fyMonths(this.anchor()).map((month) => ({
			month,
			name: this.short(month),
			locked: this.locked().has(month),
			badge: payslipBadge(cal.months.find((m) => m.month === month)?.payslip?.status ?? null, this.t),
			weeks: sixWeeks(month).map((w) =>
				w.map((day) =>
					day && monthOf(day) === month
						? {
								day,
								mark: marks.has(day),
								title: `${shortDay(day)}`,
								...statusDot(day, this.recordOf(day), f),
							}
						: null,
				),
			),
		}));
	});

	/* -------------------------------------------------------------------------------------------- moving */

	readonly label = computed(() => monthLabel(this.month(), this.lang()));
	move(step: -1 | 0 | 1): void {
		if (!step) this.anchor.set(this.cal.data()?.today ?? todayInIndia());
		else this.anchor.set(firstOf(monthPlus(this.month(), this.view() === 'year' ? 12 * step : step)));
	}
	openMonth(month: string): void {
		this.anchor.set(firstOf(month));
		this.view.set('month');
	}

	/* --------------------------------------------------------------------------------------- picking days */

	/** A day clicked: on My calendar it opens the day; on a manager's it is picked (or unpicked) for the head's buttons. */
	clickDay(day: string): void {
		if (this.mine()) return this.openSheet(day);
		const now = this.picked();
		this.picked.set(now.includes(day) ? now.filter((d) => d !== day) : [...now, day].sort());
	}
	readonly isPicked = (day: string) => this.picked().includes(day);
	/** L A (P14): "3 days picked · 14–16 Dec" over the month, and Apply leave for these days. */
	readonly pickedWords = computed(() => {
		this.words();
		const list = this.picked();
		if (!list.length) return '';
		const when = together(list) ? shortRange(list[0] as string, list.at(-1) as string) : dayList(list, this.t);
		return this.t(list.length > 1 ? 'lv_days_picked' : 'lv_day_picked', { n: list.length, when });
	});
	applyPicked(): void {
		const list = this.picked();
		this.applyLeave.emit({ from: list[0] as string, to: list.at(-1) as string, days: list });
	}

	/* --------------------------------------------------------------------------------------- the day's sheet */

	readonly sheetInfo = computed(() => {
		this.words();
		const day = this.sheetDay();
		const cal = this.cal.data();
		if (!day || !cal) return null;
		const record = this.recordOf(day);
		const pending = record?.pending ?? null;
		const shift = cal.employee.shift;
		const pendingLeave = !!pending?.leaveKey && (pending.status === 'leave' || pending.status === 'half');
		const from = [cal.employee.joinedOn, cal.askFrom ?? ''].sort()[1] as string;
		const open = day >= from && !this.locked().has(monthOf(day));
		return {
			day,
			title: weekdayDate(day),
			shift: `${shift.name ? `${shift.name} ` : ''}${shift.start}–${shift.end}`,
			status: personCell(
				day,
				monthOf(day),
				record,
				frameOf(cal, istMinutes(this.now())),
				this.locked(),
				this.leaveNames(),
				this.t,
				'',
			),
			pending,
			pendingLeave,
			what: pending ? changeWords(pending, this.t) : '',
			mayAsk: day < cal.today && open && !pending,
			mayLeave: open && !pendingLeave,
			// Older than they may ask about: the sheet says from which day on they may.
			tooOld: day >= cal.employee.joinedOn && day < from && !this.locked().has(monthOf(day)) ? from : '',
		};
	});

	openSheet(day: string): void {
		this.sheetDay.set(day);
		const sheet = this.sheet();
		if (!sheet) return;
		const ref = this.offcanvas.open(sheet, {
			position: this.phone() ? 'bottom' : 'end',
			panelClass: 'cal-sheet',
			ariaLabelledBy: 'cal_sheet_title',
		});
		void ref.result.catch(() => undefined).finally(() => this.sheetDay.set(''));
	}

	async withdraw(day: string): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.withdrawMine(day));
			this.notifier.showSuccess(this.t('cal_withdrawn'));
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			this.offcanvas.dismiss();
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	leaveOn(day: string): void {
		this.offcanvas.dismiss();
		this.applyLeave.emit({ from: day, to: day });
	}

	/* ------------------------------------------------------------------------------ asking for a change */

	readonly statuses: readonly DayStatus[] = ['present', 'half', 'absent', 'leave'];
	readonly worked = (s: DayStatus) => s === 'present' || s === 'half';

	openAsk(day: string): void {
		this.offcanvas.dismiss();
		const shift = this.cal.data()?.employee.shift;
		this.form.set({
			day,
			status: 'present',
			leaveKey: '',
			inTime: shift?.start ?? '',
			outTime: shift?.end ?? '',
			reason: '',
		});
		const template = this.askModal();
		if (template) this.modal = this.modals.open(template, { centered: true });
	}

	setForm(patch: Partial<AskForm>): void {
		this.form.update((f) => (f ? { ...f, ...patch } : f));
	}

	async sendAsk(): Promise<void> {
		const f = this.form();
		if (!f) return;
		const at = (time: string) =>
			time && this.worked(f.status) ? new Date(`${f.day}T${time}:00+05:30`).toISOString() : null;
		const change: DayChange = {
			status: f.status,
			leaveKey: f.status === 'leave' ? f.leaveKey || null : null,
			inAt: at(f.inTime),
			outAt: at(f.outTime),
			reason: f.reason.trim(),
		};
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.askMyChange(f.day, change));
			this.notifier.showSuccess(this.t('cal_change_sent'));
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	readonly dayWords = (day: string) => weekdayDate(day);
	/** A joiner this financial year gets a line under their leave saying since when it counts. */
	readonly yearStart = computed(() => firstOf(fyMonths(this.cal.data()?.today ?? todayInIndia())[0] as string));
	readonly joinedWords = computed(() => rangeWords(this.cal.data()?.employee.joinedOn ?? '', ''));
}
