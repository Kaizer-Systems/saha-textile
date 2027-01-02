import { LowerCasePipe } from '@angular/common';
import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { gstStateName } from '@saha-textile/core-domain/company';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { refusalCode } from '@core/accounts/books-refusal';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { choiceFromPlan, choiceFromWay, type OwnWay, type RefundRowChoice } from '@core/accounts/refund-choice';
import { creditNoteTableOf, tableWays } from '@core/accounts/refund-table';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { refundWent } from '@core/accounts/refund-went';
import { RETURN_KEYS, ReturnsGateway } from '@core/accounts/returns.gateway';
import { invoicesAfter, planSetOff, type SetOffPlan } from '@core/accounts/set-off';
import { giftCardOnly } from '@core/gift-cards/refund-split-rows';
import { dateWords, wordsOfDay } from '@core/i18n/date-language';
import { orderProblem } from '@core/orders/order-refusal';
import { openPdf, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DocumentLockBanner } from '@shared/components/document-lock/document-lock';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import {
	cashAndBankLedgers,
	ledgersToPayFrom,
	mayReadPayingLedgers,
	type NoCash,
	type NoLedgers,
} from './cash-bank-ledgers';
import { editLogHistory } from './edit-log-rows';
import { HistoryList } from './history-list';
import { rupees } from './ledger-helpers';
import { RefundUndoPopup } from './refund-undo-popup';
import { RefundWaysTable } from './refund-ways-table';
import { SetOffChoice } from './set-off-choice';

import type {
	CreditNote,
	CreditNoteCancelChecks,
	CreditNoteLine,
	CreditNoteRefundSplit,
	CreditNoteRefundWrite,
	CreditNoteView,
	SetOffView,
} from '@saha-textile/contracts';

/**
 * A credit note (accounts brief B4, B5, B8, B9 as drawn): a draft's lines from its invoice with Save and Issue, and
 * what Issue changes; an issued note's prints, Cancel (super admin, month open) or a debit note when it can't be.
 */
/** W10: a mark-up's reason that is a credit note's own kind rather than a return's reason. */
const NOTE_KINDS: ReadonlySet<string> = new Set([
	'goods_returned',
	'price_adjustment',
	'undelivered',
	'lost_in_transit',
	'not_sent',
]);

@Component({
	selector: 'app-credit-note-page',
	imports: [
		ActsAtDirective,
		HasPermissionDirective,
		NumberDirective,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		RouterLink,
		DocumentLockBanner,
		StockQuantityPipe,
		LowerCasePipe,
		SetOffChoice,
		RefundWaysTable,
		HistoryList,
	],
	templateUrl: './credit-note-page.html',
})
export class CreditNotePage {
	private readonly gateway = inject(ReturnsGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);
	private readonly ledgers = inject(LedgerGateway);
	private readonly auth = inject(AuthStore);
	private readonly refunds = inject(RefundVouchersGateway);

	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly busy = signal(false);
	readonly quantities = signal<Record<string, number>>({});
	readonly reason = signal('');
	readonly checks = signal<CreditNoteCancelChecks | null>(null);
	readonly inr = (value: number) => rupees(Math.round(value * 100));
	private modal: NgbModalRef | null = null;

	readonly note = injectQuery(() => ({
		queryKey: RETURN_KEYS.creditNote(this.id()),
		queryFn: () => firstValueFrom(this.gateway.creditNote(this.id())),
		enabled: !!this.id(),
	}));
	readonly draft = computed(() => this.note.data()?.status === 'draft');
	/**
	 * What the note's refund comes to, in the words and on the buttons: what it may give back now while it is due, what
	 * it gave back once settled. The note's total can be more: the rest lowered what the order owes. A draft, or a note
	 * no longer in force, reads by its total.
	 */
	readonly refundINR = computed(() => {
		const n = this.note.data();
		if (!n) return 0;
		if (n.status !== 'issued' || !n.refund) return n.totalINR;
		if (n.refundableINR > 0) return n.refundableINR;
		if (n.refund.status !== 'due') return n.refundedINR;
		return n.debitNoteId ? n.totalINR : 0;
	});
	/** Its refund is open and there is nothing to give back: the note only lowered what the buyer owes (NA-26). */
	readonly onlyLowered = computed(() => {
		const n = this.note.data();
		return !!n && n.status === 'issued' && !n.debitNoteId && n.refund?.status === 'due' && n.refundableINR <= 0;
	});
	/** The words of What it changed: `lowered`, else where the refund stands, or where it will on a draft. */
	readonly effect = computed(() => {
		const n = this.note.data();
		if (n && this.onlyLowered()) return { state: 'lowered', amountINR: n.totalINR };
		return {
			state: n?.refund?.status ?? (n?.refundTo === 'customer_account' ? 'kept' : 'due'),
			amountINR: this.refundINR(),
		};
	});
	/** What the refund gave the buyer already (money kept on their own account aside): a debit note makes it owed again. */
	readonly wentBackINR = computed(() => {
		const n = this.note.data();
		const back = n?.refund?.gaveBack;
		if (!back) return n?.refund?.status === 'paid' ? n.refundedINR : 0;
		return (
			back.reduce((paise, one) => paise + (one.way === 'account' ? 0 : Math.round(one.amountINR * 100)), 0) / 100
		);
	});
	/** A refund was started and has not finished: the same one is finished first, and nothing else is done with the note. */
	readonly refundSending = computed(() => this.note.data()?.refund?.sending ?? null);
	readonly canRefund = computed(() => {
		const n = this.note.data();
		return (
			!!n &&
			n.status === 'issued' &&
			!n.debitNoteId &&
			n.refundableINR > 0 &&
			this.auth.permissions().includes('refund.action')
		);
	});
	/** B7-ED5: Reverse this refund, while the refund is paid and the note stands. */
	readonly canReverse = computed(() => {
		const n = this.note.data();
		return (
			!!n &&
			n.status === 'issued' &&
			!n.debitNoteId &&
			n.refund?.status === 'paid' &&
			this.auth.permissions().includes('refund.action')
		);
	});
	/** The refund's own entry, for its number and the cash or bank ledger it was paid from. */
	private readonly refundVoucherId = computed(() => {
		const refund = this.note.data()?.refund;
		return (refund?.status === 'paid' && refundWent(refund).voucherId) || '';
	});
	readonly refundVoucher = injectQuery(() => ({
		queryKey: LEDGER_KEYS.voucher(this.refundVoucherId()),
		queryFn: () => firstValueFrom(this.ledgers.voucher(this.refundVoucherId())),
		// A voucher is read with See the books; without it the refund reads with no link to its entry.
		enabled: !!this.refundVoucherId() && this.auth.permissions().includes('accounts.index'),
	}));
	/** The cash or bank ledger the refund's entry paid from; none when it went another way. */
	private readonly refundFromLedger = computed(() => {
		const money = cashAndBankLedgers(this.chart.data());
		const line = this.refundVoucher
			.data()
			?.lines.find((l) => l.creditPaise > 0 && money.some((m) => m.id === l.ledgerId));
		return money.find((m) => m.id === line?.ledgerId) ?? null;
	});
	/** "HDFC current": that ledger's name; empty when it went another way. */
	readonly refundFrom = computed(() => this.refundFromLedger()?.name ?? '');
	/**
	 * B7-ED5 (as drawn): What it changed names the refund itself: paid on its day, how, from where, its reference and
	 * entry; or due again after it was reversed or the money came back, with the entry that did it.
	 */
	readonly refundRow = computed(() => {
		const refund = this.note.data()?.refund;
		const last = refund?.undone?.at(-1);
		if (refund?.status === 'paid') {
			const voucher = this.refundVoucher.data();
			const went = refundWent(refund);
			return {
				due: false,
				amountINR: this.refundINR(),
				key: this.refundFrom() ? 'cn_refund_paid_from' : 'cn_refund_paid',
				params: {
					day: this.dayOf(went.day),
					way: this.transloco.translate(`cn_way_${went.way}`),
					from: this.refundFrom(),
					reference: went.reference,
				},
				entry: voucher ? { id: voucher.id, number: voucher.number } : null,
				tail: null,
			};
		}
		if (refund?.status !== 'due' || !last) return null;
		const back = last.how === 'came_back';
		const voucherId = last.voucherIds[0];
		return {
			due: true,
			amountINR: last.amountINR,
			key: back ? 'cn_refund_due_back' : 'cn_refund_due_reversed',
			params: {
				day: this.dayOf(last.paidAt),
				way: this.transloco.translate(`cn_way_${last.method ?? 'bank_transfer'}`),
				reference: last.reference ?? '—',
				on: this.dayOf(last.on),
				into: cashAndBankLedgers(this.chart.data()).find((l) => l.id === last.ledgerId)?.name ?? '—',
			},
			entry: voucherId ? { id: voucherId, number: last.voucherNumbers[0] ?? '' } : null,
			tail: back ? 'cn_refund_due_back_tail' : 'cn_refund_due_reversed_tail',
		};
	});

	/**
	 * Brief "Refunds, fees and draft entries" §1 (picture a6): each payment the rest goes back to is a row of the refund
	 * table, back its own way unless "Change" picks a bank transfer, cash, or the buyer's shop wallet because the buyer
	 * asked. By payment; Refund now opens with what Start a return picked.
	 */
	readonly rowChoices = signal<Readonly<Record<string, RefundRowChoice>>>({});
	/** The request kept with this note: the one its refund went with, else its return's while the wallet is planned. */
	readonly asked = computed(() => {
		const n = this.note.data();
		return n?.refund?.buyerAsked ?? (n?.refundTo === 'wallet' ? n.buyerAsked : null);
	});
	/** W10: how much of this refund goes back to the customer's wallet (a PayPal payment, or the wallet's own share). */
	readonly split = signal<CreditNoteRefundSplit | null>(null);
	/** W10: all of it goes to the wallet, so there is nothing to choose. */
	readonly walletOnly = computed(() => {
		const split = this.split();
		return !!split && split.walletINR > 0 && split.restINR === 0;
	});
	/**
	 * Wallet brief W10 (version 4, approved 30 Nov): the PayPal mark-up on the wallet's share. It goes back when the
	 * return wasn't the customer's choice, and stays otherwise (CA A2.10); `why` names the return's reason or the note's
	 * kind. Null without a PayPal share.
	 */
	readonly markup = computed(() => {
		const split = this.split();
		if (!split || split.markupPercent <= 0 || !split.markupWhy) return null;
		const why = split.markupWhy;
		return {
			percent: split.markupPercent,
			back: split.markupINR > 0,
			amountINR: split.markupINR,
			why: NOTE_KINDS.has(why) ? `cn_markup_why_${why}` : `ret_reason_${why}`,
		};
	});
	/** W10: what reaches the wallet: its share of the note, and the mark-up when it goes back. */
	readonly toWallet = computed(() => {
		const split = this.split();
		return split ? Math.round((split.walletINR + split.markupINR) * 100) / 100 : 0;
	});
	/**
	 * Picture a6: the refund split by how the order was paid, one row per payment: each gift card lot back to its card,
	 * each payment the rest goes back to, the wallet's share to the wallet. The last line in whole rupees where it can
	 * ("₹3,600 of ₹9,000 is 40%").
	 */
	readonly refundTable = computed(() =>
		creditNoteTableOf(
			this.split(),
			(key, params) => this.transloco.translate(key, params),
			(value) => this.inr(value).replace(/\.00$/, ''),
		),
	);
	/** Each rupee row with its instruction as it stands; null while not ready. */
	private readonly rowWays = computed(() =>
		tableWays(this.refundTable(), this.rowChoices(), { cash: this.cashLedgers(), bank: this.bankLedgers() }),
	);
	/** All of it goes back to gift cards: no way back to choose. */
	readonly giftOnly = computed(() => giftCardOnly(this.split()));
	/**
	 * Wallet brief W24 (approved 30 Nov): the unpaid invoices this note could be set off against (a business account's
	 * only), and whether set-off is picked. Null until Refund now opens, or when the read failed: the refund goes on.
	 */
	readonly setOffView = signal<SetOffView | null>(null);
	readonly setOffPick = signal(true);
	readonly setOffShown = computed(() => (this.setOffView()?.rows.length ?? 0) > 0);
	/** Set-off is chosen and allowed (a PayPal refund's is greyed until Settings › Features turns it on). */
	readonly settingOff = computed(() => this.setOffShown() && !this.setOffView()?.blocked && this.setOffPick());
	readonly setOffPlan = computed<SetOffPlan>(() => {
		const view = this.setOffView();
		return view ? planSetOff(view, this.refundINR()) : { offINR: 0, restINR: 0, shares: [] };
	});
	/** The usual ways back show unless all of it is set off; a PayPal rest simply goes to the wallet. */
	readonly payoutShown = computed(() => !this.settingOff() || (this.setOffPlan().restINR > 0 && !this.walletOnly()));
	readonly setOffInvoices = computed(() =>
		invoicesAfter(this.setOffPlan(), (key, params) => this.transloco.translate(key, params), this.inr),
	);
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledgers.chart()),
		// B7-ED5: a paid refund names its ledger, and one due again names where the money came back.
		// The page also opens with See orders: a person who may not read the accounts is not refused, and reads the
		// refund without its ledger's name.
		enabled:
			mayReadPayingLedgers(this.auth.permissions()) &&
			(this.canRefund() || this.note.data()?.refund?.status === 'paid' || !!this.note.data()?.refund?.undone),
	}));
	/** What to say where a way back has no account to pay from; null while they are being read. */
	readonly noLedgers = computed<NoLedgers | null>(() => {
		if (!mayReadPayingLedgers(this.auth.permissions())) return 'not_allowed';
		return this.chart.isError() ? 'failed' : this.chart.data() ? 'none' : null;
	});
	/**
	 * The ledgers money paid back by hand leaves from: cash ledgers for cash, our bank accounts for the others, and no cash
	 * box of a location the person doesn't work at.
	 */
	private readonly payFrom = computed(() => ledgersToPayFrom(this.chart.data()));
	readonly bankLedgers = computed(() => this.payFrom().bank);
	readonly cashLedgers = computed(() => this.payFrom().cash);
	readonly noCash = computed<NoCash | null>(() => (this.payFrom().cashElsewhere ? 'none_here' : this.noLedgers()));
	readonly goodsKind = computed(() => this.note.data()?.kind !== 'price_adjustment');
	/** B7: this person holds the draft (the lock banner says so); others only read it. */
	readonly editable = signal(false);
	/**
	 * A draft is changed, issued or deleted by someone who may post to the books (what those routes ask). The page
	 * also opens for See orders since 23 Dec 2026, so the right to open it no longer says the person may edit.
	 */
	readonly canEdit = computed(
		() => this.draft() && this.editable() && this.auth.permissions().includes('accounts.post'),
	);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	/** The tax columns as drawn: CGST and SGST at half the rate each, or IGST; no rate when the lines differ. */
	readonly taxHeads = computed(() => {
		const n = this.note.data();
		const rates = [...new Set((n?.lines ?? []).filter((l) => !l.delivery).map((l) => l.ratePercent))];
		const rate = rates.length === 1 ? Math.max(...rates) : null;
		const at = (r: number | null) => (r === null ? '' : ` ${r}%`);
		return n?.interState ? [`IGST${at(rate)}`] : [`CGST${at(rate && rate / 2)}`, `SGST${at(rate && rate / 2)}`];
	});

	private readonly returnId = computed(() => this.note.data()?.returnId ?? '');
	readonly returnEntry = injectQuery(() => ({
		queryKey: RETURN_KEYS.one(this.returnId()),
		queryFn: () => firstValueFrom(this.gateway.getReturn(this.returnId())),
		enabled: !!this.returnId(),
	}));
	readonly log = injectQuery(() => ({
		queryKey: RETURN_KEYS.creditNoteLog(this.id()),
		queryFn: () => firstValueFrom(this.gateway.creditNoteLog(this.id())),
		enabled: !!this.id() && !!this.note.data() && !this.draft(),
	}));
	/** B9-HIST: the log as the voucher page's History. */
	readonly history = computed(() => {
		this.lang();
		return editLogHistory(this.log.data() ?? [], (key, params) => this.transloco.translate(key, params), this.inr);
	});

	/** "When you press Issue" / "What it changed" (B4, B5) and Cancel's "What this changes" (B8). */
	readonly goods = computed(() => (this.note.data()?.lines ?? []).filter((l) => !l.delivery && !!l.outcome));
	readonly inputTax = computed(
		() =>
			Math.round(
				this.goods()
					.filter((l) => l.outcome === 'write_off')
					.reduce((sum, l) => sum + (l.unitCostINR ?? 0) * l.quantity * l.ratePercent, 0),
			) / 100,
	);
	readonly month = computed(() => wordsOfDay(this.note.data()?.date.slice(0, 7) ?? '2026-01', { month: 'long' }));

	/** "2026-11" as B8 writes it: "November 2026". */
	monthLabel(month: string): string {
		return month ? wordsOfDay(month, { month: 'long', year: 'numeric' }) : '';
	}

	/** Date rules, QG: the words for this kind of note, a commercial one having its own. */
	kindWord(key: string, n: Pick<CreditNote, 'commercial'>): string {
		return n.commercial ? `${key}_commercial` : key;
	}

	taxOf(n: Pick<CreditNote, 'cgstINR' | 'sgstINR' | 'igstINR'>): number {
		return Math.round((n.cgstINR + n.sgstINR + n.igstINR) * 100) / 100;
	}

	effectLine(line: CreditNoteLine): { key: string; params: Record<string, unknown> } {
		const params = {
			qty: line.quantity,
			title: line.title,
			cost: this.inr((line.unitCostINR ?? 0) * line.quantity),
		};
		return { key: `cn_effect_line_${line.outcome}`, params };
	}

	state(code: string): string {
		return code === '96'
			? this.transloco.translate('inv_outside_india')
			: `${gstStateName(code) ?? code} (${code})`;
	}

	day(iso: string): string {
		return wordsOfDay(istDay(iso), { day: 'numeric', month: 'short', year: 'numeric' });
	}

	quantity(lineId: string, current: number): number {
		return this.quantities()[lineId] ?? current;
	}

	/** Fabric is kept in tenths of a metre: its quantity box and limit read in metres; pieces as they are. */
	perShown(line: Pick<CreditNoteLine, 'unit'>): number {
		return line.unit === 'MTR' ? 10 : 1;
	}

	setQuantity(lineId: string, value: number, max: number, unit: CreditNoteLine['unit'] = 'PCS'): void {
		const typed = Number(value) || 0;
		const units = unit === 'MTR' ? Math.round(typed * 10) : Math.floor(typed);
		this.quantities.update((all) => ({ ...all, [lineId]: Math.min(max, Math.max(0, units)) }));
	}

	private async run(work: () => Promise<void>, done: string | null = null): Promise<void> {
		this.busy.set(true);
		try {
			await work();
			this.modal?.close();
			await this.queryClient.invalidateQueries({ queryKey: RETURN_KEYS.creditNote(this.id()) });
			if (done) this.notifier.showSuccess(this.transloco.translate(done));
		} catch (error) {
			// QG: the note is another kind than the page shows, so the page reads it again before anyone issues it.
			if (refusalCode(error) === 'credit_note_kind_changed')
				await this.queryClient.invalidateQueries({ queryKey: RETURN_KEYS.creditNote(this.id()) });
			this.notifier.showError(orderProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	save(note: CreditNote): Promise<void> {
		const lines = Object.entries(this.quantities()).map(([lineId, quantity]) => ({ lineId, quantity }));
		return this.run(async () => {
			await firstValueFrom(this.gateway.saveDraft(note.id, { version: note.version, lines }));
			this.quantities.set({});
		}, 'cn_saved');
	}

	remove(note: CreditNote): Promise<void> {
		return this.run(async () => {
			await firstValueFrom(this.gateway.deleteDraft(note.id));
			await this.router.navigate(['/order/details', note.orderId]);
		}, 'cn_deleted');
	}

	issue(note: CreditNote): Promise<void> {
		return this.run(
			async () => void (await firstValueFrom(this.gateway.issue(note.id, note.version, note.commercial))),
			'cn_issued',
		);
	}

	print(note: CreditNote): Promise<void> {
		return this.run(async () => openPdf(await firstValueFrom(this.gateway.creditNotePdf(note.id))));
	}

	printDebit(id: string): Promise<void> {
		return this.run(async () => openPdf(await firstValueFrom(this.gateway.debitNotePdf(id))));
	}

	/** B8 when the month is open and the person may; B9 otherwise. */
	async openCancel(
		cancelModal: TemplateRef<unknown>,
		blockedModal: TemplateRef<unknown>,
		note: CreditNote,
	): Promise<void> {
		const checks = await firstValueFrom(this.gateway.cancelChecks(note.id));
		this.checks.set(checks);
		this.reason.set('');
		this.modal = this.modals.open(checks.monthFiled || checks.booksClosed ? blockedModal : cancelModal, {
			centered: true,
			size: 'lg',
		});
	}

	openDebit(debitModal: TemplateRef<unknown>): void {
		this.modal?.close();
		this.reason.set('');
		this.modal = this.modals.open(debitModal, { centered: true });
	}

	/** "18 Jun 2025": a day or an instant, in the admin's dates. */
	private dayOf(value: string | null): string {
		return value
			? dateWords(
					new Date(value.length === 10 ? `${value}T12:00:00+05:30` : value).toLocaleDateString('en-GB', {
						timeZone: 'Asia/Kolkata',
						day: 'numeric',
						month: 'short',
						year: 'numeric',
					}),
				)
			: '—';
	}

	/** B7-ED5: Reverse this refund opens its pop-up; once done the page reads the refund due again. */
	async openReverse(note: CreditNoteView): Promise<void> {
		const popup = this.modals.open(RefundUndoPopup, { centered: true, size: 'lg' });
		const from = this.refundFromLedger();
		// Round 10: "The buyer returned the money" records it into the ledger the refund was paid from unless changed.
		// R4-18: not when that is a cash box of a location the person doesn't work at; the pop-up says who records that.
		await (popup.componentInstance as RefundUndoPopup).start(
			note,
			this.refundFrom(),
			this.payFrom().payFrom,
			from?.id ?? null,
			this.noCash(),
			!!from && !!this.chart.data()?.othersCashBoxes?.includes(from.id),
		);
		const saved = (await popup.result.catch(() => null)) as CreditNote | null;
		if (!saved) return;
		const last = saved.refund?.undone?.at(-1);
		this.notifier.showSuccess(
			this.transloco.translate(last?.how === 'came_back' ? 'cn_undo_done_back' : 'cn_undo_done'),
		);
		await this.queryClient.invalidateQueries({ queryKey: RETURN_KEYS.creditNote(this.id()) });
	}

	async openRefund(refundModal: TemplateRef<unknown>, note: CreditNote): Promise<void> {
		this.setOffPick.set(this.refundINR() > 0);
		try {
			const [split, setOff] = await Promise.all([
				firstValueFrom(this.gateway.refundSplit(note.id)),
				// W24: without the read, the popup offers the usual ways back only.
				firstValueFrom(this.refunds.setOff(note.orderId)).catch(() => null),
			]);
			this.split.set(split);
			// A refund being sent is finished as it was asked for; a set-off never takes its place.
			this.setOffView.set(note.refund?.sending ? null : setOff);
		} catch (error) {
			this.notifier.showError(orderProblem(error, this.transloco));
			return;
		}
		const split = this.split() as CreditNoteRefundSplit;
		// Owner, 7 Dec 2026: a return the buyer asked to have in the wallet starts there, with their request filled in; each
		// payment starts from what Start a return picked for it (19 Dec 2026), the wallet only for a customer account.
		const asked = split.walletAskable ? note.buyerAsked : null;
		const wallet = note.refundTo === 'wallet' && asked ? 'wallet' : undefined;
		const sent = note.refund?.sending?.write as CreditNoteRefundWrite | undefined;
		const sentWays = new Map(sent?.how === 'each' ? sent.payments.map((p) => [p.paymentId, p.way] as const) : []);
		const choices: Record<string, RefundRowChoice> = {};
		for (const row of this.refundTable()?.rows ?? [])
			if (row.kind === 'rupee') {
				const way = sentWays.get(row.paymentId);
				if (way) {
					choices[row.paymentId] = choiceFromWay(row.own as OwnWay, way);
					continue;
				}
				const plan = note.refundWays?.find((p) => p.paymentId === row.paymentId)?.how ?? wallet;
				choices[row.paymentId] = choiceFromPlan(
					row.own as OwnWay,
					plan === 'wallet' && !asked ? undefined : plan,
					asked,
				);
			}
		this.rowChoices.set(choices);
		// The large popup: 724 px on a tablet (wallet brief version 3).
		this.modal = this.modals.open(refundModal, { centered: true, size: 'lg' });
	}

	/**
	 * Refund now can go: every payment's row is ready (a card machine refund with the machine's refund reference, money
	 * paid by hand with its ledger and reference, the wallet with how the buyer asked and their words), unless all of it
	 * is set off.
	 */
	readonly canConfirm = computed(() => {
		if (this.busy()) return false;
		return !this.payoutShown() || this.rowWays().every(({ way }) => way !== null);
	});

	refund(note: CreditNote): Promise<void> {
		const rows = this.rowWays();
		// The wallet's share alone goes to the wallet; gift cards alone come back to their cards whatever is sent.
		const payout: Exclude<CreditNoteRefundWrite, { how: 'set_off' }> = rows.length
			? {
					how: 'each',
					payments: rows.map(({ row, way }) => ({
						paymentId: row.paymentId,
						way: way as NonNullable<typeof way>,
					})),
				}
			: this.walletOnly()
				? { how: 'wallet', buyerAsked: null }
				: { how: 'gateway' };
		// W24: set off what they owe; anything over goes back the usual way, which the server checks again at save.
		const write: CreditNoteRefundWrite = this.settingOff()
			? { how: 'set_off', rest: this.setOffPlan().restINR > 0 ? payout : null }
			: payout;
		return this.run(
			async () => void (await firstValueFrom(this.gateway.refund(note.id, write))),
			this.settingOff() ? 'cn_set_off_done' : 'cn_refunded',
		);
	}

	cancel(note: CreditNote): Promise<void> {
		return this.run(
			async () => void (await firstValueFrom(this.gateway.cancel(note.id, this.reason()))),
			'cn_cancelled',
		);
	}

	debit(note: CreditNote): Promise<void> {
		return this.run(
			async () => void (await firstValueFrom(this.gateway.debitNote(note.id, this.reason()))),
			'cn_debit_made',
		);
	}
}
