import { Component, computed, inject, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { Select2, type Select2Data, Select2OptionDirective, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { giftCardBound, type RefundRowChoice, rupeeChosen } from '@core/accounts/refund-choice';
import {
	goneBack,
	happenedRows,
	refundAlert,
	rowResults,
	stillOpen,
	wentThrough,
	type HappenedRow,
} from '@core/accounts/refund-result';
import { promoHappened, refundTableOf, tableWays } from '@core/accounts/refund-table';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { invoicesAfter, planSetOff, type SetOffPlan } from '@core/accounts/set-off';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { dayMonth } from '@core/gift-cards/gift-card-words';
import { money } from '@core/orders/order-format';
import { orderProblem, orderRefusal } from '@core/orders/order-refusal';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { mayChangeFeatures } from '@core/orders/tax-invoices-off';
import { rupees, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { emailWent } from './order-history-words';
import { OrderShipEarly } from './order-ship-early';
import { readPayingLedgers, type NoCash, type NoLedgers } from '../../accounts/cash-bank-ledgers';
import { RefundByHandPopup } from '../../accounts/refund-by-hand-popup';
import { RefundWaysTable } from '../../accounts/refund-ways-table';
import { SetOffChoice } from '../../accounts/set-off-choice';

import type {
	AdminOrderDetail,
	AllowedNextStatus,
	Ledger,
	OrderHistoryEntry,
	ParcelPiece,
	RefundHowWrite,
	RefundVoucher,
	RefundVoucherView,
	SetOffView,
	Shipment,
	ShippedWrite,
	StatusChangeWrite,
} from '@saha-textile/contracts';

/** OD11: one line of the pieces table — on the order, in earlier parcels, and what is still here to send. */
export interface PieceRow {
	lineId: string;
	title: string;
	sku: string;
	imageUrl: string | null;
	onOrder: number;
	earlier: number;
	left: number;
	/** What the line charged for each piece (Q2: the value of pieces cancelled). */
	unitINR: number;
}

/** A parcel's short name on buttons: `ST-2611-482190/P2` → `P2`. */
export const parcelShort = (number: string): string => number.slice(number.lastIndexOf('/') + 1);

/** A parcel's own status; parcels saved before OD11 have none and read from their delivery day. */
export const parcelStatusOf = (parcel: Pick<Shipment, 'status' | 'deliveredOn'>): NonNullable<Shipment['status']> =>
	parcel.status ?? (parcel.deliveredOn ? 'delivered' : 'shipped');

/** Still with the courier: neither delivered, nor come back, nor lost. */
export const parcelOnWay = (parcel: Pick<Shipment, 'status' | 'deliveredOn'>): boolean => {
	const at = parcelStatusOf(parcel);
	return at === 'shipped' || at === 'out_for_delivery';
};

/** The theme's pill for a parcel's status: Delivered its own, come back or lost as Cancelled, on its way as Shipped. */
export const parcelPill = (parcel: Pick<Shipment, 'status' | 'deliveredOn'>): string => {
	const at = parcelStatusOf(parcel);
	return at === 'delivered' ? 'delivered' : at === 'returned' || at === 'lost' ? 'cancelled' : 'completed';
};

/** The status step refuses a cancel once the tax invoice is made; Cancel and refund does it with the credit note. */
const CREDIT_NOTE = 'cancelNeedsCreditNote';
/** The server's two refusals of a step asked from a status the order, or the parcel, has left (owner, 23 Dec 2026). */
const MOVED_ON: readonly string[] = ['order_status_changed', 'parcel_status_changed'];
/** The order was saved by someone else while its status stayed: read again, the pick kept. */
const CHANGED = 'stale_revision';
/** A greyed step's row takes no pointer (Bootstrap's own utility), so the theme never paints it as the one under it. */
const GREYED_ROW = 'pe-none';

/** The parcel's courier boxes, by the parcel's own field names. */
const COURIER_BOXES = ['courierName', 'trackingNumber', 'trackingUrl'] as const;

/** What a dropdown row carries beside its name: the small second line, and whether the step is greyed. */
interface StepNote {
	blocked: boolean;
	note: string | null;
}

/**
 * Update status (brief st01–st05, concern K4): only the next steps this order can take are offered;
 * blocked ones stay in the list with their reason. Shipped asks for the courier and tracking number
 * (a connected courier is shown but off until one exists), Delivered for the date and an optional
 * proof, Cancelled for a reason. The last line says what the customer will be told.
 *
 * Owner, 23 Dec 2026: the steps are the admin's theme dropdown, a step that can't be taken greyed with its reason as
 * a small second line, nothing picked when it opens. The pop-up reads the order again from the server when it opens,
 * sends the status it shows with every step (`from`), and when the server answers that the order moved on it says
 * so, reads the order again and shows its steps anew; the page behind reads the order again when it closes.
 */
@Component({
	selector: 'app-order-status-popup',
	templateUrl: './order-status-popup.html',
	imports: [
		FormsModule,
		TranslocoModule,
		Select2,
		Select2OptionDirective,
		DateBox,
		OrderShipEarly,
		NumberDirective,
		SetOffChoice,
		TitleCaseDirective,
		RefundWaysTable,
	],
})
export class OrderStatusPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(OrdersGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly refunds = inject(RefundVouchersGateway);
	private readonly ledgerGateway = inject(LedgerGateway);
	private readonly router = inject(Router);
	private readonly modals = inject(NgbModal);
	private readonly auth = inject(AuthStore);

	readonly detail = signal<AdminOrderDetail | null>(null);
	readonly options = computed<readonly AllowedNextStatus[]>(() => this.detail()?.allowedNext ?? []);
	readonly to = signal<AllowedNextStatus['to'] | null>(null);
	readonly chosen = computed(() => this.options().find((option) => option.to === this.to()) ?? null);
	/**
	 * OS-04: an order whose tax invoice is made is cancelled with Cancel and refund, which makes the credit note. The
	 * status step itself refuses that cancel (`cancelNeedsCreditNote`), so Cancelled stays choosable here and is saved
	 * through Cancel and refund, also when nothing was paid (an order on credit).
	 */
	readonly viaCreditNote = computed(
		() => this.mode() === 'status' && this.chosen()?.to === 'cancelled' && this.chosen()?.reason === CREDIT_NOTE,
	);
	/** A step the order can take: allowed by the server, or the cancel that goes through its credit note. */
	private reachable(option: AllowedNextStatus): boolean {
		return option.allowed || (option.to === 'cancelled' && option.reason === CREDIT_NOTE);
	}
	/**
	 * A step the person may make: they hold the permission the server sent with it; a cancel that gives money back, or
	 * makes a credit note, is saved through Cancel and refund, which also asks Refund › Action.
	 */
	private mayTake(option: AllowedNextStatus): boolean {
		const held = this.auth.permissions();
		if (option.permission && !held.includes(option.permission)) return false;
		const refunds = option.to === 'cancelled' && (this.refunding().paidINR > 0 || option.reason === CREDIT_NOTE);
		return !refunds || held.includes('refund.action');
	}
	/** A choice the person can pick: a step the order can take and they may make. */
	choosable(option: AllowedNextStatus): boolean {
		return this.reachable(option) && this.mayTake(option);
	}
	/** The order is being read again: when the pop-up opens, and after a step the server refused as out of date. */
	readonly reading = signal(false);
	/** The order was found changed since the page read it: the page behind reads it again when the pop-up closes. */
	readonly moved = signal(false);
	/** The order (and parcel) this pop-up is about, for reading them again. */
	private orderId = '';
	private parcelId = '';
	readonly comment = signal('');
	readonly courierName = signal('');
	readonly trackingNumber = signal('');
	readonly trackingUrl = signal('');
	/** The parcel's own days: each box starts on today by the API's clock and keeps to the days that work (Q0). */
	readonly shippedOn = signal('');
	readonly deliveredOn = signal('');
	/** The day boxes on the screen: Shipped on, with the shipping bill's day for goods going abroad, or Delivered on. */
	private readonly dayBoxes = viewChildren(DateBox);
	readonly receivedBy = signal('');
	readonly podReference = signal('');
	readonly cancelReason = signal<NonNullable<StatusChangeWrite['cancel']>['reason']>('customerAsked');
	readonly cancelNote = signal('');
	/**
	 * C1: a paid order not yet invoiced gives its money back with a refund voucher. Brief "Refunds, fees and draft entries"
	 * §1 (R1–R4, 18 Dec 2026): each rupee payment its own way for its own share, unless "Change" in its row picks a bank
	 * transfer, cash, or the buyer's shop wallet because the buyer asked (owner, 7 Dec 2026). By payment.
	 */
	readonly rowChoices = signal<Readonly<Record<string, RefundRowChoice>>>({});
	/** The ledgers money paid back by hand leaves from: cash ledgers for cash, our bank accounts for the others. */
	readonly cashLedgers = signal<Ledger[]>([]);
	readonly bankLedgers = signal<Ledger[]>([]);
	/** Why a way back has no account to pay from, once they were read. */
	readonly noLedgers = signal<NoLedgers | null>(null);
	readonly noCash = signal<NoCash | null>(null);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	/** Read when it is used: the page may stay open past midnight. */
	get today(): string {
		return todayInIndia();
	}
	readonly rupees = rupees;
	/**
	 * OD11 (brief approved 28 Nov): `status` moves the order; `parcel` sends another parcel once it has shipped;
	 * `updateParcel` moves one parcel on and corrects its courier, number and link. The same fields serve all three.
	 */
	readonly mode = signal<'status' | 'parcel' | 'updateParcel' | 'cancelPieces'>('status');
	readonly parcel = signal<Shipment | null>(null);
	/** What a parcel moves to; null = its status stays (a correction only). */
	readonly parcelTo = signal<'out_for_delivery' | 'delivered' | null>(null);
	/** Pieces in this parcel, by line: every piece still here by default (one parcel). */
	readonly counts = signal<Readonly<Record<string, number>>>({});
	readonly extraINR = signal(0);

	/** Every line a parcel can hold, with what earlier parcels took and what is left. */
	readonly pieceRows = computed<PieceRow[]>(() => {
		const detail = this.detail();
		const left = detail?.parcels?.leftByLine ?? {};
		const lines = detail?.order.lines ?? [];
		const cancelling = this.mode() === 'cancelPieces';
		return lines.flatMap((line) => {
			if (!line.lineId || line.role === 'bundle') return [];
			// A piece of a set, or a line with pieces under it, is cancelled with its set, never alone (review A11).
			if (cancelling && (!!line.parentLineId || lines.some((child) => child.parentLineId === line.lineId)))
				return [];
			// Pieces left out on a stock-out note go in no parcel, and their money was settled there.
			const onOrder = line.quantity - (line.leftOut ?? []).reduce((sum, piece) => sum + piece.quantity, 0);
			if (!onOrder) return [];
			const here = left[line.lineId] ?? (detail?.shipments.length ? 0 : onOrder);
			return [
				{
					lineId: line.lineId,
					title: line.title['en'] ?? line.sku,
					sku: line.sku,
					imageUrl: line.imageUrl ?? null,
					onOrder,
					earlier: onOrder - here,
					left: here,
					// What the buyer paid for each: the line's share after its coupon (review A2).
					unitINR: (line.lineTotalINR - (line.couponINR ?? 0)) / line.quantity,
				},
			];
		});
	});
	/** Pieces of a line going in this parcel: what was typed, kept between 0 and what is left; all of it by default. */
	private countOf(row: PieceRow): number {
		return Math.min(row.left, Math.max(0, Math.floor(Number(this.counts()[row.lineId] ?? row.left)) || 0));
	}
	readonly pieces = computed<ParcelPiece[]>(() =>
		this.pieceRows().flatMap((row) => {
			const quantity = this.countOf(row);
			return quantity ? [{ lineId: row.lineId, quantity }] : [];
		}),
	);
	readonly parcelItems = computed(() => this.pieces().reduce((sum, piece) => sum + piece.quantity, 0));
	/** Some pieces still here were left out: this parcel splits the order. */
	readonly split = computed(() => this.parcelItems() < this.pieceRows().reduce((sum, row) => sum + row.left, 0));
	readonly shipping = computed(
		() => this.mode() === 'parcel' || (this.mode() === 'status' && this.chosen()?.to === 'shipped'),
	);
	/**
	 * Decision 7 (locations and money brief §6): a parcel going abroad while export is on leaves with its shipping bill
	 * and the port it left from (the Export block); never shown while export is off.
	 */
	readonly exporting = computed(() => this.shipping() && !!this.detail()?.exportShipment);
	readonly billNumber = signal('');
	readonly billDate = signal('');
	readonly portCode = signal('');
	/** The pieces table: shipping a parcel, or cancelling pieces still at the shop (Q2). */
	readonly choosingPieces = computed(() => this.shipping() || this.mode() === 'cancelPieces');
	/** The cancel reason and note: cancelling the order, or pieces still at the shop. */
	readonly cancelling = computed(
		() => this.mode() === 'cancelPieces' || (this.mode() === 'status' && this.chosen()?.to === 'cancelled'),
	);
	/** Q2: what the pieces being cancelled were charged, at their line's price each. */
	readonly piecesValue = computed(() =>
		this.pieceRows().reduce((sum, row) => sum + row.unitINR * this.countOf(row), 0),
	);
	/**
	 * Delivery charges brief SC6 (approved 30 Nov): cancelling every piece still waiting means the next parcel never
	 * leaves, so a split's extra charge not billed yet is dropped, named after the parcel it was for (P1's charge is
	 * for parcel 2).
	 */
	readonly droppedExtra = computed(() => {
		const detail = this.detail();
		if (this.mode() !== 'cancelPieces' || !detail) return [];
		const waiting = Object.values(detail.parcels?.leftByLine ?? {}).reduce((sum, left) => sum + left, 0);
		if (!this.parcelItems() || this.parcelItems() < waiting) return [];
		return detail.shipments.flatMap((shipment, index) =>
			shipment.extraDeliveryINR > 0 && !shipment.extraBilledBy
				? [{ parcel: index + 2, amountINR: shipment.extraDeliveryINR }]
				: [],
		);
	});
	/**
	 * Delivery charges brief SC5 (approved 30 Nov, Q1 A): sending the parcel a split's extra charge was for while that
	 * charge is unpaid needs one tick; it stays due. Its payment link, when one is open, is named by the day it went.
	 */
	readonly unpaidExtra = computed(() => {
		const detail = this.detail();
		if (this.mode() !== 'parcel' || !detail) return null;
		const extra = detail.shipments.reduce(
			(sum, shipment) => sum + (shipment.extraBilledBy ? 0 : shipment.extraDeliveryINR),
			0,
		);
		const amountINR = Math.min(extra, detail.order.balance?.dueINR ?? 0);
		if (amountINR <= 0) return null;
		const link = detail.requests.find((request) => request.status === 'active');
		return { amountINR, linkOn: link ? shortDate(link.createdAt) : null };
	});
	readonly sendAnyway = signal(false);
	/** What comes back: the pieces, and of a dropped extra charge what was paid of it (the charge is paid last). */
	readonly backValue = computed(() => {
		const dropped = this.droppedExtra().reduce((sum, extra) => sum + extra.amountINR, 0);
		const due = this.detail()?.order.balance?.dueINR ?? 0;
		return this.piecesValue() + Math.max(0, dropped - due);
	});
	readonly delivering = computed(() =>
		this.mode() === 'updateParcel'
			? this.parcelTo() === 'delivered'
			: this.mode() === 'status' && this.chosen()?.to === 'delivered',
	);

	/** Items in the parcel being updated. */
	readonly parcelItemsOf = computed(() => {
		const parcel = this.parcel();
		return (parcel && this.detail()?.parcels?.itemsByShipment[parcel.id]) || 0;
	});
	/** The next parcel's short name: P2 after P1. */
	readonly nextParcel = computed(() => `P${(this.detail()?.shipments.length ?? 0) + 1}`);

	setCount(lineId: string, value: unknown): void {
		this.counts.set({ ...this.counts(), [lineId]: Number(value) });
	}

	/** A4: Out for delivery from staff follows the setting "only from a connected courier". */
	readonly outForDeliveryBlocked = computed(
		() =>
			this.detail()?.allowedNext.find((option) => option.to === 'out_for_delivery')?.reason === 'onlyFromCourier',
	);
	/** The small second line of a step: why it can't be taken, or a hint about a step that can. */
	private noteOf(option: AllowedNextStatus): StepNote {
		if (this.reachable(option) && !this.mayTake(option))
			return { blocked: true, note: this.t('ord_problem_status_step_not_allowed') };
		// Owner, 23 Dec 2026: Tax invoices switched off. The words name Settings › Features for a person who may switch
		// it on, and say to ask an Administrator for one who may not.
		if (option.reason === 'taxInvoicesOff')
			return {
				blocked: true,
				note: this.t(
					mayChangeFeatures(this.auth.permissions())
						? 'ord_block_taxInvoicesOff'
						: 'ord_block_taxInvoicesOff_ask',
				),
			};
		if (option.reason) return { blocked: !this.reachable(option), note: this.t(`ord_block_${option.reason}`) };
		return { blocked: false, note: this.hintFor(option) };
	}

	/** The grey words under a step that can be taken, if any. */
	private hintFor(option: AllowedNextStatus): string | null {
		if (option.warning) return this.t(`ord_block_${option.warning}`);
		if (option.to === 'cancelled') return this.cancelHint();
		const parcel = option.to === 'delivered' ? this.deliversParcel() : null;
		return parcel ? this.t('ord_hint_delivers_parcel', { parcel }) : null;
	}

	/**
	 * Owner, 23 Dec 2026: the steps as the admin's theme dropdown, in the server's order. A step that can't be taken is
	 * disabled and greyed, with its reason as a small second line.
	 */
	readonly statusData = computed<Select2Data>(() =>
		this.options().map((option) => {
			const data = this.noteOf(option);
			return {
				value: option.to,
				label: this.t(`ord_status_${option.to}`),
				disabled: data.blocked,
				classes: data.blocked ? GREYED_ROW : '',
				data,
			};
		}),
	);

	/** The step picked in the dropdown; a greyed step can't be picked there, and is never taken from here either. */
	pickStatus(event: Select2UpdateEvent): void {
		const picked = this.options().find((option) => option.to === event.value);
		this.to.set(picked && this.choosable(picked) ? picked.to : null);
	}

	/** A4: the parcel's own next steps as the theme dropdown; cleared, the parcel's status stays (a correction only). */
	readonly parcelData = computed<Select2Data>(() =>
		this.parcelOptions().map((option) => ({
			value: option.to,
			label: this.t(`ord_status_${option.to}`),
			disabled: !option.allowed,
			classes: option.allowed ? '' : GREYED_ROW,
			data: {
				blocked: !option.allowed,
				note: option.allowed ? null : this.t('ord_block_onlyFromCourier'),
			} satisfies StepNote,
		})),
	);

	pickParcelTo(event: Select2UpdateEvent): void {
		this.parcelTo.set(
			this.parcelOptions().find((option) => option.allowed && option.to === event.value)?.to ?? null,
		);
	}

	/** A4: the parcel's own next steps (it only moves forward). */
	readonly parcelOptions = computed(() => {
		const parcel = this.parcel();
		if (!parcel) return [];
		const at = parcelStatusOf(parcel);
		return [
			...(at === 'shipped' ? [{ to: 'out_for_delivery' as const, allowed: !this.outForDeliveryBlocked() }] : []),
			...(parcelOnWay(parcel) ? [{ to: 'delivered' as const, allowed: true }] : []),
		];
	});
	/** A7: Delivered for the whole order with one parcel still out marks that parcel delivered too. */
	readonly deliversParcel = computed(() => {
		const open = (this.detail()?.shipments ?? []).filter((s) => parcelOnWay(s));
		const [only, ...more] = open;
		return only && !more.length ? parcelShort(only.number) : null;
	});

	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	/** The last line: what the customer is told for the chosen step (st01–st04). */
	readonly toldLine = computed(() => {
		// Q2: cancelling pieces tells the customer through the refund, never through a status message.
		if (this.mode() === 'cancelPieces') return null;
		const progress = this.detail()?.parcels;
		const total = progress?.orderItems ?? this.parcelItems();
		if (this.mode() === 'updateParcel') {
			if (this.parcelTo() !== 'delivered') return null;
			const parcel = this.parcel();
			const count = (parcel && progress?.itemsByShipment[parcel.id]) || 0;
			return this.t(count === 1 ? 'ord_told_parcel_delivered_one' : 'ord_told_parcel_delivered', {
				count,
				done: (progress?.deliveredItems ?? 0) + count,
				total,
			});
		}
		if (this.shipping()) {
			const shippedBefore = progress?.shippedItems ?? 0;
			const done = shippedBefore + this.parcelItems();
			if (shippedBefore > 0)
				return this.t(this.parcelItems() === 1 ? 'ord_told_parcel_more_one' : 'ord_told_parcel_more', {
					count: this.parcelItems(),
					done,
					total,
				});
			if (this.split()) return this.t('ord_told_parcel_first', { done, total });
			return this.t('ord_told_shipped');
		}
		const chosen = this.chosen();
		if (!chosen) {
			// st02: Packed waits for the invoice address; OD11: Delivered waits for parcels.
			const reasons = this.options().map((option) => option.reason);
			if (reasons.includes('addInvoiceAddressFirst')) return this.t('ord_told_add_invoice_first');
			if (reasons.includes('piecesNotShipped')) return this.t('ord_told_pieces_waiting');
			if (reasons.includes('parcelsNotDelivered')) return this.t('ord_told_parcels_each');
			return null;
		}
		if (chosen.to === 'cancelled') return null;
		if (chosen.to === 'delivered')
			return this.t(this.detail()?.shipments.length ? 'ord_told_delivered_all' : 'ord_told_delivered', { total });
		return this.t('ord_told_nothing_for', { status: this.t(`ord_status_${chosen.to}`) });
	});

	/** st01: on an order still before Packed, the Cancelled choice says until when it stays open. */
	readonly cancelHint = computed(() => {
		const status = this.detail()?.order.status;
		return status === 'placed' || status === 'processing' ? this.t('ord_hint_cancel_until_packed') : null;
	});

	/** st05: what cancelling does — the refund, the stock and what the customer is told. */
	readonly cancelView = computed(() => {
		const detail = this.detail();
		if (!detail || this.chosen()?.to !== 'cancelled') return null;
		const received = detail.payments.filter((payment) => payment.state === 'received');
		const paidINR = Math.round(received.reduce((sum, payment) => sum + payment.amountINR, 0) * 100) / 100;
		const viaGateway = received.some((payment) => payment.method === 'gateway');
		const pieces = detail.order.lines.reduce((sum, line) => sum + line.quantity, 0);
		const amount = rupees(paidINR);
		const wallet = this.walletRefund();
		return {
			refund:
				paidINR > 0
					? this.t(viaGateway ? 'ord_cancel_refund_gateway' : 'ord_cancel_refund_manual', { amount })
					: null,
			stock: this.t(
				pieces === 1
					? 'ord_cancel_stock_one'
					: pieces === 2
						? 'ord_cancel_stock_two'
						: 'ord_cancel_stock_other',
				{ count: pieces },
			),
			told: this.t(paidINR > 0 ? 'ord_cancel_told_refund' : 'ord_cancel_told_plain'),
			// OS-04: the tax invoice is made, so the cancel makes its credit note.
			creditNote: this.viaCreditNote(),
			button: this.settingOff()
				? this.t(this.setOffPlan().restINR > 0 ? 'so_cancel_button_rest' : 'so_cancel_button', {
						off: rupees(this.setOffPlan().offINR),
						rest: rupees(this.setOffPlan().restINR),
					})
				: paidINR > 0
					? this.t(
							wallet?.only || this.toWalletAsked()
								? 'ord_cancel_and_refund_wallet'
								: 'ord_cancel_and_refund',
							{
								// W9: a refund all to the wallet names what reaches it, the mark-up included when it goes back.
								amount: rupees(
									wallet?.only
										? wallet.backINR
										: this.toWalletAsked()
											? this.toWalletAskedINR()
											: paidINR,
								),
							},
						)
					: this.t(this.viaCreditNote() ? 'ord_cancel_credit_note_button' : 'ord_cancel_the_order'),
		};
	});
	/** C1: the received payments with a receipt, the ones a refund gives back. */
	private readonly paidWithReceipt = computed(() =>
		(this.detail()?.payments ?? []).filter((p) => p.state === 'received' && p.amountINR > 0 && !!p.receiptNumber),
	);
	/** C1: the received payments with their receipts, and what they add up to. */
	readonly refunding = computed(() => {
		const paid = this.paidWithReceipt();
		const paidINR = sumINR(paid);
		return { paidINR, amount: rupees(paidINR), receipts: paid.map((p) => p.receiptNumber).join(', ') };
	});
	/**
	 * "Paid": each way the order was paid, as the refund gives it back (picture a1): "₹1,750 · Gift card balance + ₹500 ·
	 * Online", each rupee payment by its own way ("₹1,000 · UPI"), PayPal money as "£106.00 by PayPal".
	 */
	readonly paidText = computed(() => {
		const paid = this.paidWithReceipt();
		const cardINR = sumINR(paid.filter(giftCardBound));
		const pp = this.walletRefund()?.paypal;
		return [
			cardINR > 0 ? this.t('rf_paid_gift_card', { amount: rupees(cardINR) }) : '',
			...paid
				.filter((p) => rupeeChosen(p) || p.method === 'wallet')
				.map((p) => `${rupees(p.amountINR)} · ${this.t(`ord_method_${p.method}`)}`),
			pp ? this.t('rf_paid_paypal', { amount: money(pp.paid, pp.currency) }) : '',
		]
			.filter(Boolean)
			.join(' + ');
	});
	/** Some rupee money whose way back is chosen below; none when gift cards, PayPal or the wallet paid all of it. */
	readonly rupeeShown = computed(() => this.paidWithReceipt().some(rupeeChosen));
	/**
	 * Brief "Gift cards" A3 (approved 7 Dec 2026): a gift card payment's share comes back to the cards it was drawn from,
	 * as new lots, each usable until the card's own expiry or 90 days after the refund, whichever is later. What the gift
	 * cards get back: all they paid, or, cancelling pieces, their share of the pieces' value as the order was paid. Round
	 * 10: less any promotional money, which makes no lot (the refund table's kept rows); `keptINR` and the cards it was
	 * on say what does not go back.
	 */
	readonly giftCardRefund = computed(() => {
		const paid = this.paidWithReceipt();
		const cards = paid.filter(giftCardBound);
		const table = this.refundTable();
		if (!table || !cards.length) return null;
		const all = sumINR(paid);
		const base = this.mode() === 'cancelPieces' ? this.backValue() : all;
		const share = Math.round((base * sumINR(cards) * 100) / all);
		// B10-PROMO: the order's own promotional money is not the gift card payment's; its rows are left out here.
		const kept = table.rows.flatMap((row) => (row.kept && !row.promo ? [row.kept] : []));
		const keptPaise = kept.reduce((sum, k) => sum + Math.round(k.amountINR * 100), 0);
		return {
			backINR: (share - keptPaise) / 100,
			keptINR: keptPaise / 100,
			cards: kept.map((k) => k.cards).join(', '),
		};
	});
	/**
	 * Owner, 12 Dec 2026 (option B, the table of brief "Gift cards" A3): the refund split the way the order was paid, one row
	 * per way. A gift card's share goes back to its card with the date the server gave and why; the rupee money's row holds
	 * its choice; PayPal money and the wallet's own share go to the customer's wallet, the PayPal mark-up on top unless the
	 * customer asked to cancel. Cancelling pieces gives back their share; a set-off takes its part first.
	 */
	readonly refundTable = computed(() =>
		refundTableOf({
			payments: this.paidWithReceipt(),
			partINR: this.mode() === 'cancelPieces' ? this.backValue() : null,
			offINR: this.settingOff() ? this.setOffPlan().offINR : 0,
			lots: this.detail()?.giftCardRefunds,
			markup: {
				percent: this.detail()?.order.currencyRecord?.markupPercent ?? 0,
				ours: this.cancelReason() !== 'customerAsked',
			},
			paypalNotes: this.paypalNotes(),
			// B10-PROMO screens: the order's promotional gift card money goes back to its card on a whole cancel.
			promo: { draws: this.detail()?.order.giftCardDiscounts ?? [], today: this.today },
			t: this.t,
			money: rupees,
		}),
	);
	/**
	 * B10-PROMO screens (proposal, 23 Dec 2026): what Cancel and refund does with the order's promotional gift card money,
	 * card by card: back as promotional balance until the promotion's date, or, its promotion ended, not given back.
	 */
	readonly promoChanges = computed(() =>
		(this.refundTable()?.rows ?? []).flatMap((row) =>
			row.promo
				? [
						row.kept
							? this.t('rf_change_gift_card_kept', {
									amount: rupees(row.kept.amountINR),
									cards: row.promo.last4,
								})
							: this.t('rf_change_promo_back', {
									amount: rupees(row.backINR),
									cards: row.promo.last4,
									date: dayMonth(row.promo.until, true),
								}),
					]
				: [],
		),
	);
	/** Picture a5: the PayPal row's rupee value at the order's rate, and its mark-up given back or kept. */
	private readonly paypalNotes = computed(() => {
		const w = this.walletRefund();
		if (!w?.paypal) return [];
		const pp = w.paypal;
		return [
			`${this.t('rf_wallet_value')} (${this.t('rf_wallet_value_rate', {
				amount: money(pp.amount, pp.currency),
				unit: this.unitOf(pp.currency),
				rate: rupees(pp.rate),
			})})`,
			`${this.t(w.ours ? 'rf_markup_back' : 'rf_markup_kept', { percent: w.percent })} · ${this.t(
				w.ours ? 'rf_markup_ours' : 'rf_markup_asked',
			)}`,
		];
	});
	/** Each rupee row (a payment with something to give back) with its instruction as it stands; null while not ready. */
	private readonly rowWays = computed(() =>
		tableWays(this.refundTable(), this.rowChoices(), { cash: this.cashLedgers(), bank: this.bankLedgers() }),
	);
	/** C1 applies when the order is being cancelled with money to give back. */
	readonly refundsOnCancel = computed(() => this.cancelling() && this.refunding().paidINR > 0);
	/** Owner, 7 Dec 2026: what the choices give back, "Refund ₹4,725.00" (the pieces' value when cancelling pieces). */
	readonly refundAmount = computed(() =>
		this.mode() === 'cancelPieces' ? rupees(this.backValue()) : this.refunding().amount,
	);
	/** The wallet is offered for rupee money only to an order with a customer account to hold it. */
	readonly walletAskable = computed(() => {
		const buyer = this.detail()?.order.buyer;
		return !!(buyer?.kind === 'business' ? buyer.businessId : buyer?.customerId);
	});
	/** Some rupee money goes to the wallet too, because the buyer asked. */
	readonly toWalletAsked = computed(() => this.rowWays().some(({ choice }) => choice.how === 'wallet'));
	/**
	 * What reaches the wallet: any PayPal or wallet share (its mark-up included), and the rupee rows the buyer asked to
	 * have in the wallet; a gift card share still goes back to its cards.
	 */
	readonly toWalletAskedINR = computed(() => {
		const asked = this.rowWays()
			.filter(({ choice }) => choice.how === 'wallet')
			.reduce((sum, { row }) => sum + Math.round(row.backINR * 100), 0);
		return (asked + Math.round((this.walletRefund()?.backINR ?? 0) * 100)) / 100;
	});
	/** "What this changes" › Payment: a gateway refund, money paid back by hand or on the card machine, or both. */
	readonly paymentLines = computed(() => {
		const ways = this.rowWays().map(({ choice }) => choice.how);
		return [
			...(ways.includes('gateway') ? ['rf_change_payment_gateway'] : []),
			...(ways.some((how) => how !== 'gateway' && how !== 'wallet') ? ['rf_change_payment_by_hand'] : []),
		];
	});
	/** The customer's wallet gets money: all of what isn't gift card money, or the rupee money too at the buyer's request. */
	readonly toWalletLine = computed(() => !!this.walletRefund() || this.toWalletAsked());
	/** Everything goes to the wallet: the voucher and the email say so. */
	readonly allToWallet = computed(() => this.toWalletLine() && !this.paymentLines().length);
	/**
	 * Wallet brief W24 (approved 30 Nov): a business account's unpaid invoices that Cancel and refund can set the paid
	 * money off against, read when the popup opens. Only the whole order's cancel offers it, never cancelled pieces.
	 */
	readonly setOffView = signal<SetOffView | null>(null);
	readonly setOffPick = signal(true);
	readonly setOffShown = computed(
		// A set-off is worked out on the order's payments; after the invoice the money goes back from the credit note.
		() =>
			this.mode() === 'status' &&
			this.refundsOnCancel() &&
			!this.viaCreditNote() &&
			(this.setOffView()?.rows.length ?? 0) > 0,
	);
	/** Set-off is chosen and allowed (a PayPal refund's is greyed until Settings › Features turns it on). */
	readonly settingOff = computed(() => this.setOffShown() && !this.setOffView()?.blocked && this.setOffPick());
	readonly setOffPlan = computed<SetOffPlan>(() => {
		const view = this.setOffView();
		return view ? planSetOff(view, this.refunding().paidINR) : { offINR: 0, restINR: 0, shares: [] };
	});
	/** The usual ways back show unless all of it is set off. */
	readonly payoutShown = computed(() => !this.settingOff() || this.setOffPlan().restINR > 0);
	readonly setOffInvoices = computed(() =>
		invoicesAfter(this.setOffPlan(), (key, params) => this.t(key, params), rupees),
	);
	/**
	 * Wallet brief W9 (version 4, approved 30 Nov): what goes back to the customer's wallet (a PayPal payment, or the
	 * wallet's own share). The PayPal part is its rupee value at the order's own rate; the 6% PayPal mark-up that was in
	 * its price goes back too unless the customer asked to cancel (CA A2.10). Cancelling waiting pieces gives back their
	 * value, shared between the payments as the order was paid. `only` when every payment goes to the wallet.
	 */
	readonly walletRefund = computed(() => {
		const detail = this.detail();
		const paid = this.paidWithReceipt();
		const paypalPays = paid.filter((p) => p.method === 'gateway' && p.gateway?.id === 'paypal');
		const paypal = sumINR(paypalPays);
		const wallet = sumINR(paid.filter((p) => p.method === 'wallet'));
		if (!detail || paypal + wallet <= 0) return null;
		const all = sumINR(paid);
		const base = this.mode() === 'cancelPieces' ? this.backValue() : all;
		const share = (part: number) => Math.round((base * part * 100) / all) / 100;
		const percent = detail.order.currencyRecord?.markupPercent ?? 0;
		const ours = this.cancelReason() !== 'customerAsked';
		const fromPaypal = share(paypal);
		const markupINR = ours ? Math.round(fromPaypal * percent) / 100 : 0;
		const paidINR = Math.round((fromPaypal + share(wallet)) * 100) / 100;
		// The PayPal part in the currency it was paid in, and the order's rate (W9: "£106.00 at £1 = ₹94.34").
		const [first] = paypalPays;
		const rate = first ? Math.round((first.amountINR / first.amount) * 100) / 100 : 0;
		return {
			percent,
			ours,
			paidINR,
			markupINR,
			backINR: Math.round((paidINR + markupINR) * 100) / 100,
			only: paypal + wallet >= all,
			paypal: first
				? {
						currency: first.currency,
						paid: paypalPays.reduce((sum, p) => sum + p.amount, 0),
						amount: Math.round((fromPaypal / rate) * 100) / 100,
						rate,
					}
				: null,
		};
	});

	/**
	 * Brief "Refunds, fees and draft entries" B7-RF3 (owner, 22 Dec 2026: "Yes, as drawn"; picture r7-rf3-result): Cancel
	 * and refund's answer while any refund in it has not gone through (the gateway refused it, or has not answered). The
	 * order is cancelled and its reason, note and comment are saved, so the popup stays open on what happened: the amber
	 * alert, each row's result, what went back and what is still due, and Close · Pay by bank transfer · Try again.
	 * When every refund went through it closes as before, with the green toast.
	 */
	readonly answer = signal<RefundVoucher[] | null>(null);
	readonly answered = computed(() => this.answer() !== null);
	/** The cancellation email went, as the order's History says once the cancel is saved. */
	readonly emailed = signal(false);
	/** The order's payments as the popup opened on them; none before it starts. */
	private readonly paidBy = computed(() => this.detail()?.payments ?? []);
	private readonly payee = computed(() => {
		const order = this.detail()?.order;
		return order?.buyer?.name ?? order?.orderNumber ?? '';
	});
	readonly alert = computed(() => {
		const answer = this.answer();
		return answer ? refundAlert(answer, this.payee(), this.t, rupees) : null;
	});
	/** The refund table as it was, with "Gone back: … Still due: …" under it once answered. */
	readonly resultTable = computed(() => {
		const table = this.refundTable();
		const answer = this.answer();
		return table && answer ? { ...table, share: goneBack(answer, this.refunding().paidINR, this.t, rupees) } : null;
	});
	readonly resultRows = computed(() => {
		const table = this.refundTable();
		const answer = this.answer();
		return table && answer ? rowResults(table, answer, this.paidBy(), this.t, rupees) : null;
	});
	/** "What happened": the order, the money and the vouchers, and the customer once the email went. */
	readonly happened = computed<HappenedRow[]>(() => [
		{ done: true, title: this.t('rf_change_order_title'), text: this.t('rf_res_order') },
		...happenedRows(this.answer() ?? [], this.paidBy(), this.t, rupees),
		...promoHappened(this.refundTable(), this.t, rupees),
		...(this.emailed()
			? [{ done: true, title: this.t('rf_change_customer_title'), text: this.t('rf_res_customer') }]
			: []),
	]);
	/** The footer's Try again and Pay by bank transfer act on the first refund not gone through. */
	readonly firstOpen = computed(() => stillOpen(this.answer() ?? [])[0] ?? null);
	/** Whether the first refund not gone through may be sent, asked again or paid by bank now, as the server says. */
	openCan(action: RefundVoucherView['actions'][number]): boolean {
		return !!(this.firstOpen() as RefundVoucherView | null)?.actions?.includes(action);
	}
	/** "Send it now", "Try again" after a refusal, "Ask the gateway again" while its answer is not known. */
	readonly openResumeWords = computed(() =>
		this.openCan('send')
			? 'rf_send_now'
			: this.firstOpen()?.status === 'failed'
				? 'rf_try_again'
				: 'rf_ask_gateway_again',
	);

	/** Reads the order once its cancel is saved: did the cancellation email go? Unknown reads as not sent. */
	private async readEmailed(orderId: string): Promise<void> {
		const after = await firstValueFrom(this.gateway.detail(orderId)).catch(() => null);
		const cancelled = (entry: OrderHistoryEntry) => entry.kind === 'status' && entry.to === 'cancelled';
		this.emailed.set(emailWent(after?.order, cancelled) === 'sent');
	}

	/** A voucher back from Try again or Pay by bank transfer; once every refund went through, the popup closes. */
	private replace(answer: readonly RefundVoucher[], done: RefundVoucher): void {
		const next = answer.map((voucher) => (voucher.id === done.id ? done : voucher));
		this.answer.set(next);
		if (next.every(wentThrough)) this.modal.close(next);
	}

	/** Close (or the ×): the order page reads the order again and says what was refused. */
	closeResult(): void {
		this.modal.close(this.answer());
	}

	/** A row's "Open RF/…": the popup closes and the voucher opens. */
	openVoucher(id: string): void {
		this.modal.close(this.answer());
		void this.router.navigate(['/accounts/refund-vouchers', id]);
	}

	/** Try again: the gateway is asked once more with the same reference, so it can't refund twice. */
	async retryOpen(): Promise<void> {
		const answer = this.answer();
		const open = this.firstOpen();
		if (!answer || !open) return;
		await this.run(async () => this.replace(answer, await firstValueFrom(this.refunds.retry(open.id))));
	}

	/** Pay by bank transfer: the refund voucher page's own popup, over this one. */
	async payByBank(): Promise<void> {
		const answer = this.answer();
		const open = this.firstOpen();
		if (!answer || !open) return;
		const popup = this.modals.open(RefundByHandPopup, { centered: true });
		await (popup.componentInstance as RefundByHandPopup).start(open.id);
		const done = (await popup.result.catch(() => null)) as RefundVoucher | null;
		if (done) this.replace(answer, done);
	}

	/** W9: "£1" beside the order's rate. */
	unitOf(currency: string): string {
		return money(1, currency).replace(/\.00$/, '');
	}

	moneyIn(amount: number, currency: string): string {
		return money(amount, currency);
	}

	/** The ledgers money paid back by hand leaves from, read once when the popup has rupee money to give back. */
	private async readLedgers(): Promise<void> {
		const { cash, bank, why, whyCash } = await readPayingLedgers(this.ledgerGateway, this.auth.permissions());
		this.bankLedgers.set(bank);
		this.cashLedgers.set(cash);
		this.noLedgers.set(why);
		this.noCash.set(whyCash);
	}

	readonly cancelReasons: ReadonlyArray<NonNullable<StatusChangeWrite['cancel']>['reason']> = [
		'customerAsked',
		'outOfStock',
		'paymentNotReceived',
		'fraudSuspected',
		'other',
	];

	/** Update status: nothing is picked when it opens (owner, 23 Dec 2026). */
	start(detail: AdminOrderDetail): void {
		this.to.set(null);
		this.begin('status', detail);
	}

	/**
	 * Every way in (owner, 23 Dec 2026): the pop-up shows the order as the page has it and reads it again from the
	 * server at once, so a tab left open shows the order's steps, parcels and pieces as they are now.
	 */
	private begin(mode: 'status' | 'parcel' | 'updateParcel' | 'cancelPieces', detail: AdminOrderDetail): void {
		this.mode.set(mode);
		this.detail.set(detail);
		this.orderId = detail.order.id;
		void this.opened();
	}

	/** What the pop-up reads when it opens: the order again, then what its payments need for a cancel. */
	private async opened(): Promise<void> {
		await this.refresh();
		const mode = this.mode();
		// The ledgers money paid back by hand leaves from: only where a cancel gives money back.
		if ((mode === 'status' || mode === 'cancelPieces') && this.rupeeShown()) void this.readLedgers();
		// W24: only a business account buys on account, so only its money can be set off.
		if (mode === 'status' && this.detail()?.order.buyer?.businessId && this.refunding().paidINR > 0)
			void this.readSetOff(this.orderId);
	}

	/**
	 * Owner, 23 Dec 2026: the order read again from the server, so a tab left open shows its steps as they are now. When
	 * it cannot be read (offline), the steps stay as the page had them; the server still refuses a step from a status
	 * the order has left.
	 */
	private async refresh(): Promise<AdminOrderDetail | null> {
		this.reading.set(true);
		const before = this.detail()?.order.revision;
		const fresh = await firstValueFrom(this.gateway.detail(this.orderId)).catch(() => null);
		if (fresh) {
			if (fresh.order.revision !== before) this.moved.set(true);
			this.detail.set(fresh);
			const parcel = fresh.shipments.find((row) => row.id === this.parcelId);
			if (parcel) this.showParcelAgain(parcel);
		}
		this.reading.set(false);
		return fresh;
	}

	/** The parcel's own courier details, as the boxes showed them before anyone typed. */
	private courier: Record<(typeof COURIER_BOXES)[number], string> = {
		courierName: '',
		trackingNumber: '',
		trackingUrl: '',
	};

	/** The parcel as read, with its own courier details in the boxes and no step picked. */
	private showParcel(parcel: Shipment): void {
		this.parcel.set(parcel);
		this.courier = {
			courierName: parcel.courierName,
			trackingNumber: parcel.trackingNumber,
			trackingUrl: parcel.trackingUrl ?? '',
		};
		for (const box of COURIER_BOXES) this[box].set(this.courier[box]);
		this.parcelTo.set(null);
	}

	/**
	 * The parcel read again: a box nobody typed in shows what is saved now, one typed in keeps its words, and the step
	 * picked stays while the parcel still offers it. A parcel no longer on its way takes no correction, so its own
	 * details stand.
	 */
	private showParcelAgain(parcel: Shipment): void {
		const typed = COURIER_BOXES.filter((box) => this[box]() !== this.courier[box]).map(
			(box) => [box, this[box]()] as const,
		);
		const to = this.parcelTo();
		this.showParcel(parcel);
		if (!parcelOnWay(parcel)) return;
		for (const [box, words] of typed) this[box].set(words);
		if (this.parcelOptions().some((option) => option.allowed && option.to === to)) this.parcelTo.set(to);
	}

	/**
	 * The server refused a step because the order is no longer as this pop-up shows it: the order is read again and its
	 * steps shown anew, and `words` say why. A status that moved on clears the pick; a save by someone else that left the
	 * status where it was keeps a pick that can still be taken. An order that can't be read again is said so instead, and
	 * the pop-up stays as it was.
	 */
	private async readAgain(clearPick: boolean, words: string): Promise<void> {
		this.moved.set(true);
		if (!(await this.refresh())) {
			this.error.set(this.t('ord_changed_unread'));
			return;
		}
		// A pick the order no longer offers, or no longer allows, is cleared too.
		const still = this.chosen();
		if (clearPick || !still || !this.choosable(still)) this.to.set(null);
		if (clearPick) this.parcelTo.set(null);
		this.error.set(words);
	}

	/** W24: without the read, Cancel and refund offers the usual ways back only. */
	private async readSetOff(orderId: string): Promise<void> {
		this.setOffView.set(await firstValueFrom(this.refunds.setOff(orderId)).catch(() => null));
	}

	/** A3: another parcel, with every piece still here filled in. */
	startParcel(detail: AdminOrderDetail): void {
		this.begin('parcel', detail);
	}

	/** A11 (Q2 B): pieces still at the shop, all of them filled in, cancelled with their money given back. */
	startCancelPieces(detail: AdminOrderDetail): void {
		this.begin('cancelPieces', detail);
	}

	/**
	 * A4: one parcel moves on, or its courier details are corrected. Nothing is picked when it opens, and the parcel is
	 * read again from the server at once (owner, 23 Dec 2026).
	 */
	startUpdateParcel(detail: AdminOrderDetail, parcel: Shipment): void {
		this.parcelId = parcel.id;
		this.showParcel(parcel);
		this.begin('updateParcel', detail);
	}

	/** The button: "Mark P2 delivered", "Mark P2 out for delivery", or Save for a correction. */
	readonly parcelButton = computed(() => {
		const parcel = this.parcel();
		const short = parcel ? parcelShort(parcel.number) : '';
		const to = this.parcelTo();
		return to ? this.t(`ord_parcel_mark_${to}`, { parcel: short }) : this.t('save');
	});

	needs(field: string): boolean {
		return this.chosen()?.needs.includes(field as never) ?? false;
	}

	/** An order whose lines carry no ids ships whole; otherwise at least one piece goes. */
	private piecesReady(): boolean {
		return !this.pieceRows().length || this.parcelItems() > 0;
	}

	/** The parcel's pop-up has something to save: a step picked, or a courier detail that differs from the parcel's. */
	private parcelChanged(): boolean {
		const parcel = this.parcel();
		return (
			this.parcelTo() !== null ||
			this.courierName().trim() !== parcel?.courierName ||
			this.trackingNumber().trim() !== parcel?.trackingNumber ||
			(this.trackingUrl().trim() || null) !== (parcel?.trackingUrl ?? null)
		);
	}

	private courierReady(): boolean {
		return !!this.courierName().trim() && !!this.trackingNumber().trim();
	}

	/** The Export block, when shown: the shipping bill's number and date, and a six-character port code. */
	private exportReady(): boolean {
		return (
			!this.exporting() ||
			(!!this.billNumber().trim() &&
				this.dayReady(this.billDate()) &&
				/^[A-Za-z0-9]{6}$/.test(this.portCode().trim()))
		);
	}

	/** A day that is picked and, as far as its box knows the limits, may be saved; the API judges it again. */
	private dayReady(day: string): boolean {
		return !!day && !this.dayBoxes().some((box) => box.invalid());
	}

	canSave(): boolean {
		if (this.busy() || this.reading()) return false;
		if (this.mode() === 'parcel')
			return (
				this.courierReady() &&
				this.dayReady(this.shippedOn()) &&
				this.piecesReady() &&
				this.exportReady() &&
				(!this.unpaidExtra() || this.sendAnyway())
			);
		if (this.mode() === 'updateParcel')
			return (
				this.courierReady() &&
				(this.parcelTo() !== 'delivered' || this.dayReady(this.deliveredOn())) &&
				// A parcel found delivered when it was read again takes no step and no correction.
				this.parcelOptions().length > 0 &&
				// Nothing is picked when it opens, so Save waits for a step or a changed courier detail.
				this.parcelChanged()
			);
		if (this.mode() === 'cancelPieces') return this.parcelItems() > 0 && this.refundReady();
		const chosen = this.chosen();
		if (!chosen || !this.choosable(chosen)) return false;
		if (chosen.to === 'shipped')
			return this.courierReady() && this.dayReady(this.shippedOn()) && this.piecesReady() && this.exportReady();
		if (chosen.to === 'delivered') return this.dayReady(this.deliveredOn());
		return this.refundReady();
	}

	/** The parcel as typed: a split names its pieces and its extra delivery charge (₹0 unless staff change it). */
	private shippedWrite(): ShippedWrite {
		const split = this.split();
		return {
			mode: 'manual',
			courierName: this.courierName().trim(),
			trackingNumber: this.trackingNumber().trim(),
			trackingUrl: this.trackingUrl().trim() || null,
			shippedOn: this.shippedOn(),
			...(split || this.mode() === 'parcel' ? { pieces: this.pieces() } : {}),
			extraDeliveryINR: split ? Math.max(0, Number(this.extraINR()) || 0) : 0,
			...(this.exporting()
				? {
						export: {
							shippingBillNumber: this.billNumber().trim(),
							shippingBillDate: this.billDate(),
							portCode: this.portCode().trim().toUpperCase(),
						},
					}
				: {}),
		};
	}

	/**
	 * Every rupee row is ready: a card machine refund has the machine's refund reference (R2), money paid by hand its
	 * ledger and reference, the wallet how the buyer asked and their words. Without rupee money there is nothing to choose.
	 */
	private refundReady(): boolean {
		if (!this.refundsOnCancel() || !this.payoutShown()) return true;
		return this.rowWays().every(({ way }) => way !== null);
	}

	private refundWrite(): RefundHowWrite {
		const payout = this.payoutWrite();
		// W24: set off what they owe; anything over goes back the usual way, which the server checks again at save.
		return this.settingOff() ? { how: 'set_off', rest: this.setOffPlan().restINR > 0 ? payout : null } : payout;
	}

	private payoutWrite(): Exclude<RefundHowWrite, { how: 'set_off' }> {
		// W9: all of it goes to the wallet; with a rupee part too, the server sends each payment where it belongs. Brief
		// "Gift cards" A3: with gift card money and no rupee money, the gift card balance is the way named.
		const rows = this.rowWays();
		if (!rows.length)
			return this.giftCardRefund()
				? ({ how: 'gift_card' } as const)
				: ({ how: 'wallet', buyerAsked: null } as const);
		// Brief "Refunds, fees and draft entries" §1: one instruction per payment (Save waits until every row is ready).
		return {
			how: 'each',
			payments: rows.map(({ row, way }) => ({ paymentId: row.paymentId, way: way as NonNullable<typeof way> })),
		};
	}

	/** OD11: another parcel, one parcel moved on or corrected, or pieces still at the shop cancelled (Q2). */
	private async saveParcel(detail: AdminOrderDetail): Promise<void> {
		const comment = this.comment().trim() || null;
		if (this.mode() === 'cancelPieces') {
			const result = await firstValueFrom(
				this.refunds.cancelWaitingPieces(detail.order.id, {
					comment,
					cancel: { reason: this.cancelReason(), note: this.cancelNote().trim() || null },
					revision: detail.order.revision,
					refund: this.refundWrite(),
					pieces: this.pieces(),
				}),
			);
			this.modal.close(result);
			return;
		}
		const parcel = this.parcel();
		const order =
			this.mode() === 'updateParcel' && parcel
				? await firstValueFrom(
						this.gateway.moveParcel(detail.order.id, parcel.id, {
							to: this.parcelTo(),
							courier: {
								courierName: this.courierName().trim(),
								trackingNumber: this.trackingNumber().trim(),
								trackingUrl: this.trackingUrl().trim() || null,
							},
							deliveredOn: this.parcelTo() === 'delivered' ? this.deliveredOn() : null,
							receivedBy: this.parcelTo() === 'delivered' ? this.receivedBy().trim() || null : null,
							podReference: null,
							comment,
							revision: detail.order.revision,
							// The parcel's status as this pop-up shows it: refused by name once the parcel has moved on.
							from: parcelStatusOf(parcel),
						}),
					)
				: await firstValueFrom(
						this.gateway.addParcel(detail.order.id, {
							shipped: this.shippedWrite(),
							comment,
							revision: detail.order.revision,
						}),
					);
		this.modal.close(order);
	}

	async save(): Promise<void> {
		const detail = this.detail();
		if (detail && this.mode() !== 'status' && this.canSave()) {
			await this.run(() => this.saveParcel(detail));
			return;
		}
		const chosen = this.chosen();
		if (!detail || !chosen || !this.canSave()) return;
		const body: StatusChangeWrite = {
			to: chosen.to,
			// The status this pop-up shows: the server refuses the step by name once the order has moved on.
			from: detail.order.status,
			comment: this.comment().trim() || null,
			shipped: chosen.to === 'shipped' ? this.shippedWrite() : null,
			delivered:
				chosen.to === 'delivered'
					? {
							deliveredOn: this.deliveredOn(),
							receivedBy: this.receivedBy().trim() || null,
							podReference: this.podReference().trim() || null,
						}
					: null,
			cancel:
				chosen.to === 'cancelled'
					? { reason: this.cancelReason(), note: this.cancelNote().trim() || null }
					: null,
			lineIds: [],
			revision: detail.order.revision,
		};
		await this.run(async () => {
			if ((this.refundsOnCancel() || this.viaCreditNote()) && body.cancel) {
				// C1: the same cancel step on the server, then each payment back with its refund voucher.
				const refund = this.refundWrite();
				const vouchers = await firstValueFrom(
					this.refunds.cancelAndRefund(detail.order.id, {
						from: body.from,
						comment: body.comment,
						cancel: body.cancel,
						revision: body.revision,
						refund,
					}),
				);
				// B7-RF3: a refund refused or not answered keeps the popup open on what happened.
				if (vouchers.every(wentThrough)) this.modal.close(vouchers);
				else {
					this.answer.set(vouchers);
					void this.readEmailed(detail.order.id);
				}
				return;
			}
			const order = await firstValueFrom(this.gateway.changeStatus(detail.order.id, body));
			this.modal.close(order);
		});
	}

	/** Busy while the call runs; a refusal is shown in the popup's own words. */
	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		this.error.set(null);
		try {
			await work();
		} catch (error) {
			// A day that can't be: the sent day, why, and the days that work, as the calendar says it.
			const day = dateRefusal(error, (key, values) => this.transloco.translate(key, values ?? {}));
			if (day) {
				this.error.set(day);
				return;
			}
			const { code } = orderRefusal(error);
			// Owner, 23 Dec 2026: the order (or the parcel) moved on since this pop-up read it: said by name, read again.
			if (MOVED_ON.includes(code)) {
				await this.readAgain(true, orderProblem(error, this.transloco));
				return;
			}
			// Someone else saved the order and left its status where it was: read again, the pick kept.
			if (code === CHANGED) {
				await this.readAgain(false, this.t('ships_from_changed'));
				return;
			}
			this.error.set(orderProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}

/** Rupees received in these payments, to the paisa. */
function sumINR(payments: readonly { amountINR: number }[]): number {
	return Math.round(payments.reduce((sum, p) => sum + p.amountINR, 0) * 100) / 100;
}
