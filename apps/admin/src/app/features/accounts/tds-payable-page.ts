import { Component, computed, effect, inject, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { refusalCode, refusalWords, type RefusalWords } from '@core/accounts/books-refusal';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { TDS_KEYS, TdsGateway } from '@core/accounts/tds.gateway';
import { downloadCsv, shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { bankLedgers } from '@features/accounts/cash-bank-ledgers';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { savedMonth } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { TdsFiledPopup } from './tds-filed-popup';

import type { TdsPayableRow, TdsQuarter, TdsStatementImportResult } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** The refusals of the list that installing a rule set puts right (Settings › Accounts templates). */
const INSTALL_FIXES = new Set([
	'tds_due_dates_not_installed',
	'tds_salary_section_not_installed',
	'income_tax_year_not_installed',
]);

/**
 * The TDS return period today falls in (`2026-Q3`), among the periods the API offers: it reads income tax's year and
 * the return periods from rule data, so no quarter or month is worked out here. Empty until the periods are known.
 */
export function quarterOf(quarters: readonly TdsQuarter[]): string {
	return (quarters.find((quarter) => quarter.current) ?? quarters[0])?.quarter ?? '';
}

/** H7: a return period's first and last days, as the API gave them; null for a period it did not offer. */
export function quarterDays(quarter: string, quarters: readonly TdsQuarter[]): [string, string] | null {
	const found = quarters.find((each) => each.quarter === quarter);
	return found ? [found.from, found.to] : null;
}

/**
 * Accounts › TDS payable (brief 26 B3): each month and section's TDS, a row for each line of the section with company
 * payees apart, with its due date, paid by a challan of its own from the bank, and a quarter's deductions as the
 * working of its TDS return for the CA. The return of salary TDS stays on Payroll.
 */
@Component({
	selector: 'app-tds-payable-page',
	imports: [
		DateBox,
		NumberDirective,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		RouterLink,
		ReadFailed,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './tds-payable-page.html',
})
export class TdsPayablePage {
	private readonly gateway = inject(TdsGateway);
	private readonly ledgers = inject(LedgerGateway);
	readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private modal: NgbModalRef | null = null;

	readonly inr = (value: number) => rupees(Math.round(value * 100));
	/** "June 2026" and "7 Jul 2026", as the brief's picture names them. */
	readonly month = (month: string) => savedMonth(month, this.transloco);
	readonly day = shortDate;
	/** A row's section as the challan quotes it: "393 · 1009", or the section alone where it has no lines. */
	readonly sectionOf = (row: TdsPayableRow) => (row.line ? `${row.code} · ${row.line.code}` : row.code);
	/** A row by its month, section, line and payees: one month and section can have several. */
	readonly rowKey = (row: TdsPayableRow) =>
		[row.month, row.code, row.line?.code, row.payee, row.unplaced && 'unplaced'].filter(Boolean).join('_');
	get today(): string {
		return todayInIndia();
	}
	readonly rows = injectQuery(() => ({
		queryKey: TDS_KEYS.payable,
		queryFn: () => firstValueFrom(this.gateway.payable()),
	}));
	readonly chart = injectQuery(() => ({
		queryKey: ['ledger', 'chart'],
		queryFn: () => firstValueFrom(this.ledgers.chart()),
	}));
	readonly banks = computed(() => bankLedgers(this.chart.data()));

	/**
	 * Why the list could not be shown, in words, and whether installing a rule set puts it right (the TDS due-date
	 * rules, the TDS sections that name salary TDS's section, the law years): the table then says so and links to
	 * Settings › Accounts templates, where a waiting law update is installed. Null while the list is fine.
	 */
	readonly refused = computed(() => {
		const error = this.rows.error();
		if (!error) return null;
		return { key: this.words(error).key, install: INSTALL_FIXES.has(refusalCode(error)) };
	});

	/**
	 * A refusal in words, with its own figure (what the row still owes); the books' refusals (the challan's
	 * month is locked, no ledger plays a role) keep theirs, as does the first open day offered and declined.
	 */
	private words(error: unknown): RefusalWords {
		if (error instanceof BookOnDeclined) return { key: error.message, params: {} };
		return refusalWords(error, 'tds_problem_', (key, params) => this.transloco.translate(key, params));
	}

	private say(error: unknown): void {
		const { key, params } = this.words(error);
		this.notifier.showError(this.transloco.translate(key, params));
	}

	/** The return periods to choose from, as the API reads them from rule data (newest first). */
	readonly periods = injectQuery(() => ({
		queryKey: TDS_KEYS.quarters,
		queryFn: () => firstValueFrom(this.gateway.quarters()),
	}));
	/** The TDS return's working: a quarter's deductions. The quarter opens on the one today falls in, once they are known. */
	readonly quarter = signal('');
	private readonly openOnToday = effect(() => {
		const offered = this.periods.data();
		if (offered?.length && !this.quarter()) this.quarter.set(quarterOf(offered));
	});
	/** What the quarter's return is called ("140"), by the rules for its days; empty until they are known, or without one. */
	readonly form = computed(() => this.periods.data()?.find(({ quarter }) => quarter === this.quarter())?.form ?? '');
	/** The quarter's first and last days, once the periods are known. */
	private readonly days = computed(() => quarterDays(this.quarter(), this.periods.data() ?? []));
	readonly deductions = injectQuery(() => ({
		queryKey: TDS_KEYS.quarter(this.quarter()),
		queryFn: () => firstValueFrom(this.gateway.quarter(this.quarter())),
		enabled: !!this.quarter(),
	}));
	/** The quarter's return: whether it can be marked filed, and once it is, what changed in the quarter afterwards. */
	readonly filing = injectQuery(() => ({
		queryKey: TDS_KEYS.filing(this.quarter()),
		queryFn: () => firstValueFrom(this.gateway.filing(this.quarter())),
		enabled: !!this.quarter(),
	}));
	private readonly after = computed(() => this.filing.data()?.filing?.after ?? []);
	/** The deductions entered after the return was filed: their rows in the quarter's table say so. */
	readonly afterFiling = computed(() => new Set(this.after().map((row) => row.id)));
	/** What came after, in one sentence: how many deductions and how much, or how many changes when some were undone. */
	readonly afterNote = computed(() => {
		const after = this.after();
		const one = after.length === 1;
		const key = after.every((row) => row.kind === 'deduction')
			? one
				? 'tds_after_note_one'
				: 'tds_after_note'
			: one
				? 'tds_after_note_changes_one'
				: 'tds_after_note_changes';
		return { key, count: after.length, amount: this.inr(after.reduce((sum, row) => sum + row.amountINR, 0)) };
	});

	/** Marks the quarter's return as filed, or a correction of it once it is: the same window. */
	openFiled(): void {
		const state = this.filing.data();
		const days = this.days();
		if (!state || !days) return;
		const popup = this.modals.open(TdsFiledPopup, { centered: true });
		(popup.componentInstance as TdsFiledPopup).start({
			quarter: this.quarter(),
			to: days[1],
			filed: state.filed,
			lastFiledOn: state.filing?.filedOn ?? null,
		});
	}

	/** Revision 10, H7: what customers deducted from us in the quarter, and whether our 26AS shows it. */
	readonly receivables = injectQuery(() => {
		const days = this.days();
		return {
			queryKey: TDS_KEYS.receivable(this.quarter()),
			queryFn: () => firstValueFrom(this.gateway.receivables(...(days as [string, string]))),
			enabled: !!days,
		};
	});

	/** H7: what the last 26AS or AIS file ticked, and what it showed that ticked nothing. */
	readonly imported = signal<{ fileName: string; result: TdsStatementImportResult } | null>(null);

	/** H7: a 26AS text file (unzipped from TRACES) or the AIS's CSV, read here and sent as text. */
	async importStatement(input: HTMLInputElement): Promise<void> {
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		this.busy.set(true);
		try {
			const result = await firstValueFrom(
				this.gateway.importStatement({ fileName: file.name, content: await file.text() }),
			);
			this.imported.set({ fileName: file.name, result });
			await this.queries.invalidateQueries({ queryKey: ['tds', 'receivable'] });
		} catch (error) {
			this.say(error);
		} finally {
			this.busy.set(false);
		}
	}

	async markIn26as(id: string, in26as: boolean): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.markIn26as(id, { in26as, on: in26as ? this.today : null }));
			await this.queries.invalidateQueries({ queryKey: TDS_KEYS.receivable(this.quarter()) });
		} catch (error) {
			this.say(error);
		} finally {
			this.busy.set(false);
		}
	}

	readonly quarters = computed(() => (this.periods.data() ?? []).map((each) => each.quarter));

	/** NB-01: a challan recorded wrongly is undone here: its entry is turned round and its deductions are free again. */
	async undoChallan(challan: { id?: string | null; cin: string }): Promise<void> {
		const id = challan.id;
		if (!id) return;
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_tds_challan_title',
			body: 'undo_tds_challan_body',
			params: { cin: challan.cin },
			act: (reason) => firstValueFrom(this.gateway.undoChallan(id, reason)),
		});
		if (!done) return;
		await this.queries.invalidateQueries({ queryKey: TDS_KEYS.all });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	/** The challan being recorded; `interest` is what the challan shows for paying late, empty when on time. */
	readonly challan = signal<{
		row: TdsPayableRow;
		amount: string;
		interest: string;
		paidOn: string;
		cin: string;
		bank: string;
	} | null>(null);
	/** The interest rates the rule data has in force on the challan's day, shown beside the interest box. */
	readonly rates = injectQuery(() => {
		const day = this.challan()?.paidOn ?? '';
		return {
			queryKey: TDS_KEYS.interestRates(day),
			queryFn: () => firstValueFrom(this.gateway.interestRates(day)),
			enabled: !!day,
		};
	});
	readonly busy = signal(false);
	/** A month's TDS is paid from the first day of that month on. */
	readonly taxMonth = computed((): DateThing[] => [
		{ event: 'tax_month', on: this.challan() && `${this.challan()?.row.month}-01` },
	]);

	open(template: TemplateRef<unknown>, row: TdsPayableRow): void {
		this.challan.set({
			row,
			amount: String(Math.round((row.deductedINR - row.paidINR) * 100) / 100),
			interest: '',
			paidOn: '',
			cin: '',
			bank: this.banks()[0]?.id ?? '',
		});
		this.modal = this.modals.open(template, { centered: true });
	}

	setChallan(fields: Partial<{ amount: string; interest: string; paidOn: string; cin: string; bank: string }>): void {
		this.challan.update((c) => (c ? { ...c, ...fields } : c));
	}

	readonly ready = computed(() => {
		const c = this.challan();
		return !!c && Number(c.amount) > 0 && !!c.paidOn && c.cin.trim().length >= 5 && !!c.bank && !this.busy();
	});

	async record(): Promise<void> {
		const c = this.challan();
		if (!c || !this.ready()) return;
		this.busy.set(true);
		try {
			await sendOrBookOn(this.modals, (bookOn) =>
				firstValueFrom(
					this.gateway.challan({
						month: c.row.month,
						code: c.row.code,
						line: c.row.line?.code ?? null,
						payee: c.row.payee,
						amountINR: Number(c.amount),
						paidOn: c.paidOn,
						cin: c.cin.trim(),
						paidFromLedgerId: c.bank,
						...(Number(c.interest) > 0 ? { interestINR: Number(c.interest) } : {}),
						...(bookOn ? { bookOn } : {}),
					}),
				),
			);
			this.modal?.close();
			this.notifier.showSuccess(this.transloco.translate('tds_challan_recorded'));
			await this.queries.invalidateQueries({ queryKey: TDS_KEYS.all });
		} catch (error) {
			this.say(error);
		} finally {
			this.busy.set(false);
		}
	}

	/** The quarter's deductions as a spreadsheet, for the CA. */
	exportQuarter(): void {
		const t = (key: string) => this.transloco.translate(key);
		downloadCsv(
			`${this.form() ? `Form-${this.form()}` : 'TDS'}-${this.quarter()}.csv`,
			[
				t('date'),
				t('tds_deductee'),
				'PAN',
				t('tds_section'),
				t('tds_base'),
				t('tds_rate'),
				t('tds_deducted'),
				t('tds_payment'),
				t('tds_26q_challan'),
				t('tds_paid'),
			],
			(this.deductions.data() ?? []).map((d) => [
				d.date,
				d.partyName,
				d.partyPan || t('tds_no_pan'),
				[d.code, d.line, d.name].filter(Boolean).join(' · '),
				d.taxedINR ?? d.baseINR,
				d.ratePercent,
				d.amountINR,
				d.source.number,
				d.challan?.cin ?? '',
				d.challan?.paidOn ?? '',
			]),
		);
	}
}
