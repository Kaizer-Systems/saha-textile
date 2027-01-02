import { Component, computed, inject, input, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ATTENDANCE_KEYS, AttendanceGateway } from '@core/accounts/attendance.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { payrollRefusal } from './payroll-format';

import type { PenaltyCorrectionWrite, PenaltyMonthView } from '@saha-textile/contracts';

type Person = PenaltyMonthView['people'][number];
type Fired = Person['fired'][number];
type Correction = Person['corrections'][number];

/** One line of the Penalties tab: a penalty the rules gave, or one added by a correction. */
export interface PenaltyLine {
	person: Person;
	fired: Fired | null;
	added: Correction | null;
	/** The correction made to a penalty the rules gave (the latest one that is not turned down). */
	correction: Correction | null;
}

/** The pop-up's fields. */
export interface PenaltyForm {
	person: Person;
	kind: PenaltyCorrectionWrite['kind'];
	penaltyId: string;
	/** '' takes pay instead of leave. */
	leaveKey: string;
	days: number;
	reason: string;
}

/** PN3: every line of the month, person by person: what the rules gave, then what was added. */
export function penaltyLines(view: PenaltyMonthView | undefined): PenaltyLine[] {
	return (view?.people ?? []).flatMap((person) => {
		const live = person.corrections.filter((c) => c.status !== 'turned_down');
		const fired = person.fired.map((f): PenaltyLine => ({
			person,
			fired: f,
			added: null,
			correction: live.filter((c) => c.change.kind !== 'add' && c.change.penaltyId === f.id).at(-1) ?? null,
		}));
		const added = live
			.filter((c) => c.change.kind === 'add')
			.map((c): PenaltyLine => ({ person, fired: null, added: c, correction: null }));
		const lines = [...fired, ...added];
		return lines.length ? lines : [{ person, fired: null, added: null, correction: null }];
	});
}

/**
 * Payroll › Attendance › Penalties (brief 26 PN3; approved 2026-11-27): each person's penalties for the month at the
 * store, as the rules gave them, and their corrections. With "attendance.edit" a correction applies at once;
 * otherwise, or in one's own month, it is asked for and waits on the worklist.
 */
@Component({
	selector: 'app-attendance-penalties',
	templateUrl: './attendance-penalties.html',
	imports: [TranslocoModule, FormsModule, ReadFailed, Select2, Select2OptionDirective],
})
export class AttendancePenalties {
	private readonly gateway = inject(AttendanceGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly modals = inject(NgbModal);
	private readonly auth = inject(AuthStore);
	private modal: NgbModalRef | null = null;

	readonly month = input.required<string>();
	readonly locationId = input.required<string>();
	readonly busy = signal(false);

	readonly view = injectQuery(() => ({
		queryKey: ATTENDANCE_KEYS.penalties(this.month(), this.locationId()),
		queryFn: () => firstValueFrom(this.gateway.penalties(this.month(), this.locationId())),
		enabled: /^\d{4}-\d{2}$/.test(this.month()) && !!this.locationId(),
	}));
	readonly lines = computed(() => penaltyLines(this.view.data()));
	readonly mayEdit = computed(() => this.auth.permissions().includes('attendance.edit'));
	/** AC A: those in charge of a store correct or ask; read only (`attendance.export`), the penalties only show. */
	readonly mayAsk = computed(() => this.auth.permissions().includes('attendance.index'));
	/** Whether a correction to this person's month applies at once; one's own waits for somebody else. */
	readonly atOnce = (person: Person) => this.mayEdit() && !person.own;
	/** After the lock, only a correction that applies at once is taken (PN-D2). */
	readonly mayCorrect = (person: Person) => this.mayAsk() && (!this.view.data()?.lockedAt || this.atOnce(person));
	/** Leave may be planned a month ahead, a penalty not: the last month that takes one comes with the view. */
	readonly mayAdd = (person: Person) =>
		this.mayCorrect(person) && this.month() <= (this.view.data()?.addUntil ?? this.month());

	day(date: string): string {
		return shortDate(date);
	}

	/** "4, 5, 6 Nov": the days a penalty counted. */
	counted(f: Fired): string {
		return f.days.map((d) => Number(d.slice(8))).join(', ');
	}

	leaveName(key: string | null): string {
		if (!key) return this.transloco.translate('pnc_without_pay');
		return this.view.data()?.leaveTypes.find((t) => t.key === key)?.name ?? key;
	}

	/** What a penalty takes, in words: "½ day of Casual leave", "1 day without pay", "a warning". */
	takes(action: Fired['action']): string {
		if (action.kind === 'warning') return this.transloco.translate('pn_gives_warning');
		return this.transloco.translate('pnc_takes', {
			days: action.days,
			leave: this.leaveName(action.kind === 'leave' ? action.leaveKey : null),
		});
	}

	/** A correction's state in words, and whether it still waits. */
	status(c: Correction): string {
		const change =
			c.change.kind === 'cancel'
				? this.transloco.translate('pnc_cancelled')
				: c.change.kind === 'reduce'
					? this.transloco.translate('pnc_changed_to', { days: c.change.days })
					: this.transloco.translate('pnc_added');
		const state = this.transloco.translate(`pnc_status_${c.status}`);
		return `${change}: "${c.change.reason}" · ${state}`;
	}

	readonly form = signal<PenaltyForm | null>(null);

	open(template: TemplateRef<unknown>, line: PenaltyLine, kind: PenaltyCorrectionWrite['kind']): void {
		const action = line.fired?.action;
		this.form.set({
			person: line.person,
			kind,
			penaltyId: line.fired?.id ?? '',
			leaveKey: this.view.data()?.leaveTypes[0]?.key ?? '',
			days: action && action.kind !== 'warning' ? Math.max(0, action.days - 0.5) : 0.5,
			reason: '',
		});
		this.modal = this.modals.open(template, { centered: true });
	}

	setForm(patch: Partial<PenaltyForm>): void {
		this.form.update((f) => (f ? { ...f, ...patch } : f));
	}

	async save(): Promise<void> {
		const f = this.form();
		if (!f) return;
		const reason = f.reason.trim();
		const write: PenaltyCorrectionWrite =
			f.kind === 'add'
				? { kind: 'add', leaveKey: f.leaveKey || null, days: Math.max(0.5, f.days), reason }
				: f.kind === 'reduce'
					? { kind: 'reduce', penaltyId: f.penaltyId, days: Math.max(0, f.days), reason }
					: { kind: 'cancel', penaltyId: f.penaltyId, reason };
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.correctPenalty(f.person.employeeId, this.month(), write));
			this.notifier.showSuccess(this.transloco.translate(this.atOnce(f.person) ? 'pnc_saved' : 'pnc_asked'));
			await this.queries.invalidateQueries({ queryKey: ATTENDANCE_KEYS.all });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
