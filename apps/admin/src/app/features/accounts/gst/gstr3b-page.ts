import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { monthPlus } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, Select2OptionDirective, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { dateWords } from '@core/i18n/date-language';
import { saveBlob, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { sendOrBookOn } from '@features/accounts/book-on';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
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
import { GST_STEPS, signedRupees, stepIcon } from './gstr1-page';
import { MarkFiledPopup, askTakeBackFiling } from './mark-filed-popup';
import { signedPaise } from './typed-amount';

import type {
	GstOpeningCredit,
	GstCreditWaiting,
	GstReturnCredit,
	GstReturnDraft,
	GstSetOff,
	GstTaxHeads,
	Gstr3bAdjustment,
} from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

type Adjustable = Gstr3bAdjustment['table'];

/** A table's words key: dots would read as nesting, so "3.1a" is "31a". */
export const tableKey = (table: string): string => table.replace('.', '');

/** The rows of a return's tables 4(B), 4(D), 5 and 5.1, and which of them take a change here. */
const DETAIL_ROWS: readonly { table: string; adjustable: Adjustable | null }[] = [
	{ table: '4B1', adjustable: null },
	{ table: '4B2', adjustable: null },
	{ table: '4D1', adjustable: '4D1' },
	{ table: '4D2', adjustable: null },
	{ table: '5', adjustable: null },
	{ table: '5.1', adjustable: '5.1' },
];

/** G6's rows: the table, where its figure comes from, and whether (and how) it can be changed here. */
export interface Gstr3bRow {
	table: string;
	/** The table's tax; for table 5, which holds no tax, the purchases' value. */
	tax: number;
	adjustable: Adjustable | null;
}

/**
 * The return's rows as G6 draws them; exports (3.1(b)) only when there were any. Tables 4(B)(1), 4(B)(2), 4(D), 5 and
 * 5.1 (audits C-16, V-04) only on a return prepared with them.
 */
export function gstr3bRows(draft: Pick<GstReturnDraft, 'summary'>): Gstr3bRow[] {
	const of = (table: string) => draft.summary.find((row) => row.table === table);
	const zeroRated = of('3.1b');
	return [
		{ table: '3.1a', tax: of('3.1a')?.tax ?? 0, adjustable: null },
		...(zeroRated && (zeroRated.records || zeroRated.taxable)
			? [{ table: '3.1b', tax: zeroRated.tax, adjustable: null }]
			: []),
		{ table: '3.1d', tax: of('3.1d')?.tax ?? 0, adjustable: '3.1d' as const },
		{ table: '4A', tax: of('4A')?.tax ?? 0, adjustable: '4A' as const },
		{ table: '4B', tax: of('4B')?.tax ?? 0, adjustable: '4B' as const },
		...DETAIL_ROWS.flatMap(({ table, adjustable }) => {
			const row = of(table);
			return row ? [{ table, tax: table === '5' ? row.taxable : row.tax, adjustable }] : [];
		}),
		{ table: '6', tax: of('6')?.tax ?? 0, adjustable: null },
	];
}

/** Q7's set-off rows, IGST, CGST and SGST in paise ('—' where a credit can't be used). */
export function setOffRows(
	s: GstSetOff,
): { key: string; igst: number | null; cgst: number | null; sgst: number | null; bold?: boolean }[] {
	const any = (t: GstTaxHeads | null | undefined) => !!t && (t.igst !== 0 || t.cgst !== 0 || t.sgst !== 0);
	return [
		{ key: 'output', ...s.liability },
		// Audit C-16: the part of it that is credit taken back beyond the month's credit.
		...(any(s.takenBack) ? [{ key: 'taken_back', ...(s.takenBack as GstTaxHeads) }] : []),
		{ key: 'credit', ...s.credit },
		{ key: 'igst_used', ...s.igstUsed },
		{ key: 'own_used', igst: null, cgst: s.cgstUsed.cgst, sgst: s.sgstUsed.sgst },
		{ key: 'own_to_igst', igst: s.cgstUsed.igst + s.sgstUsed.igst, cgst: null, sgst: null },
		{ key: 'cash', ...s.cash, bold: true },
		...(any(s.deposited) ? [{ key: 'deposited', ...(s.deposited as GstTaxHeads) }] : []),
		{
			key: 'reverse_charge',
			igst: s.reverseChargeCash.igst,
			cgst: s.reverseChargeCash.cgst,
			sgst: s.reverseChargeCash.sgst,
		},
		...(any(s.interest) ? [{ key: 'interest', ...(s.interest as GstTaxHeads) }] : []),
		{ key: 'carried', ...s.carried },
	];
}

/**
 * What the challan pays, in paise: the tax left after the credit and the quarter's PMT-06 deposits, reverse charge, and
 * table 5.1's interest (as the API posts it).
 */
export function cashToPay(s: GstSetOff): number {
	const all = (t: GstTaxHeads | null | undefined) => (t ? t.igst + t.cgst + t.sgst : 0);
	const left = (['igst', 'cgst', 'sgst'] as const).reduce(
		(sum, head) => sum + Math.max(0, s.cash[head] - (s.deposited?.[head] ?? 0)),
		0,
	);
	return left + all(s.reverseChargeCash) + all(s.interest);
}

/** Table 5's four figures from the portal file: other States and our State together, by kind. */
export function noGstPurchases(portal: Readonly<Record<string, unknown>>): { gst: number; nonGst: number } {
	const rows = (portal['inward_sup'] as { isup_details?: { ty: string; inter: number; intra: number }[] } | undefined)
		?.isup_details;
	const of = (ty: string) => {
		const row = rows?.find((one) => one.ty === ty);
		return row ? row.inter + row.intra : 0;
	};
	return { gst: of('GST'), nonGst: of('NONGST') };
}

const NO_HEADS = { igst: '', cgst: '', sgst: '' };
/** Three amounts typed in rupees, as paise. */
const typedPaise = (t: typeof NO_HEADS): GstTaxHeads => ({
	igst: signedPaise(t.igst),
	cgst: signedPaise(t.cgst),
	sgst: signedPaise(t.sgst),
});
const asTyped = (t: GstTaxHeads | null | undefined): typeof NO_HEADS =>
	t ? { igst: `${t.igst / 100}`, cgst: `${t.cgst / 100}`, sgst: `${t.sgst / 100}` } : { ...NO_HEADS };

/**
 * GSTR-3B (accounts brief G6, Q7): sales from the filed GSTR-1, reverse charge from self-invoices, credit from GSTR-2B
 * and the credit the books took back, the accountant's changes with their reasons, the set-off of s.49 and rule 88A
 * with the cash to pay, the steps to approval, the portal file and the ARN once filed.
 */
@Component({
	selector: 'app-gstr3b-page',
	imports: [
		DateBox,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		NumberDirective,
		RouterLink,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './gstr3b-page.html',
})
export class Gstr3bPage {
	private readonly gateway = inject(GstReturnsGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly banks = inject(BanksGateway);
	private readonly auth = inject(AuthStore);
	private readonly ledger = inject(LedgerGateway);

	readonly steps = GST_STEPS;
	readonly pill = GST_STATUS_PILL;
	readonly money = signedRupees;
	readonly paise = (value: number | null) => (value === null ? '—' : rupees(value));
	readonly rows = gstr3bRows;
	readonly key = tableKey;
	readonly setOffRows = setOffRows;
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
	/** Changes can be made until the CA approves. */
	readonly open = computed(() => ['prepared', 'checked'].includes(this.draft.data()?.status ?? ''));

	// The change pop-up (G6 "Can change here").
	readonly changeTable = signal<Adjustable>('4A');
	readonly changeIgst = signal('');
	readonly changeCgst = signal('');
	readonly changeSgst = signal('');
	readonly changeReason = signal('');
	/** Audit C-16: why credit is taken back (4B), or was (4D1): it decides the row of 4B. */
	readonly changeGround = signal('');
	readonly grounds = injectQuery(() => {
		const month = this.draft.data()?.month ?? '';
		return {
			queryKey: GST_KEYS.grounds(month),
			queryFn: () => firstValueFrom(this.gateway.grounds(month)),
			enabled: this.open() && !!this.draft.data(),
		};
	});
	readonly needsGround = computed(() => this.changeTable() === '4B' || this.changeTable() === '4D1');
	/** The grounds to choose from; only credit taken back in 4B(2) can be claimed again. */
	readonly groundOptions = computed<Select2Data>(() =>
		(this.grounds.data()?.grounds ?? [])
			.filter((ground) => this.changeTable() !== '4D1' || ground.row === 2)
			.map((ground) => ({ value: ground.code, label: this.groundName(ground.code) })),
	);
	private changeModal: NgbModalRef | null = null;

	icon(draft: GstReturnDraft, index: number): string {
		return stepIcon(draft.status, index);
	}

	day(date: string): string {
		return shortDate(date);
	}

	/** A ground's words; the rule set's own name for one the screens have no words for. */
	groundName(code: string): string {
		const key = `gstr3b_ground_${code}`;
		const words = this.transloco.translate(key);
		return words === key
			? (this.grounds.data()?.grounds.find((ground) => ground.code === code)?.name ?? code)
			: words;
	}

	pickGround(event: Select2UpdateEvent): void {
		this.changeGround.set(String(event.value ?? ''));
	}

	/** Credit the return takes back or claims again on bills an earlier one claimed; 2B's own claims are on its page. */
	creditMoves(draft: GstReturnDraft): GstReturnCredit[] {
		return (draft.credit ?? [])
			.filter(({ why }) => why === 'changed' || why === 'unpaid' || why === 'paid')
			.map((one) => ({
				...one,
				tax: { igst: Math.abs(one.tax.igst), cgst: Math.abs(one.tax.cgst), sgst: Math.abs(one.tax.sgst) },
			}));
	}

	/** Table 5's words: its value by kind. */
	noGst(draft: GstReturnDraft): { gst: string; nonGst: string } {
		const { gst, nonGst } = noGstPurchases(draft.portal);
		return { gst: this.money(gst), nonGst: this.money(nonGst) };
	}

	/** The file the GST portal takes, `GSTR3B_<GSTIN>_<MMYYYY>.json`. */
	download(draft: GstReturnDraft): void {
		const [year, month] = draft.month.split('-');
		saveBlob(
			`GSTR3B_${draft.gstin}_${month}${year}.json`,
			new Blob([JSON.stringify(draft.portal, null, 2)], { type: 'application/json' }),
		);
	}

	/** Scrolls to Q7's set-off. */
	toSetOff(): void {
		document.getElementById('gst_setoff')?.scrollIntoView({ behavior: 'smooth' });
	}

	step(draft: GstReturnDraft, to: 'checked' | 'approved'): Promise<boolean> {
		return this.run(
			() => firstValueFrom(this.gateway.step(draft.id, { to, version: draft.version })),
			`gst_done_${to}`,
		);
	}

	/** Prepares it again from the books, with these changes (the current ones unless given). */
	prepareAgain(draft: GstReturnDraft, adjustments: Gstr3bAdjustment[] = draft.adjustments): Promise<boolean> {
		return this.run(
			() =>
				firstValueFrom(
					this.gateway.prepare({
						gstRegistrationId: draft.gstRegistrationId,
						returnType: draft.returnType,
						month: draft.month,
						adjustments,
					}),
				),
			'gst_done_prepared',
		);
	}

	openChange(template: TemplateRef<unknown>, table: Adjustable): void {
		this.changeTable.set(table);
		this.changeIgst.set('');
		this.changeCgst.set('');
		this.changeSgst.set('');
		this.changeReason.set('');
		this.changeGround.set('');
		this.changeModal = this.modals.open(template, { centered: true });
	}

	/** A change needs a reason and an amount. */
	readonly changeReady = computed(
		() =>
			this.changeReason().trim().length > 0 &&
			(!this.needsGround() || !!this.changeGround()) &&
			// Credit claimed again is only ever added.
			(this.changeTable() !== '4D1' ||
				[this.changeIgst(), this.changeCgst(), this.changeSgst()].every((v) => signedPaise(v) >= 0)) &&
			[this.changeIgst(), this.changeCgst(), this.changeSgst()].some((v) => signedPaise(v) !== 0),
	);

	async saveChange(draft: GstReturnDraft): Promise<void> {
		const change: Gstr3bAdjustment = {
			table: this.changeTable(),
			igst: signedPaise(this.changeIgst()),
			cgst: signedPaise(this.changeCgst()),
			sgst: signedPaise(this.changeSgst()),
			reason: this.changeReason().trim(),
			...(this.needsGround() ? { reversal: this.changeGround() } : {}),
		};
		if (await this.prepareAgain(draft, [...draft.adjustments, change])) this.changeModal?.close();
	}

	removeChange(draft: GstReturnDraft, index: number): Promise<boolean> {
		return this.prepareAgain(
			draft,
			draft.adjustments.filter((_, i) => i !== index),
		);
	}

	// Audit V-01: the credit the GSTIN's first GSTR-3B here starts from.
	readonly opening = injectQuery(() => {
		const query = {
			gstRegistrationId: this.draft.data()?.gstRegistrationId ?? '',
			month: this.draft.data()?.month ?? '',
		};
		return {
			queryKey: GST_KEYS.opening(query),
			queryFn: () => firstValueFrom(this.gateway.opening(query)),
			enabled: !!query.gstRegistrationId,
		};
	});
	readonly openingBasis = signal<GstOpeningCredit['basis']>('last_return');
	readonly openingPeriod = signal('');
	readonly openingCredit = signal({ ...NO_HEADS });
	readonly openingReclaim = signal({ ...NO_HEADS });
	readonly basisOptions = computed<Select2Data>(() =>
		(['last_return', 'none'] as const).map((basis) => ({
			value: basis,
			label: this.transloco.translate(`gstr3b_opening_basis_${basis}`),
		})),
	);
	private openingModal: NgbModalRef | null = null;
	/** When the record the pop-up was filled from was made, null for none: its save goes over that one only. */
	private openingAt: string | null = null;

	/** "IGST ₹0.00 · CGST ₹7,000.00 · SGST ₹6,500.00". */
	headsText(t: GstTaxHeads): string {
		return `IGST ${rupees(t.igst)} · CGST ${rupees(t.cgst)} · SGST ${rupees(t.sgst)}`;
	}

	/** The same with a minus where a head is below nothing. */
	signedHeads(t: GstTaxHeads): string {
		return `IGST ${signedRupees(t.igst / 100)} · CGST ${signedRupees(t.cgst / 100)} · SGST ${signedRupees(t.sgst / 100)}`;
	}

	hasAny(t: GstTaxHeads | null | undefined): boolean {
		return !!t && (t.igst > 0 || t.cgst > 0 || t.sgst > 0);
	}

	/** What credit not claimed is on: the supplier and the bill, the provider and the month, or the entry's number. */
	waitingName({ supplierName, number }: GstCreditWaiting): string {
		return [supplierName, this.problemDocument(number)].filter(Boolean).join(' · ');
	}

	/** What a check is about: a document's number as it is, a month in words. */
	problemDocument(document: string): string {
		return /^\d{4}-\d{2}$/.test(document) ? this.monthWords(document) : document;
	}

	monthWords(month: string): string {
		return monthLabel(month, this.transloco.getActiveLang());
	}

	/** The pop-up, filled with what was recorded, else with what our books held. */
	openOpening(template: TemplateRef<unknown>): void {
		const view = this.opening.data();
		this.openingBasis.set(view?.record?.basis ?? 'last_return');
		this.openingPeriod.set(view?.record?.lastPeriod ?? '');
		this.openingCredit.set(asTyped(view?.record?.credit ?? view?.books));
		this.openingReclaim.set(asTyped(view?.record?.toReclaim));
		this.openingAt = view?.record?.at ?? null;
		this.openingModal = this.modals.open(template, { centered: true });
	}

	pickBasis(event: Select2UpdateEvent): void {
		this.openingBasis.set(event.value === 'none' ? 'none' : 'last_return');
	}

	setOpening(which: 'credit' | 'reclaim', head: string, value: unknown): void {
		const box = which === 'credit' ? this.openingCredit : this.openingReclaim;
		box.set({ ...box(), [head]: String(value ?? '') });
	}

	/** The last return filed elsewhere is for a month before this one. */
	readonly beforeReturn = computed((): DateThing[] => {
		const month = this.draft.data()?.month;
		return [{ event: 'before_return', on: month ? monthPlus(month, -1) : null }];
	});
	readonly openingReady = computed(
		() =>
			this.openingBasis() === 'none' ||
			(/^\d{4}-\d{2}$/.test(this.openingPeriod()) && this.openingPeriod() < (this.draft.data()?.month ?? '')),
	);

	/** Records it, then prepares the return again from it. */
	async saveOpening(draft: GstReturnDraft): Promise<void> {
		const last = this.openingBasis() === 'last_return';
		const nil = { igst: 0, cgst: 0, sgst: 0 };
		const saved = await this.run(
			() =>
				firstValueFrom(
					this.gateway.recordOpening({
						gstRegistrationId: draft.gstRegistrationId,
						month: draft.month,
						basis: this.openingBasis(),
						lastPeriod: last ? this.openingPeriod() : null,
						credit: last ? typedPaise(this.openingCredit()) : nil,
						toReclaim: last ? typedPaise(this.openingReclaim()) : nil,
						expectedUpdatedAt: this.openingAt,
					}),
				),
			'gstr3b_opening_saved',
		);
		if (!saved) return;
		this.openingModal?.close();
		await this.prepareAgain(draft);
	}

	// Q7 Post the set-off.
	readonly postOpen = signal(false);
	readonly bankAccounts = injectQuery(() => ({
		queryKey: BANK_KEYS.list,
		queryFn: () => firstValueFrom(this.banks.list()),
		enabled: this.postOpen(),
	}));
	readonly payFrom = signal('');
	readonly paidOn = signal('');
	/** The tax is paid from the first day of the return's month on (a quarterly return's is the quarter's last). */
	readonly taxMonth = computed((): DateThing[] => [
		{ event: 'tax_month', on: this.draft.data() && `${this.draft.data()?.month}-01` },
	]);
	readonly challan = signal('');
	private postModal: NgbModalRef | null = null;
	/** Posting waits for the CA's approval and happens once. */
	readonly canPost = computed(() => {
		const d = this.draft.data();
		return !!d?.setOff && ['approved', 'filed'].includes(d.status) && !d.setOffVoucherId && !d.challanVoucherId;
	});
	/** The cash the challan pays. */
	readonly cashPaise = computed(() => {
		const s = this.draft.data()?.setOff;
		return s ? cashToPay(s) : 0;
	});
	openPost(template: TemplateRef<unknown>): void {
		this.postOpen.set(true);
		this.paidOn.set('');
		this.challan.set('');
		this.postModal = this.modals.open(template, { centered: true });
	}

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

	/** NB-01: the set-off and the challan's payment are undone here, until the return is marked filed. */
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

	async postSetOff(draft: GstReturnDraft): Promise<void> {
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
			'gstr3b_set_off_posted',
		);
		if (ok) this.postModal?.close();
	}

	/** The figures of a return filed outside the app, typed from it. */
	openOutside(draft: GstReturnDraft): void {
		openFiledOutside(this.modals, draft, this.monthName());
	}

	/** G8 Mark filed, the shared pop-up. */
	openFile(draft: GstReturnDraft): void {
		const popup = this.modals.open(MarkFiledPopup, { centered: true });
		(popup.componentInstance as MarkFiledPopup).start({
			gstRegistrationId: draft.gstRegistrationId,
			gstin: draft.gstin,
			returnType: draft.returnType,
			month: draft.month,
			monthName: this.monthName(),
		});
	}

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
