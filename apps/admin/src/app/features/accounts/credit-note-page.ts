import { LowerCasePipe } from '@angular/common';
import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { gstStateName } from '@saha-textile/core-domain/company';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { buyerAskedWrite, originalChoice } from '@core/accounts/refund-choice';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { RETURN_KEYS, ReturnsGateway, returnProblemKey } from '@core/accounts/returns.gateway';
import { invoicesAfter, planSetOff, type SetOffPlan } from '@core/accounts/set-off';
import { tableAmount } from '@core/gift-cards/gift-card-words';
import { giftCardOnly, refundSplitView } from '@core/gift-cards/refund-split-rows';
import { dateWords } from '@core/i18n/date-language';
import { apiProblem, openPdf, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DocumentLockBanner } from '@shared/components/document-lock/document-lock';

import { BuyerAskedFields } from './buyer-asked-fields';
import { cashAndBankLedgers } from './cash-bank-ledgers';
import { editLogRows } from './edit-log-rows';
import { rupees } from './ledger-helpers';
import { SetOffChoice } from './set-off-choice';

import type {
	BuyerAskedHow,
	CreditNote,
	CreditNoteCancelChecks,
	CreditNoteLine,
	CreditNoteRefundSplit,
	CreditNoteRefundWrite,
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
]);

@Component({
	selector: 'app-credit-note-page',
	imports: [
		PageWrapper,
		TranslocoModule,
		FormsModule,
		RouterLink,
		DocumentLockBanner,
		StockQuantityPipe,
		LowerCasePipe,
		SetOffChoice,
		BuyerAskedFields,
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
	readonly canRefund = computed(() => {
		const n = this.note.data();
		return (
			!!n &&
			n.status === 'issued' &&
			!n.debitNoteId &&
			n.refund?.status === 'due' &&
			this.auth.permissions().includes('refund.action')
		);
	});
	readonly refundHow = signal<'gateway' | 'by_hand' | 'wallet'>('gateway');
	/** Owner, 7 Dec 2026: the buyer's request for the wallet (rupee money): how they asked and their words. */
	readonly askedHow = signal<BuyerAskedHow | ''>('');
	readonly askedWords = signal('');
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
	/** "Back to the online payment it was paid from (INR gateway, ref 113000123)": the payments the rest goes back to. */
	readonly originalLabel = computed(() =>
		originalChoice(this.split()?.paidFrom ?? [], (key, params) => this.transloco.translate(key, params)),
	);
	/** The gateway can send the rest back: some payment was taken through one (older servers name none: offered). */
	readonly viaGateway = computed(() => {
		const paid = this.split()?.paidFrom ?? [];
		return !paid.length || paid.some((p) => p.method === 'gateway' && !!p.gateway && !!p.reference);
	});
	/** Where the rest goes, as the choice below says it, for the gift card table's "Goes to". */
	private readonly restTo = computed(() => {
		const how = this.refundHow();
		if (how === 'wallet') return this.transloco.translate('rf_how_wallet');
		return how === 'by_hand' ? this.transloco.translate('cn_refund_how_by_hand') : this.originalLabel();
	});
	/** Brief "Gift cards" A3 (7 Dec 2026): the refund split by how the order was paid, when a gift card paid some of it. */
	readonly giftSplit = computed(() =>
		refundSplitView(
			this.split(),
			this.restTo(),
			(key, params) => this.transloco.translate(key, params),
			// The last line in whole rupees where it can ("₹4,200 of ₹10,500 is 40%").
			(value) => this.inr(value).replace(/\.00$/, ''),
		),
	);
	/** The table's amounts as the picture writes them, without ₹ ("3,000.00"). */
	readonly plain = tableAmount;
	/** All of it goes back to gift cards: no way back to choose. */
	readonly giftOnly = computed(() => giftCardOnly(this.split()));
	/** The rest goes to the wallet too, because the buyer asked. */
	readonly toWalletAsked = computed(() => !this.walletOnly() && this.refundHow() === 'wallet');
	/** What reaches the wallet then: the whole note, and the PayPal share's mark-up when it goes back. */
	readonly toWalletAll = computed(() => Math.round((this.toWallet() + (this.split()?.restINR ?? 0)) * 100) / 100);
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
		return view ? planSetOff(view, this.note.data()?.totalINR ?? 0) : { offINR: 0, restINR: 0, shares: [] };
	});
	/** The usual ways back show unless all of it is set off; a PayPal rest simply goes to the wallet. */
	readonly payoutShown = computed(() => !this.settingOff() || (this.setOffPlan().restINR > 0 && !this.walletOnly()));
	readonly setOffInvoices = computed(() =>
		invoicesAfter(this.setOffPlan(), (key, params) => this.transloco.translate(key, params), this.inr),
	);
	readonly refundMethod = signal<'bank_transfer' | 'upi'>('bank_transfer');
	readonly refundLedger = signal('');
	readonly refundReference = signal('');
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledgers.chart()),
		enabled: this.canRefund(),
	}));
	/** Cash and bank ledgers for a refund by hand. */
	readonly payFrom = computed(() => cashAndBankLedgers(this.chart.data()));
	readonly goodsKind = computed(() => this.note.data()?.kind !== 'price_adjustment');
	/** B7: this person holds the draft (the lock banner says so); others only read it. */
	readonly editable = signal(false);
	readonly canEdit = computed(() => this.draft() && this.editable());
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
	readonly logRows = computed(() => {
		this.lang();
		return editLogRows(this.log.data() ?? [], (key, params) => this.transloco.translate(key, params), this.inr);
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
	readonly month = computed(() =>
		dateWords(
			new Date(`${this.note.data()?.date.slice(0, 7) ?? '2026-01'}-01T00:00:00`).toLocaleDateString('en-GB', {
				month: 'long',
			}),
		),
	);

	/** "2026-11" as B8 writes it: "November 2026". */
	monthLabel(month: string): string {
		if (!month) return '';
		return dateWords(
			new Date(`${month}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
		);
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
		return dateWords(
			new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', {
				day: 'numeric',
				month: 'short',
				year: 'numeric',
			}),
		);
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
			const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
			const problem = returnProblemKey(message);
			this.notifier.showError(problem ? this.transloco.translate(problem.key, problem.params) : message);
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
			async () => void (await firstValueFrom(this.gateway.issue(note.id, note.version))),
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

	async openRefund(refundModal: TemplateRef<unknown>, note: CreditNote): Promise<void> {
		this.refundReference.set('');
		this.setOffPick.set(true);
		try {
			const [split, setOff] = await Promise.all([
				firstValueFrom(this.gateway.refundSplit(note.id)),
				// W24: without the read, the popup offers the usual ways back only.
				firstValueFrom(this.refunds.setOff(note.orderId)).catch(() => null),
			]);
			this.split.set(split);
			this.setOffView.set(setOff);
		} catch (error) {
			this.notifier.showError(apiProblem(error, this.transloco.translate('ord_action_failed')));
			return;
		}
		const split = this.split() as CreditNoteRefundSplit;
		// Owner, 7 Dec 2026: a return the buyer asked to have in the wallet starts there, with their request filled in.
		const planned = note.refundTo === 'wallet' && split.walletAskable ? note.buyerAsked : null;
		this.askedHow.set(planned?.how ?? '');
		this.askedWords.set(planned?.words ?? '');
		this.refundHow.set(this.walletOnly() || planned ? 'wallet' : this.viaGateway() ? 'gateway' : 'by_hand');
		// The large popup: 724 px on a tablet (wallet brief version 3).
		this.modal = this.modals.open(refundModal, { centered: true, size: 'lg' });
	}

	/**
	 * Refund now can go: a refund by hand names its ledger and reference, the wallet for rupee money how the buyer asked
	 * and their words, unless all of it is set off.
	 */
	readonly canConfirm = computed(() => {
		if (this.busy()) return false;
		if (!this.payoutShown()) return true;
		if (this.toWalletAsked()) return buyerAskedWrite(this.askedHow(), this.askedWords()) !== null;
		if (this.refundHow() !== 'by_hand') return true;
		return !!this.refundLedger() && this.refundReference().trim().length >= 4;
	});

	refund(note: CreditNote): Promise<void> {
		const how = this.refundHow();
		const payout =
			how === 'wallet'
				? ({
						how,
						buyerAsked: this.walletOnly() ? null : buyerAskedWrite(this.askedHow(), this.askedWords()),
					} as const)
				: how === 'gateway'
					? ({ how } as const)
					: ({
							how: 'by_hand',
							method: this.refundMethod(),
							ledgerId: this.refundLedger(),
							reference: this.refundReference(),
						} as const);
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
