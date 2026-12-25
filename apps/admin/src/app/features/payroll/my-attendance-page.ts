import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { dayLetter, istTime } from '@saha-textile/core-domain/payroll-rules';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ATTENDANCE_KEYS, AttendanceGateway } from '@core/accounts/attendance.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { PeriodPicker } from '@shared/ui/period-picker/period-picker';
import { ToolItemDirective, ToolRow, type ToolEntry } from '@shared/ui/tool-row/tool-row';
import { revealOpened } from '@shared/utils/reveal-opened';

import { monthChoices, weekdayDate, weekdayShort } from './attendance-words';
import { daysBetween, leaveLook, leaveRank } from './calendars/calendar-model';
import { PersonCalendar, type PickedDays } from './calendars/person-calendar';
import { monthLabel, payrollRefusal } from './payroll-format';

import type { AttendanceDay, DayStatus } from '@saha-textile/contracts';

/** Payfix (G6): a day's status as a pill in its grid colour. */
const PILL: Record<DayStatus, string> = {
	present: 'bg-success',
	half: 'bg-warning text-dark',
	absent: 'bg-danger',
	leave: 'bg-info text-dark',
	weekly_off: 'bg-light text-dark border',
	holiday: 'bg-light text-info border border-info',
	incomplete: 'bg-warning text-dark',
};

/** Today in India, `YYYY-MM-DD`. */
const istToday = (now = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * My attendance (brief 26 AT1, approved 2026-11-26): on the person's own phone, Mark in and Mark out at the server's
 * time, the month so far and the leave left, asking for leave, and the month's days.
 */
@Component({
	selector: 'app-my-attendance-page',
	imports: [PageWrapper, TranslocoModule, PeriodPicker, ToolRow, ToolItemDirective, PersonCalendar],
	templateUrl: './my-attendance-page.html',
})
export class MyAttendancePage {
	private readonly gateway = inject(AttendanceGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly router = inject(Router);

	readonly busy = signal(false);
	readonly showDays = signal(false);
	/** Payfix (T A, bug 5): the language's words, so lines worked out here read again once they arrive. */
	private readonly words = toSignal(this.transloco.selectTranslation(), { initialValue: {} });
	readonly me = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.me,
		queryFn: () => firstValueFrom(this.gateway.me()),
	}));

	/** Brief 26 PN2: this month's penalties and warnings, "6 Nov: Late three days running (½ day)". */
	readonly penaltyLine = computed(() => {
		// Read again once the language's words arrive (they are looked up here, not in the page).
		this.words();
		return (this.me.data()?.penalties ?? [])
			.map((p) => {
				const days = (p.action as { days?: number }).days;
				const what =
					p.action.kind === 'warning'
						? this.transloco.translate('pn_gives_warning')
						: this.transloco.translate('att_penalty_days', { days });
				return `${shortDate(p.on)}: ${p.ruleName} (${what})`;
			})
			.join(' · ');
	});
	/** K2 A: the month picked in the toolbar; this month until one is picked. */
	readonly month = signal('');
	readonly shownMonth = computed(() => this.month() || (this.me.data()?.today ?? '').slice(0, 7));
	/** A year back to this month, the newest first. */
	readonly monthChoices = computed(() => {
		const now = (this.me.data()?.today ?? '').slice(0, 7);
		return now ? monthChoices(now, 12, 0) : [];
	});
	readonly monthName = (month: string) => monthLabel(month, this.transloco.getActiveLang());
	readonly days = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.myMonth(this.shownMonth()),
		queryFn: () => firstValueFrom(this.gateway.myMonth(this.shownMonth())),
		enabled: this.showDays() && !!this.me.data(),
	}));

	/** K2 A: Ask for leave and My days as lines in More, on a phone. */
	readonly askEntries = computed<ToolEntry[]>(() => [
		{
			id: 'att_more_ask',
			label: 'att_ask_leave',
			icon: 'ri-calendar-event-line',
			disabled: !this.me.data()?.leave.length,
			run: () => this.openAsk(),
		},
	]);
	/** My days opens its table under two cards (far down on a phone): it comes into view (ib-off). */
	toggleDays(): void {
		this.showDays.set(!this.showDays());
		revealOpened(document, 'att_days', { focus: false });
	}

	readonly daysEntries = computed<ToolEntry[]>(() => [
		{
			id: 'att_more_days',
			label: 'att_my_days',
			icon: 'ri-list-check',
			active: this.showDays(),
			run: () => this.toggleDays(),
		},
	]);

	/** Where today stands: not marked in, in, or marked out. */
	readonly state = computed(() => {
		const day = this.me.data()?.day;
		if (!day?.inAt) return 'out';
		return day.outAt ? 'done' : 'in';
	});

	/** "1 CL · 0.5 SL": the month's leave by type, after the days present (which the page words). */
	readonly monthLeave = computed(() =>
		Object.entries(this.me.data()?.leaveByType ?? {}).map(([key, n]) => `${n} ${key}`),
	);

	/**
	 * Payfix: each type's days left as a small badge, "CL 5"; a type given on request or without pay has none. L A
	 * (P09, P11): left after what already waits, as the leave form and the calendar's panel show it.
	 */
	readonly leaveLeft = computed(() =>
		(this.me.data()?.leave ?? [])
			.filter((l) => l.left !== null)
			// K A (P09): in the calendars' order, casual leave first.
			.sort((a, b) => leaveRank(a.key) - leaveRank(b.key) || a.key.localeCompare(b.key))
			.map((l) => ({ key: l.key, left: (l.left as number) - l.waiting })),
	);

	readonly time = (iso: string) => istTime(iso);
	/** "Wed, 25 Nov 2026" (English digits and month names in both languages, as every date in the admin). */
	readonly dayName = (day: string) => weekdayDate(day);
	/** "Tue 1 Dec": a day in the month's list, on one line. */
	readonly dayShort = (day: string) => weekdayShort(day);
	/** Why the page can't show: most often a login not linked to an employee. */
	readonly problem = computed(() => {
		this.words();
		return this.me.error() ? payrollRefusal(this.me.error(), this.transloco) : '';
	});
	readonly letter = (d: AttendanceDay) => dayLetter(d);

	/**
	 * Payfix (T A, bug 8): a day as a pill: a change or leave asked for shows what was asked (never "A"), with a
	 * "Waiting for approval" pill beside it; a set day shows its own status.
	 */
	pill(d: AttendanceDay): { letter: string; tone: string; words: string } {
		const shown = d.pending ? { ...d, status: d.pending.status, leaveKey: d.pending.leaveKey } : d;
		const type = this.me.data()?.leave.find((l) => l.key === shown.leaveKey);
		return {
			letter: dayLetter(shown),
			tone: PILL[shown.status],
			// A leave day by its type's name; any other day by its status, in the reader's words.
			words:
				shown.status === 'leave' && type ? type.name : this.transloco.translate(`att_status_${shown.status}`),
		};
	}

	async mark(): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.state() === 'out' ? this.gateway.markIn() : this.gateway.markOut());
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	/** K A: the day My calendar shows (today, until moved). */
	readonly calendarDay = signal(istToday());
	/** K A (P09): each leave type's badge in its calendar colour. */
	readonly leaveClass = (key: string) => leaveLook(key).cls;

	/** L A: Ask for leave (P11), a page of its own; from a day of My calendar, that day filled in. */
	openAsk(days?: PickedDays): void {
		const list = days ? (days.days ?? daysBetween(days.from, days.to)) : [];
		void this.router.navigate(
			['/payroll/my-attendance/leave'],
			list.length ? { queryParams: { days: list.join(',') } } : {},
		);
	}
}
