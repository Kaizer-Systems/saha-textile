import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ATTENDANCE_KEYS, AttendanceGateway } from '@core/accounts/attendance.gateway';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';

import { weekdayShort } from '../attendance-words';
import {
	addDays,
	frameOf,
	istMinutes,
	leaveLook,
	monthOf,
	monthWeeks,
	shiftMonth,
	shortDay,
	type Translate,
} from '../calendars/calendar-model';
import { monthLabel } from '../payroll-format';
import {
	available,
	checkOf,
	dayCount,
	factsOf,
	leftWords,
	pickCell,
	pieces,
	requestWhen,
	ruleWords,
	rulesLine,
	shortName,
	tableOrder,
	totalLine,
	typeOff,
	typeOrder,
	type PickCell,
} from './leave-model';

import type { LeaveFormType, LeaveFormView, LeavePart, LeavePick } from '@saha-textile/contracts';

const istToday = (now = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const daysFrom = (from: string, to: string) => {
	const [a, b] = from <= to ? [from, to] : [to, from];
	const out: string[] = [];
	for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
	return out;
};

/** Someone a manager may apply leave for, as the employee picker lists them. */
export interface LeavePerson {
	id: string;
	name: string;
	sub: string;
}

/**
 * The leave form (Portal Animation Brief section 15, L A; P11-P14b), for yourself and for someone else. Yours has no
 * person to pick; someone's starts with the employee picker (the admin's select2) and stays off until a person is
 * picked. Leave types come from the organisation's payroll rules, each with the person's days left and its rule; days
 * are picked on the month (one by one, or dragged across), each Full, First half or Second half; the line before Save
 * shows every check the server makes; the person's balance and waiting requests sit beside the form (page) — in a
 * panel opened from a calendar the days come filled in and the month is left out.
 */
@Component({
	selector: 'app-leave-form',
	imports: [TranslocoModule, FormsModule, NgTemplateOutlet, Select2],
	templateUrl: './leave-form.html',
	host: { '(document:pointerup)': 'endDrag()' },
})
export class LeaveForm {
	private readonly gateway = inject(AttendanceGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	/** The page draws the month and the side panels; a panel opened from a calendar the form alone. */
	readonly variant = input<'page' | 'panel'>('page');
	/** Leave for yourself, or for someone the person signed in looks after. */
	readonly mode = input<'self' | 'someone'>('self');
	readonly employeeId = model('');
	/** The employee picker (someone's form); a panel opened from a person's calendar has the person already. */
	readonly picker = input(true);
	/** A panel's first line: where it was opened from. */
	readonly note = input('');
	/** Days picked before the form opened (a calendar's). */
	readonly start = input<readonly LeavePick[]>([]);
	readonly withReason = input(true);
	readonly done = output<void>();
	readonly cancelled = output<void>();

	private readonly words = toSignal(this.transloco.selectTranslation(), { initialValue: {} });
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly t: Translate = (key, params) => this.transloco.translate(key, params);
	readonly now = signal(new Date());
	readonly busy = signal(false);

	readonly picks = signal<readonly LeavePick[]>([]);
	readonly leaveKey = signal('');
	readonly reason = signal('');
	readonly month = signal(monthOf(istToday()));
	/** A whole-day type picked after halves were: the halves turned into whole days, and the line says why. */
	readonly halvesReset = signal(false);

	constructor() {
		const tick = setInterval(() => this.now.set(new Date()), 60_000);
		inject(DestroyRef).onDestroy(() => clearInterval(tick));
		// The days a calendar picked, once, and their month shown.
		effect(() => {
			const start = this.start();
			if (!start.length) return;
			this.picks.set([...start].sort((a, b) => a.day.localeCompare(b.day)));
			this.month.set(monthOf((start[0] as LeavePick).day));
		});
		// The first type that may be picked, until one is.
		effect(() => {
			const data = this.data();
			if (!data || data.types.some((l) => l.key === this.leaveKey())) return;
			this.leaveKey.set(typeOrder(data.types).find((l) => !typeOff(l))?.key ?? '');
		});
	}

	readonly someone = computed(() => this.mode() === 'someone');
	/** Whose form it is: yours, or the person picked ('' until one is). */
	readonly who = computed(() => (this.someone() ? this.employeeId() : 'me'));
	readonly form = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.leaveForm(this.someone() ? this.employeeId() : ''),
		queryFn: () => firstValueFrom(this.gateway.leaveForm(this.someone() ? this.employeeId() : null)),
		enabled: !!this.who(),
	}));
	/** The person's days over the month shown and the days picked. */
	readonly range = computed(() => {
		const weeks = monthWeeks(this.month());
		const days = this.picks().map((p) => p.day);
		const from = [(weeks[0] as string[])[0] as string, ...days].sort()[0] as string;
		const to = [(weeks.at(-1) as string[])[6] as string, ...days].sort().at(-1) as string;
		return { from, to };
	});
	readonly cal = injectQuery(() => {
		const { from, to } = this.range();
		const id = this.someone() ? this.employeeId() : '';
		return {
			queryKey: id ? ATTENDANCE_KEYS.person(id, from, to) : ATTENDANCE_KEYS.myCalendar(from, to),
			queryFn: () =>
				firstValueFrom(id ? this.gateway.personCalendar(id, from, to) : this.gateway.myCalendar(from, to)),
			enabled: !!this.who(),
		};
	});
	/** Someone's form: the people of the stores in the user's charge, and the calendar before one is picked. */
	readonly org = injectQuery(() => {
		const ask = { from: this.range().from, to: this.range().to, locationIds: [] as string[], department: '' };
		return {
			queryKey: ATTENDANCE_KEYS.overview(ask),
			queryFn: () => firstValueFrom(this.gateway.overview(ask)),
			enabled: this.someone() && this.picker(),
		};
	});

	/** Why the form can't show: a login with no employee, or a person out of reach. */
	readonly problem = computed(() => (this.form.error() ? apiProblem(this.form.error(), 'failed') : ''));
	/** Off until a person is picked (someone's form). */
	readonly off = computed(() => !this.who() || !this.form.data());
	readonly data = computed(() => (this.off() ? null : this.form.data()));

	/* ---------------------------------------------------------------------------------------------- the person */

	readonly people = computed<LeavePerson[]>(() => {
		const org = this.org.data();
		const names = new Map((org?.locations ?? []).map((l) => [l.id, l.name] as const));
		return [...(org?.people ?? [])]
			.sort((a, b) => a.code.localeCompare(b.code) || a.name.localeCompare(b.name))
			.map((p) => ({
				id: p.id,
				name: p.name,
				sub: [names.get(p.locationId), p.code].filter(Boolean).join(' · '),
			}));
	});
	/** The person picked is in the list (the select2 shows them once the list is read). */
	readonly hasPerson = computed(() => this.people().some((p) => p.id === this.employeeId()));
	readonly personData = computed<Select2Data>(() =>
		this.people().map((p) => ({ value: p.id, label: p.name, data: { sub: p.sub } })),
	);

	pickPerson(event: Select2UpdateEvent): void {
		const id = event.value === null || event.value === undefined ? '' : String(event.value);
		if (id === this.employeeId()) return;
		this.employeeId.set(id);
		this.leaveKey.set('');
		this.picks.set([]);
		this.halvesReset.set(false);
	}

	/* ----------------------------------------------------------------------------------------------- the types */

	/** The organisation's types (before a person is picked: their names alone, the form off). */
	readonly types = computed(() => {
		this.words();
		const data = this.data();
		if (!data)
			return typeOrder(this.org.data()?.leaveTypes ?? []).map((l) => ({
				key: l.key,
				name: l.name,
				cls: leaveLook(l.key).cls,
				left: '',
				rule: '',
				off: true,
			}));
		return typeOrder(data.types).map((l) => ({
			key: l.key,
			name: l.name,
			cls: leaveLook(l.key).cls,
			left: leftWords(l, this.t),
			rule: ruleWords(l, this.t),
			off: typeOff(l),
		}));
	});
	readonly type = computed<LeaveFormType | null>(
		() => this.data()?.types.find((l) => l.key === this.leaveKey()) ?? null,
	);

	pickType(key: string): void {
		this.leaveKey.set(key);
		const type = this.type();
		// A type taken in whole days turns the halves picked into whole days, and the line says why.
		const halves = this.picks().some((p) => p.part !== 'full');
		this.halvesReset.set(!!type && !type.halfDays && halves);
		if (type && !type.halfDays && halves) this.picks.update((list) => list.map((p) => ({ ...p, part: 'full' })));
	}

	/* ----------------------------------------------------------------------------------------- the month */

	readonly monthName = computed(() => monthLabel(this.month(), this.lang()));
	moveMonth(step: -1 | 1): void {
		this.month.set(shiftMonth(this.month(), step));
	}
	readonly weekdays = [1, 2, 3, 4, 5, 6, 0] as const;

	readonly check = computed(() => {
		const type = this.type();
		const cal = this.cal.data();
		return type && cal ? checkOf(type, this.picks(), cal) : null;
	});
	readonly cells = computed<PickCell[][]>(() => {
		this.words();
		const cal = this.data() ? this.cal.data() : null;
		const month = this.month();
		const weeks = monthWeeks(month);
		if (!cal) return weeks.map((w) => w.map((day) => this.blankCell(day, month)));
		const p = {
			frame: frameOf(cal, istMinutes(this.now())),
			facts: factsOf(cal),
			earliest: this.check()?.earliest ?? null,
		};
		const skipped = new Set(this.check()?.skipped ?? []);
		const records = new Map(cal.days.map((d) => [d.day, d] as const));
		return weeks.map((w) =>
			w.map((day) =>
				pickCell(
					day,
					month,
					records.get(day) ?? null,
					p,
					this.picks().find((x) => x.day === day) ?? null,
					skipped.has(day),
					this.t,
				),
			),
		);
	});

	/** Before a person is picked: the month as the stores' calendar has it (weekly offs, holidays, extra days). */
	private blankCell(day: string, month: string): PickCell {
		const at = this.org.data()?.days.find((d) => d.day === day);
		const cls = [monthOf(day) === month ? '' : 'cal-other'];
		let head: PickCell['head'] = null;
		if (at?.holiday) {
			cls.push('table-info');
			head = { icon: 'ri-flag-line', text: at.holiday, cls: '' };
		} else if (at?.extraDays.length) {
			cls.push('table-light');
			head = { icon: 'ri-add-circle-line', text: this.t('cal_extra_day'), cls: 'text-success' };
		} else if (at?.off) cls.push('table-secondary');
		return {
			day,
			num: Number(day.slice(8)),
			cls: cls.filter(Boolean).join(' '),
			closed: true,
			head,
			pill: null,
			picked: null,
			skipped: false,
		};
	}

	/* -------------------------------------------------------------------------------- picking: click or drag */

	private dragFrom = '';
	private dragTo = '';

	startDrag(cell: PickCell, event: PointerEvent): void {
		if (this.off() || cell.closed) return;
		// Touch keeps the pointer on the first cell; released, the cells under the finger see it pass.
		(event.target as Element | null)?.releasePointerCapture?.(event.pointerId);
		this.dragFrom = cell.day;
		this.dragTo = cell.day;
	}

	overDrag(cell: PickCell): void {
		if (this.dragFrom && !cell.closed) this.dragTo = cell.day;
	}

	/** A click picks or unpicks one day; a drag picks every open day across it. */
	endDrag(): void {
		const from = this.dragFrom;
		const to = this.dragTo;
		this.dragFrom = '';
		this.dragTo = '';
		if (!from) return;
		if (from === to) return this.toggle(from);
		const open = new Set(
			this.cells()
				.flat()
				.filter((c) => !c.closed)
				.map((c) => c.day),
		);
		const add = daysFrom(from, to).filter((d) => open.has(d) && !this.picks().some((p) => p.day === d));
		this.picks.update((list) =>
			[...list, ...add.map((day) => ({ day, part: 'full' as LeavePart }))].sort((a, b) =>
				a.day.localeCompare(b.day),
			),
		);
	}

	toggle(day: string): void {
		const has = this.picks().some((p) => p.day === day);
		this.picks.update((list) =>
			has
				? list.filter((p) => p.day !== day)
				: [...list, { day, part: 'full' as LeavePart }].sort((a, b) => a.day.localeCompare(b.day)),
		);
	}

	setPart(day: string, part: LeavePart): void {
		this.picks.update((list) => list.map((p) => (p.day === day ? { ...p, part } : p)));
	}

	remove(day: string): void {
		this.picks.update((list) => list.filter((p) => p.day !== day));
	}

	/* -------------------------------------------------------------------------- the days, the line, the rules */

	readonly parts: readonly LeavePart[] = ['full', 'first', 'second'];
	/** Each day counted, one row each: its day, its part, how much it counts. */
	readonly rows = computed(() => {
		this.words();
		const counted = new Set((this.check()?.counted ?? this.picks()).map((p) => p.day));
		return this.picks()
			.filter((p) => counted.has(p.day))
			.map((p) => ({ ...p, when: weekdayShort(p.day), count: dayCount(p.part === 'full' ? 1 : 0.5, this.t) }));
	});
	readonly halves = computed(() => this.type()?.halfDays ?? true);
	readonly total = computed(() => {
		this.words();
		return totalLine(this.type(), this.check(), this.t);
	});
	readonly totalPieces = computed(() => pieces(this.total().text));
	readonly rules = computed(() => {
		this.words();
		const type = this.type();
		return type ? rulesLine(type, this.cal.data()?.offDays ?? [], this.t) : this.t('lv_rules_none');
	});
	readonly whyWhole = computed(() => {
		this.words();
		// Shown only once a whole-day type turned halves into whole days, so a type is picked.
		return pieces(this.t('lv_why_whole', { name: (this.type() as LeaveFormType).name }));
	});

	/* ---------------------------------------------------------------------------------------- who decides */

	readonly outcome = computed(() => {
		this.words();
		const data = this.data();
		const first = data?.approvers[0];
		if (!data || data.outcome === 'worklist')
			return {
				kind: 'worklist' as const,
				badge: this.t('lv_to_worklist'),
				text: first ? this.t('lv_you_may_ask', { name: first.name }) : this.t('lv_you_may_ask_none'),
			};
		if (data.outcome === 'direct')
			return {
				kind: 'direct' as const,
				badge: this.t('lv_at_once'),
				text: this.t('lv_you_may_change', { store: data.employee.locationName }),
			};
		return {
			kind: 'self' as const,
			badge: '',
			text: first
				? this.t('lv_goes_to', { name: first.name, role: first.role.toLowerCase() })
				: this.t('lv_goes_to_manager'),
		};
	});
	readonly saveWords = computed(() =>
		!this.someone() ? 'att_ask_leave' : this.outcome().kind === 'direct' ? 'att_leave_apply' : 'att_leave_ask',
	);
	readonly mayAsk = computed(
		() => !this.off() && !this.busy() && !!this.check()?.counted.length && !this.check()?.problems.length,
	);

	async save(): Promise<void> {
		const check = this.check();
		if (!check || !this.mayAsk()) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.requestLeave(this.someone() ? this.employeeId() : null, {
					leaveKey: this.leaveKey(),
					days: this.picks().map((p) => ({ day: p.day, part: p.part })),
					reason: this.reason().trim(),
				}),
			);
			const kind = this.outcome().kind;
			this.notifier.showSuccess(
				this.t(
					kind === 'self'
						? 'att_leave_asked'
						: kind === 'direct'
							? 'att_leave_applied'
							: 'att_leave_asked_for',
				),
			);
			this.picks.set([]);
			this.reason.set('');
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			this.done.emit();
		} catch (error) {
			this.notifier.showError(this.t(`payroll_problem_${apiProblem(error, 'failed')}`));
		} finally {
			this.busy.set(false);
		}
	}

	/* ------------------------------------------------------------------------------- the side: balance, waiting */

	/** The side panels, drawn once the form is read. */
	readonly balance = computed(() =>
		tableOrder((this.data() as LeaveFormView).types).map((l) => ({
			key: l.key,
			cls: leaveLook(l.key).cls,
			name: shortName(l.name),
			taken: l.taken,
			waiting: l.waiting,
			left: available(l),
			onRequest: l.given === 'on_request',
		})),
	);
	readonly waiting = computed(() => {
		this.words();
		const data = this.data() as LeaveFormView;
		const mine = data.outcome === 'self';
		return data.requests.map((r) => {
			const days = r.days.reduce((sum, d) => sum + (d.part === 'full' ? 1 : 0.5), 0);
			const on = shortDay(istToday(new Date(r.askedAt)));
			return {
				id: r.id,
				key: r.leaveKey,
				colour: leaveLook(r.leaveKey).colour,
				day: (r.days[0] as LeavePick).day,
				when: requestWhen(r.days.map((d) => d.day)),
				line: `${dayCount(days, this.t)} · ${this.t(r.mine && !mine ? 'lv_you_asked_on' : 'lv_asked_on', { day: on })}`,
				mine: r.mine,
			};
		});
	});

	async withdraw(day: string): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.withdrawLeave(this.someone() ? this.employeeId() : null, day));
			this.notifier.showSuccess(this.t('cal_withdrawn'));
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
		} catch (error) {
			this.notifier.showError(this.t(`payroll_problem_${apiProblem(error, 'failed')}`));
		} finally {
			this.busy.set(false);
		}
	}
}
