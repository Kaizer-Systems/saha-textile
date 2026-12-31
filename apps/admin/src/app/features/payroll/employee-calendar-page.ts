import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia, monthEnd, monthPlus } from '@saha-textile/core-domain/days';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { ATTENDANCE_KEYS, AttendanceGateway } from '@core/accounts/attendance.gateway';
import { askAgain, nobodyHasIt } from '@core/state/opened-record';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { rangeWords } from './attendance-words';
import { CalHeader, type CalPerson, type CalView } from './calendars/cal-header';
import { firstOf, monthOf, shiftLine } from './calendars/calendar-model';
import { PersonCalendar, type PickedDays } from './calendars/person-calendar';
import { openLeavePanel } from './leave/leave-panel';
import { monthLabel } from './payroll-format';

/**
 * Employees › a person › Calendar (Portal Animation Brief section 14, K A; P07, P07b, P07c, P08, P10b): the person's
 * header (initials, name, what they do, their store and shift, when they joined, Apply leave and Ask for a change), the
 * tabs (Details, Calendar, Pay and payslips, Leave), the calendars' shared header with the person picked, and their
 * calendar. Days picked on it go to Apply leave or Ask for a change on the attendance page, at the person's store.
 */
@Component({
	selector: 'app-employee-calendar-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, HasPermissionDirective, CalHeader, PersonCalendar],
	templateUrl: './employee-calendar-page.html',
})
export class EmployeeCalendarPage {
	private readonly gateway = inject(AttendanceGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);
	private readonly offcanvas = inject(NgbOffcanvas);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly employeeId = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), {
		initialValue: '',
	});
	readonly anchor = signal(todayInIndia());
	readonly view = signal<'month' | 'year'>('month');
	readonly picked = signal<readonly string[]>([]);
	readonly places = signal<string[] | null>(null);
	readonly team = signal('');
	readonly seasonPick = signal<string | null>(null);

	/** The person, as their calendar reads them (the month shown). */
	readonly cal = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.person(
			this.employeeId(),
			firstOf(monthOf(this.anchor())),
			monthEnd(monthOf(this.anchor())),
		),
		queryFn: () =>
			firstValueFrom(
				this.gateway.personCalendar(
					this.employeeId(),
					firstOf(monthOf(this.anchor())),
					monthEnd(monthOf(this.anchor())),
				),
			),
		enabled: !!this.employeeId(),
		retry: askAgain,
	}));
	/** Why there is no calendar: the person is gone, their shop is closed to the reader, or the reading failed. */
	readonly problemKey = computed(() => {
		const error = this.cal.error();
		if (nobodyHasIt(error)) return 'payroll_problem_employee_not_found';
		const refused = error instanceof HttpErrorResponse && error.status === 403;
		return refused ? 'att_no_access' : 'something_went_wrong_please_try_again';
	});
	readonly person = computed(() => this.cal.data()?.employee ?? null);
	readonly stores = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.stores,
		queryFn: () => firstValueFrom(this.gateway.stores()),
	}));
	/** The stores whose people Find a person lists: the person's own until others are picked. */
	readonly picks = computed(() => this.places() ?? (this.person() ? [this.person()?.locationId as string] : []));
	readonly org = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.overview({
			from: firstOf(monthOf(this.anchor())),
			to: monthEnd(monthOf(this.anchor())),
			locationIds: this.picks(),
			department: this.team(),
		}),
		queryFn: () =>
			firstValueFrom(
				this.gateway.overview({
					from: firstOf(monthOf(this.anchor())),
					to: monthEnd(monthOf(this.anchor())),
					locationIds: this.picks(),
					department: this.team(),
				}),
			),
		enabled: !!this.person(),
	}));

	readonly initials = computed(() =>
		(this.person()?.name ?? '')
			.split(/\s+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((w) => w[0]?.toUpperCase())
			.join(''),
	);
	/** "Sales associate · ST-002 · Gariahat store · Day shift 10:30–19:30 · joined 11 Mar 2019". */
	readonly line = computed(() => {
		const p = this.person();
		if (!p) return '';
		const shift = p.shift.name ? `${p.shift.name} ${p.shift.start}–${p.shift.end}` : shiftLine(p.shift);
		return [
			p.designation,
			p.code,
			p.locationName,
			shift,
			this.transloco.translate('cal_joined', { day: rangeWords(p.joinedOn, '') }),
		]
			.filter(Boolean)
			.join(' · ');
	});
	readonly people = computed<CalPerson[]>(() => {
		const names = new Map((this.stores.data() ?? []).map((s) => [s.id, s.name] as const));
		return (this.org.data()?.people ?? []).map((p) => ({
			id: p.id,
			name: p.name,
			sub: [names.get(p.locationId), p.code].filter(Boolean).join(' · '),
		}));
	});
	readonly seasons = computed(() =>
		(this.org.data()?.seasons ?? []).map((s) => ({
			id: s.id,
			name: (s.name as Record<string, string>)[this.lang()] ?? (s.name as Record<string, string>)['en'] ?? '',
			from: s.from,
			to: s.to,
		})),
	);
	readonly season = computed(() => {
		const picked = this.seasonPick();
		if (picked !== null) return picked;
		const month = monthOf(this.anchor());
		return this.seasons().find((s) => s.from <= monthEnd(month) && s.to >= firstOf(month))?.id ?? '';
	});
	readonly label = computed(() => monthLabel(monthOf(this.anchor()), this.lang()));

	/** The shared header's views: Month and Year are the person's; the rest open the organisation calendar. */
	setView(view: CalView): void {
		if (view === 'month' || view === 'year') return this.view.set(view);
		void this.router.navigate(['/payroll/attendance'], {
			queryParams: { view: 'calendar', month: monthOf(this.anchor()), locationId: this.person()?.locationId },
		});
	}

	move(step: -1 | 0 | 1): void {
		const by = this.view() === 'year' ? 12 : 1;
		this.anchor.set(step ? firstOf(monthPlus(this.anchor(), by * step)) : todayInIndia());
	}

	/** Another person picked: their calendar; cleared: back to Employees. */
	pickPerson(id: string): void {
		this.picked.set([]);
		void this.router.navigate(id ? ['/payroll/employees', id, 'calendar'] : ['/payroll/employees']);
	}

	/**
	 * L A (P14): the days picked open the leave panel filled in for the person; with none picked, Apply leave for
	 * someone opens as a page with the person picked (P12b), to pick the days there.
	 */
	applyLeave(days?: PickedDays): void {
		const p = this.person();
		if (!p) return;
		const list = days?.days ?? this.picked();
		if (!list.length) {
			void this.router.navigate(['/payroll/attendance/leave'], { queryParams: { employeeId: p.id } });
			return;
		}
		const ref = openLeavePanel(this.offcanvas, {
			title: 'lv_panel_ask',
			titleDirect: 'lv_panel_apply',
			titleParams: { name: p.name },
			note: 'lv_from_calendar',
			mode: 'someone',
			employeeId: p.id,
			picker: false,
			days: list.map((day) => ({ day, part: 'full' })),
			withReason: true,
		});
		// Saved, the days picked are done with; dismissed, they stay picked.
		void ref.result.then(() => this.picked.set([])).catch(() => undefined);
	}

	/** Ask for a change to the first day picked (today when none): the attendance page's day pop-up. */
	askChange(): void {
		const p = this.person();
		if (!p) return;
		const day = this.picked()[0] ?? todayInIndia();
		void this.router.navigate(['/payroll/attendance'], {
			queryParams: { month: monthOf(day), locationId: p.locationId, employeeId: p.id, day },
		});
	}
}
