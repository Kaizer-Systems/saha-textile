import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { GST_STATES } from '@saha-textile/core-domain/company';
import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { apiIssueParams, apiProblem, shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { BookOnDeclined } from '@features/accounts/book-on';
import { rupees } from '@features/accounts/ledger-helpers';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import type { GstCalendarChip, GstCalendarRow, GstReturnChange } from '@saha-textile/contracts';

export const GST_CHIPS: readonly GstCalendarChip[] = ['due', 'filed', 'all'];
export const GST_STATUS_PILL: Record<GstCalendarRow['status'], string> = {
	not_started: 'status-pending',
	prepared: 'status-pending',
	checked: 'status-pending',
	approved: 'status-pending',
	filed: 'status-success',
};

/** Refusals the GST return routes give, each with its own words. */
const GST_PROBLEMS = new Set([
	'gst_return_quarter_end_only',
	'gst_return_not_for_this_gstin',
	'gstr6a_needed',
	'gstr6a_other_gstin',
	'gstr6a_other_month',
	'gstr6a_file_unreadable',
	'gstr6a_line_unreadable',
	'gst_distribution_not_isd',
	'gst_return_not_ready',
	'gst_return_filed',
	'gst_return_approved',
	'gst_draft_not_found',
	'gst_return_wrong_step',
	'gst_return_approver_only',
	'gst_return_has_problems',
	'gst_draft_changed',
	'gst_due_dates_not_installed',
	'gst_registration_unknown',
	'gst_already_filed',
	'arn_shape',
	'gst_gstr1_not_filed',
	'gst_return_qrmp_later',
	'gstr2b_file_unreadable',
	'gstr2b_line_unreadable',
	'gst_paper_amount_unreadable',
	'gstr2b_other_gstin',
	'gstr2b_month_filed',
	'gstr2b_not_imported',
	'gstr2b_line_unknown',
	'gstr2b_changed',
	'gst_set_off_not_3b',
	'gst_set_off_not_approved',
	'gst_set_off_posted',
	'gst_set_off_nothing',
	'bank_account_unknown',
	'books_need_a_location',
	'challan_shape',
	'gst_annual_changed',
	'gst_return_figures_changed',
	'gst_earlier_period_unapproved',
	'gst_earlier_period_unfiled',
	'gst_filing_quarter_month',
	'gst_period_before_registration',
	'gst_period_before_books',
	'gst_period_not_begun',
	'gst_period_not_over',
	'gst_filed_in_future',
	'gst_filed_before_period_end',
	'gst_registration_not_in_force',
	'gst_registration_no_location',
	'gst_lapse_unknown',
	'gst_lapse_no_open_month',
	'gst_return_not_approved',
	'gst_earlier_figures_missing',
	'gst_opening_credit_first',
	'gst_opening_covers_month',
	'gst_filed_2b_first',
	'gst_filed_credit_does_not_add_up',
	'gst_filed_cash_over_tax',
	'gst_filed_tax_does_not_add_up',
	'gst_filed_credit_used_across',
	'gst_year_not_in_rules',
	'composition_rate_missing',
	'gst_opening_used',
	'gst_opening_changed',
	'opening_last_period',
	'gstr2b_note_pending_over',
	'gstr2b_give_back_not_here',
	'gstr2b_give_back_over',
	'gstr2b_note_which_bill',
	'gstr2b_note_bill_unknown',
	'gstr2b_goods_later',
	// A GST route asks for someone who works at every location; the guard refuses anyone else in these words.
	'location_out_of_scope',
]);

/** Copy check 6: Approve refused because the books changed after Prepare (the return pages show it as a warning). */
export const FIGURES_CHANGED = 'gst_problem_return_figures_changed';

/**
 * Round 4 G4a: one line of the warning, a document that changed after the draft, with the tables it touches: "TI/26-27/
 * 000431 was issued on 31 Oct 2026, 7:10 pm, after the draft (7 B2C others, 12 HSN summary, 13 Documents issued)."
 */
export function changeLine(doc: GstReturnChange, t: (key: string, params?: Record<string, unknown>) => string): string {
	const names = doc.tables.map((code) => t(`gst_changed_table_${code}`)).join(', ');
	const tables = names ? ` (${names})` : '';
	return doc.change === 'issued'
		? t('gst_changed_issued', { number: doc.number, when: shortDateTime(doc.at), tables })
		: t('gst_changed_cancelled', { number: doc.number, when: shortDate(doc.at), tables });
}

/** A prepared return's page: GSTR-3B has its own (G6), GSTR-1 the tables page (G4). */
export function returnLink(returnType: GstCalendarRow['returnType'], id: string): string[] {
	return returnType === 'GSTR-3B' ? ['/accounts/gst/returns/3b', id] : ['/accounts/gst/returns', id];
}

/**
 * A refusal's code apart from the period it names: a return approved or marked filed out of period order names the
 * earlier period after a colon (`gst_earlier_period_unfiled:2026-04`).
 */
function refusalParts(refusal: string): { code: string; month: string } {
	const [code = '', month = ''] = refusal.split(':');
	return { code, month };
}

const problemKey = (code: string): string =>
	GST_PROBLEMS.has(code) ? `gst_problem_${code.replace(/^gst_/, '')}` : 'gst_problem_failed';

/** A failed GST call as its words' key: `gst_problem_<refusal without "gst_">`, or the general one. */
export function gstProblem(error: unknown): string {
	return problemKey(refusalParts(apiProblem(error, '')).code);
}

/**
 * A failed GST call in the reader's words. A day that may not be used says which days work. A refusal that names a
 * period ("April 2026 comes first") has the month written out in the reader's language; one about figures that don't
 * add up names both amounts (sent in paise); one about an amount in a file from the portal, the document it stands on.
 */
export function gstProblemWords(
	error: unknown,
	transloco: Pick<TranslocoService, 'translate' | 'getActiveLang'>,
): string {
	// A day offered for the entry of a payment in a shut month, and declined.
	if (error instanceof BookOnDeclined) return transloco.translate(error.message);
	const lost = lostCodeOf(error);
	if (lost) return transloco.translate(lost);
	const day = dateRefusal(error, (key, params) => transloco.translate(key, params));
	if (day) return day;
	const { used, paid, number, supplier } = apiIssueParams(error);
	return gstRefusalWords(apiProblem(error, ''), transloco, {
		...(typeof used === 'number' ? { used: rupees(used) } : {}),
		...(typeof paid === 'number' ? { paid: rupees(paid) } : {}),
		...(typeof number === 'string' ? { number, supplier: typeof supplier === 'string' ? supplier : '' } : {}),
	});
}

/** A refusal's code in words, also one the server gives before anything is asked (why a return can't be filed yet). */
export function gstRefusalWords(
	refusal: string,
	transloco: Pick<TranslocoService, 'translate' | 'getActiveLang'>,
	amounts: Record<string, string> = {},
): string {
	const { code, month } = refusalParts(refusal);
	return transloco.translate(problemKey(code), {
		...amounts,
		...(/^\d{4}-\d{2}$/.test(month) ? { month: monthLabel(month, transloco.getActiveLang()) } : {}),
	});
}

/**
 * GST returns (accounts brief G3): a GSTIN's GSTR-1 and GSTR-3B for each month and GSTR-9 for each year, with due dates
 * from the due-date rule set, where each stands and its ARN. A GSTR-1 not started is prepared from the books here.
 */
@Component({
	selector: 'app-gst-returns-page',
	imports: [PageWrapper, TranslocoModule, HasPermissionDirective, ReadFailed, Select2, Select2OptionDirective],
	templateUrl: './gst-returns-page.html',
})
export class GstReturnsPage {
	private readonly gateway = inject(GstReturnsGateway);
	private readonly company = inject(CompanyGateway);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);

	readonly chips = GST_CHIPS;
	readonly pill = GST_STATUS_PILL;
	readonly chip = signal<GstCalendarChip>('due');
	readonly registrationId = signal('');
	readonly busy = signal(false);

	readonly registrations = injectQuery(() => ({
		queryKey: COMPANY_KEYS.registrations,
		queryFn: () => firstValueFrom(this.company.registrations()),
	}));
	readonly active = computed(() => (this.registrations.data() ?? []).filter((r) => r.active !== false));
	readonly registration = computed(() => this.active().find((r) => r.id === this.registrationId()) ?? null);
	/** G3's heading: the GSTIN and its State. */
	readonly heading = computed(() => {
		const registration = this.registration();
		if (!registration) return '—';
		const state = GST_STATES.find((s) => s.code === registration.stateCode)?.name;
		return state ? `${registration.gstin} · ${state}` : registration.gstin;
	});
	readonly calendar = injectQuery(() => {
		const query = { gstRegistrationId: this.registrationId(), chip: this.chip() };
		return {
			queryKey: GST_KEYS.calendar(query),
			queryFn: () => firstValueFrom(this.gateway.calendar(query)),
			enabled: !!query.gstRegistrationId,
		};
	});

	/** Whether it is known what is due: the calendar has come, or the company has no GSTIN to read one for. */
	readonly answered = computed(
		() => !!this.calendar.data() || (!!this.registrations.data() && !this.active().length),
	);

	/** Why the calendar can't show: due dates not installed has its own words. */
	readonly calendarProblem = computed(() => {
		const error = this.calendar.error();
		if (!error) return null;
		const key = gstProblem(error);
		return key === 'gst_problem_failed' ? 'gst_problem_calendar' : key;
	});

	constructor() {
		// The first active registration is shown until another is picked.
		effect(() => {
			const first = this.active()[0];
			if (first && !this.registrationId()) this.registrationId.set(first.id);
		});
	}

	day(date: string): string {
		return shortDate(date);
	}

	month(month: string): string {
		return monthLabel(month, this.transloco.getActiveLang());
	}

	/** GSTR-6 not started: the row waiting for its GSTR-6A file, chosen from this computer. */
	private waiting6a: GstCalendarRow | null = null;

	/**
	 * A month's return opens its draft (one not started is prepared first; GSTR-6 asks for its GSTR-6A file);
	 * GSTR-9 opens the year.
	 */
	async open(row: GstCalendarRow, sixA?: HTMLInputElement): Promise<void> {
		if (row.draftId) {
			void this.router.navigate(returnLink(row.returnType, row.draftId));
			return;
		}
		if (row.returnType === 'GSTR-9') {
			void this.router.navigate(['/accounts/gst/annual'], { queryParams: { year: row.period } });
			return;
		}
		if (row.returnType === 'GSTR-6' && sixA) {
			this.waiting6a = row;
			sixA.click();
			return;
		}
		await this.prepare(row);
	}

	/** The chosen GSTR-6A file prepares the waiting GSTR-6. */
	async load6a(input: HTMLInputElement): Promise<void> {
		const file = input.files?.[0];
		input.value = '';
		const row = this.waiting6a;
		this.waiting6a = null;
		if (!file || !row) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(await file.text());
		} catch {
			parsed = null;
		}
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			this.notifier.showError(this.transloco.translate('gst_problem_gstr6a_file_unreadable'));
			return;
		}
		await this.prepare(row, parsed as Record<string, unknown>);
	}

	private async prepare(row: GstCalendarRow, inward6a?: Record<string, unknown>): Promise<void> {
		const returnType = row.returnType as Exclude<GstCalendarRow['returnType'], 'GSTR-9'>;
		this.busy.set(true);
		try {
			const draft = await firstValueFrom(
				this.gateway.prepare({
					gstRegistrationId: this.registrationId(),
					returnType,
					month: row.period,
					...(inward6a ? { inward6a } : {}),
				}),
			);
			void this.router.navigate(returnLink(returnType, draft.id));
		} catch (error) {
			this.notifier.showError(gstProblemWords(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
