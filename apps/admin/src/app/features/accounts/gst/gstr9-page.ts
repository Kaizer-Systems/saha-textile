import { Component, computed, effect, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { downloadCsv, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { ExportMenu, captured, type CsvWriter, type ExportSource } from '@shared/ui/export-menu/export-menu';

import { gstProblemWords } from './gst-returns-page';
import { MarkFiledPopup, askTakeBackFiling, type MarkFiledStart } from './mark-filed-popup';

import type { GstAnnual, GstAnnualRow, GstMonthCheck, GstYears } from '@saha-textile/contracts';

/** GST's financial year today falls in, by its name (`2026-27`), as the API read it from rule data; empty until known. */
export function yearOf(years: GstYears | undefined): string {
	return years?.current.label ?? '';
}

/**
 * The annual return is for a year gone by: the last year and the two before it, as the API read them from the law
 * years rule set. No year is worked out here.
 */
export function pastYears(years: GstYears | undefined): string[] {
	return (years?.past ?? []).map((year) => year.label);
}

/** A figure as G9 shows it: rupees with a minus sign when below zero (a difference can be), or a count of codes. */
export function figure(row: Pick<GstAnnualRow, 'unit'>, value: number): string {
	return row.unit === 'count' ? String(value) : `${value < 0 ? '−' : ''}${rupees(value)}`;
}

/** A month's returns agree with the books when every filed figure is within ₹1 of them. */
export function monthAgrees(m: GstMonthCheck): boolean {
	const near = (a: number | null, b: number) => a === null || Math.abs(a - b) <= 100;
	return near(m.gstr1Tax, m.booksTax) && near(m.gstr3bTax, m.booksTax) && near(m.gstr3bCredit, m.booksCredit);
}

/**
 * GSTR-9 against the books (accounts brief G9): the year's filed returns beside the books, table by table, with the
 * accountant's note on each difference; and each month's GSTR-1 and GSTR-3B against the books (G7 "Books to returns").
 */
@Component({
	selector: 'app-gstr9-page',
	imports: [
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		ExportMenu,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './gstr9-page.html',
})
export class Gstr9Page {
	private readonly gateway = inject(GstReturnsGateway);
	private readonly company = inject(CompanyGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly ledger = inject(LedgerGateway);
	readonly administrator = inject(AuthStore).administrator;

	/** GST's financial years, read from rule data by the API. */
	readonly gstYears = injectQuery(() => ({
		queryKey: GST_KEYS.years,
		queryFn: () => firstValueFrom(this.gateway.years()),
	}));
	readonly years = computed(() => pastYears(this.gstYears.data()));
	readonly figure = figure;
	readonly agrees = monthAgrees;
	readonly day = shortDate;
	readonly money = (value: number | null) => (value === null ? '—' : rupees(value));
	private readonly asked = toSignal(this.route.queryParamMap.pipe(map((p) => p.get('year'))), { initialValue: null });
	readonly year = signal('');
	readonly registrationId = signal('');
	readonly busy = signal(false);

	readonly registrations = injectQuery(() => ({
		queryKey: COMPANY_KEYS.registrations,
		queryFn: () => firstValueFrom(this.company.registrations()),
	}));
	readonly active = computed(() => (this.registrations.data() ?? []).filter((r) => r.active !== false));
	readonly view = injectQuery(() => {
		const query = { gstRegistrationId: this.registrationId(), year: this.year() };
		return {
			queryKey: GST_KEYS.annual(query),
			queryFn: () => firstValueFrom(this.gateway.annual(query)),
			enabled: !!query.gstRegistrationId && !!query.year,
		};
	});

	// The note pop-up (G9 "Explained").
	readonly noteTable = signal<GstAnnualRow['table']>('4');
	readonly noteText = signal('');
	private noteModal: NgbModalRef | null = null;

	constructor() {
		// The year asked for in the address (from the calendar's GSTR-9 row), else last year; the first active GSTIN.
		effect(() => {
			const year = this.asked() ?? this.years()[0];
			if (!this.year() && year) this.year.set(year);
			const first = this.active()[0];
			if (first && !this.registrationId()) this.registrationId.set(first.id);
		});
	}

	/** SB-16: the annual return is marked filed for its GSTIN, under the year's last month, in the shared pop-up. */
	openFile(view: GstAnnual): void {
		const popup = this.modals.open(MarkFiledPopup, { centered: true });
		(popup.componentInstance as MarkFiledPopup).start(this.filingOf(view));
	}

	/** One marked filed by mistake, taken back by an Administrator as on the monthly returns. */
	async takeBackFiling(view: GstAnnual): Promise<void> {
		const done = await askTakeBackFiling(
			{ modals: this.modals, transloco: this.transloco, ledger: this.ledger, queries: this.queries },
			this.filingOf(view),
		);
		if (done) this.notifier.showSuccess(this.transloco.translate('gst_filing_taken_back'));
	}

	private filingOf({ gstin, year, filing }: GstAnnual): MarkFiledStart {
		const gstRegistrationId = this.registrationId();
		return { gstRegistrationId, gstin, returnType: 'GSTR-9', month: filing.month, monthName: year };
	}

	openNote(template: TemplateRef<unknown>, row: GstAnnualRow): void {
		this.noteTable.set(row.table);
		this.noteText.set(row.note);
		this.noteModal = this.modals.open(template, { centered: true });
	}

	async saveNote(view: GstAnnual): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.annualNote({
					gstRegistrationId: this.registrationId(),
					year: view.year,
					table: this.noteTable(),
					note: this.noteText(),
					version: view.version,
				}),
			);
			await this.queries.invalidateQueries({ queryKey: GST_KEYS.all });
			this.notifier.showSuccess(this.transloco.translate('gstr9_note_saved'));
			this.noteModal?.close();
		} catch (error) {
			this.notifier.showError(gstProblemWords(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	/** The tables and the months as a spreadsheet file (opens in Excel). */
	/** EX1: this screen for the Export menu, written by the same code as its CSV. */
	exportSource(view: GstAnnual): () => ExportSource | null {
		return () =>
			captured(this.transloco.translate('gst_returns_title'), 'accounts', (save) => this.download(view, save));
	}

	download(view: GstAnnual, save: CsvWriter = downloadCsv): void {
		const t = (key: string) => this.transloco.translate(key);
		save(
			`GSTR9_${view.gstin}_${view.year}.csv`,
			[
				t('gst_col_table'),
				t('gstr9_col_returns'),
				t('gstr9_col_books'),
				t('gstr9_col_difference'),
				t('gstr9_col_explained'),
			],
			[
				...view.rows.map((row) => [
					t(`gstr9_table_${row.table}`),
					row.unit === 'count' ? row.returns : row.returns / 100,
					row.unit === 'count' ? row.books : row.books / 100,
					row.unit === 'count' ? row.returns - row.books : (row.returns - row.books) / 100,
					row.note,
				]),
				[],
				[
					t('gstr9_col_month'),
					t('gstr9_col_gstr1'),
					t('gstr9_col_books_tax'),
					t('gstr9_col_gstr3b'),
					t('gstr9_col_3b_credit'),
					t('gstr9_col_books_credit'),
				],
				...view.months.map((m) => [
					m.month,
					m.gstr1Tax === null ? null : m.gstr1Tax / 100,
					m.booksTax / 100,
					m.gstr3bTax === null ? null : m.gstr3bTax / 100,
					m.gstr3bCredit === null ? null : m.gstr3bCredit / 100,
					m.booksCredit / 100,
				]),
			],
			{ whole: true },
		);
	}
}
