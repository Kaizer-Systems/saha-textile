import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, output, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { documentUnitPrice, partOfInvoiceLine, returnTaken } from '@saha-textile/core-domain/order-rules';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { cashShortWords } from '@core/accounts/books-refusal';
import {
	buyerAskedWrite,
	originalChoice,
	type OwnWay,
	type RefundRowChoice,
	wayPlan,
} from '@core/accounts/refund-choice';
import { refundTableOf, tableWays } from '@core/accounts/refund-table';
import { REFUND_DESTINATIONS, RETURN_KEYS, ReturnsGateway, returnProblemKey } from '@core/accounts/returns.gateway';
import { dateWords } from '@core/i18n/date-language';
import { countryName } from '@core/orders/order-format';
import { apiProblem, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { OrderDocuments } from './order-documents';
import { BuyerAskedFields } from '../../accounts/buyer-asked-fields';
import { RefundWaysTable } from '../../accounts/refund-ways-table';

import type {
	BuyerAskedHow,
	OrderPayment,
	OrderReturnsView,
	RefundPaidFrom,
	RefundTo,
	ReturnHow,
	ReturnReason,
	ReturnStart,
} from '@saha-textile/contracts';

/** Start a return asks for no ledger: a by-hand pick is planned only (its ledger is typed at Refund now). */
const NO_LEDGERS = { cash: [], bank: [] };

export const RETURN_REASONS: readonly ReturnReason[] = [
	'damaged_on_arrival',
	'wrong_item',
	'not_as_described',
	'size_or_fit',
	'changed_mind',
	'other',
];
export const ADJUSTMENT_REASONS = [
	'adj_reason_discount',
	'adj_reason_flaw',
	'adj_reason_late',
	'adj_reason_other',
] as const;

/**
 * The order page's Returns and credit notes card (accounts brief B1, as drawn), with Start a return (B2), Price
 * adjustment (B10) and, for a parcel not delivered, "Returned to us: make the credit note" (B11). Nothing moves in
 * stock or the books until a credit note is issued.
 */
@Component({
	selector: 'app-order-returns',
	imports: [
		ActsAtDirective,
		NumberDirective,
		TranslocoModule,
		FormsModule,
		NgTemplateOutlet,
		RouterLink,
		OrderDocuments,
		StockQuantityPipe,
		BuyerAskedFields,
		RefundWaysTable,
	],
	templateUrl: './order-returns.html',
})
export class OrderReturnsCard {
	private readonly gateway = inject(ReturnsGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);

	readonly orderId = input.required<string>();
	readonly orderNumber = input<string>('');
	/** OD11 A11 (Q2 B): pieces still at the shop, "2 × Bengal Cotton Tant Saree", when a parcel has left. */
	readonly waitingPieces = input<string | null>(null);
	/** "Cancel these pieces": the order page opens the cancel popup. */
	readonly cancelWaiting = output<void>();
	/** Owner, 7 Dec 2026: the order's rupee payments, for "Back to the … it was paid from (…)" (none: no rupee money). */
	readonly paidFrom = input<readonly RefundPaidFrom[]>([]);
	/** The order has a customer account, so its wallet can take the rupees when the buyer asks. */
	readonly walletAskable = input(false);
	/** Gift card balance paid some of the order: its share always comes back to the cards (brief "Gift cards" A3). */
	readonly giftCardPaid = input(false);
	/** The order's received payments, for the Refund to table: one row per way it was paid (owner, 12 Dec 2026). */
	readonly payments = input<readonly OrderPayment[]>([]);
	/** Gift cards paid all of it: the money goes back to them, with nothing to choose. */
	readonly giftCardOnly = computed(() => this.giftCardPaid() && !this.paidFrom().length);
	/** OD11 A10: the parcel a return was started from (its pieces only, its own window); null = the whole order. */
	readonly fromParcel = signal<OrderReturnsView['parcels'][number] | null>(null);
	readonly reasons = RETURN_REASONS;
	readonly adjustmentReasons = ADJUSTMENT_REASONS;
	/**
	 * Each action asks what its route asks since 23 Dec 2026 (they all asked Edit orders before): a return, Returns
	 * and exchanges; a price adjustment, its own permission; a parcel come back, Send orders; cancelling the pieces
	 * still at the shop, Cancel orders with Give money back.
	 */
	readonly canReturn = computed(() => this.auth.permissions().includes('order.return'));
	readonly canAdjust = computed(() => this.auth.permissions().includes('order.adjust'));
	readonly canShip = computed(() => this.auth.permissions().includes('order.ship'));
	readonly canCancelPieces = computed(() => {
		const held = this.auth.permissions();
		return held.includes('order.cancel') && held.includes('refund.action');
	});
	readonly view = injectQuery(() => ({
		queryKey: RETURN_KEYS.view(this.orderId()),
		queryFn: () => firstValueFrom(this.gateway.view(this.orderId())),
		enabled: !!this.orderId(),
	}));
	/**
	 * Parcels sent but not delivered, without a credit note yet: the courier may bring one back (B11). A parcel the
	 * courier lost is not coming back.
	 */
	readonly openParcels = computed(() => {
		const v = this.view.data();
		if (!v) return [];
		return v.parcels.filter(
			(p) =>
				!p.delivered &&
				p.status !== 'lost' &&
				!v.creditNotes.some((n) => n.shipmentId === p.shipmentId && n.status !== 'cancelled' && !n.debitNoteId),
		);
	});
	/**
	 * Set when the order was delivered outside the company's own country and returns from abroad are not taken: the two
	 * countries by name, for the words on the card and on the button that can't be used.
	 */
	readonly fromAbroad = computed(() => {
		const abroad = this.view.data()?.noReturnFromAbroad;
		if (!abroad) return null;
		const locale = this.transloco.getActiveLang();
		return {
			country: countryName(abroad.deliveryCountry, locale),
			home: countryName(abroad.homeCountry, locale),
		};
	});
	/** OD11: a split order lists each parcel; one parcel keeps the card as it was. */
	readonly split = computed(() => (this.view.data()?.parcels.length ?? 0) > 1 || !!this.waitingPieces());
	/** OD11 Q3: each delivered parcel's own window, "P1 delivered 22 Nov: open until 29 Nov". */
	readonly parcelWindows = computed(() =>
		(this.view.data()?.parcels ?? [])
			.filter((p) => p.deliveredOn)
			.map((p) =>
				this.transloco.translate(p.windowOpen ? 'ret_parcel_window_open' : 'ret_parcel_window_closed', {
					parcel: p.number.split('/').at(-1),
					delivered: this.day(p.deliveredOn),
					date: this.day(p.windowEnds),
				}),
			)
			.join(' '),
	);
	/** The lines the return form lists: the parcel's own pieces when started from one. */
	readonly returnRows = computed(() => {
		const rows = this.view.data()?.returnable ?? [];
		const parcel = this.fromParcel();
		if (!parcel) return rows;
		return rows.flatMap((row) => {
			const inParcel = parcel.pieces.find((p) => p.lineId === row.lineId)?.quantity ?? 0;
			return inParcel ? [{ ...row, bought: Math.min(row.bought, inParcel) }] : [];
		});
	});
	/** A parcel's items, "2 items". */
	parcelItems(parcel: OrderReturnsView['parcels'][number]): number {
		return parcel.pieces.reduce((sum, p) => sum + p.quantity, 0);
	}

	readonly empty = computed(() => {
		const v = this.view.data();
		return !v || v.returns.length + v.creditNotes.length + v.debitNotes.length === 0;
	});

	readonly quantities = signal<Record<string, number>>({});
	/**
	 * B7-RF2 (owner, 22 Dec 2026: "its value cannot be negative and cannot exceed the sum total of returned before+return
	 * now being greater than qty bought"): each Return now box as typed, so a wrong number stays in its box, marked.
	 */
	readonly nowTyped = signal<Record<string, number>>({});
	readonly lowerBy = signal<Record<string, number>>({});
	readonly reason = signal<ReturnReason>('damaged_on_arrival');
	readonly adjustmentReason = signal<string>(ADJUSTMENT_REASONS[0]);
	readonly how = signal<ReturnHow>('pickup');
	readonly refundTo = signal<RefundTo>('original_payment');
	/** The refund destinations each form offers (the store-balance seam, in the returns gateway). */
	readonly destinations = REFUND_DESTINATIONS;
	/** The buyer's request for the wallet: how they asked and their words (both required). */
	readonly askedHow = signal<BuyerAskedHow | ''>('');
	readonly askedWords = signal('');
	/** The gateway can send it back by itself: every rupee payment came through one, with its reference. */
	readonly viaGateway = computed(() => {
		const paid = this.paidFrom();
		return paid.length > 0 && paid.every((p) => p.method === 'gateway' && !!p.gateway && !!p.reference);
	});
	/** Start a return's choices (owner, 7 Dec 2026): the wallet only for rupee money and a customer account. */
	readonly returnChoices = computed(() =>
		this.giftCardOnly()
			? this.destinations.return.filter((r) => r === 'original_payment')
			: this.destinations.return.filter(
					(r) => r !== 'wallet' || (this.walletAskable() && this.paidFrom().length > 0),
				),
	);
	/**
	 * Brief "Refunds, fees and draft entries" §1 (19 Dec 2026): Start a return's table row by row, what staff picked for
	 * each rupee payment. Nothing is paid yet: the ledger and the reference are typed at the credit note's Refund now.
	 */
	readonly rowChoices = signal<Readonly<Record<string, RefundRowChoice>>>({});
	/** Each rupee row with its pick; the wallet's request is checked as it is typed. */
	private readonly rowWays = computed(() => tableWays(this.returnTable(), this.rowChoices(), NO_LEDGERS));
	/** A rupee row picked the buyer's shop wallet, because the buyer asked. */
	private readonly walletRow = computed(() => this.rowWays().find(({ choice }) => choice.how === 'wallet'));
	/** The form can be sent: pieces picked, and for the wallet how the buyer asked and their words. */
	readonly startReady = computed(() => {
		if (!this.picked() || this.nowWrong()) return false;
		const wallet = this.walletRow();
		if (this.returnTable()) return !wallet || wallet.way !== null;
		return this.refundTo() !== 'wallet' || buyerAskedWrite(this.askedHow(), this.askedWords()) !== null;
	});

	/** A Refund to choice in words, as drawn: the way it was paid first, named; the wallet; a bank transfer. */
	refundLabel(to: RefundTo): string {
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		if (to === 'original_payment' && this.giftCardOnly())
			return t('rf_choose_original_plain', { method: t('rf_from_giftCard') });
		if (to === 'original_payment')
			return this.paidFrom().length ? originalChoice(this.paidFrom(), t) : t('ret_refund_original_payment');
		return t(to === 'wallet' ? 'rf_choose_wallet_asked' : 'rf_choose_bank_transfer');
	}

	/** The help line under each choice. */
	refundHelp(to: RefundTo): string {
		if (to === 'wallet') return 'rf_wallet_asked_help';
		if (to === 'original_payment' && this.giftCardOnly()) return 'ret_original_help_gift_card';
		if (to === 'original_payment') return this.viaGateway() ? 'rf_original_help' : 'ret_original_help_by_hand';
		return this.viaGateway() ? 'rf_bank_help' : 'ret_bank_help_by_hand';
	}
	readonly note = signal('');
	readonly busy = signal(false);
	private modal: NgbModalRef | null = null;

	day(iso: string | null): string {
		return iso
			? dateWords(
					new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', {
						day: 'numeric',
						month: 'short',
						year: 'numeric',
					}),
				)
			: '';
	}

	rupees(value: number): string {
		return `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}`;
	}

	/** Fabric is kept in tenths of a metre: its box, limit and price read in metres; pieces as they are. */
	perShown(row: Pick<OrderReturnsView['returnable'][number], 'unit'>): number {
		return row.unit === 'MTR' ? 10 : 1;
	}

	setQuantity(lineId: string, value: number, unit: OrderReturnsView['returnable'][number]['unit'] = 'PCS'): void {
		const typed = Number(value) || 0;
		this.nowTyped.update((all) => ({ ...all, [lineId]: typed }));
		const units = unit === 'MTR' ? Math.round(typed * 10) : Math.floor(typed);
		this.quantities.update((all) => ({ ...all, [lineId]: Math.max(0, units) }));
	}

	/** What a Return now box shows: what was typed, else what is picked (in metres for fabric). */
	nowShown(row: OrderReturnsView['returnable'][number]): number {
		return this.nowTyped()[row.lineId] ?? (this.quantities()[row.lineId] ?? 0) / this.perShown(row);
	}

	/**
	 * B7-RF2: why a Return now box is wrong, in the form's own error look: below 0; not whole pieces (fabric: steps of
	 * 0.1 m); or more than was bought (or is in the parcel) less what was returned before. Null while it is right.
	 */
	nowProblem(row: OrderReturnsView['returnable'][number]): { key: string; params?: Record<string, string> } | null {
		const typed = this.nowTyped()[row.lineId];
		if (typed === undefined) return null;
		if (typed < 0) return { key: 'ret_now_negative' };
		const units = typed * this.perShown(row);
		if (Math.abs(units - Math.round(units)) > 1e-9)
			return { key: row.unit === 'MTR' ? 'ret_now_tenth' : 'ret_now_whole' };
		if (Math.round(units) > row.bought - row.returnedBefore)
			return { key: 'ret_problem_return_too_many', params: { sku: row.sku } };
		return null;
	}

	/** Some Return now box is wrong: Start waits until it is put right. */
	readonly nowWrong = computed(() => this.returnRows().some((row) => this.nowProblem(row) !== null));

	setLowerBy(lineId: string, value: number): void {
		this.lowerBy.update((all) => ({ ...all, [lineId]: Math.max(0, Number(value) || 0) }));
	}

	/** The price as the invoice shows it: for one piece, or one metre of fabric. */
	priceOf(row: OrderReturnsView['returnable'][number]): number {
		return documentUnitPrice({ ...row, ...row.invoiced });
	}

	/** What part of a line is worth, as the buyer paid for it: its part of the invoice line's own total. */
	worth(row: OrderReturnsView['returnable'][number], quantity: number): number {
		return partOfInvoiceLine(row.invoiced, quantity);
	}

	/** Whether a line's pieces can be picked: some are left, and the returns desk takes them back for the reason chosen. */
	canPick(row: OrderReturnsView['returnable'][number]): boolean {
		return returnTaken(row.returnable, this.reason()) && row.bought > row.returnedBefore;
	}

	/** Another reason: pieces that can't come back for it are no longer picked. */
	setReason(reason: ReturnReason): void {
		this.reason.set(reason);
		const kept = new Set(this.returnRows().flatMap((row) => (this.canPick(row) ? [row.lineId] : [])));
		const only = (all: Record<string, number>) =>
			Object.fromEntries(Object.entries(all).filter(([lineId]) => kept.has(lineId)));
		this.quantities.update(only);
		this.nowTyped.update(only);
	}

	readonly picked = computed(() => Object.values(this.quantities()).some((q) => q > 0));
	/**
	 * What the pieces picked are worth, as the buyer paid for them (the return's value). A Return now box that is wrong
	 * counts as none, as an empty one does, so the refund table never prices a figure that can't be returned (round 10:
	 * 3 where 2 were bought read "₹10,200 of ₹6,800 is 150%").
	 */
	readonly pickedINR = computed(() => {
		const quantities = this.quantities();
		const wrong = new Set(this.returnRows().flatMap((row) => (this.nowProblem(row) ? [row.lineId] : [])));
		const paise = (this.view.data()?.returnable ?? []).reduce(
			(sum, row) =>
				wrong.has(row.lineId) ? sum : sum + Math.round(this.worth(row, quantities[row.lineId] ?? 0) * 100),
			0,
		);
		return paise / 100;
	});
	/**
	 * Owner, 12 Dec 2026 (option B): Refund to as the table of brief "Gift cards" A3, one row per way the order was paid,
	 * each with the picked pieces' share. A gift card's share goes back to its card when the credit note is refunded (its
	 * date is set then); the rupee row holds the choice. The PayPal mark-up, if any, is worked out on the credit note.
	 */
	readonly returnTable = computed(() =>
		refundTableOf({
			payments: this.payments(),
			partINR: this.pickedINR(),
			offINR: 0,
			lots: undefined,
			markup: { percent: 0, ours: false },
			undatedWhy: this.transloco.translate('ret_original_help_gift_card'),
			t: (key, params) => this.transloco.translate(key, params),
			// The last line in whole rupees where it can, as the credit note's ("₹750 of ₹2,250 is 33%").
			money: (value) => this.rupees(value).replace(/\.00$/, ''),
		}),
	);
	readonly lowered = computed(() => Object.values(this.lowerBy()).some((q) => q > 0));

	open(template: TemplateRef<unknown>, parcel: OrderReturnsView['parcels'][number] | null = null): void {
		this.fromParcel.set(parcel);
		this.quantities.set({});
		this.nowTyped.set({});
		this.lowerBy.set({});
		this.note.set('');
		this.refundTo.set('original_payment');
		this.askedHow.set('');
		this.askedWords.set('');
		this.rowChoices.set({});
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		try {
			await work();
			this.modal?.close();
		} catch (error) {
			const message = apiProblem(error, this.transloco.translate('ord_action_failed'));
			const problem = returnProblemKey(message);
			this.notifier.showError(
				problem
					? this.transloco.translate(problem.key, problem.params)
					: (cashShortWords(error, (key, values) => this.transloco.translate(key, values)) ?? message),
			);
		} finally {
			this.busy.set(false);
		}
	}

	/**
	 * Where the return's refund is planned: with the table, each rupee row's pick (the wallet's request with it, and the
	 * return's Refund to reading the wallet when a row picked it); without one, the choice under it.
	 */
	private refundPlan(): Pick<ReturnStart, 'refundTo' | 'buyerAsked' | 'refundWays'> {
		if (!this.returnTable()) {
			const refundTo = this.refundTo();
			return {
				refundTo,
				buyerAsked: refundTo === 'wallet' ? buyerAskedWrite(this.askedHow(), this.askedWords()) : null,
			};
		}
		const wallet = this.walletRow()?.way;
		return {
			refundTo: wallet ? 'wallet' : 'original_payment',
			buyerAsked: wallet?.how === 'wallet' ? wallet.buyerAsked : null,
			refundWays: this.rowWays().map(({ row, choice }) => wayPlan(row.paymentId, row.own as OwnWay, choice)),
		};
	}

	/** B2: Start the return; the return's page takes it from there. */
	start(): Promise<void> {
		return this.run(async () => {
			const lines = Object.entries(this.quantities()).map(([lineId, quantity]) => ({ lineId, quantity }));
			const created = await firstValueFrom(
				this.gateway.start(this.orderId(), {
					lines,
					reason: this.reason(),
					how: this.how(),
					...this.refundPlan(),
					note: this.note(),
					shipmentId: this.fromParcel()?.shipmentId ?? null,
				}),
			);
			await this.queryClient.invalidateQueries({ queryKey: RETURN_KEYS.view(this.orderId()) });
			this.notifier.showSuccess(this.transloco.translate('ret_started', { number: created.number }));
			await this.router.navigate(['/accounts/returns', created.id]);
		});
	}

	/** B10: Save draft opens the credit note to check and issue. */
	adjust(): Promise<void> {
		return this.run(async () => {
			const lines = Object.entries(this.lowerBy()).map(([lineId, lowerByINR]) => ({ lineId, lowerByINR }));
			const refundTo = this.refundTo() === 'customer_account' ? 'customer_account' : 'original_payment';
			const draft = await firstValueFrom(
				this.gateway.priceAdjustment(this.orderId(), {
					lines,
					reason: this.transloco.translate(this.adjustmentReason()),
					refundTo,
				}),
			);
			await this.router.navigate(['/accounts/credit-notes', draft.id]);
		});
	}

	/** B11: the parcel came back; its credit note draft opens. */
	undelivered(shipmentId: string): Promise<void> {
		return this.run(async () => {
			const draft = await firstValueFrom(this.gateway.undelivered(this.orderId(), shipmentId));
			await this.router.navigate(['/accounts/credit-notes', draft.id]);
		});
	}
}
