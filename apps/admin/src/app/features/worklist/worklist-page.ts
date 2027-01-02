import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalWords } from '@core/accounts/books-refusal';
import { cashProblem } from '@core/cash/cash-refusal';
import { rupees, shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { WORKLIST_KEYS, WorklistGateway } from '@core/worklist/worklist.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { rangeWords, weekdayDate } from '@features/payroll/attendance-words';
import { askReason } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { WHOLE_PIECE, WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import type { WorklistRow } from '@saha-textile/contracts';

export const WORKLIST_NEEDS = ['approve', 'fix', 'check'] as const;
/** Brief 26 N1: the tabs, each with its count. */
// Brief 26 B7: "Setup to finish" last, for administrators.
// Order to Invoice round 4 (approved 23 Dec 2026): Orders after Stock, and the Accounts tab its rows always named.
export const WORKLIST_AREAS = [
	'attendance',
	'payroll',
	'stock',
	'orders',
	'purchases',
	'accounts',
	'content',
	'access',
	'setup',
] as const;

/**
 * The worklist (brief 26 WL1, approved 2026-11-26): every item waiting on the signed-in person, from anywhere in
 * the admin, filtered by what it needs and where it comes from; ✓ approves a yes-or-no item at once, ✕ asks for a
 * reason; Open lands on the item's own page.
 */
@Component({
	selector: 'app-worklist-page',
	imports: [WholeNumbersPipe, PageWrapper, TranslocoModule, RouterLink, ExportMenu, ReadFailed],
	templateUrl: './worklist-page.html',
})
export class WorklistPage {
	private readonly gateway = inject(WorklistGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly modals = inject(NgbModal);
	private readonly router = inject(Router);

	readonly needs = WORKLIST_NEEDS;
	readonly areas = WORKLIST_AREAS;
	readonly need = signal<(typeof WORKLIST_NEEDS)[number] | ''>('');
	readonly area = signal<(typeof WORKLIST_AREAS)[number] | ''>('');
	/** N1: what waits on me, or what I asked for that waits on someone else. */
	readonly scope = signal<'waiting' | 'asked'>('waiting');
	readonly busy = signal('');
	/** A row's start: a day alone (a setup step to finish) reads as the day, anything else with its time. */
	when(since: string): string {
		return since.length === 10 ? shortDate(since) : shortDateTime(since);
	}

	readonly list = injectQuery(() => ({
		queryKey: WORKLIST_KEYS.rows,
		queryFn: () => firstValueFrom(this.gateway.rows()),
	}));
	readonly mineList = injectQuery(() => ({
		queryKey: WORKLIST_KEYS.mine,
		queryFn: () => firstValueFrom(this.gateway.mine()),
		enabled: this.scope() === 'asked',
	}));
	/** What is read for the scope picked, and its rows. */
	readonly reading = computed(() => (this.scope() === 'asked' ? this.mineList : this.list));
	readonly source = computed(() => this.reading().data() ?? []);
	readonly rows = computed(() =>
		this.source().filter(
			(r) => (!this.need() || r.needs === this.need()) && (!this.area() || r.area === this.area()),
		),
	);

	/** A customer nobody told: the note under the list then says when such a row goes, as a phone call isn't known here. */
	readonly untold = computed(() => this.rows().find((r) => r.kind === 'customer_not_warned'));

	/** N1: a tab's count ('' for All); none until the rows are read. */
	countIn(area: (typeof WORKLIST_AREAS)[number] | ''): number | undefined {
		return this.reading()
			.data()
			?.filter((r) => !area || r.area === area).length;
	}
	countOf(need: (typeof WORKLIST_NEEDS)[number] | ''): number {
		return (this.list.data() ?? []).filter((r) => !need || r.needs === need).length;
	}

	/** Payfix (T A, bug 7): who asked, by name (a system row by the system's name). */
	askedBy(r: WorklistRow): string {
		return r.askedByName ?? r.askedBy ?? this.transloco.translate('wl_system');
	}

	/** Round 4: a row's words in pieces, each order or document number (ST-2612-257560) one piece that never breaks. */
	unbroken(text: string): { text: string; whole: boolean }[] {
		return text
			.split(new RegExp(`(${WHOLE_PIECE.source})`, 'u'))
			.filter((part) => part !== '')
			.map((part) => ({ text: part, whole: WHOLE_PIECE.test(part) }));
	}

	/** What a row says, in the reader's words. */
	what(r: WorklistRow): string {
		// Payfix (T A, bug 7, G4): a day or a leave request names its days in words and its change by the statuses'
		// names; a request over several days is one row with its first and last day.
		if (r.kind === 'attendance_change' || r.kind === 'leave_asked') {
			const p = r.params;
			const status = (key: unknown) => this.transloco.translate(`att_status_${String(key)}`);
			const days = Number(p['days'] ?? 1);
			const range = rangeWords(String(p['day']), String(p['last'] ?? p['day']));
			return this.transloco.translate(
				r.kind === 'attendance_change'
					? 'wl_what_attendance_change'
					: days > 1
						? 'wl_what_leave_asked_days'
						: // L A: two halves on two days are one day "on" both; half a day is one day's half.
							p['to'] === 'half' && range === rangeWords(String(p['day']), String(p['day']))
							? 'wl_what_leave_asked_half'
							: 'wl_what_leave_asked',
				{
					...p,
					day: r.kind === 'attendance_change' ? weekdayDate(String(p['day'])) : range,
					from: status(p['from']),
					to: status(p['to']),
					days,
				},
			);
		}
		// Round 4: held money says what is still held and, once partly used, where the rest went; a waiting order why.
		if (r.kind === 'money_held')
			return this.transloco.translate(
				r.params['used'] ? 'wl_what_money_held_used' : 'wl_what_money_held',
				r.params,
			);
		if (r.kind === 'order_waiting')
			return this.transloco.translate(`wl_what_order_waiting_${String(r.params['why'])}`, r.params);
		// A tax invoice on credit nobody has sent to its buyer, with the day its money is due.
		if (r.kind === 'invoice_not_sent')
			return this.transloco.translate('wl_what_invoice_not_sent', {
				...r.params,
				dueOn: shortDate(String(r.params['dueOn'])),
			});
		// A-13: how much an item is short at a location: pieces, or metres for a length (kept as tenths).
		if (r.kind === 'stock_below_zero') {
			const short = Number(r.params['short']);
			return this.transloco.translate('wl_what_stock_below_zero', {
				...r.params,
				short:
					r.params['soldBy'] === 'metre'
						? this.transloco.translate('unit_metres', { value: (short / 10).toFixed(1) })
						: short,
			});
		}
		// V-10: a bank account below what it may hold, since which day and by how much; past its limit when it has one.
		if (r.kind === 'bank_below_zero') {
			const amount = (key: string) => rupees(Number(r.params[key]));
			return this.transloco.translate(
				r.params['limit'] ? 'wl_what_bank_below_limit' : 'wl_what_bank_below_zero',
				{
					...r.params,
					day: shortDate(String(r.params['day'])),
					short: amount('short'),
					limit: amount('limit'),
				},
			);
		}
		// A paper invoice book with a leaf missing, or several: the first one's number.
		if (r.kind === 'paper_leaf_missing')
			return this.transloco.translate(
				r.params['count'] === 1 ? 'wl_what_paper_leaf_missing' : 'wl_what_paper_leaves_missing',
				r.params,
			);
		// A small supplier's bill to pay by its last legal day, or how late it is.
		if (r.kind === 'pay_by_law')
			return this.transloco.translate(r.params['late'] ? 'wl_what_pay_by_law_late' : 'wl_what_pay_by_law', {
				...r.params,
				amount: rupees(Number(r.params['amount'])),
				day: shortDate(String(r.params['day'])),
			});
		// IB-3: a voucher whose planned reversal the books have not taken, with the day it was due.
		if (r.kind === 'reversal_waiting')
			return this.transloco.translate(`wl_what_reversal_waiting_${String(r.params['why'])}`, {
				...r.params,
				day: shortDate(String(r.params['day'])),
			});
		// A-67: cash asked for from a box shows the person approving it what the box should hold.
		if (this.isCashOut(r) && r.params['holds'] !== undefined) {
			const amount = (key: string) => Number(r.params[key]).toLocaleString('en-IN');
			return this.transloco.translate(`wl_what_${r.kind}_holds`, {
				...r.params,
				amount: amount('amount'),
				holds: amount('holds'),
			});
		}
		// The go-live check on messages names each one as Settings › Communications does.
		if (r.kind === 'setup' && r.params['check'] === 'message_templates_missing')
			return this.transloco.translate('wl_setup_message_templates_missing', {
				count: r.params['count'],
				channel: this.transloco.translate(String(r.params['channel'])),
				messages: String(r.params['messages'])
					.split(',')
					.map((message) => this.transloco.translate(`comm_use_${message}`))
					.join(', '),
			});
		// Brief 26 B7: a setup row names its own missing step (a day or a wage ceiling it names, in the reader's words).
		if (r.kind === 'setup')
			return this.transloco.translate(`wl_setup_${String(r.params['check'])}`, {
				...r.params,
				...(r.params['day'] ? { day: shortDate(String(r.params['day'])) } : {}),
				...(r.params['cap'] ? { cap: Number(r.params['cap']).toLocaleString('en-IN') } : {}),
			});
		// Work on a photo that is tried again every day: which one, or how many when it is more than a few.
		if (r.kind === 'photo_work_stuck') {
			const words = `wl_what_photo_work_stuck_${String(r.params['what'])}`;
			if (Number(r.params['count']) > 1) return this.transloco.translate(`${words}_many`, r.params);
			const name = r.params['name'] || this.transloco.translate('wl_a_deleted_photo');
			return this.transloco.translate(words, { ...r.params, name });
		}
		// A customer nobody told of a change: of their email, their phone number, or both.
		if (r.kind === 'customer_not_warned')
			return this.transloco.translate(`wl_what_customer_not_warned_${String(r.params['what'])}`, r.params);
		// Brief 26 N2: a page layout names its page, and a release names the kind of document, in the reader's words.
		if (r.kind === 'layout_review' || r.kind === 'layout_waiting')
			return this.transloco.translate(`wl_what_${r.kind}`, {
				...r.params,
				page: this.transloco.translate(`pb_page_${String(r.params['page'])}`),
			});
		if (r.kind === 'document_release')
			return this.transloco.translate('wl_what_document_release', {
				...r.params,
				document: this.transloco.translate(
					r.params['document'] === 'creditNote' ? 'wl_doc_credit_note' : 'wl_doc_other',
				),
			});
		// Brief 26 PN4: a penalty correction names its change in the reader's words.
		const params =
			r.kind === 'penalty_correction'
				? {
						...r.params,
						change: this.transloco.translate(`pnc_change_${String(r.params['change'])}`, r.params),
					}
				: r.params;
		return this.transloco.translate(`wl_what_${r.kind}`, params);
	}

	/** A bank deposit or a move out of a cash box. */
	private isCashOut(r: WorklistRow): boolean {
		return r.kind === 'cash_deposit' || r.kind === 'cash_move';
	}

	/** Why a ✓ or a ✕ was refused, in the words of the screen the row comes from. */
	private refusal(r: WorklistRow, error: unknown): string {
		const { key, params } = this.isCashOut(r)
			? cashProblem(error, this.transloco)
			: refusalWords(error, 'payroll_problem_', (word, values) => this.transloco.translate(word, values));
		return this.transloco.translate(key, params);
	}

	/** ✓ approves at once. */
	async approve(r: WorklistRow): Promise<void> {
		this.busy.set(r.id);
		try {
			await firstValueFrom(this.gateway.approve(r.id));
			this.notifier.showSuccess(this.transloco.translate('wl_approved'));
			await this.queries.invalidateQueries({ queryKey: WORKLIST_KEYS.all });
		} catch (error) {
			this.notifier.showError(this.refusal(r, error));
		} finally {
			this.busy.set('');
		}
	}

	/** ✕ asks for a reason, which reaches the asker; a refusal keeps the pop-up open with its sentence. */
	async reject(r: WorklistRow): Promise<void> {
		// WL2: opening leave above a cap is put right on the employee's form, not refused here.
		if (r.kind === 'opening_leave_over_cap') {
			await this.router.navigate(r.open.path, { queryParams: r.open.query });
			return;
		}
		const done = await askReason(this.modals, {
			title: 'wl_reject_title',
			label: 'wl_reject_reason',
			confirm: 'wl_reject',
			confirmClass: 'btn-danger',
			act: (reason: string) =>
				firstValueFrom(this.gateway.reject(r.id, reason)).catch((error: unknown) => {
					throw { error: { message: this.refusal(r, error) } };
				}),
		});
		if (done === null) return;
		this.notifier.showSuccess(this.transloco.translate('wl_rejected'));
		await this.queries.invalidateQueries({ queryKey: WORKLIST_KEYS.all });
	}

	readonly exportSource = (): ExportSource => {
		const t = (key: string) => this.transloco.translate(key);
		return {
			fileName: 'worklist',
			title: t('wl_title'),
			narrowedBy: 'filters',
			header: [t('wl_col_needs'), t('wl_col_from'), t('wl_col_what'), t('wl_col_asked_by'), t('wl_col_since')],
			rows: this.rows().map((r) => [
				t(`wl_needs_${r.needs}`),
				t(`wl_area_${r.area}`),
				this.what(r),
				this.askedBy(r),
				r.since,
			]),
		};
	};
}
