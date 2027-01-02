import { Component, computed, effect, inject, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { istDay, monthPlus } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { dateWords } from '@core/i18n/date-language';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { DateBox } from '@shared/ui/date-box/date-box';

import { gstProblemWords } from './gst-returns-page';

import type { GstTaxHeads, Gstr2bChip, Gstr2bResult, Gstr2bRow } from '@saha-textile/contracts';

export const GSTR2B_CHIPS: readonly Gstr2bChip[] = ['all', 'matched', 'different', 'only_2b', 'only_books', 'note'];
export const GSTR2B_PILL: Record<Gstr2bResult, string> = {
	matched: 'status-success',
	different: 'status-danger',
	only_2b: 'status-pending',
	only_books: 'status-pending',
	note: 'status-success',
};
/** The portal's 2B file is posted as it is; the API takes requests up to 1 MB. */
export const GSTR2B_MAX_BYTES = 1_000_000;

/** Last month in India, `YYYY-MM`: the month whose 2B is out on the 14th. */
export function lastMonth(now = new Date()): string {
	return monthPlus(istDay(now), -1);
}

/** A row's taxable value and tax, as "₹2,420.00 + ₹121.00"; a dash when the side has none. */
export function sideText(side: Gstr2bRow['books']): string {
	return side ? `${rupees(side.taxable)} + ${rupees(side.igst + side.cgst + side.sgst)}` : '—';
}

/** A credit in all, with its sign: "₹50.00", "−₹200.00". */
export function creditText(tax: GstTaxHeads): string {
	const total = tax.igst + tax.cgst + tax.sgst;
	return total < 0 ? `−${rupees(-total)}` : rupees(total);
}

/**
 * Input credit check (accounts brief G5): the month's GSTR-2B from the portal against our posted bills, matched,
 * different, only in 2B or only in our books, with what was done on the portal (IMS) for each line and the credit
 * GSTR-3B may claim.
 */
@Component({
	selector: 'app-gstr2b-page',
	imports: [
		DateBox,
		WholeNumbersPipe,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		NumberDirective,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './gstr2b-page.html',
})
export class Gstr2bPage {
	private readonly gateway = inject(GstReturnsGateway);
	private readonly company = inject(CompanyGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);

	readonly chips = GSTR2B_CHIPS;
	/** Recording what was done on the portal needs `accounts.edit`, as the API checks. */
	readonly canEdit = computed(() => this.auth.permissions().includes('accounts.edit'));
	readonly pill = GSTR2B_PILL;
	readonly side = sideText;
	readonly credit = creditText;
	readonly chip = signal<Gstr2bChip>('all');
	readonly month = signal(lastMonth());
	readonly registrationId = signal('');
	readonly busy = signal(false);
	readonly problem = signal<string | null>(null);

	readonly registrations = injectQuery(() => ({
		queryKey: COMPANY_KEYS.registrations,
		queryFn: () => firstValueFrom(this.company.registrations()),
	}));
	readonly active = computed(() => (this.registrations.data() ?? []).filter((r) => r.active !== false));
	readonly view = injectQuery(() => {
		const query = { gstRegistrationId: this.registrationId(), month: this.month(), chip: this.chip() };
		return {
			queryKey: GST_KEYS.twoB(query),
			queryFn: () => firstValueFrom(this.gateway.twoB(query)),
			enabled: !!query.gstRegistrationId && /^\d{4}-\d{2}$/.test(query.month),
		};
	});
	/** The month as words, "November 2026". */
	readonly monthName = computed(() =>
		dateWords(
			new Date(`${this.month()}-01T00:00:00Z`).toLocaleString('en-IN', {
				month: 'long',
				year: 'numeric',
				timeZone: 'UTC',
			}),
		),
	);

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

	claimText(): string {
		const claim = this.view.data()?.claim;
		return claim ? `IGST ${rupees(claim.igst)} · CGST ${rupees(claim.cgst)} · SGST ${rupees(claim.sgst)}` : '—';
	}

	/** Reads the portal's 2B file (JSON) and imports it for this GSTIN; its month comes from the file. */
	async read(file: File | null | undefined): Promise<void> {
		if (!file) return;
		this.problem.set(null);
		if (file.size > GSTR2B_MAX_BYTES) {
			this.problem.set('gstr2b_too_large');
			return;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(await file.text());
		} catch {
			this.problem.set('gst_problem_gstr2b_file_unreadable');
			return;
		}
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
			this.problem.set('gst_problem_gstr2b_file_unreadable');
			return;
		}
		await this.run(async () => {
			const view = await firstValueFrom(
				this.gateway.import2b({
					gstRegistrationId: this.registrationId(),
					file: parsed as Record<string, unknown>,
				}),
			);
			this.month.set(view.month);
			this.chip.set('all');
		}, 'gstr2b_imported');
	}

	monthWords(month: string): string {
		return monthLabel(month, this.transloco.getActiveLang());
	}

	// Audit C-15: how much credit an accepted supplier's note (or an amendment that lowers a claimed bill) takes back.
	readonly backRow = signal<Gstr2bRow | null>(null);
	readonly back = signal({ igst: '', cgst: '', sgst: '' });
	private backModal: NgbModalRef | null = null;

	openBack(template: TemplateRef<unknown>, row: Gstr2bRow): void {
		const from = row.giveBack ?? row.mostBack ?? { igst: 0, cgst: 0, sgst: 0 };
		this.backRow.set(row);
		this.back.set({ igst: `${from.igst / 100}`, cgst: `${from.cgst / 100}`, sgst: `${from.sgst / 100}` });
		this.backModal = this.modals.open(template, { centered: true });
	}

	setBack(head: string, value: unknown): void {
		this.back.set({ ...this.back(), [head]: String(value ?? '') });
	}

	async saveBack(row: Gstr2bRow): Promise<void> {
		const paise = (typed: string) => Math.round((Number(typed.replace(/[,\s]/g, '')) || 0) * 100);
		const typed = this.back();
		const giveBack = { igst: paise(typed.igst), cgst: paise(typed.cgst), sgst: paise(typed.sgst) };
		if (await this.decide(row, 'accept', giveBack)) this.backModal?.close();
	}

	/** The bill a supplier's note is on, as its list shows it: the bill, `none` of ours, or nothing said yet. */
	noteBill(tie: NonNullable<Gstr2bRow['tie']>): string {
		return tie.how ? (tie.billId ?? 'none') : '';
	}

	/** The number of the bill a supplier's note was set against, when it is one the note can be on. */
	noteBillNumber(tie: NonNullable<Gstr2bRow['tie']>): string | null {
		return tie.choices.find(({ billId }) => billId === tie.billId)?.number ?? null;
	}

	/** Says which bill a supplier's note is on; the note then counts as accepted, as the portal takes it. */
	sayNoteBill(row: Gstr2bRow, billId: string): Promise<boolean> {
		return this.decide(row, 'accept', undefined, billId === 'none' ? null : billId);
	}

	/**
	 * Records what was done on the portal (IMS) for a line, with how much credit it takes back when that was stated and
	 * the bill a supplier's note is on when that was said.
	 */
	decide(
		row: Gstr2bRow,
		action: 'accept' | 'reject' | 'pending',
		giveBack?: GstTaxHeads,
		onBill?: string | null,
	): Promise<boolean> {
		return this.run(
			() =>
				firstValueFrom(
					this.gateway.decide2b({
						gstRegistrationId: this.registrationId(),
						month: this.month(),
						key: row.key,
						action,
						...(giveBack ? { giveBack } : {}),
						...(onBill !== undefined ? { onBill } : {}),
						version: this.view.data()?.version ?? 0,
					}),
				),
			'gstr2b_decided',
		);
	}

	private async run(work: () => Promise<unknown>, done: string): Promise<boolean> {
		this.busy.set(true);
		try {
			await work();
			this.notifier.showSuccess(this.transloco.translate(done));
			await this.queries.invalidateQueries({ queryKey: GST_KEYS.all });
			return true;
		} catch (error) {
			this.notifier.showError(gstProblemWords(error, this.transloco));
			return false;
		} finally {
			this.busy.set(false);
		}
	}
}
