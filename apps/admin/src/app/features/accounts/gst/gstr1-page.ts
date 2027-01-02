import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter, monthEnd } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { dateWords } from '@core/i18n/date-language';
import { saveBlob, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { sendOrBookOn } from '@features/accounts/book-on';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { openFiledOutside } from './filed-outside-popup';
import {
	FIGURES_CHANGED,
	GST_STATUS_PILL,
	changeLine,
	gstProblem,
	gstProblemWords,
	gstRefusalWords,
} from './gst-returns-page';
import { askTakeBackFiling } from './mark-filed-popup';

import type { GstReturnDraft, VoucherAttachment } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** G4's step pills in order; entering the ARN files the return and locks its month at once. */
export const GST_STEPS = ['prepared', 'checked', 'approved', 'filed', 'locked'] as const;
export type GstStep = (typeof GST_STEPS)[number];
const REACHED: Record<GstReturnDraft['status'], number> = { prepared: 0, checked: 1, approved: 2, filed: 4 };
/** Tables whose tick says what was checked (G4's Checks column). */
const TICKS = new Set(['4A', '12', '13']);

/** A step pill's icon: done, the one being waited for, or still ahead. */
export function stepIcon(status: GstReturnDraft['status'], index: number): string {
	const reached = REACHED[status];
	if (index <= reached) return 'ri-checkbox-circle-line text-success';
	if (index === reached + 1) return 'ri-time-line text-warning';
	return 'ri-checkbox-blank-circle-line text-muted';
}

/** A summary amount (in rupees, as the return holds it) with its sign: notes reduce a GSTR-1, so 9B can read "−₹43,600.00". */
export function signedRupees(inr: number): string {
	return `${inr < 0 ? '−' : ''}${rupees(Math.round(inr * 100))}`;
}

/**
 * A GSTR-1 (accounts brief G4, G8): its tables from the books with their checks, the steps it has passed, the file for
 * the portal, the accountant's check and the CA's approval, and the ARN once filed on the portal, which locks the month's
 * sales for the GSTIN.
 */
@Component({
	selector: 'app-gstr1-page',
	imports: [
		DateBox,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './gstr1-page.html',
})
export class Gstr1Page {
	private readonly gateway = inject(GstReturnsGateway);
	private readonly ledger = inject(LedgerGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly banks = inject(BanksGateway);
	private readonly auth = inject(AuthStore);

	readonly steps = GST_STEPS;
	readonly pill = GST_STATUS_PILL;
	readonly money = signedRupees;
	readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly draft = injectQuery(() => ({
		queryKey: GST_KEYS.one(this.id()),
		queryFn: () => firstValueFrom(this.gateway.one(this.id())),
		enabled: !!this.id(),
	}));
	readonly busy = signal(false);
	/**
	 * Round 4 G4a (owner, 19 Dec 2026): checked when the return opens and again when it is moved on: whether the books
	 * still give the draft's figures. While they don't, the warning lists what changed and the next step waits.
	 */
	readonly changes = injectQuery(() => ({
		queryKey: GST_KEYS.changes(this.id()),
		queryFn: () => firstValueFrom(this.gateway.changes(this.id())),
		enabled: ['prepared', 'checked'].includes(this.draft.data()?.status ?? ''),
	}));
	readonly changed = computed(() => this.changes.data()?.changed === true);
	readonly changeLines = computed(() =>
		(this.changes.data()?.documents ?? []).map((doc) =>
			changeLine(doc, (key, params) => this.transloco.translate(key, params)),
		),
	);
	readonly arn = signal('');
	readonly filedOn = signal('');
	/** The return is filed from the day after its month on. */
	readonly periodOver = computed((): DateThing[] => {
		const month = this.draft.data()?.month;
		return [{ event: 'period_over', on: month ? dayAfter(monthEnd(month)) : null }];
	});
	readonly acknowledgement = signal<VoucherAttachment | null>(null);
	/** The month as words, "November 2026". */
	readonly monthName = computed(() => {
		const month = this.draft.data()?.month;
		return month
			? dateWords(
					new Date(`${month}-01T00:00:00Z`).toLocaleString('en-IN', {
						month: 'long',
						year: 'numeric',
						timeZone: 'UTC',
					}),
				)
			: '';
	});
	private fileModal: NgbModalRef | null = null;

	icon(draft: GstReturnDraft, index: number): string {
		return stepIcon(draft.status, index);
	}

	day(date: string): string {
		return shortDate(date);
	}

	/** A table's checks: its problems in words, or a tick (naming what was checked where G4 says so). */
	checks(draft: GstReturnDraft, table: string): string {
		const found = draft.problems.filter((p) => p.table === table);
		if (found.length)
			return found
				.map((p) => this.transloco.translate(`gstr1_check_${p.problem}`, { document: p.document }))
				.join('; ');
		return TICKS.has(table) ? `✓ ${this.transloco.translate(`gstr1_ok_${table}`)}` : '✓';
	}

	/** The file the GST portal takes, named `<RETURN>_<GSTIN>_<MMYYYY>.json` as the offline tool names it. */
	download(draft: GstReturnDraft): void {
		const [year, month] = draft.month.split('-');
		saveBlob(
			`${draft.returnType.replace(/-/g, '')}_${draft.gstin}_${month}${year}.json`,
			new Blob([JSON.stringify(draft.portal, null, 2)], { type: 'application/json' }),
		);
	}

	step(draft: GstReturnDraft, to: 'checked' | 'approved'): Promise<boolean> {
		return this.run(
			() => firstValueFrom(this.gateway.step(draft.id, { to, version: draft.version })),
			`gst_done_${to}`,
		);
	}

	/** PMT-06: the month's own tax (self-assessment) or 35% of the last quarter's cash (fixed sum). */
	readonly method = signal<'self_assessment' | 'fixed_sum'>('self_assessment');

	prepareAgain(draft: GstReturnDraft, inward6a?: Record<string, unknown>): Promise<boolean> {
		return this.run(
			() =>
				firstValueFrom(
					this.gateway.prepare({
						gstRegistrationId: draft.gstRegistrationId,
						returnType: draft.returnType,
						month: draft.month,
						...(draft.returnType === 'PMT-06' ? { pmt06Method: this.method() } : {}),
						...(inward6a ? { inward6a } : {}),
					}),
				),
			'gst_done_prepared',
		);
	}

	/** GSTR-6: prepare again from a GSTR-6A file chosen from this computer. */
	async load6a(draft: GstReturnDraft, input: HTMLInputElement): Promise<void> {
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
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
		await this.prepareAgain(draft, parsed as Record<string, unknown>);
	}

	// PMT-06 and CMP-08: Post the payment (the 3B page's pop-up, copied for these returns).
	readonly payOpen = signal(false);
	readonly bankAccounts = injectQuery(() => ({
		queryKey: BANK_KEYS.list,
		queryFn: () => firstValueFrom(this.banks.list()),
		enabled: this.payOpen(),
	}));
	readonly payFrom = signal('');
	readonly paidOn = signal('');
	/** The tax is paid from the first day of the return's month on (a quarterly return's is the quarter's last). */
	readonly taxMonth = computed((): DateThing[] => [
		{ event: 'tax_month', on: this.draft.data() && `${this.draft.data()?.month}-01` },
	]);
	readonly challan = signal('');
	private payModal: NgbModalRef | null = null;
	/** A payment return, approved, not yet paid here. */
	readonly canPay = computed(() => {
		const d = this.draft.data();
		return (
			!!d?.setOff &&
			(d.returnType === 'PMT-06' || d.returnType === 'CMP-08') &&
			['approved', 'filed'].includes(d.status) &&
			!d.challanVoucherId
		);
	});
	/** GSTR-6, approved, its distribution not yet posted. */
	readonly canDistribute = computed(() => {
		const d = this.draft.data();
		return d?.returnType === 'GSTR-6' && ['approved', 'filed'].includes(d.status) && !d.distributionVoucherId;
	});
	/** What the challan pays. */
	readonly payPaise = computed(() => {
		const s = this.draft.data()?.setOff;
		return s ? s.cash.igst + s.cash.cgst + s.cash.sgst : 0;
	});
	readonly rupees = rupees;

	/** NB-01: a payment or distribution posted and not yet filed can be undone here. */
	readonly canUndoPostings = computed(() => {
		const d = this.draft.data();
		return !!d && d.status !== 'filed' && !!(d.challanVoucherId || d.expenseVoucherId || d.distributionVoucherId);
	});

	/** Why the return can't be marked filed yet, in words. */
	refusalWords(refusal: string): string {
		return gstRefusalWords(refusal, this.transloco);
	}

	readonly administrator = this.auth.administrator;

	/** An Administrator takes back a filing marked by mistake; the return is approved again and its month opens. */
	async takeBackFiling(draft: GstReturnDraft): Promise<void> {
		const done = await askTakeBackFiling(
			{ modals: this.modals, transloco: this.transloco, ledger: this.ledger, queries: this.queries },
			{ ...draft, monthName: this.monthName() },
		);
		if (done) this.notifier.showSuccess(this.transloco.translate('gst_filing_taken_back'));
	}

	async undoPostings(draft: GstReturnDraft): Promise<void> {
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_gst_postings_title',
			body: 'undo_gst_postings_body',
			params: { month: draft.month },
			act: (reason) => firstValueFrom(this.gateway.undoPostings(draft.id, { reason, version: draft.version })),
		});
		if (!done) return;
		await this.queries.invalidateQueries({ queryKey: GST_KEYS.all });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	openPay(template: TemplateRef<unknown>): void {
		this.payOpen.set(true);
		this.paidOn.set('');
		this.challan.set('');
		this.payModal = this.modals.open(template, { centered: true });
	}

	async pay(draft: GstReturnDraft): Promise<void> {
		const ok = await this.run(
			() =>
				sendOrBookOn(this.modals, (bookOn) =>
					firstValueFrom(
						this.gateway.postSetOff(draft.id, {
							bankAccountId: this.payFrom(),
							paidOn: this.paidOn(),
							challan: this.challan(),
							version: draft.version,
							...(bookOn ? { bookOn } : {}),
						}),
					),
				),
			'gst_payment_posted',
		);
		if (ok) this.payModal?.close();
	}

	distribute(draft: GstReturnDraft): Promise<boolean> {
		return this.run(
			() => firstValueFrom(this.gateway.distribute(draft.id, { version: draft.version })),
			'gst_distribution_posted',
		);
	}

	/** The figures of a return filed outside the app, typed from it. */
	openOutside(draft: GstReturnDraft): void {
		openFiledOutside(this.modals, draft, this.monthName());
	}

	/** G8: the Mark filed pop-up, as on Periods and locks. */
	openFile(template: TemplateRef<unknown>): void {
		this.arn.set('');
		this.filedOn.set('');
		this.acknowledgement.set(null);
		this.fileModal = this.modals.open(template, { centered: true });
	}

	async attachAck(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'accounts_ack_file',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.acknowledgement.set({ assetId: picked[0].assetId, name: picked[0].name });
	}

	/** Enter the ARN and day from the portal: the return is filed, and its month's sales lock for the GSTIN. */
	async markFiled(draft: GstReturnDraft): Promise<void> {
		const done = await this.run(async () => {
			await firstValueFrom(
				this.ledger.markFiled({
					gstRegistrationId: draft.gstRegistrationId,
					returnType: draft.returnType,
					month: draft.month,
					arn: this.arn(),
					filedOn: this.filedOn(),
					acknowledgement: this.acknowledgement(),
				}),
			);
			await this.queries.invalidateQueries({ queryKey: LEDGER_KEYS.periods });
		}, 'accounts_gst_filed_saved');
		if (done) this.fileModal?.close();
	}

	/** Runs one step; true when it went through. */
	private async run(work: () => Promise<unknown>, done: string): Promise<boolean> {
		this.busy.set(true);
		try {
			await work();
			this.notifier.showSuccess(this.transloco.translate(done));
			await this.queries.invalidateQueries({ queryKey: GST_KEYS.all });
			return true;
		} catch (error) {
			const problem = gstProblem(error);
			// The books moved while the page was open: the warning reads what changed, as on opening.
			if (problem === FIGURES_CHANGED) await this.changes.refetch();
			this.notifier.showError(gstProblemWords(error, this.transloco));
			return false;
		} finally {
			this.busy.set(false);
		}
	}
}
