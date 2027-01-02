import { Component, computed, effect, inject, signal, untracked, viewChildren, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import {
	expenseBillTotals,
	remittanceAnswered,
	reverseChargeRulesFor,
	reverseChargeUnanswered,
} from '@saha-textile/core-domain/expense-bills';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2SearchEvent, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { AssetsGateway } from '@core/accounts/assets.gateway';
import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { EXPENSE_BILL_KEYS, ExpenseBillsGateway, owedOn } from '@core/purchasing/expense-bills.gateway';
import { EXPENSE_BILL, purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { ShortDatePipe } from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, injectSuppliersQuery } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { askAgain, openedByQuery } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { BookOnDeclined, askBookOn, bookOnOffer, sendOrBookOn } from '@features/accounts/book-on';
import { bankLedgers, cashLedgers } from '@features/accounts/cash-bank-ledgers';
import { askingOverLimit } from '@features/accounts/cash-over-limit';
import { BillParcels } from '@features/accounts/delivery-bills/bill-parcels';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { TdsDeduct, amountBeside, tdsWriteOf, type TdsPicked, type TdsWait } from '@features/accounts/tds-deduct';
import { monthLabel } from '@features/payroll/payroll-format';
import { defaultRate, rateChoices } from '@features/purchasing/purchase-entry/entry-lines';
import { claimedCredit } from '@features/purchasing/shared/claimed-credit';
import { PayByLawNotice } from '@features/purchasing/shared/pay-by-law';
import { PAYMENT_MODES, parseRupees } from '@features/purchasing/shared/payment-popup';
import { askReason } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { AttachmentsBox, filesOf } from '@shared/ui/attachments-box/attachments-box';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';

import type {
	AttachmentLink,
	ExpenseBill,
	ExpenseBillLine,
	ExpenseBillWrite,
	ExpenseCredit,
	Ledger,
	VoucherAttachment,
	PaymentMode,
	SupplierListRow,
	TaxRuleEntry,
} from '@saha-textile/contracts';

/** One line as the form holds it while typing; the taxable value stays text until it is read. */
export interface ExpenseFormLine {
	expenseLedgerId: string;
	what: string;
	sac: string;
	taxable: string;
	/** Null: no rate yet (owner lock 12 Dec 2026: none in code); its SAC's rate fills it, or the person picks one. */
	gstRatePct: number | null;
	credit: ExpenseCredit;
	blockedClause: string;
	/** Revision 10, H5: the line is equipment, a fixed asset of a kind, put to use on a day (null: an expense). */
	asset?: { categoryKey: string; putToUseOn: string; locationId: string } | null;
	/**
	 * Audit A-03, NB-09, on a line the supplier charged no GST on: the reverse-charge rule picked, `none` with the reason
	 * why it falls under no rule, or left out while nobody has said.
	 */
	reverseCharge?: { pick: string; reason: string };
}

/** The pick that says a line falls under no reverse-charge rule. */
export const NO_REVERSE_CHARGE = 'none';

export const blankExpenseLine = (): ExpenseFormLine => ({
	expenseLedgerId: '',
	what: '',
	sac: '',
	taxable: '',
	gstRatePct: null,
	credit: 'claim',
	blockedClause: '',
});

/**
 * Lines still without a rate take the one RS-HSN-RATES gives their SAC on the bill's date at their taxable value
 * (`defaultRate`), once both are typed; the same array when none can.
 */
export function withSacRates(
	lines: readonly ExpenseFormLine[],
	hsnRates: readonly TaxRuleEntry[],
	billDate: string,
): readonly ExpenseFormLine[] {
	let changed = false;
	const next = lines.map((line) => {
		if (line.gstRatePct !== null) return line;
		const rate = defaultRate(hsnRates, line.sac.trim() || null, parseRupees(line.taxable), false, billDate);
		if (rate === null) return line;
		changed = true;
		return { ...line, gstRatePct: rate };
	});
	return changed ? next : lines;
}

/**
 * A rate in rupees for one unit of another currency (brief 26 revision 10, H2): up to six decimals, as banks and
 * Settings › Currencies give them. Found in the browser check: read as a rupee amount (two decimals at most), the
 * day's rate 83.3333 was refused and every line of a bill from abroad came to ₹0.
 */
export function parseRate(text: string): number | null {
	const cleaned = text.replace(/[₹,\s]/g, '');
	return /^\d+(\.\d{1,6})?$/.test(cleaned) ? Number(cleaned) : null;
}

/**
 * The line as the API takes it; a value that can't be read counts as ₹0, a rate not yet given as 0% (the form won't save
 * either). On a bill in another currency (brief 26 revision 10, H2) the line's amount is in that currency, and its
 * rupees are worked at `rateINR`.
 */
export function expenseLineWrite(
	line: ExpenseFormLine,
	composition: boolean,
	rateINR: number | null = null,
): ExpenseBillLine {
	const blocked = composition || line.credit === 'blocked';
	const amount = parseRupees(line.taxable) ?? 0;
	return {
		expenseLedgerId: line.expenseLedgerId,
		what: line.what.trim(),
		sac: line.sac.trim(),
		...(rateINR === null
			? { taxableINR: amount }
			: { taxableINR: Math.round(amount * rateINR * 100) / 100, foreignAmount: amount }),
		gstRatePct: line.gstRatePct ?? 0,
		credit: blocked ? 'blocked' : 'claim',
		blockedClause: blocked ? line.blockedClause.trim() : '',
		...(line.asset
			? {
					asset: {
						categoryKey: line.asset.categoryKey,
						putToUseOn: line.asset.putToUseOn,
						locationId: line.asset.locationId || null,
					},
				}
			: {}),
		...(line.reverseCharge?.pick
			? {
					reverseCharge: {
						ruleKey: line.reverseCharge.pick === NO_REVERSE_CHARGE ? null : line.reverseCharge.pick,
						reason: line.reverseCharge.pick === NO_REVERSE_CHARGE ? line.reverseCharge.reason.trim() : '',
					},
				}
			: {}),
	};
}

/**
 * Purchases › Expense bills › New (brief 25 EB1, as drawn): the supplier, their bill number and date, the location
 * (and GSTIN) it is billed to, and a line per expense with its SAC, taxable value, GST rate and whether the credit is
 * claimed or blocked (s.17(5)). The tax is worked out as typed: CGST and SGST within the State, IGST from another;
 * blocked tax joins the expense. A supplier with no GSTIN charges no GST; a line the reverse-charge list may cover
 * (shop rent, an advocate) asks which rule it falls under, or why it falls under none, and posting then makes the
 * self-invoice (audit A-03). A line at 0% from a supplier with a GSTIN asks the same, for the services we pay the GST on
 * whoever supplies them (NB-09). Save draft keeps it; Post numbers it (EB) and books it. A posted bill is read-only here,
 * with Cancel, which books the opposite.
 */
@Component({
	selector: 'app-expense-bill-form',
	imports: [
		ActsAtDirective,
		NumberDirective,
		AttachmentsBox,
		BillParcels,
		DateBox,
		PageWrapper,
		PayByLawNotice,
		TranslocoModule,
		FormsModule,
		RouterLink,
		Select2,
		ShortDatePipe,
		TdsDeduct,
		ReadFailed,
		RecordMissing,
	],
	templateUrl: './bill-form.html',
})
export class ExpenseBillFormPage {
	private readonly gateway = inject(ExpenseBillsGateway);
	private readonly router = inject(Router);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);
	private readonly ledgers = inject(LedgerGateway);
	private readonly gst = inject(GstReturnsGateway);

	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	/** Read when it is used: the page may stay open past midnight. */
	get today(): string {
		return todayInIndia();
	}
	/** The rates in force on the bill's date (RS-GST via the API), with any a line already holds. */
	private readonly ratesQuery = injectQuery(() => ({
		queryKey: ['gst-rates', this.billDate()],
		queryFn: () => firstValueFrom(this.gateway.gstRates(this.billDate())),
		enabled: !!this.billDate(),
	}));
	readonly rates = computed(() =>
		rateChoices(
			this.ratesQuery.data()?.rates,
			this.lines().map((line) => line.gstRatePct),
		),
	);
	/** RS-HSN-RATES on the bill's date (owner lock 12 Dec 2026): a line's rate from its SAC, never a fixed 18%. */
	private readonly hsnRatesQuery = injectQuery(() => ({
		queryKey: ['gst-hsn-rates', this.billDate()],
		queryFn: () => firstValueFrom(this.gateway.hsnRates(this.billDate())),
		enabled: !!this.billDate(),
	}));
	readonly supplierId = signal('');
	readonly billNumber = signal('');
	readonly billDate = signal('');
	/** The bill's day and the day each piece of equipment was first used; the pop-ups check their own. */
	private readonly dayBoxes = viewChildren(DateBox);
	readonly locationId = signal('');
	readonly note = signal('');
	readonly lines = signal<ExpenseFormLine[]>([blankExpenseLine()]);
	/** H2: rupees per unit of a supplier abroad's currency, as typed; the day's rate is filled in. */
	readonly rate = signal('');
	readonly busy = signal(false);
	private readonly version = signal<number | null>(null);
	readonly inr = (value: number) => rupees(Math.round(value * 100));

	readonly bill = injectQuery(() => ({
		queryKey: EXPENSE_BILL_KEYS.one(this.id()),
		queryFn: () => firstValueFrom(this.gateway.get(this.id())),
		enabled: !!this.id(),
		retry: askAgain,
	}));
	/** The bill in the address: saved before it was read, it would be entered a second time. */
	readonly opened = openedByQuery(() => !!this.id(), this.bill);
	readonly vouchers = injectQuery(() => ({
		queryKey: EXPENSE_BILL_KEYS.vouchers(this.id()),
		queryFn: () => firstValueFrom(this.gateway.paymentVouchers(this.id())),
		enabled: !!this.id(),
	}));
	readonly options = injectQuery(() => ({
		queryKey: EXPENSE_BILL_KEYS.form,
		queryFn: () => firstValueFrom(this.gateway.form()),
	}));

	/* supplier picker, as the purchase entry form has it */
	readonly supplierSearch = signal('');
	private readonly suppliersQuery = injectSuppliersQuery(() => ({
		filter: 'all',
		page: 1,
		pageSize: 30,
		...(this.supplierSearch() ? { q: this.supplierSearch() } : {}),
	}));
	private readonly known = signal<ReadonlyMap<string, SupplierListRow>>(new Map());
	/** The supplier's name as the saved bill keeps it, shown until the supplier list has loaded. */
	private readonly savedSupplierName = signal('');
	readonly supplier = computed(() => this.known().get(this.supplierId()) ?? null);
	readonly supplierOptions = computed<Select2Data>(() => {
		const rows = (this.suppliersQuery.data()?.items ?? []).filter(
			(row) => row.active || row.id === this.supplierId(),
		);
		const chosen = this.supplier();
		if (chosen && !rows.some((row) => row.id === chosen.id)) rows.unshift(chosen);
		const options: Select2Data = rows.map((row) => ({ value: row.id, label: row.shortName || row.legalName }));
		// A saved bill opens before its supplier is in the list; without its option the box would read "Pick a supplier".
		const id = this.supplierId();
		if (id && !chosen && !rows.some((row) => row.id === id) && this.savedSupplierName())
			options.unshift({ value: id, label: this.savedSupplierName() });
		return options;
	});

	constructor() {
		effect(() => {
			const rows = this.suppliersQuery.data()?.items ?? [];
			if (!rows.length) return;
			this.known.update((known) => {
				const next = new Map(known);
				for (const row of rows) next.set(row.id, row);
				return next;
			});
		});
		effect(() => {
			const bill = this.bill.data();
			if (bill && this.version() !== bill.version) this.fill(bill);
		});
		// Owner lock 12 Dec 2026: lines already typed when the bill date's rates arrive take them too.
		effect(() => this.fillRates());
	}

	/** A saved bill opened again: its own values on the form. */
	fill(bill: ExpenseBill): void {
		this.againstBillId.set(bill.againstBillId ?? '');
		this.supplierId.set(bill.supplierId);
		this.savedSupplierName.set(bill.supplierName);
		this.supplierSearch.set(bill.supplierName);
		this.billNumber.set(bill.billNumber);
		this.billDate.set(bill.billDate);
		this.locationId.set(bill.locationId);
		this.note.set(bill.note);
		const foreign = !!bill.currency && bill.currency !== 'INR';
		this.rate.set(foreign ? String(bill.rateINR) : '');
		this.lines.set(
			bill.lines.map((line) => ({
				expenseLedgerId: line.expenseLedgerId,
				what: line.what,
				sac: line.sac,
				taxable: String(foreign ? (line.foreignAmount ?? 0) : line.taxableINR),
				// Under a rule the saved rate is the rule's; what the supplier charged is none.
				gstRatePct: bill.status === 'draft' && line.reverseCharge?.ruleKey ? 0 : line.gstRatePct,
				credit: line.credit,
				blockedClause: line.blockedClause,
				...(line.asset
					? {
							asset: {
								categoryKey: line.asset.categoryKey,
								putToUseOn: line.asset.putToUseOn,
								locationId: line.asset.locationId ?? '',
							},
						}
					: {}),
				...(line.reverseCharge
					? {
							reverseCharge: {
								pick: line.reverseCharge.ruleKey ?? NO_REVERSE_CHARGE,
								reason: line.reverseCharge.reason,
							},
						}
					: {}),
			})),
		);
		this.version.set(bill.version);
	}

	readonly status = computed(() => this.bill.data()?.status ?? 'draft');
	readonly readOnly = computed(() => this.status() !== 'draft');
	readonly location = computed(() => this.options.data()?.locations.find((l) => l.id === this.locationId()) ?? null);
	readonly composition = computed(() => this.location()?.composition ?? false);
	/**
	 * Revision 10, H2: a supplier outside India bills in its currency; its GST is ours under reverse charge, always IGST,
	 * and posting makes the self-invoice.
	 */
	readonly abroad = computed(() => this.supplier()?.abroad ?? null);
	readonly currency = computed(() => this.abroad()?.currency ?? 'INR');
	readonly foreign = computed(() => this.currency() !== 'INR');
	readonly rateINR = computed(() => (this.foreign() ? parseRate(this.rate()) : null));
	/** The day's rate of the bill's currency from Settings › Currencies, when it is set up. */
	readonly dayRate = computed(
		() => this.options.data()?.currencies?.find((c) => c.code === this.currency())?.inrPerUnit ?? null,
	);
	readonly interState = computed(() => {
		if (this.abroad()) return true;
		const supplier = this.supplier();
		// An unregistered supplier's State counts only for the GST we pay ourselves, as the API works it out.
		const from = supplier?.gstin?.slice(0, 2) ?? (this.underReverseCharge() ? supplier?.stateCode : null);
		const location = this.location();
		return !!from && !!location && from !== location.stateCode;
	});
	/** A-03: a supplier in India with no GSTIN: it charges no GST, and some of its services put the GST on us. */
	readonly unregistered = computed(() => !!this.supplier() && !this.abroad() && !this.supplier()?.gstin);
	private readonly rulesQuery = injectQuery(() => ({
		queryKey: EXPENSE_BILL_KEYS.reverseCharge(this.billDate(), this.locationId()),
		queryFn: () => firstValueFrom(this.gateway.reverseChargeRules(this.billDate(), this.locationId())),
		enabled: !!this.supplier() && !this.abroad() && !this.readOnly() && !!this.billDate() && !!this.locationId(),
	}));
	/** The list as it falls on this supplier: one registered for GST, only the services the buyer pays on from anyone. */
	readonly reverseChargeRules = computed(() =>
		(this.rulesQuery.data()?.rules ?? []).filter((rule) => this.unregistered() || rule.anySupplier),
	);
	readonly underReverseCharge = computed(
		() =>
			!this.abroad() &&
			this.lines().some((line) => !!line.reverseCharge?.pick && line.reverseCharge.pick !== NO_REVERSE_CHARGE),
	);
	/** A line under a rule is worked at the rule's rate; an unregistered supplier's other lines carry none. */
	private readonly atRuleRates = computed(() =>
		this.lines().map((line) => ({
			...line,
			gstRatePct:
				this.reverseChargeRules().find((rule) => rule.key === line.reverseCharge?.pick)?.ratePercent ??
				(this.unregistered() && !this.readOnly() ? 0 : line.gstRatePct),
		})),
	);
	readonly writeLines = computed(() =>
		this.atRuleRates().map((line) =>
			expenseLineWrite(line, this.composition(), this.foreign() ? (this.rateINR() ?? 0) : null),
		),
	);
	readonly totals = computed(() =>
		expenseBillTotals(this.writeLines(), this.interState(), !!this.abroad() || this.underReverseCharge()),
	);
	/** Whether a line may fall under reverse charge, so it is asked before the bill posts. */
	asksReverseCharge(index: number): boolean {
		const line = this.writeLines()[index];
		return !!line && reverseChargeRulesFor(line, this.reverseChargeRules()).length > 0;
	}
	/** NB-09: a line at 0% from a registered supplier shows the reverse-charge pick beside its rate when a rule may cover it. */
	showsReverseCharge(index: number): boolean {
		const line = this.lines()[index];
		return !!line && (!!line.reverseCharge?.pick || (line.gstRatePct === 0 && this.asksReverseCharge(index)));
	}
	/** The rate the supplier charged; one above 0% is their GST, so nothing on that line is ours to pay. */
	setRate(index: number, gstRatePct: number): void {
		this.setLine(index, { gstRatePct, ...(gstRatePct ? { reverseCharge: undefined } : {}) });
	}
	/** A line is still to be answered for: a draft may wait, posting may not. */
	readonly reverseChargeOpen = computed(
		() => !this.abroad() && !!reverseChargeUnanswered(this.writeLines(), this.reverseChargeRules()),
	);
	setReverseCharge(index: number, change: { pick?: string; reason?: string }): void {
		const now = this.lines()[index]?.reverseCharge ?? { pick: '', reason: '' };
		this.setLine(index, { reverseCharge: { ...now, ...change } });
	}
	/** H2: the bill as billed, in its own currency. */
	readonly foreignTotal = computed(() => this.writeLines().reduce((sum, line) => sum + (line.foreignAmount ?? 0), 0));
	/**
	 * Each step asks what its route asks since 23 Dec 2026: entering or changing a bill, its files and its courier
	 * parcels, Enter expense bills (it was Edit the books); posting and cancelling, Post to the books; the supplier's
	 * credit note and setting an advance against the bill, Edit the books.
	 */
	readonly canEdit = computed(() => this.auth.permissions().includes('expense_bill.create'));
	readonly canBooksEdit = computed(() => this.auth.permissions().includes('accounts.edit'));
	readonly canPost = computed(() => this.auth.permissions().includes('accounts.post'));
	readonly linesReady = computed(() =>
		this.lines().every(
			(line) =>
				(line.asset ? !!line.asset.categoryKey && !!line.asset.putToUseOn : !!line.expenseLedgerId) &&
				!!line.what.trim() &&
				parseRupees(line.taxable) !== null &&
				(line.gstRatePct !== null || this.unregistered()) &&
				// "Not under reverse charge" says why.
				(line.reverseCharge?.pick !== NO_REVERSE_CHARGE || line.reverseCharge.reason.trim().length >= 3),
		),
	);
	readonly ready = computed(
		() =>
			this.canEdit() &&
			!this.opened.waiting() &&
			!this.readOnly() &&
			!this.busy() &&
			!!this.supplier() &&
			!!this.billNumber().trim() &&
			!!this.billDate() &&
			!this.dayBoxes().some((box) => box.invalid()) &&
			!!this.location() &&
			this.linesReady() &&
			this.rateReady(),
	);
	/** H2: a bill in another currency needs its rate. */
	readonly rateReady = computed(() => !this.foreign() || (this.rateINR() ?? 0) > 0);

	/** H2: the day's rate filled in when a supplier abroad is chosen and none is typed yet. */
	fillDayRate(): void {
		const rate = this.dayRate();
		// Four decimals, as the RBI reference rate is given; a rate worked out (1 ÷ 0.012) can run to many more.
		if (this.foreign() && !this.rate() && rate) this.rate.set(String(Math.round(rate * 10_000) / 10_000));
	}

	/** "18%: CGST 2,250.00 · SGST 2,250.00", or IGST; nothing at 0%. */
	lineTax(index: number): string {
		const line = this.writeLines()[index];
		if (!line || !line.gstRatePct) return '—';
		const tax = (line.taxableINR * line.gstRatePct) / 100;
		if (this.abroad())
			return `${line.gstRatePct}%: IGST ${this.inr(tax)} ${this.transloco.translate('eb_under_reverse_charge')}`;
		const ours =
			this.underReverseCharge() && this.lines()[index]?.reverseCharge?.pick
				? ` ${this.transloco.translate('eb_under_reverse_charge')}`
				: '';
		if (this.interState()) return `${line.gstRatePct}%: IGST ${this.inr(tax)}${ours}`;
		return `${line.gstRatePct}%: CGST ${this.inr(tax / 2)} · SGST ${this.inr(tax / 2)}${ours}`;
	}

	/** H6: the files kept with a saved bill, with links. */
	readonly files = injectQuery(() => ({
		queryKey: [...EXPENSE_BILL_KEYS.one(this.id()), 'attachments'],
		queryFn: () => firstValueFrom(this.gateway.attachments(this.id())),
		enabled: !!this.id(),
	}));

	readonly keptFiles = computed(() => filesOf(this.bill.data()?.attachments, this.files.data()));

	/** H6: a new list of files kept with the bill. */
	keepFiles(bill: ExpenseBill, attachments: VoucherAttachment[]): Promise<void> {
		return this.run(async () => {
			const saved = await firstValueFrom(this.gateway.attach(bill.id, { attachments, version: bill.version }));
			await this.settle(saved);
			await this.files.refetch();
		});
	}

	/** H5: the kinds of fixed asset (Accounts › Fixed assets' categories), read once. */
	private readonly assetsGateway = inject(AssetsGateway);
	readonly assetKinds = injectQuery(() => ({
		queryKey: ['fixed-assets', 'categories'],
		queryFn: () => firstValueFrom(this.assetsGateway.categories()),
	}));

	/** H5: a line switched between an expense and equipment (a fixed asset put to use on the bill date). */
	setLineKind(index: number, kind: string): void {
		this.setLine(
			index,
			kind === 'asset'
				? {
						asset: { categoryKey: '', putToUseOn: this.billDate() || this.today, locationId: '' },
						expenseLedgerId: '',
					}
				: { asset: null },
		);
	}

	setAsset(index: number, change: Partial<NonNullable<ExpenseFormLine['asset']>>): void {
		const line = this.lines()[index];
		if (line?.asset) this.setLine(index, { asset: { ...line.asset, ...change } });
	}

	setLine(index: number, change: Partial<ExpenseFormLine>): void {
		this.lines.update((lines) => lines.map((line, i) => (i === index ? { ...line, ...change } : line)));
		this.fillRates();
	}

	/** Owner lock 12 Dec 2026: a line without a rate takes its SAC's rate on the bill's date (`withSacRates`). */
	private fillRates(): void {
		const lines = this.lines();
		const filled = withSacRates(lines, this.hsnRatesQuery.data()?.entries ?? [], this.billDate());
		if (filled !== lines) this.lines.set([...filled]);
	}

	addLine(): void {
		this.lines.update((lines) => [...lines, blankExpenseLine()]);
	}

	removeLine(index: number): void {
		this.lines.update((lines) => (lines.length > 1 ? lines.filter((_, i) => i !== index) : lines));
	}

	searchSuppliers(event: Select2SearchEvent): void {
		this.supplierSearch.set(event.search ?? '');
	}

	chooseSupplier(event: Select2UpdateEvent): void {
		this.supplierId.set(typeof event.value === 'string' ? event.value : '');
		this.fillDayRate();
		this.fillPrepaid();
	}

	/** Revision 10, H3: a supplier billed at each recharge: its lines start on Prepaid expenses. */
	fillPrepaid(): void {
		const prepaid = this.options.data()?.prepaidLedgerId;
		if (!prepaid || this.supplier()?.rechargeStyle !== 'prepaid') return;
		this.lines.update((lines) =>
			lines.map((line) => (line.expenseLedgerId ? line : { ...line, expenseLedgerId: prepaid })),
		);
	}

	/** H3: what the supplier's advances still hold, read when the Pay pop-up opens. */
	readonly advanceHeld = signal(0);
	/** H3: what "Set against the advance" takes: what is owed, up to what is held. */
	readonly setOffAmount = computed(() => Math.min(this.owed(), this.advanceHeld()));

	/** H3: the bill settled from the supplier's advance, then anything left is paid as usual. */
	setAgainst(bill: ExpenseBill): Promise<void> {
		return this.run(async () => {
			const amountINR = this.setOffAmount();
			const paid = await firstValueFrom(
				this.gateway.setOff(bill.id, { amountINR, date: this.paidOn(), version: bill.version }),
			);
			this.advanceHeld.update((held) => Math.round((held - amountINR) * 100) / 100);
			await this.settle(paid);
			// The bill the server answered with: the query's copy may not have caught up yet.
			const left = owedOn(paid);
			this.amount.set(String(left));
			this.typed.set(null);
			this.notifier.showSuccess(this.transloco.translate('eb_set_off_done', { amount: this.inr(amountINR) }));
			if (left < 0.005) this.modal?.close();
		});
	}

	write(): ExpenseBillWrite {
		return {
			supplierId: this.supplierId(),
			billNumber: this.billNumber().trim(),
			billDate: this.billDate(),
			locationId: this.locationId(),
			lines: this.writeLines(),
			note: this.note().trim(),
			...(this.foreign() ? { currency: this.currency(), rateINR: this.rateINR() } : {}),
			...(this.againstBillId() ? { againstBillId: this.againstBillId() } : {}),
		};
	}

	/** A bill made on this page before its address names it: the next save changes it instead of making another. */
	private readonly created = signal('');

	private async persist(): Promise<ExpenseBill> {
		const id = this.id() || this.created();
		const version = this.version();
		const saved = await firstValueFrom(
			id && version !== null ? this.gateway.update(id, this.write(), version) : this.gateway.create(this.write()),
		);
		this.created.set(saved.id);
		this.version.set(saved.version);
		return saved;
	}

	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		try {
			await work();
		} catch (error) {
			this.notifier.showError(this.problem(error));
			// A new bill saved as a draft before a refused step: open the draft, so its address names it.
			if (!this.id() && this.created()) await this.router.navigate(['/expense-bills', this.created()]);
		} finally {
			this.busy.set(false);
		}
	}

	/** A refusal in words: the bill's own, the purchases', or the books'. */
	problem(error: unknown): string {
		// A day offered and declined: why the payment's own month could not take it.
		if (error instanceof BookOnDeclined) return this.transloco.translate(error.message);
		return purchaseRefusal(error, this.transloco, EXPENSE_BILL);
	}

	/** A-21: the month a late bill's input tax was claimed in, in words ("January 2027"). */
	monthWords(day: string): string {
		return monthLabel(day.slice(0, 7), this.transloco.getActiveLang());
	}

	/** NB-01: a supplier's credit note recorded wrongly is undone here: its entry is turned round. */
	async undoCreditNote(note: { id: string; number: string }): Promise<void> {
		const bill = this.bill.data();
		if (!bill) return;
		let saved: ExpenseBill | null = null;
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_eb_note_title',
			body: 'undo_eb_note_body',
			params: { number: note.number },
			act: async (reason) => {
				saved = await firstValueFrom(
					this.gateway.undoCreditNote(bill.id, note.id, { reason, version: bill.version }),
				);
			},
		});
		if (!done || !saved) return;
		await this.settle(saved);
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	/** R5-10: an amount set against the advance by mistake is undone here: the bill owes it again. */
	async undoSetOff(setOff: { journalVoucherId: string; amountINR: number }): Promise<void> {
		const bill = this.bill.data();
		if (!bill) return;
		let saved: ExpenseBill | null = null;
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_eb_set_off_title',
			body: 'undo_eb_set_off_body',
			params: { amount: this.inr(setOff.amountINR) },
			act: async (reason) => {
				saved = await firstValueFrom(
					this.gateway.undoSetOff(bill.id, setOff.journalVoucherId, { reason, version: bill.version }),
				);
			},
		});
		if (!done || !saved) return;
		await this.settle(saved);
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	private async settle(bill: ExpenseBill): Promise<void> {
		this.queries.setQueryData(EXPENSE_BILL_KEYS.one(bill.id), bill);
		await this.queries.invalidateQueries({ queryKey: EXPENSE_BILL_KEYS.all });
		void this.queries.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
	}

	save(): Promise<void> {
		return this.run(async () => {
			const saved = await this.persist();
			await this.settle(saved);
			this.notifier.showSuccess(this.transloco.translate('eb_saved'));
			if (!this.id()) await this.router.navigate(['/expense-bills', saved.id]);
		});
	}

	post(): Promise<void> {
		return this.run(async () => {
			const saved = await this.persist();
			const posted = await this.postOrBookOn(saved.id);
			if (!posted) return;
			await this.settle(posted);
			this.notifier.showSuccess(this.transloco.translate('eb_posted', { number: posted.number }));
			if (!this.id()) await this.router.navigate(['/expense-bills', posted.id]);
		});
	}

	/**
	 * A-21: a bill whose own month is shut is refused with the first open day; the person is asked "Book it on
	 * <day>?" and the posting is sent again with that day. The bill keeps its own dates. Null when they said no.
	 */
	private async postOrBookOn(id: string): Promise<ExpenseBill | null> {
		try {
			return await firstValueFrom(this.gateway.post(id));
		} catch (error) {
			const day = await askBookOn(this.modals, error);
			if (day) return firstValueFrom(this.gateway.post(id, day));
			// No day offered: the refusal is shown. A day offered and declined: the bill stays a draft, with no error.
			if (!bookOnOffer(error)) throw error;
			return null;
		}
	}

	/* Pay (the self-invoice page's pop-up, as purchase bills are paid): a payment voucher is issued with it. */
	readonly modes = PAYMENT_MODES;
	readonly amount = signal('');
	readonly paidOn = signal('');
	readonly mode = signal<PaymentMode>('bank_transfer');
	readonly reference = signal('');
	readonly paidFrom = signal('');
	readonly banks = signal<Ledger[]>([]);
	readonly cash = signal<Ledger[]>([]);
	private modal: NgbModalRef | null = null;

	/** What is still owed: the total less what was paid and what their credit notes took off (H4). */
	readonly owed = computed(() => {
		const bill = this.bill.data();
		return bill ? owedOn(bill) : 0;
	});

	/** H4: their debit note, an extra charge on a posted bill: a further bill linked to it (`?against=` on a new one). */
	readonly againstBillId = signal(inject(ActivatedRoute).snapshot.queryParamMap.get('against') ?? '');
	private readonly againstStarted = effect(() => {
		const first = this.againstBillId();
		if (!first || this.id()) return;
		untracked(() => void this.startAgainst(first));
	});
	private async startAgainst(firstId: string): Promise<void> {
		const first = await firstValueFrom(this.gateway.get(firstId)).catch(() => {
			this.notifier.showError(this.transloco.translate('eb_against_unread'));
			return null;
		});
		if (!first || this.supplierId()) return;
		this.supplierId.set(first.supplierId);
		this.supplierSearch.set(first.supplierName);
		this.savedSupplierName.set(first.supplierName);
		this.locationId.set(first.locationId);
	}

	/** H4: what is left of each line to take off by a credit note (its taxable value less earlier notes). */
	readonly lineLeft = computed(() => {
		const bill = this.bill.data();
		if (!bill) return [];
		return bill.lines.map((line, index) => {
			const taken = (bill.creditNotes ?? [])
				.flatMap((note) => note.lines)
				.filter((l) => l.line === index)
				.reduce((sum, l) => sum + Math.round(l.taxableINR * 100), 0);
			return (Math.round(line.taxableINR * 100) - taken) / 100;
		});
	});
	readonly cnNumber = signal('');
	readonly cnDate = signal('');
	readonly cnTake = signal<string[]>([]);
	readonly cnLines = computed(() =>
		this.cnTake()
			.map((text, line) => ({ line, taxableINR: parseRupees(text) ?? 0 }))
			.filter((l) => l.taxableINR > 0),
	);
	readonly cnReady = computed(
		() =>
			!this.busy() &&
			!!this.cnNumber().trim() &&
			!!this.cnDate() &&
			this.cnLines().length > 0 &&
			this.cnTake().every((text) => !text.trim() || parseRupees(text) !== null) &&
			this.cnLines().every((l) => l.taxableINR <= (this.lineLeft()[l.line] ?? 0) + 0.005),
	);

	openCreditNote(template: TemplateRef<unknown>): void {
		this.cnNumber.set('');
		this.cnDate.set('');
		this.cnTake.set(this.lineLeft().map(() => ''));
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	setTake(index: number, value: string): void {
		this.cnTake.update((rows) => rows.map((row, i) => (i === index ? value : row)));
	}

	/** H4: their credit note recorded; the bill's figures read again. */
	recordCreditNote(bill: ExpenseBill): Promise<void> {
		return this.run(async () => {
			const saved = await firstValueFrom(
				this.gateway.creditNote(bill.id, {
					number: this.cnNumber().trim(),
					date: this.cnDate(),
					lines: this.cnLines(),
					version: bill.version,
				}),
			);
			this.modal?.close();
			await this.settle(saved);
			this.notifier.showSuccess(
				this.transloco.translate('eb_credit_note_done', { number: this.cnNumber().trim() }),
			);
		});
	}
	readonly canPay = computed(
		() => this.status() === 'posted' && this.owed() > 0 && this.auth.permissions().includes('purchase.payment'),
	);
	readonly amountValue = computed(() => parseRupees(this.amount()));
	/** Where it can be paid from: the cash ledgers for cash, else the banks. */
	readonly payFrom = computed(() => (this.mode() === 'cash' ? this.cash() : this.banks()));
	/** "Paid from" shows only when it could come from more than one of them. */
	readonly choosesFrom = computed(() => this.payFrom().length > 1);
	/** The ledger picked, when it is one this way of paying can come from. */
	private readonly from = computed(() => this.payFrom().find((ledger) => ledger.id === this.paidFrom())?.id ?? null);
	/** Brief 26 B2: TDS deducted with this payment; the bill is settled by both. */
	readonly tds = signal<TdsPicked | null>(null);
	/** What a ticked "Deduct TDS" still waits for; nothing is paid until its TDS is known, or the tick is taken off. */
	readonly tdsWait = signal<TdsWait | null>(null);
	/** B2: the share of the bill before GST that what is owed settles. */
	readonly tdsBase = computed(() => this.beforeGst(this.owed()));
	/** The bill before GST, less its credit notes: TDS is worked on no more than this over all of its payments. */
	readonly tdsPaper = computed(() => this.beforeGst((this.bill.data()?.paidINR ?? 0) + this.owed()));

	private beforeGst(amountINR: number): number {
		const bill = this.bill.data();
		const share = bill && bill.totalINR > 0 ? bill.taxableINR / bill.totalINR : 1;
		return Math.round(amountINR * share * 100) / 100;
	}

	/** The amount a person typed for this payment; null while it is the one the pop-up filled in. */
	private readonly typed = signal<number | null>(null);
	setAmount(text: string): void {
		this.amount.set(text);
		this.typed.set(parseRupees(text));
	}

	/** B2: what reaches the payee is what was typed, or what is owed less the TDS. */
	pickTds(picked: TdsPicked | null): void {
		this.tds.set(picked);
		this.amount.set(amountBeside(picked, this.owed(), this.typed()));
	}

	/**
	 * Revision 10, H2: a bill from abroad is paid in its currency. The bill is settled at its own rate; the rupees the
	 * card or bank charged are typed, and the difference is exchange gain or loss. A transfer abroad keeps Form 15CA's
	 * acknowledgement, or that it wasn't needed.
	 */
	readonly payForeign = computed(() => {
		const bill = this.bill.data();
		return !!bill?.currency && bill.currency !== 'INR';
	});
	/**
	 * F-12: money to a supplier abroad is a remittance abroad whatever currency the bill is in, so a bill in rupees asks
	 * for the same answer, and offers no TDS. The API says so from the supplier's own record, as it does when it refuses.
	 */
	readonly payAbroad = computed(() => this.payForeign() || !!this.bill.data()?.supplierAbroad);
	readonly foreignPaid = signal('');
	readonly form15caAck = signal('');
	/** H6: the CA's Form 15CB certificate as a file (the first one picked). */
	readonly form15cb = signal<AttachmentLink | null>(null);
	readonly form15cbFiles = computed(() => {
		const file = this.form15cb();
		return file ? [file] : [];
	});
	keep15cb(files: VoucherAttachment[]): void {
		const [file] = files;
		this.form15cb.set(file ? { ...file, url: null } : null);
	}
	readonly remittanceNotNeeded = signal(false);
	private readonly remittance = computed(() => ({
		form15caAck: this.form15caAck().trim() || null,
		form15cbMediaId: this.remittanceNotNeeded() ? null : (this.form15cb()?.assetId ?? null),
		notNeeded: this.remittanceNotNeeded(),
	}));
	readonly foreignPaidValue = computed(() => parseRupees(this.foreignPaid()));
	/** What this payment settles of the bill, in rupees at the bill's rate. */
	readonly foreignSettles = computed(
		() => Math.round((this.foreignPaidValue() ?? 0) * Number(this.bill.data()?.rateINR) * 100) / 100,
	);
	/** The rate the card or bank charged, and the gain (above nothing) or loss against the bill's rate. */
	readonly chargedRate = computed(() => {
		const paid = this.foreignPaidValue() ?? 0;
		return paid > 0 ? Math.round(((this.amountValue() ?? 0) / paid) * 10_000) / 10_000 : null;
	});
	readonly exchange = computed(() => Math.round((this.foreignSettles() - (this.amountValue() ?? 0)) * 100) / 100);

	readonly canConfirm = computed(() => {
		const value = this.amountValue();
		const settles = this.payForeign() ? this.foreignSettles() : (value ?? 0);
		return (
			!this.busy() &&
			!this.tdsWait() &&
			value !== null &&
			value > 0 &&
			(!this.payForeign() || (this.foreignPaidValue() ?? 0) > 0) &&
			(!this.payAbroad() || remittanceAnswered(this.remittance())) &&
			settles + (this.tds()?.amountINR ?? 0) <= this.owed() + 0.005 &&
			!!this.paidOn() &&
			(!this.choosesFrom() || !!this.from())
		);
	});
	readonly settles = computed(() => (this.amountValue() ?? 0) + (this.tds()?.amountINR ?? 0) >= this.owed() - 0.005);

	async openPay(template: TemplateRef<unknown>): Promise<void> {
		// Pay is offered only on a posted bill that has been read.
		const bill = this.bill.data();
		if (!bill) return;
		this.amount.set(String(this.owed()));
		this.typed.set(null);
		this.paidOn.set('');
		this.mode.set('bank_transfer');
		this.reference.set('');
		this.paidFrom.set('');
		this.tds.set(null);
		this.tdsWait.set(null);
		this.foreignPaid.set(
			this.payForeign() ? String(Math.round((this.owed() / Number(bill.rateINR)) * 100) / 100) : '',
		);
		this.form15caAck.set('');
		this.form15cb.set(null);
		this.remittanceNotNeeded.set(false);
		try {
			await this.loadPayFrom();
		} catch (error) {
			this.notifier.showError(this.problem(error));
			return;
		}
		// H3: an advance held offers itself first, to someone who may set the bill against it (Edit the books); a
		// supplier with none shows nothing.
		const held = this.canBooksEdit()
			? await firstValueFrom(this.gateway.prepayments(bill.supplierId)).catch(() => {
					// Not the same as none held: said, so that a bill already paid ahead is not paid once more.
					this.notifier.showError(this.transloco.translate('eb_advance_unread'));
					return null;
				})
			: null;
		this.advanceHeld.set(held?.advanceHeldINR ?? 0);
		this.modal = this.modals.open(template, { centered: true });
	}

	/** The banks and the cash a payment can come from, read once for the page. */
	private async loadPayFrom(): Promise<void> {
		if (this.banks().length) return;
		const chart = await firstValueFrom(this.ledgers.chart());
		this.banks.set(bankLedgers(chart));
		this.cash.set(cashLedgers(chart));
	}

	private tdsWrite() {
		return tdsWriteOf(this.tds());
	}

	pay(bill: ExpenseBill): Promise<void> {
		return this.run(async () => {
			// The late-document rule: a payment whose day lies in a shut month is offered the first open day ("Book it on
			// <day>?", saying why); the voucher keeps its own day, only its entry in the books takes the day accepted.
			// Cash above the day's limit for one person is asked about first (audit A-70).
			const send = askingOverLimit(this.modals, (cashOverLimit, bookOn: string | null) =>
				firstValueFrom(
					this.gateway.pay(bill.id, {
						amountINR: this.amountValue() ?? 0,
						paidOn: this.paidOn(),
						mode: this.mode(),
						reference: this.reference().trim() || null,
						paidFromLedgerId: this.choosesFrom() ? this.from() : null,
						cashOverLimit,
						version: bill.version,
						tds: this.payAbroad() ? null : this.tdsWrite(),
						...(this.payForeign() ? { foreignAmount: this.foreignPaidValue() } : {}),
						...(this.payAbroad() ? { remittance: this.remittance() } : {}),
						bookOn,
					}),
				),
			);
			const { bill: paid, voucher } = await sendOrBookOn(this.modals, send);
			this.modal?.close();
			await this.settle(paid);
			this.notifier.showSuccess(this.transloco.translate('eb_paid_done', { number: voucher.number }));
		});
	}

	async cancel(): Promise<void> {
		const bill = this.bill.data();
		if (!bill) return;
		const claimed =
			bill.status === 'posted'
				? await claimedCredit(this.gst, 'expense-bill', bill.id, this.transloco.getActiveLang())
				: null;
		const posted = claimed ? 'eb_cancel_body_claimed' : 'eb_cancel_body_posted';
		const done = await askReason(this.modals, {
			title: 'eb_cancel_title',
			body: bill.status === 'posted' ? posted : 'eb_cancel_body_draft',
			params: { number: bill.number ?? bill.billNumber, ...claimed },
			label: 'reason',
			confirm: 'eb_cancel',
			confirmClass: 'btn-danger',
			act: async (reason) => {
				try {
					return await firstValueFrom(this.gateway.cancel(bill.id, reason));
				} catch (error) {
					// The pop-up shows the first issue's message: hand it the refusal in words.
					throw { error: { message: this.problem(error) } };
				}
			},
		});
		if (done && typeof done === 'object') {
			await this.settle(done as ExpenseBill);
			this.notifier.showSuccess(this.transloco.translate('eb_cancelled'));
		}
	}
}
