import { NgTemplateOutlet } from '@angular/common';
import {
	Component,
	type ElementRef,
	afterRenderEffect,
	computed,
	inject,
	linkedSignal,
	signal,
	viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { promoOfLinesINR } from '@saha-textile/core-domain/gift-cards';
import { smsDestination } from '@saha-textile/core-domain/order-rules';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { injectQueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { INVOICE_KEYS } from '@core/accounts/invoices.gateway';
import { giftCardBound, paidFromOf, rupeeChosen } from '@core/accounts/refund-choice';
import { refundToast } from '@core/accounts/refund-result';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { edocRefusal } from '@core/edocs/edoc-refusal';
import { emailWords, WENT_WORDS } from '@core/messages/email-went';
import { ORDER_STATUS_PILL, money, orderMoment, shippingReason } from '@core/orders/order-format';
import { inOrderWords, orderProblem, orderRefusal, refusedAs } from '@core/orders/order-refusal';
import { ORDERS_KEY, OrdersGateway, injectAdminOrderQuery, injectOrderMoneyQuery } from '@core/orders/orders.gateway';
import { paidViaKey } from '@core/orders/paid-via';
import { roundOffWords } from '@core/orders/round-off';
import { RupeesPipe, rupees, shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { nobodyHasIt } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { GATEWAY_NAMES } from '@features/accounts/banks/gateway-names';
import { sendOrBookOnInWords } from '@features/accounts/book-on';
import { askUndo } from '@features/accounts/document-undo';
import { askBounced } from '@features/accounts/receipt-bounced-popup';
import { askConfirmComment, askReason } from '@features/purchasing/shared/popups';
import { ActsAtDirective, RecordAtDirective } from '@shared/directives/acts-at.directive';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { DateBox } from '@shared/ui/date-box/date-box';
import { EWayBillActionsView } from '@shared/ui/ewb-actions/ewb-actions';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { orderLocations } from '@shared/util/location-reach';

import { OrderClosePopup, type CloseOutcome } from './order-close-popup';
import { OrderCreditReminders } from './order-credit-reminders';
import { OrderDisputePopup, type DisputePopupMode } from './order-dispute-popup';
import { LET_GO_LEAST, OrderDisputes, type DisputeAction } from './order-disputes';
import { OrderEDocPopup } from './order-edoc-popup';
import { HISTORY_WORDS, emailWent, flowHistoryLine } from './order-history-words';
import { INVOICE_CONFIRMED_HOW, OrderInvoiceAddressPopup } from './order-invoice-address-popup';
import { OrderInvoicesCard } from './order-invoices';
import { itemRows, leftOutWhy, swappedWords } from './order-line-trail';
import { OrderMakeInvoice } from './order-make-invoice';
import { OrderMoneyHeld, openGiveBack } from './order-money-held';
import { OrderMoneyUsed } from './order-money-used';
import { OrderPapers } from './order-papers';
import { OrderParcelChallans } from './order-parcel-challans';
import { OrderPaymentPopup } from './order-payment-popup';
import { OrderPaypalRefundPopup } from './order-paypal-refund-popup';
import { OrderRequestPopup } from './order-request-popup';
import { OrderReturnsCard } from './order-returns';
import { OrderSalesmanCard } from './order-salesman';
import { OrderSendPopup, type SendChannel, type SendOutcome } from './order-send-popup';
import { OrderShipsFromCard } from './order-ships-from';
import { OrderStatusPopup, parcelOnWay, parcelPill, parcelShort, parcelStatusOf } from './order-status-popup';
import { OrderStockOutNotes } from './order-stock-out-notes';

import type {
	AdminOrderDetail,
	DateFieldId,
	MessageWent,
	Order,
	OrderAddress,
	OrderHistoryEntry,
	OrderLine,
	OrderLineTrailRow,
	OrderPayment,
	PaymentDispute,
	PaymentRequest,
	Shipment,
	StockOutInvoiceWrite,
	StockOutNoteView,
} from '@saha-textile/contracts';
import type { AdminToastFix } from '@shared/ui/toast/admin-toast';

/** The steps across the top of the order (od05): the theme's tracking icons, in the status machine's order. */
const STEPS: ReadonlyArray<{ status: Order['status']; icon: string }> = [
	{ status: 'awaiting_payment', icon: 'pending' },
	{ status: 'placed', icon: 'refund' },
	{ status: 'processing', icon: 'processing' },
	{ status: 'packed', icon: 'shipped' },
	{ status: 'shipped', icon: 'out-for-delivery' },
	{ status: 'delivered', icon: 'delivered' },
];
const STEP_AT: Partial<Record<Order['status'], number>> = {
	awaiting_payment: 0,
	placed: 1,
	processing: 2,
	packed: 3,
	shipped: 4,
	out_for_delivery: 4,
	delivered: 5,
	// Every parcel came back or was lost: the order went as far as Shipped.
	not_delivered: 4,
};

/** The order was paid, then gave some or all of it back: its total still reads as paid (B7-RF3). */
const PAID_WORDS: readonly Order['paymentStatus'][] = ['paid', 'part_refunded', 'refunded'];
/** The methods a person types in on this page (the server's `ManualPaymentMethod`): only these are taken back here. */
const TYPED_BY_HAND: readonly OrderPayment['method'][] = ['upi', 'bankTransfer', 'cashOnDelivery', 'card'];

/** "Moulik Patra" → "Moulik", as the brief's history and request lines write staff names. */
function firstName(name: string): string {
	// Never-run fallback removed: split() always gives a first part.
	return name.trim().split(/\s+/)[0] as string;
}

/**
 * Admin › Orders › Order (brief od05–od08, pl01–pl05, st01–st05; owner 2026-11-16 to 2026-11-20):
 * the steps, the items, the shipping charge with its reason, payments and payment requests, the
 * e-invoice / e-way bill block, shipments, history, and the summary, buyer and rates on the right.
 * Every action goes through the API's status machine and permission checks; the page shows answers.
 */
@Component({
	selector: 'app-details',
	templateUrl: './details.html',
	styleUrls: ['./details.scss'],
	imports: [
		WholeNumbersPipe,
		ActsAtDirective,
		RecordAtDirective,
		DateBox,
		EWayBillActionsView,
		HasPermissionDirective,
		NgTemplateOutlet,
		RouterModule,
		RupeesPipe,
		TranslocoModule,
		OrderShipsFromCard,
		OrderStockOutNotes,
		OrderMoneyHeld,
		OrderMoneyUsed,
		OrderSalesmanCard,
		OrderParcelChallans,
		OrderPapers,
		OrderCreditReminders,
		OrderInvoicesCard,
		OrderReturnsCard,
		OrderDisputes,
		ReadFailed,
	],
})
export class Details {
	readonly nobodyHasIt = nobodyHasIt;
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(OrdersGateway);
	private readonly dates = inject(DateRulesGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = injectQueryClient();
	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	readonly id = toSignal(this.route.paramMap.pipe(map((params) => params.get('id'))), { initialValue: null });
	readonly query = injectAdminOrderQuery(() => this.id());
	readonly detail = computed<AdminOrderDetail | null>(() => this.query.data() ?? null);

	/** pl01–pl04: "Total due", or "Total paid · INR gateway" / "· PayPal" / "· UPI" once it is paid. */
	readonly totalWords = computed(() => {
		const detail = this.detail();
		if (!detail) return '';
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		// B7-RF3: a paid order that gave some or all of its money back still reads "Total paid · INR gateway".
		if (!PAID_WORDS.includes(detail.order.paymentStatus)) return t('ord_total_due');
		const via = paidViaKey(detail.payments);
		return via ? t('ord_total_paid_via', { via: t(via) }) : t('ord_total');
	});
	readonly order = computed<Order | null>(() => this.detail()?.order ?? null);
	/**
	 * Order to Invoice brief, pictures 18 and 27: the Summary's "Round off" row, "− ₹0.25" or "+₹0.10"; null when the
	 * order has no paise to round (and for every order from before the whole-rupee rule). The order money rule's own
	 * figure, sent with the order.
	 */
	readonly roundOff = computed(() => {
		const amount = this.order()?.balance?.roundOffINR ?? 0;
		return amount ? roundOffWords(amount) : null;
	});
	/** Picture 27: "Coupon FESTIVE5" for the one coupon an order used; "Coupons" for several. */
	readonly couponWords = computed(() => {
		const coupons = this.order()?.coupons ?? [];
		const [only] = coupons;
		return only && coupons.length === 1
			? this.transloco.translate('ord_coupon_line', { code: only.code })
			: this.transloco.translate('ord_coupons');
	});
	/**
	 * Picture 5: "Paid · UPI" once money left over went to another order (the bold row then reads "On the invoice",
	 * so the way they paid is named here); "Paid so far" for every other order, as pictures 3, 18 and 27 draw it.
	 */
	readonly paidWords = computed(() => {
		const detail = this.detail();
		const via = detail && (detail.order.balance?.usedElsewhereINR ?? 0) > 0 ? paidViaKey(detail.payments) : null;
		return via
			? this.transloco.translate('ord_paid_via_way', { via: this.transloco.translate(via) })
			: this.transloco.translate('ord_paid_so_far');
	});
	/**
	 * Order to Invoice brief, picture 3: what the pieces a stock-out note left out were worth; 0 for most orders. The
	 * order money rule's own figure, as the server sends it with the order (OA-06): never summed on the screen, so it
	 * agrees with the tax invoice and with Held to the paisa.
	 */
	readonly leftOutINR = computed(() => this.order()?.balance?.leftOutINR ?? 0);
	/**
	 * Picture 3's "On the invoice": what the order's issued tax invoices come to, each total as its invoice states it
	 * (whole rupees with its round off). The server adds them with the order's balance; null until one is issued, so
	 * the row never shows a figure no invoice carries.
	 */
	readonly invoicedINR = computed(() => this.order()?.balance?.invoicedINR ?? null);
	/**
	 * OS-11: every issued tax invoice of the order has its IRN, as the server reads its e-document records (the order's
	 * own `eInvoice` is only the latest one). An order that needs none and has one typed in reads as done.
	 */
	readonly irnDone = computed(() => {
		const detail = this.detail();
		if (!detail) return false;
		const state = detail.eDocuments.eInvoice;
		return state.present || (!state.required && !!detail.order.eInvoice);
	});
	private readonly auth = inject(AuthStore);
	/**
	 * Update status: Order › Update for the steps before dispatch, or Order › Ship for Shipped, Out for delivery and
	 * Delivered (the server checks the step chosen against the code it needs).
	 */
	readonly canUpdateStatus = computed(() => {
		const held = this.auth.permissions();
		// Cancel orders alone also opens it: the status route takes any of the three and checks the step chosen.
		return held.includes('order.update') || held.includes('order.ship') || held.includes('order.cancel');
	});
	/**
	 * The order's own locations (Users and Roles round 3): every action on the page is greyed, with the reason on
	 * hover, for someone who can only look at them (`appRecordAt` on the page, `appActsAt` on each action).
	 */
	readonly places = computed(() => orderLocations(this.order()));
	readonly busy = signal<string | null>(null);

	/** Who may change the order may say when it is to go. */
	readonly mayPlan = computed(() => this.auth.permissions().includes('order.edit'));
	/** Ship on or after as its box holds it: the order's own, until a pick is saved. */
	readonly shipDay = linkedSignal(() => this.order()?.shipOnOrAfter ?? '');
	/** Who asked for the wait and when, while the day is still to come. */
	readonly shipAfterNote = computed(() => {
		if (!this.detail()?.shipAfter?.ahead) return null;
		const set = this.history().find(({ kind }) => kind === 'shipOnOrAfter');
		return set ? { name: this.historyLine(set).by, date: this.day(set.at) } : null;
	});

	readonly steps = STEPS;
	readonly stepAt = computed(() => {
		const order = this.order();
		return order ? (STEP_AT[order.status] ?? -1) : -1;
	});
	/** On a phone the progress strip scrolls sideways; it is brought to the step the order is at. */
	private readonly strip = viewChild<ElementRef<HTMLElement>>('strip');
	protected readonly stripAtStep = afterRenderEffect(() => {
		const list = this.strip()?.nativeElement;
		const now = list?.children.item(this.stepAt());
		if (list && now instanceof HTMLElement && list.scrollWidth > list.clientWidth + 2)
			list.scrollLeft = Math.max(0, now.offsetLeft - 8);
	});
	readonly statusPill = computed(() => {
		const order = this.order();
		return order ? ORDER_STATUS_PILL[order.status] : 'pending';
	});
	readonly foreign = computed(() => (this.order()?.currency ?? 'INR') !== 'INR');
	readonly requests = computed(() => [...(this.detail()?.requests ?? [])].reverse());
	readonly history = computed(() => [...(this.order()?.history ?? [])].reverse());
	readonly paypalRecord = computed(() => this.detail()?.payments.find((payment) => payment.paypal)?.paypal ?? null);
	/** Wallet brief W11: the order was paid through PayPal, so a refund made inside PayPal can be recorded. */
	readonly paypalPaid = computed(
		() =>
			!!this.detail()?.payments.some(
				(payment) =>
					payment.method === 'gateway' && payment.gateway?.id === 'paypal' && payment.state === 'received',
			),
	);
	/** Wallet brief W12: the order's wallet entries (refunds in carry what a cancel kept) and its PayPal refund records. */
	private readonly moneyRows = injectOrderMoneyQuery(() => this.id());
	readonly walletRefunds = computed(() =>
		(this.moneyRows.data()?.walletEntries ?? []).filter((entry) => entry.kind === 'refund' && entry.amountINR > 0),
	);
	readonly paypalRefunds = computed(() => this.moneyRows.data()?.paypalRefunds ?? []);
	/**
	 * B10-PROMO screens (proposal, 23 Dec 2026): the promotional gift card money checkout took off the order (its discount,
	 * never a payment) and the cards it was on; null when none. It is what the money paid of the pieces still on the
	 * order, as the Subtotal above it counts them: the share of a piece cancelled before its invoice left with the piece,
	 * and stands beneath as given back. Of a whole order cancelled every line stays, and so does all that was used.
	 */
	readonly promoDiscount = computed(() => {
		const order = this.order();
		const amountINR = order ? promoOfLinesINR(order) : 0;
		const cards = new Set((order?.giftCardDiscounts ?? []).map((draw) => draw.last4));
		return amountINR > 0 ? { amountINR, cards: [...cards].join(', ') } : null;
	});
	/** The coupons alone: the balance's coupon figure holds the promotional money too. */
	readonly couponsOnly = computed(
		() =>
			Math.max(
				0,
				Math.round((this.order()?.balance?.couponINR ?? 0) * 100) -
					Math.round((this.promoDiscount()?.amountINR ?? 0) * 100),
			) / 100,
	);
	/** That promotional money given back on a cancel or a return, each part with its card and date; undone ones left out. */
	readonly promoBacks = computed(() => (this.order()?.promoBacks ?? []).filter((back) => !back.undoneAt));
	/** What of it went back to the cards as promotional balance (a promotion that had ended gave none). */
	readonly promoGivenBack = computed(
		() =>
			this.promoBacks()
				.filter((back) => !back.ended)
				.reduce((sum, back) => sum + Math.round(back.amountINR * 100), 0) / 100,
	);
	/** Wallet brief W13–W17: the order's disputes, and whether the one looking may approve a write-off. */
	readonly disputes = computed(() => this.moneyRows.data()?.disputes.disputes ?? []);
	readonly canApproveWriteOff = computed(() => !!this.moneyRows.data()?.disputes.canApproveWriteOff);
	/** A-46: the disputes that keep the order's pieces here now, as the server says. */
	readonly heldByDisputes = computed(() =>
		this.detail()?.disputeHold ? (this.order()?.disputeHolds ?? []).map((hold) => hold.disputeId) : [],
	);

	/** W13/W15: a draft to confirm or an open case, said at the top of the order; A-46: and a lost one that holds it. */
	readonly disputeAlerts = computed(() => {
		const name = this.order()?.buyer?.name ?? '';
		const held = this.heldByDisputes();
		return this.disputes()
			.filter((dispute) => dispute.status === 'draft' || dispute.status === 'open' || held.includes(dispute.id))
			.map((dispute) => {
				if (dispute.status === 'lost')
					return {
						id: dispute.id,
						open: true,
						lead: this.t('dsp_alert_lost_lead', { what: this.t(`dsp_what_${dispute.kind}`) }),
						text: this.t('dsp_alert_lost'),
					};
				const open = dispute.status === 'open';
				const wallet = dispute.walletHeldINR > 0 ? rupees(dispute.walletHeldINR) : null;
				return {
					id: dispute.id,
					open,
					lead: open
						? this.t('dsp_alert_open_lead', {
								what: this.t(`dsp_what_${dispute.kind}`),
								amount: rupees(dispute.heldINR ?? 0),
								date: this.day(dispute.openedOn),
							})
						: this.t('dsp_alert_draft_lead'),
					text: [
						this.t(`dsp_alert_${open ? 'open' : 'draft'}${wallet ? '_wallet' : ''}`, {
							amount: wallet,
							name,
						}),
						...(held.includes(dispute.id) ? [this.t('dsp_alert_held')] : []),
					].join(' '),
				};
			});
	});
	/** W17: what lost disputes still leave the customer owing (owed less payments back and approved write-offs). */
	readonly owedAfterDispute = computed(() =>
		this.disputes().reduce((sum, dispute) => {
			if (dispute.status !== 'lost') return sum;
			const back = dispute.recoveries.reduce((total, r) => total + r.amountINR, 0);
			const written = dispute.writeOff?.approvedAt ? dispute.writeOff.amountINR : 0;
			return Math.round((sum + (dispute.close?.receivableINR ?? 0) - back - written) * 100) / 100;
		}, 0),
	);
	readonly needsInvoiceAddress = computed(() => !!this.detail()?.attention.includes('invoiceAddressNeeded'));

	/**
	 * Staff first names ("by Moulik", "Moulik, in the admin"): the names the server looks up for this
	 * order's staff, then any name a history line kept itself.
	 */
	readonly staffNames = computed(() => {
		const names = new Map<string, string>();
		for (const [id, name] of Object.entries(this.detail()?.staff ?? {})) names.set(id, firstName(name));
		for (const entry of this.order()?.history ?? []) {
			if (entry.by && entry.byName && !names.has(entry.by)) names.set(entry.by, firstName(entry.byName));
		}
		return names;
	});
	/** od05: "2 discounted pieces × ₹100; the full-price piece ships free." from the kept explanation. */
	readonly shipReason = computed(() => {
		const ship = this.order()?.shipping;
		if (!ship || ship.pending) return '';
		const { reason } = shippingReason({ trace: ship.trace, pieces: ship.pieces }, this.t);
		return this.transloco.getActiveLang() === 'en' && reason
			? reason.charAt(0).toLowerCase() + reason.slice(1)
			: reason;
	});
	/** When the order was priced (its rate, or its creation). */
	readonly pricedAt = computed(() => this.order()?.currencyRecord?.pricedAt ?? this.order()?.createdAt ?? null);
	/** The request that is still waiting, for "Paid another way? Record it here" (pl01). */
	readonly activeRequest = computed(() => this.requests().find((request) => request.status === 'active') ?? null);
	/** od08: a cash-on-delivery order shows what is due before anything is collected. */
	readonly codDue = computed(() => {
		const detail = this.detail();
		if (!detail || detail.order.paymentStatus !== 'due_on_delivery') return null;
		if (detail.payments.some((payment) => payment.method === 'cashOnDelivery' && payment.state === 'received'))
			return null;
		return { amountINR: detail.order.balance?.dueINR ?? detail.order.totalINR, by: this.createdByName() };
	});
	/**
	 * Delivery charges brief SC1 (approved 30 Nov): a split's extra delivery charge, named after the parcel it is for
	 * (P1's charge is for parcel 2), who asked for it and when, and whether it is still due. Paid last, so it is due
	 * while the order owes anything; a charge dropped with the pieces (SC6) is ₹0 and gone.
	 */
	readonly extraCharges = computed(() => {
		const detail = this.detail();
		if (!detail) return [];
		const due = (detail.order.balance?.dueINR ?? 0) > 0;
		return detail.shipments.flatMap((shipment, index) =>
			shipment.extraDeliveryINR > 0
				? [
						{
							parcel: index + 2,
							amountINR: shipment.extraDeliveryINR,
							asked: this.day(shipment.createdAt),
							by: this.staffName(shipment.createdBy),
							due,
							billed: !!shipment.extraBilledBy,
							// Picture 17: a charge on a supplementary invoice names it and the tax invoice it is for.
							supplementary:
								shipment.extraBilledBy?.kind === 'debitNote' && shipment.extraBilledBy.number
									? {
											number: shipment.extraBilledBy.number,
											invoice: shipment.extraBilledBy.invoiceNumber ?? '',
										}
									: null,
						},
					]
				: [],
		);
	});
	/** Picture 17: the Shipments card shows its Delivery challan column once a parcel has one. */
	readonly challanColumn = computed(() => !!this.detail()?.shipments.some((shipment) => shipment.challans.length));
	/** Picture 9: the Shipments card says where each parcel left from, once they left from more than one place. */
	readonly fromColumn = computed(() => !!this.detail()?.parcels?.fromByShipment);
	/** The Summary's total with the extra delivery added: in rupees, or beside a foreign total in rupees. */
	readonly summaryTotal = computed(() => {
		const order = this.order();
		if (!order) return '—';
		const extra = this.extraCharges().reduce((sum, charge) => sum + charge.amountINR, 0);
		if (!extra) return this.money(order.totalPaid);
		return this.foreign()
			? `${this.money(order.totalPaid)} + ${rupees(extra)}`
			: this.money(Math.round((order.totalPaid + extra) * 100) / 100);
	});
	readonly createdByName = computed(() => {
		const order = this.order();
		return order?.createdBy ? (this.staffNames().get(order.createdBy) ?? null) : null;
	});
	/** History rows as od05/od06 draw them; a payment that placed the order shares one row with Placed. */
	readonly historyRows = computed(() => {
		const order = this.order();
		if (!order) return [];
		const entries = order.history;
		const rows: Array<ReturnType<Details['historyLine']>> = [];
		for (let index = 0; index < entries.length; index += 1) {
			const entry = entries[index] as OrderHistoryEntry;
			const next = entries[index + 1];
			const line = this.historyLine(entry);
			if (entry.kind === 'payment' && next?.kind === 'status' && next.to === 'placed' && next.at === entry.at) {
				// "Paid ₹23,050 through the INR gateway · Placed" (od05): one row for the payment and the step it caused.
				rows.push({ ...line, placed: true, messages: [...entry.messages, ...next.messages] });
				index += 1;
				continue;
			}
			rows.push(line);
		}
		return rows.reverse();
	});

	/* ------------------------------------------------------------------ formatting */

	money(amount: number | null | undefined): string {
		const order = this.order();
		if (amount === null || amount === undefined || !order) return '—';
		return money(amount, order.currency, this.locale());
	}

	moneyIn(amount: number, currency: string): string {
		return money(amount, currency, this.locale());
	}

	rupees(amount: number | null | undefined): string {
		return rupees(amount);
	}

	day(value: string | null | undefined): string {
		return shortDate(value);
	}

	when(value: string | null | undefined): string {
		return shortDateTime(value);
	}

	/**
	 * The page's heading in parts: the words before the order's day, the day, its time, and the words after. The
	 * template draws the time by itself, in small letters ("12:10 am"), where the heading's style would write "Am".
	 */
	titleOf(order: Pick<Order, 'status' | 'channel' | 'orderNumber' | 'createdAt' | 'orderedOn'>): {
		before: string;
		day: string;
		time: string;
		after: string;
	} {
		const key =
			order.status === 'open'
				? 'ord_order_title_open'
				: order.channel === 'shop'
					? 'ord_order_title_placed'
					: 'ord_order_title';
		const mark = '\u0001';
		const text = this.t(key, { number: order.orderNumber, date: mark });
		const at = text.indexOf(mark);
		// A title with no date in it (an open order) is all "before".
		if (at < 0) return { before: text, day: '', time: '', after: '' };
		const before = text.slice(0, at);
		const after = text.slice(at + mark.length);
		const when = orderMoment(order);
		const cut = when.lastIndexOf(', ');
		return cut < 0
			? { before, day: when, time: '', after }
			: { before, day: when.slice(0, cut), time: when.slice(cut + 2), after };
	}

	address(address: OrderAddress | null | undefined): string {
		if (!address) return '—';
		const parts = [
			address.line1,
			address.line2,
			address.landmark,
			address.city,
			address.state,
			address.postalCode,
			this.country(address.countryCode ?? address.country),
		];
		return parts.filter((part) => !!part && String(part).trim()).join(', ');
	}

	phone(address: OrderAddress | null | undefined): string {
		const mobile = address?.mobile;
		return mobile ? `+${mobile.countryCallingCode} ${mobile.number}` : '';
	}

	country(code: string | null | undefined): string {
		if (!code) return '';
		try {
			// Never-run fallback removed: with the default fallback ('code'), of() answers a name or the code itself.
			return new Intl.DisplayNames([this.locale()], { type: 'region' }).of(code.toUpperCase()) as string;
		} catch {
			return code;
		}
	}

	paymentPill(payment: OrderPayment): string {
		if (payment.state === 'received') return 'success';
		if (payment.state === 'pending') return 'pending';
		if (payment.state === 'refunded' || payment.state === 'partRefunded') return 'refund';
		return 'failed';
	}

	requestPill(request: PaymentRequest): string {
		if (request.status === 'paid') return 'success';
		if (request.status === 'active' || request.status === 'making') return 'pending';
		if (request.status === 'expired' || request.status === 'failed') return 'failed';
		return 'cancelled';
	}

	/** One history row: a bold lead (a status), the words around it, the comment, who, and what the customer was told. */
	historyLine(entry: OrderHistoryEntry): {
		at: string;
		lead: string | null;
		text: string;
		comment: string | null;
		by: string;
		messages: OrderHistoryEntry['messages'];
		placed?: boolean;
	} {
		const t = this.t;
		const detail = entry.detail ?? {};
		const str = (key: string) => (typeof detail[key] === 'string' ? (detail[key] as string) : null);
		const num = (key: string) => (typeof detail[key] === 'number' ? (detail[key] as number) : null);
		let lead: string | null = null;
		let text = '';
		let comment = entry.comment ? this.historyComment(entry) : null;
		if (entry.kind === 'status' && entry.to) {
			lead = t(`ord_status_${entry.to}`);
			const parts: string[] = [];
			// OD11 A8: "Shipped · ST-2611-482190/P1 · DTDC D47512398 · 2 items".
			const parcel = str('parcel');
			if (parcel) parts.push(parcel);
			if (str('courier')) parts.push([str('courier'), str('tracking')].filter(Boolean).join(' '));
			const items = num('items');
			if (parcel && items !== null)
				parts.push(t(items === 1 ? 'ord_hist_parcel_items_one' : 'ord_hist_parcel_items', { count: items }));
			if (str('proof')) parts.push(t('ord_hist_proof', { proof: str('proof') }));
			// The shop's own cancels (owner, 2026-11-27): not paid in time, or paid after pieces had sold (OD1).
			if (str('reason') === 'notPaid' && detail['auto'] === true) {
				parts.push(t('ord_hist_cancel_not_paid', { hours: num('hours') }));
			}
			// Unpaid, and the shopper paid again from a changed checkout: their newer order has its pieces, and its coupon.
			// Or staff switched it to rupees.
			if (str('replacedBy')) {
				const byShopper = str('coupon') ? 'ord_hist_cancel_replaced' : 'ord_hist_cancel_replaced_by';
				parts.push(
					t(detail['inRupees'] === true ? 'ord_hist_cancel_in_rupees' : byShopper, {
						order: str('replacedBy'),
					}),
				);
			}
			const sold = str('soldOutLines');
			if (sold) parts.push(t('ord_hist_sold_before_payment', { items: this.lineTitles(sold) }));
			text = parts.join(' · ');
		} else if (entry.kind === 'created' && str('items')) {
			text = t(str('method') === 'keepOpen' ? 'ord_hist_opened' : 'ord_hist_created_items', {
				items: str('items'),
			});
		} else if (entry.kind === 'lineAdded' && str('items')) {
			text = t('ord_hist_added', { items: str('items') });
		} else if (entry.kind === 'lineRemoved' && str('title')) {
			const count = num('quantity') ?? 1;
			text = t(
				count === 1 ? 'ord_hist_removed_one' : count === 2 ? 'ord_hist_removed_two' : 'ord_hist_removed_other',
				{
					count,
					title: str('title'),
					amount: rupees(num('amountINR') ?? 0),
				},
			);
		} else if (entry.kind === 'eDocument' && str('action')) {
			// E-way bill actions brief (EW7): a vehicle changed, the bill extended or cancelled, and why.
			const action = str('action');
			lead = t(`ord_hist_ewb_${action}`);
			text = [
				str('number'),
				action === 'partB' ? str('vehicle') : '',
				action === 'extend' ? t('ord_hist_ewb_until', { when: this.when(str('validUntil') ?? '') }) : '',
				str('place') ? t('ord_hist_ewb_at', { place: str('place') }) : '',
				num('remainingKm') !== null ? t('ord_hist_ewb_km_left', { km: num('remainingKm') }) : '',
				// The e-way bill box's own words for each action's reasons (ewb_partb_reason_*, ewb_extend_reason_*, …).
				t(`ewb_${action === 'partB' ? 'partb' : action}_reason_${str('reason')}`),
				detail['byHand'] === true ? t('ord_hist_ewb_by_hand') : '',
			]
				.filter(Boolean)
				.join(' · ');
		} else if (entry.kind === 'dispute' && entry.to) {
			// Wallet brief W15/W17: a dispute's stage, for staff only.
			lead = t(`ord_hist_dispute_${entry.to}`);
			const amount = (key: string) => rupees(num(key) ?? 0);
			text = [
				entry.to === 'open'
					? t('ord_hist_dispute_held', { amount: amount('heldINR'), caseId: str('caseId') })
					: '',
				entry.to === 'draft' || entry.to === 'discarded'
					? t('ord_hist_dispute_case', { caseId: str('caseId') })
					: '',
				entry.to === 'won' ? t('ord_hist_dispute_back', { amount: amount('backINR') }) : '',
				entry.to === 'lost' && num('owedINR') ? t('ord_hist_dispute_owed', { amount: amount('owedINR') }) : '',
				entry.to === 'lost' && num('walletINR')
					? t('ord_hist_dispute_wallet', { amount: amount('walletINR') })
					: '',
				num('amountINR') !== null ? amount('amountINR') : '',
			]
				.filter(Boolean)
				.join(' · ');
		} else if (entry.kind === 'shipment' && str('parcel')) {
			// OD11: one parcel left, moved on, or took an extra delivery charge for the split.
			lead = str('parcel');
			const extra = num('extraDeliveryINR');
			const items = num('items');
			const corrected = entry.detail['corrected'] === true;
			const to = str('to');
			// A parcel marked by mistake, set back to on the way: what it had been marked as.
			const was = entry.detail['backOnWay'] === true ? str('was') : null;
			text = [
				corrected && !to ? '' : t(`ord_status_${to ?? 'shipped'}`),
				was ? t('ord_hist_parcel_back_on_way', { was: t(`ord_status_${was}`) }) : '',
				corrected ? t('ord_hist_parcel_corrected') : '',
				[str('courier'), str('tracking')].filter(Boolean).join(' '),
				items !== null
					? t(items === 1 ? 'ord_hist_parcel_items_one' : 'ord_hist_parcel_items', { count: items })
					: '',
				extra ? t('ord_hist_parcel_extra', { amount: rupees(extra) }) : '',
				str('source') === 'courier' ? t('ord_hist_parcel_by_courier') : '',
			]
				.filter(Boolean)
				.join(' · ');
		} else if (entry.kind === 'comment') {
			text = t('ord_hist_comment', { comment: entry.comment ?? '' });
			comment = null;
		} else if (entry.kind === 'payment' && detail['nothingDue'] === true) {
			// Placed with no payment step: the order's discounts took its whole price, so nothing was paid.
			text = t('ord_hist_nothing_due');
		} else if (entry.kind === 'payment' && str('refund') && str('gateway') && num('amountINR') !== null) {
			// A payment that went back in full (OD1): refunded, or still waiting for the gateway to confirm it.
			const words = { amount: rupees(num('amountINR')), via: t(`ord_req_gateway_${str('gateway')}`) };
			const refunded = str('outcome') === 'accepted' || str('outcome') === 'duplicate';
			const parts = [t(refunded ? 'ord_hist_refunded' : 'ord_hist_refund_unconfirmed', words)];
			const sold = str('soldOutLines');
			if (sold) parts.push(t('ord_hist_sold_before_payment', { items: this.lineTitles(sold) }));
			text = parts.join(' · ');
		} else if (entry.kind === 'payment' && (str('gateway') || num('amountINR') !== null)) {
			const gateway = str('gateway');
			const method = str('method');
			const amount = num('amountINR');
			if (gateway && amount !== null) {
				const via = t(`ord_req_gateway_${gateway}`);
				const requestAt = str('requestAt');
				text = requestAt
					? t('ord_hist_paid_request', { amount: rupees(amount), via, date: this.day(requestAt) })
					: t('ord_hist_paid_via', { amount: rupees(amount), via });
				if (detail['afterCancel'] === true) text = `${text} · ${t('ord_hist_after_not_paid_cancel')}`;
			} else if (amount !== null) {
				text = t('ord_hist_payment_recorded', {
					amount: rupees(amount),
					method: method ? t(`ord_method_${method}`) : '',
				});
			} else {
				text = t(HISTORY_WORDS.payment);
			}
		} else {
			// OA-01: the Order to Invoice steps and the salesman change say what happened; every other kind has its plain
			// words in a map over the contract's own list, so none can print a raw code.
			const flow = flowHistoryLine(entry, { t, rupees, lineTitle: (id) => this.lineTitle(id) });
			lead = flow?.lead ?? null;
			text = flow ? flow.text : t(HISTORY_WORDS[entry.kind]);
		}
		// The shopper's unpaid orders this one took the place of; their own history names this one.
		if (str('replaces')) text = `${text} · ${t('ord_hist_replaces', { orders: str('replaces') })}`;
		const order = this.order();
		const by =
			(entry.by ? this.staffNames().get(entry.by) : undefined) ??
			(entry.byName ? firstName(entry.byName) : t(order?.channel === 'shop' ? 'ord_by_shop' : 'ord_by_system'));
		// One held back on purpose (switched off, no consent) told the customer nothing, so it is not listed. One that
		// never went is: the customer should have been told.
		const messages = entry.messages.filter((message) => message.went !== 'not_sent' || message.neverWent);
		return { at: entry.at, lead, text, comment, by, messages };
	}

	/** "Email"; "Email: Waiting" while it is still to go; "Email: Failed" once the provider refused it; "Email: Not sent". */
	messageWords({ channel, went, neverWent }: OrderHistoryEntry['messages'][number]): string {
		const name = this.t(`ord_channel_msg_${channel}`);
		if (neverWent) return `${name}: ${this.t('ord_msg_never_went')}`;
		return went === 'waiting' || went === 'failed' ? `${name}: ${this.t(WENT_WORDS[went])}` : name;
	}

	/** The chip's hover name: the customer was told, or why a message never went. */
	messageTitle({ went, neverWent }: OrderHistoryEntry['messages'][number]): string | null {
		if (neverWent) return this.t('ord_msg_never_went_why');
		return went === 'waiting' || went === 'failed' ? null : this.t('ord_col_customer_told');
	}

	/** The order's lines named by their ids (a comma list kept in the history), in the order's own order. */
	private lineTitles(ids: string): string {
		const wanted = ids.split(',');
		return (this.order()?.lines ?? [])
			.filter((line) => wanted.includes(line.lineId ?? line.sku))
			.map((line) => line.title.en)
			.join(', ');
	}

	/* ------------------------------------------------------------------ payment requests (pl01–pl05) */

	requestGateway(request: PaymentRequest): string {
		return this.t(`ord_req_gateway_${request.gateway}`);
	}

	requestSentWords(request: PaymentRequest): string {
		return this.t(`ord_req_sent_${request.gateway}`, { at: this.when(request.createdAt) });
	}

	requestedLine(request: PaymentRequest): string {
		const amount =
			request.currency === 'INR' ? rupees(request.amountINR) : this.moneyIn(request.amount, request.currency);
		const { email, mobile } = request.sentTo;
		const to = email && mobile ? this.t('ord_req_to_both', { email, mobile }) : (email ?? mobile ?? '—');
		const by = this.staffNames().get(request.createdBy) ?? this.t('ord_by_system');
		return this.t('ord_req_requested_line', { amount, to, by });
	}

	validLine(request: PaymentRequest): string {
		const date = this.when(request.expiresAt);
		// £/$ links brief L3: a PayPal request the expiry job cancelled says so, and that no email went out.
		if (request.status === 'expired')
			return this.t(request.gatewayCancelled ? 'ord_req_valid_expired_cancelled' : 'ord_req_valid_expired', {
				date,
			});
		if (request.currency !== 'INR') return this.t('ord_req_valid_fixed', { date });
		const count = this.heldPieces();
		if (!count) return date;
		return this.t(count === 1 ? 'ord_req_valid_held_one' : 'ord_req_valid_held_other', { date, count });
	}

	/** pl02: "1 failed at 15:05 (card declined) · 1 paid at 15:09 (UPI)". */
	attemptsSummary(request: PaymentRequest): string {
		return request.attempts
			.map((attempt) => {
				const base = this.t(`ord_req_attempt_n_${attempt.state}`, { count: 1, time: this.time(attempt.at) });
				const why =
					attempt.state === 'failed'
						? attempt.method
							? this.t('ord_req_declined_method', { method: attempt.method })
							: this.t('ord_req_declined')
						: attempt.method;
				return why ? `${base} (${why})` : base;
			})
			.join(' · ');
	}

	paidAttempt(request: PaymentRequest) {
		return [...request.attempts].reverse().find((attempt) => attempt.state === 'captured') ?? null;
	}

	hasPendingAttempt(request: PaymentRequest): boolean {
		return request.attempts.some((attempt) => attempt.state === 'pending');
	}

	/** pl03: "Checked · just now with the INR gateway". */
	checkedLine(request: PaymentRequest): string | null {
		if (!request.lastCheckedAt) return null;
		const gateway = this.requestGateway(request);
		const ago = Date.now() - new Date(request.lastCheckedAt).getTime();
		return ago < 120_000
			? this.t('ord_req_checked_just_now', { gateway })
			: this.t('ord_req_checked_at', { time: this.when(request.lastCheckedAt), gateway });
	}

	/** Our own SMS carries our own pay link to a mobile in any country (owner, 24 Dec 2026), by core's check. */
	smsReachable(request: PaymentRequest): boolean {
		return smsDestination(request.sentTo.mobile) !== null;
	}

	/* ------------------------------------------------------------------ payments table (pl02, pl04, od08) */

	paymentMethodWords(payment: OrderPayment): string {
		if (payment.method === 'gateway' && payment.gateway) {
			const gateway = this.t(`ord_gateway_${payment.gateway.id}`);
			return this.t(payment.gateway.requestId ? 'ord_pay_method_link' : 'ord_pay_method_shop', { gateway });
		}
		return this.t(`ord_method_${payment.method}`);
	}

	recordedBy(payment: OrderPayment): string {
		if (payment.gateway) return payment.gateway.id === 'paypal' ? 'PayPal' : this.t('ord_recorded_by_gateway');
		return (payment.recordedBy && this.staffNames().get(payment.recordedBy)) || '—';
	}

	/** The Received column's date: a gateway payment's from its moment, the others' as typed. */
	receivedWhen(payment: OrderPayment): string {
		if (payment.gateway) return this.day(payment.recordedAt);
		return payment.receivedOn ? this.day(payment.receivedOn) : '—';
	}

	/** B7-RF3: a gateway payment's time, on its own line under the date ("10:31 am"); none for a date typed in. */
	receivedTime(payment: OrderPayment): string | null {
		return payment.gateway ? this.clock(payment.recordedAt) : null;
	}

	/** "10:31 am" in India time, as `when` writes it after the date. */
	clock(value: string): string {
		return this.when(value).split(', ').at(-1) as string;
	}

	/**
	 * B7-RF3 (picture r7-rf3-order): the payment's refund the gateway refused, so its Status reads "Refund refused" with
	 * the gateway's words, what is still due and the voucher; null while none is refused.
	 */
	refundRefused(payment: OrderPayment): NonNullable<AdminOrderDetail['refundsDue']>[number] | null {
		return (
			(this.detail()?.refundsDue ?? []).find((due) => due.paymentId === payment.id && due.status === 'failed') ??
			null
		);
	}

	/** B7-RF3: what refused or unanswered refunds still owe the buyer (the Summary's "Refund still due", in red). */
	readonly refundStillDue = computed(
		() => (this.detail()?.refundsDue ?? []).reduce((sum, due) => sum + Math.round(due.amountINR * 100), 0) / 100,
	);

	/** Brief 26 revision 8 (E3): what a gateway payment should bring into a payout, or the payout that paid it. */
	payoutLine(payment: OrderPayment): string | null {
		const paid = this.detail()?.payouts?.[payment.id];
		if (paid) {
			// Once its bank line is matched, the day of the match too ("· matched to HDFC current on 4 Dec").
			const key = !paid.bankName
				? 'ord_payment_paid_out'
				: paid.matchedOn
					? 'ord_payment_paid_out_matched'
					: 'ord_payment_paid_out_bank';
			return this.t(key, {
				date: shortDate(paid.date),
				reference: paid.payoutReference,
				bank: paid.bankName,
				matched: shortDate(paid.matchedOn ?? paid.date),
			});
		}
		const expected = payment.expected;
		if (!expected || !payment.gateway) return null;
		const charges = expected.chargesPaise + expected.gstPaise;
		// A gateway that converts the money itself (PayPal) keeps its fee and its exchange result apart on the payment
		// (core `expectedSettlement`): the page reads both figures and works out neither. A gain and a loss have their
		// own words; a record with no exchange figure, or none to speak of, reads as its fee alone.
		const exchange = expected.exchangePaise ?? 0;
		const key =
			exchange > 0
				? 'ord_payment_expected_exchange_gain'
				: exchange < 0
					? 'ord_payment_expected_exchange_loss'
					: `ord_payment_expected_${expected.source}`;
		// The gateway's own name, as its clearing account is named ("waiting in CCAvenue clearing").
		return this.t(key, {
			gateway: GATEWAY_NAMES[payment.gateway.id],
			gross: rupees(payment.amountINR),
			charges: rupees(charges / 100),
			exchange: rupees(Math.abs(exchange) / 100),
			net: rupees(expected.netPaise / 100),
		});
	}

	/* ------------------------------------------------------------------ items, buyer */

	/** od05: "ST-SLK-0118 · MRP ₹9,800 · ₹8,900", or the price alone. */
	linePrice(line: OrderLine): string {
		const price = this.money(line.unitPricePaid);
		const mrp = line.pricing?.mrpUnitINR;
		return mrp && mrp > line.unitPriceINR ? this.t('ord_line_mrp_price', { mrp: rupees(mrp), price }) : price;
	}

	/** The buyer's phone; a counter bill's that can't be read as a number, as it was typed. */
	buyerPhone(): string {
		const buyer = this.order()?.buyer;
		const mobile = buyer?.mobile;
		if (!mobile) return buyer?.mobileAsTyped ?? '';
		const digits = mobile.number.replace(/\D/g, '');
		const spaced =
			mobile.countryCallingCode === '91' && digits.length === 10
				? `${digits.slice(0, 5)} ${digits.slice(5)}`
				: digits;
		return `+${mobile.countryCallingCode} ${spaced}`;
	}

	time(value: string | null | undefined): string {
		if (!value) return '';
		return new Date(value).toLocaleTimeString('en-GB', {
			hour: '2-digit',
			minute: '2-digit',
			timeZone: 'Asia/Kolkata',
		});
	}

	/** The history comment; how an invoice address was confirmed is a code shown in the page's language. */
	historyComment(entry: OrderHistoryEntry): string {
		const comment = entry.comment ?? '';
		if (entry.kind === 'invoiceAddress' && (INVOICE_CONFIRMED_HOW as readonly string[]).includes(comment)) {
			return this.transloco.translate(`ord_confirmed_${comment}`);
		}
		return comment;
	}

	private locale(): string {
		return this.transloco.getActiveLang() === 'bn' ? 'bn-IN' : 'en-IN';
	}

	/* ------------------------------------------------------------------ actions */

	async updateStatus(): Promise<void> {
		const detail = this.detail();
		if (!detail) return;
		const popup = this.modals.open(OrderStatusPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_status_popup_title',
		});
		const instance = popup.componentInstance as OrderStatusPopup;
		instance.start(detail);
		// B7-RF3: once Cancel and refund has answered, the order changed even if the popup is closed by its × or Esc.
		const result: unknown = await popup.result.catch(() => instance.answer());
		if (!result) return this.readIfChanged(instance);
		// A refund refused or not answered: the amber toast, with the voucher to open, in place of "Status updated".
		const warning = Array.isArray(result) ? refundToast(result, this.t, rupees) : null;
		if (warning) await this.refreshWarning(warning);
		else await this.refresh('ord_status_saved');
	}

	/** "Make the tax invoice" on a checked stock-out note (Order to Invoice brief, picture 2). */
	async openInvoice(note: StockOutNoteView): Promise<void> {
		const detail = this.detail();
		if (!detail) return;
		const popup = this.modals.open(OrderMakeInvoice, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'mi_title',
			// While the invoice is being made the pop-up stays: Esc and a click outside wait for the answer.
			beforeDismiss: () => !(popup.componentInstance as OrderMakeInvoice).saving(),
		});
		const instance = popup.componentInstance as OrderMakeInvoice;
		instance.start(detail, note);
		const choice = (await popup.result.catch(() => null)) as StockOutInvoiceWrite['moneyLeft'] | null;
		if (!choice) {
			// OA-05: however the pop-up closed, the page shows the order and its notes as they are now.
			await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
			return;
		}
		await this.refresh('mi_made');
		// A choice for the money left other than "Hold" opens its flow at once, on the order as it now is.
		const fresh = this.detail();
		if (!fresh || choice === 'hold') return;
		if (choice === 'different_item') {
			void this.router.navigate(['/order/create'], { queryParams: { heldFrom: fresh.order.id } });
			return;
		}
		await this.moneyChanged(await openGiveBack(this.modals, fresh, choice === 'refund_own' ? 'own' : choice));
	}

	/** The Give back pop-up closed (picture 3): the order is read again, whether or not money went back (OA-05). */
	async moneyChanged(done: boolean): Promise<void> {
		if (done) await this.refresh('gb_done');
		else await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
	}

	/**
	 * Order to Invoice brief, picture 5 ("Nothing is lost from an order"): the items as rows. The server sends each
	 * line's rows (`lineTrail`): a line with pieces left out is two, what goes and what was left out.
	 */
	readonly itemRows = computed(() => itemRows(this.order()?.lines ?? [], this.detail()?.lineTrail));
	/** Picture 5, "Replaced by ST-…": the orders this order's held money was used on (the server's list). */
	readonly replacedBy = computed(() => this.detail()?.replacedBy ?? []);

	/** Why a left-out row's pieces couldn't go, in the stock-out note's own words. */
	leftOutWhy(row: OrderLineTrailRow): string {
		return leftOutWhy(row, this.t);
	}

	/** "Piece swapped: the first was stained" under a row whose piece was swapped; null otherwise. */
	swappedWords(row: OrderLineTrailRow | null | undefined): string | null {
		return row ? swappedWords(row, this.t) : null;
	}

	/**
	 * Picture 5, "Waiting to ship": the row's pieces are on a tax invoice and the order has not moved past Packed (once
	 * a parcel exists, the parcel chips say where each piece is).
	 */
	waitsToShip(row: OrderLineTrailRow | null | undefined): boolean {
		const status = this.order()?.status;
		return !!row && row.part === 'going' && row.invoiced && (status === 'processing' || status === 'packed');
	}

	/** OD11 A8: where a line's pieces are, one chip per parcel holding some and one for those still waiting. */
	lineChips(line: OrderLine): { pill: string; key: string; params: Record<string, unknown> }[] | null {
		const detail = this.detail();
		const progress = detail?.parcels;
		if (!detail?.shipments.length || !progress || !line.lineId || line.role === 'bundle') return null;
		const lineId = line.lineId;
		const places = detail.shipments.flatMap((shipment) => {
			const count =
				(progress.piecesByShipment[shipment.id] ?? []).find((p) => p.lineId === lineId)?.quantity ?? 0;
			return count ? [{ shipment, count }] : [];
		});
		const left = progress.leftByLine[lineId] ?? 0;
		const split = places.length + (left ? 1 : 0) > 1;
		const chips: { pill: string; key: string; params: Record<string, unknown> }[] = places.map(
			({ shipment, count }) => {
				const at = this.parcelStatus(shipment);
				return {
					pill: parcelPill(shipment),
					key: split ? 'ord_line_in_parcel_count' : 'ord_line_in_parcel',
					params: { count, status: this.t(`ord_status_${at}`), parcel: parcelShort(shipment.number) },
				};
			},
		);
		if (left)
			chips.push({
				pill: 'pending',
				key: split ? 'ord_line_waiting_count' : 'ord_line_waiting',
				params: { count: left },
			});
		return chips;
	}

	/** Picture 9: the place a parcel left from, by its name; null while they all left from one, or its own isn't known. */
	parcelFrom(shipment: Shipment): string | null {
		return this.detail()?.parcels?.fromByShipment?.[shipment.id]?.join(', ') ?? null;
	}

	/** OD11 A8: a parcel's pieces, "2 items: 1 × Red Banarasi Katan Silk Saree, 1 × …". */
	parcelPieces(shipment: Shipment): string {
		const detail = this.detail();
		const pieces = detail?.parcels?.piecesByShipment[shipment.id] ?? [];
		const items = pieces.reduce((sum, piece) => sum + piece.quantity, 0);
		const names = pieces.map((piece) => `${piece.quantity} × ${this.lineTitle(piece.lineId)}`).join(', ');
		return this.t(items === 1 ? 'ord_parcel_items_one' : 'ord_parcel_items', { count: items, names });
	}

	/** OD11 A8: what no parcel holds yet ("1 × Red Banarasi Katan Silk Saree, 2 × …"), or null. */
	readonly waitingPieces = computed(() => {
		const left = this.detail()?.parcels?.leftByLine ?? {};
		const names = Object.entries(left)
			.filter(([, count]) => count > 0)
			.map(([lineId, count]) => `${count} × ${this.lineTitle(lineId)}`);
		return names.length ? names.join(', ') : null;
	});

	private lineTitle(lineId: string): string {
		const line = this.detail()?.order.lines.find((row) => row.lineId === lineId);
		return line ? (line.title['en'] ?? line.sku) : lineId;
	}

	/**
	 * Owner, 7 Dec 2026: what Start a return's "Back to the … it was paid from (…)" names: the received rupee payments
	 * (PayPal money and the wallet's own share always go back to the wallet, a gift card's share to its cards).
	 */
	readonly rupeePaidFrom = computed(() =>
		(this.detail()?.payments ?? [])
			.filter((p) => p.state === 'received' && p.amountINR > 0 && rupeeChosen(p))
			.map(paidFromOf),
	);
	/** The received payments, for Start a return's Refund to table (one row per way the order was paid, 12 Dec 2026). */
	readonly receivedPayments = computed(() =>
		(this.detail()?.payments ?? []).filter((p) => p.state === 'received' && p.amountINR > 0),
	);
	/** Brief "Gift cards" A3: the gift card balance paid some of it, so a return's share of that goes back to the cards. */
	readonly giftCardPaid = computed(() =>
		(this.detail()?.payments ?? []).some((p) => p.state === 'received' && p.amountINR > 0 && giftCardBound(p)),
	);
	/** The wallet can take a return's rupees only when the order has a customer account to hold it. */
	readonly walletAskable = computed(() => {
		const buyer = this.detail()?.order.buyer;
		return !!(buyer?.kind === 'business' ? buyer.businessId : buyer?.customerId);
	});

	/** OD11 Q2: once a parcel has left, pieces still at the shop can be cancelled from the returns card. */
	readonly canCancelWaiting = computed(() => {
		const detail = this.detail();
		const status = detail?.order.status;
		return !!detail?.shipments.length && (status === 'shipped' || status === 'out_for_delivery');
	});

	/** OD11 A11 (Q2 B): the status popup in its cancel-pieces mode. */
	async cancelPiecesPopup(): Promise<void> {
		const detail = this.detail();
		if (!detail) return;
		const popup = this.modals.open(OrderStatusPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_status_popup_title',
		});
		const instance = popup.componentInstance as OrderStatusPopup;
		instance.startCancelPieces(detail);
		if (await popup.result.catch(() => null)) await this.refresh('ord_pieces_cancelled');
		else await this.readIfChanged(instance);
	}

	/** OD11: another parcel for the pieces still waiting, or one parcel updated; the status popup in that mode. */
	async parcelPopup(parcel: Shipment | null): Promise<void> {
		const detail = this.detail();
		if (!detail) return;
		const popup = this.modals.open(OrderStatusPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_status_popup_title',
		});
		const instance = popup.componentInstance as OrderStatusPopup;
		if (parcel) instance.startUpdateParcel(detail, parcel);
		else instance.startParcel(detail);
		if (await popup.result.catch(() => null)) await this.refresh('ord_status_saved');
		else await this.readIfChanged(instance);
	}

	/**
	 * Owner, 23 Dec 2026: the status pop-up reads the order again when it opens and when the server refuses a step as
	 * out of date. Closed without saving after it found the order changed, it leaves this page reading the order again,
	 * so the tab left open stops showing the order as it used to be.
	 */
	private async readIfChanged(popup: OrderStatusPopup): Promise<void> {
		if (popup.moved()) await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
	}

	/** OD11: a parcel's own status ("Delivered"), read the same way for parcels saved before it had one. */
	parcelStatus(parcel: Shipment): NonNullable<Shipment['status']> {
		return parcelStatusOf(parcel);
	}
	/** Still with the courier: its row offers Update; a parcel that has ended offers "Set back to on the way". */
	readonly parcelOnWay = parcelOnWay;
	/** The theme's pill for a parcel's status. */
	readonly parcelPill = parcelPill;

	/**
	 * A parcel marked delivered, come back or lost by mistake (a courier's wrong scan): set back to "on the way", with
	 * the reason. A refusal the server names (a credit note or a return still stands) is said in the page's language.
	 */
	async parcelBackOnWay(parcel: Shipment): Promise<void> {
		const order = this.order();
		if (!order) return;
		const done = await askReason(this.modals, {
			title: 'ord_parcel_back_on_way',
			body: 'ord_parcel_back_help',
			params: { parcel: parcel.number, status: this.t(`ord_status_${this.parcelStatus(parcel)}`) },
			label: 'ord_parcel_back_reason',
			confirm: 'ord_parcel_back_on_way',
			act: async (reason) => {
				try {
					return await firstValueFrom(
						this.gateway.parcelBackOnWay(order.id, parcel.id, {
							reason,
							from: this.parcelStatus(parcel),
							revision: order.revision,
						}),
					);
				} catch (error) {
					// The page behind reads the order again, so one changed meanwhile is not told to be reloaded.
					const { code } = orderRefusal(error);
					const words =
						code === 'stale_revision' ? this.t('ships_from_changed') : orderProblem(error, this.transloco);
					throw refusedAs(words);
				}
			},
		});
		if (done) await this.refresh('ord_status_saved');
		else await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
	}

	/** Ship on or after, saved as it is picked or cleared; one that is refused goes back to the day the order has. */
	async shipOnOrAfter(order: Order, day: string): Promise<void> {
		await this.run('shipAfter', async () => {
			try {
				await firstValueFrom(
					this.gateway.setShipOnOrAfter(order.id, { day: day || null, revision: order.revision }),
				);
			} catch (error) {
				this.shipDay.set(order.shipOnOrAfter ?? '');
				throw error;
			}
			await this.refresh(day ? 'ord_ship_after_saved' : 'ord_ship_after_cleared');
		});
	}

	async addComment(): Promise<void> {
		const order = this.order();
		if (!order) return;
		const done = await askReason(this.modals, {
			title: 'ord_add_comment',
			label: 'ord_comment',
			help: 'ord_comment_help',
			confirm: 'ord_add_comment',
			act: (comment) =>
				inOrderWords(this.transloco, () =>
					firstValueFrom(this.gateway.comment(order.id, { comment, revision: order.revision })),
				),
		});
		if (done) await this.refresh('ord_comment_saved');
	}

	async recordPayment(): Promise<void> {
		const order = this.order();
		if (!order) return;
		// Wallet brief V3.3: Record payment opens at the large size (724 px on an 820 px tablet).
		const popup = this.modals.open(OrderPaymentPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_payment_popup_title',
		});
		await (popup.componentInstance as OrderPaymentPopup).start(order, this.detail()?.exportOn === true);
		if (await popup.result.catch(() => null)) await this.refresh('ord_payment_saved');
	}

	/** Wallet brief W11: record a refund staff made inside PayPal (the large popup). */
	async recordPaypalRefund(): Promise<void> {
		const detail = this.detail();
		if (!detail) return;
		const popup = this.modals.open(OrderPaypalRefundPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
		});
		await (popup.componentInstance as OrderPaypalRefundPopup).start(detail);
		if (await popup.result.catch(() => null)) await this.refresh('ppr_recorded');
	}

	/** W14: a case recorded by hand. */
	recordDispute(): Promise<void> {
		return this.disputePopup('record', null);
	}

	/** W13–W18: what a dispute block asked for; a write-off approval needs no popup. */
	async onDisputeAction(action: DisputeAction): Promise<void> {
		if (action.kind === 'printReceipt') return this.printDisputeReceipt(action.dispute.id, action.index ?? 0);
		if (action.kind === 'letGo') return this.letDisputeHoldGo(action.dispute);
		if (action.kind === 'discard') return this.discardDispute(action.dispute);
		if (action.kind !== 'approve') return this.disputePopup(action.kind, action.dispute);
		this.busy.set('approve');
		try {
			const on = await this.todayFor('dispute.writtenOffOn', action.dispute.id);
			await firstValueFrom(
				this.gateway.approveDisputeWriteOff(action.dispute.id, {
					version: action.dispute.version,
					on,
				}),
			);
			await this.refresh('dsp_approved');
		} catch (error) {
			this.notifier.showError(orderProblem(error, this.transloco));
		} finally {
			this.busy.set(null);
		}
	}

	/** A-46: the order goes on although this dispute holds it; the reason stays in its History. */
	private async letDisputeHoldGo(dispute: PaymentDispute): Promise<void> {
		const done = await askReason(this.modals, {
			title: 'dsp_let_go_title',
			body: 'dsp_let_go_text',
			params: { what: this.t(`dsp_what_${dispute.kind}`), caseId: dispute.caseId },
			label: 'dsp_let_go_why',
			least: LET_GO_LEAST,
			confirm: 'dsp_let_go_button',
			act: (reason) =>
				inOrderWords(this.transloco, () =>
					firstValueFrom(this.gateway.letDisputeHoldGo(dispute.id, { reason })),
				),
		});
		if (done) await this.refresh('dsp_let_go_done');
		else await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
	}

	/** A draft that is no dispute of ours, discarded with why: the order and the wallet money it held are let go. */
	private async discardDispute(dispute: PaymentDispute): Promise<void> {
		// The same chargeback told under another number ends with it, so the pop-up names it.
		const { amount, reportedAmount = amount, otherCases = [] } = dispute;
		const others = otherCases.filter((other) => other.amount === reportedAmount).map(({ caseId }) => caseId);
		const done = await askReason(this.modals, {
			title: 'dsp_discard_title',
			body: others.length ? 'dsp_discard_text_others' : 'dsp_discard_text',
			params: {
				what: this.t(`dsp_what_${dispute.kind}`),
				caseId: dispute.caseId,
				others: others.join(', '),
			},
			label: 'dsp_discard_why',
			confirm: 'dsp_discard_button',
			confirmClass: 'btn-danger',
			act: (reason) =>
				inOrderWords(this.transloco, () =>
					firstValueFrom(this.gateway.discardDispute(dispute.id, { version: dispute.version, reason })),
				),
		});
		if (done) await this.refresh('dsp_discarded');
		else await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
	}

	/** Wallet brief v5 (Q21 A): a payment back's receipt opens as a payment's does. */
	private async printDisputeReceipt(disputeId: string, index: number): Promise<void> {
		await this.run('print-receipt', async () => {
			const blob = await firstValueFrom(this.gateway.disputeReceiptPdf(disputeId, index));
			const url = URL.createObjectURL(blob);
			window.open(url, '_blank', 'noopener');
			setTimeout(() => URL.revokeObjectURL(url), 60_000);
		});
	}

	private async disputePopup(mode: DisputePopupMode, dispute: PaymentDispute | null): Promise<void> {
		const detail = this.detail();
		if (!detail) return;
		const popup = this.modals.open(OrderDisputePopup, { centered: true, size: 'lg', windowClass: 'theme-modal' });
		await (popup.componentInstance as OrderDisputePopup).start(mode, detail, dispute);
		if (await popup.result.catch(() => null)) await this.refresh('dsp_saved');
	}

	/** A staff member's first name for a W12 row, or a dash when the order doesn't name them. */
	staffName(id: string | null): string {
		return (id && this.staffNames().get(id)) || '—';
	}

	/** Request online payment (oo07), or again after an expired or cancelled request (pl05). */
	async requestPayment(previous: PaymentRequest | null = null): Promise<void> {
		const order = this.order();
		if (!order) return;
		const popup = this.modals.open(OrderRequestPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_request_popup_title',
		});
		const instance = popup.componentInstance as OrderRequestPopup;
		await instance.start(order, previous, this.heldPieces());
		const sent = await popup.result.catch(() => null);
		// "Switch to ₹" there made this order again in rupees: its page opens, however the popup was closed.
		const remade = instance.remade();
		if (remade) await this.router.navigate(['/order/details', remade.order.id]);
		if (sent) await this.refresh('ord_request_sent_toast');
		else if (remade) await this.refresh('ord_rupees_made_toast');
	}

	/** The latest request, when it ended unpaid and nothing newer is waiting (pl05). */
	readonly lapsedRequest = computed(() => {
		const latest = this.requests()[0];
		return latest && (latest.status === 'expired' || latest.status === 'cancelled') ? latest : null;
	});

	/** oo02: "Open order since 4 Sep (77 days)". */
	readonly openDays = computed(() => {
		const opened = this.order()?.openedAt;
		return opened ? Math.max(0, Math.floor((Date.now() - new Date(opened).getTime()) / 86_400_000)) : 0;
	});
	readonly buyerFirstName = computed(() => firstName(this.order()?.buyer?.name ?? ''));
	/** "Paid (4 payments)": the payments that came in. */
	readonly receivedCount = computed(
		() => (this.detail()?.payments ?? []).filter((payment) => payment.state === 'received').length,
	);

	/* ------------------------------------------------- sets, free items and the Pack list (brief E07–E08) */

	/** The lines a line holds: a set's pieces and extras, a piece's or a product's free items. */
	childrenOf(line: OrderLine): OrderLine[] {
		return (this.order()?.lines ?? []).filter((row) => row.parentLineId && row.parentLineId === line.lineId);
	}

	private lineById(id: string | null): OrderLine | undefined {
		return id ? this.order()?.lines.find((row) => row.lineId === id) : undefined;
	}

	/** 2 for a free item under a set's piece, 1 for other children, 0 for a line of its own. */
	depthOf(line: OrderLine): number {
		if (!line.parentLineId) return 0;
		return this.lineById(line.parentLineId)?.parentLineId ? 2 : 1;
	}

	/** A piece's number in its set. */
	pieceNumber(line: OrderLine): number {
		const parent = this.lineById(line.parentLineId);
		return parent
			? this.childrenOf(parent)
					.filter((row) => row.role === 'piece')
					.indexOf(line) + 1
			: 0;
	}

	/** A set's line shows what its children cost together (its own line holds no money). */
	setTotalPaid(line: OrderLine): number {
		return this.childrenOf(line).reduce((sum, row) => sum + row.lineTotalPaid, 0);
	}

	/** "3 pieces + 1 extra" under a set's name. */
	setCounts(line: OrderLine): string {
		const children = this.childrenOf(line);
		const pieces = children.filter((row) => row.role === 'piece').length;
		const extras = children.filter((row) => row.role === 'extra').length;
		const words = this.t(pieces === 1 ? 'ord_set_pieces_one' : 'ord_set_pieces', { count: pieces });
		return extras ? `${words} ${this.t('ord_set_extras', { count: extras })}` : words;
	}

	/** A child's size or colour, as the order kept it. */
	attributeValues(line: OrderLine): string[] {
		return Object.values(line.attributes ?? {});
	}

	freeCount(line: OrderLine): number {
		return this.childrenOf(line).filter((row) => row.role === 'free').length;
	}

	/** Lines of their own (a product or a set), numbered as the Pack list names them. */
	// Never-run fallback removed: only packRows reads this, and only once it has an order.
	private readonly topLines = computed(() => (this.order() as Order).lines.filter((line) => !line.parentLineId));

	/** Every physical piece in the parcel, flat, with where it comes from (E08). */
	readonly packRows = computed(() => {
		const order = this.order();
		if (!order) return [];
		const tops = this.topLines();
		// Never-run branch removed: every caller below hands over a line it has.
		const lineNo = (line: OrderLine) => tops.indexOf(line) + 1;
		const setName = (line: OrderLine | undefined) => line?.title.en ?? '';
		return order.lines
			.filter((line) => line.role !== 'bundle')
			.map((line) => {
				const parent = this.lineById(line.parentLineId);
				// The words are looked up in the template, so they follow the language once it has loaded.
				let from: { key: string; params: Record<string, unknown> };
				if (!parent) from = { key: 'ord_pack_from_line', params: { n: lineNo(line) } };
				else if (line.role === 'piece') {
					from = { key: 'ord_pack_from_piece', params: { set: setName(parent), n: this.pieceNumber(line) } };
				} else if (line.role === 'extra')
					from = { key: 'ord_pack_from_extra', params: { set: setName(parent) } };
				else if (parent.role === 'piece') {
					from = {
						key: 'ord_pack_from_free_piece',
						params: { n: this.pieceNumber(parent), set: setName(this.lineById(parent.parentLineId)) },
					};
				} else from = { key: 'ord_pack_from_free_line', params: { n: lineNo(parent) } };
				// Lines without options may come without these fields; a missing one must never stop the page.
				const options = [
					...Object.values(line.attributes ?? {}),
					...(line.addons ?? []).map((addon) => `${addon.label ?? addon.code}: ${addon.value}`),
				].join(' · ');
				return { line, from, options, ticked: (order.packTicks ?? []).includes(line.lineId ?? '') };
			});
	});
	/** The Pack list shows while the order is being packed. */
	readonly packing = computed(() => ['placed', 'processing'].includes(this.order()?.status ?? ''));
	readonly packTicked = computed(() => this.packRows().filter((row) => row.ticked).length);
	readonly packPieces = computed(() => this.packRows().reduce((sum, row) => sum + row.line.quantity, 0));
	/** Mark packed opens once every piece is ticked (the server checks it again). */
	readonly packDone = computed(() => this.packRows().every((row) => row.ticked));

	async tick(line: OrderLine, ticked: boolean): Promise<void> {
		const order = this.order();
		if (!order || !line.lineId) return;
		await this.run(`pack:${line.lineId}`, async () => {
			await firstValueFrom(
				this.gateway.packTick(order.id, { lineId: line.lineId as string, ticked, revision: order.revision }),
			);
			await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
		});
	}

	/** Print pack list: the packing slip (every piece flat, a tick box each, no prices) opens as a PDF. */
	async printPackList(): Promise<void> {
		const order = this.order();
		if (!order) return;
		await this.run('print-pack', async () => {
			const blob = await firstValueFrom(this.gateway.packingSlip(order.id));
			const url = URL.createObjectURL(blob);
			window.open(url, '_blank', 'noopener');
			setTimeout(() => URL.revokeObjectURL(url), 60_000);
		});
	}

	/** Print receipt: the payment's receipt voucher opens as a PDF. */
	async printReceipt(paymentId: string): Promise<void> {
		const order = this.order();
		if (!order) return;
		await this.run('print-receipt', async () => {
			const blob = await firstValueFrom(this.gateway.receiptPdf(order.id, paymentId));
			const url = URL.createObjectURL(blob);
			window.open(url, '_blank', 'noopener');
			setTimeout(() => URL.revokeObjectURL(url), 60_000);
		});
	}

	async markPacked(): Promise<void> {
		const order = this.order();
		if (!order) return;
		await this.run('packed', async () => {
			await firstValueFrom(
				this.gateway.changeStatus(order.id, {
					to: 'packed',
					comment: null,
					shipped: null,
					delivered: null,
					cancel: null,
					lineIds: [],
					revision: order.revision,
				}),
			);
			await this.refresh('ord_status_saved');
		});
	}

	readonly heldPieces = computed(() =>
		(this.order()?.lines ?? []).reduce((sum, line) => sum + (line.held ? line.quantity : 0), 0),
	);

	async addInvoiceAddress(): Promise<void> {
		const order = this.order();
		if (!order) return;
		const popup = this.modals.open(OrderInvoiceAddressPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_invoice_address_popup_title',
		});
		(popup.componentInstance as OrderInvoiceAddressPopup).start(order);
		if (await popup.result.catch(() => null)) await this.refresh('ord_invoice_address_saved');
	}

	/** ✕ on a held line of an open order (oo06): says what happens to the balance before it goes. */
	async removeLine(line: OrderLine): Promise<void> {
		const order = this.order();
		if (!order || !line.lineId) return;
		const balance = order.balance;
		const goodsAfter = Math.max(0, (balance?.goodsINR ?? 0) - line.lineTotalINR);
		const dueAfter = Math.max(
			0,
			goodsAfter + (balance?.shippingINR ?? 0) - (balance?.couponINR ?? 0) - (balance?.paidINR ?? 0),
		);
		const answer = await askConfirmComment(this.modals, {
			icon: 'ri-close-circle-line',
			title: 'ord_remove_line_title',
			body: 'ord_remove_line_body',
			params: {
				count: line.quantity,
				title: line.title.en,
				drop: rupees(line.lineTotalINR),
				goods: rupees(goodsAfter),
			},
			items: [
				this.transloco.translate('ord_remove_line_paid', {
					paid: rupees(balance?.paidINR ?? 0),
					due: rupees(dueAfter),
				}),
			],
			yes: line.quantity === 1 ? 'ord_remove_line_yes_one' : 'ord_remove_line_yes',
			cancel: line.quantity === 1 ? 'ord_remove_line_keep_one' : 'ord_remove_line_keep',
			danger: true,
			comment: { label: 'ord_comment_optional', placeholder: 'ord_remove_line_placeholder' },
		});
		if (!answer) return;
		await this.run(`remove:${line.lineId}`, async () => {
			await firstValueFrom(
				this.gateway.removeOpenLine(order.id, {
					lineId: line.lineId as string,
					reason: answer.comment || null,
					revision: order.revision,
				}),
			);
			await this.refresh('ord_line_removed');
		});
	}

	/** Close the open order (oo08); "Request online now" goes straight on to the request popup. */
	async closeOrder(): Promise<void> {
		const order = this.order();
		if (!order) return;
		const popup = this.modals.open(OrderClosePopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_close_popup_title',
		});
		await (popup.componentInstance as OrderClosePopup).start(order);
		const outcome = (await popup.result.catch(() => null)) as CloseOutcome | null;
		if (!outcome) return;
		await this.refresh('ord_order_closed');
		if (outcome.then === 'requestOnline' && outcome.dueINR > 0) {
			const fresh = await this.query.refetch();
			if (fresh.data) await this.requestPayment(null);
		}
	}

	/**
	 * A-31: the two ways a payment typed in by hand is taken back, offered while it still counts as received and no
	 * refund has reached it (the server's own rule, `paymentUndoRefusal`).
	 */
	paymentStands(payment: OrderPayment): boolean {
		return (
			payment.state === 'received' &&
			TYPED_BY_HAND.includes(payment.method) &&
			!(payment.refundedINR ?? 0) &&
			!(payment.refundClaimedINR ?? 0)
		);
	}

	/** A-31 "Cheque bounced": the money came and failed; the order is due again from the bank's return day. */
	async paymentBounced(payment: OrderPayment): Promise<void> {
		const order = this.order();
		if (!order) return;
		const done = await askBounced(this.modals, {
			what: rupees(payment.amountINR),
			receivedOn: payment.receivedOn ?? istDay(payment.recordedAt),
			// An order's buyer has no account to carry a bank's charge: none is offered here.
			chargeLedgers: [],
			act: (write) => firstValueFrom(this.gateway.paymentBounced(order.id, payment.id, write)),
		});
		if (done) await this.refresh('bounced_done');
	}

	/** A-31 "Receipt entered wrongly": the payment never happened; the order is due again. */
	async paymentEnteredWrongly(payment: OrderPayment): Promise<void> {
		const order = this.order();
		if (!order) return;
		const done = await askUndo(this.modals, this.transloco, {
			title: 'receipt_wrong_title',
			body: 'receipt_wrong_body',
			params: { what: rupees(payment.amountINR) },
			act: (reason) => firstValueFrom(this.gateway.paymentEnteredWrongly(order.id, payment.id, reason)),
		});
		if (done) await this.refresh('receipt_wrong_done');
	}

	/** Today in India by the API's clock, never this computer's: the day of a step that asks for none. */
	private async todayFor(field: DateFieldId, record: string): Promise<string> {
		return (await firstValueFrom(this.dates.bounds({ field, record }))).today;
	}

	async markReceived(payment: OrderPayment): Promise<void> {
		const order = this.order();
		if (!order) return;
		const receivedOn = signal('');
		const done = await askReason(this.modals, {
			title: 'ord_mark_received',
			body: 'ord_mark_received_body',
			params: { amount: rupees(payment.amountINR) },
			label: 'ord_utr',
			day: { label: 'ord_received_on', field: 'payment.receivedOn', record: order.id, value: receivedOn },
			confirm: 'ord_mark_received',
			// A-21, A-22: that day's month shut for receipts: "Book it on <day>?" is asked, as on Record payment.
			act: (reference) =>
				inOrderWords(this.transloco, () =>
					sendOrBookOnInWords(this.modals, this.transloco, async (bookOn) =>
						firstValueFrom(
							this.gateway.markReceived(order.id, payment.id, {
								reference,
								receivedOn: receivedOn(),
								bookOn,
								revision: order.revision,
							}),
						),
					),
				),
		});
		if (done) await this.refresh('ord_payment_saved');
	}

	async checkRequest(request: PaymentRequest): Promise<void> {
		const order = this.order();
		if (!order) return;
		await this.run(`check:${request.id}`, async () => {
			const result = await firstValueFrom(this.gateway.checkRequest(order.id, request.id));
			if (result.recorded && result.payment) {
				// pl02: "Payment received: ₹15,800 through the INR gateway, reference 313012345678. …"
				await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
				// "… the customer was emailed" only when the email went, as the order read again says.
				const went = emailWent(this.order(), ({ kind, to }) => kind === 'payment' || to === 'placed');
				if (went === 'sent')
					this.notifier.showSuccess(
						this.t('ord_request_paid_detail_toast', {
							amount: rupees(result.payment.amountINR),
							gateway: this.requestGateway(request),
							reference: result.payment.reference ?? '—',
						}),
					);
				else this.sayPaid(went);
				return;
			}
			await this.refresh(result.recorded ? 'ord_request_paid_toast' : 'ord_request_not_paid');
		});
	}

	/** The payment is recorded; of its email only what is known: waiting, refused, or nothing when none was to go. */
	private sayPaid(went: Exclude<MessageWent, 'sent'> | null): void {
		const paid = this.t('ord_request_paid_toast');
		if (went === 'failed') this.notifier.showWarning(`${paid} · ${emailWords(this.transloco, went)}`);
		else if (went === 'waiting') this.notifier.showSuccess(`${paid} · ${emailWords(this.transloco, went)}`);
		else this.notifier.showSuccess(paid);
	}

	/** Send as SMS / Send as email (pr01, pr02): the exact message first, sent only when pressed. */
	async sendMessage(request: PaymentRequest, channel: SendChannel): Promise<void> {
		const order = this.order();
		if (!order) return;
		const popup = this.modals.open(OrderSendPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'order_send_popup_title',
		});
		void (popup.componentInstance as OrderSendPopup).start(order, request, channel);
		const outcome = (await popup.result.catch(() => null)) as SendOutcome | null;
		if (!outcome) return;
		await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
		if (outcome.status === 'sent' || outcome.status === 'delivered') {
			this.notifier.showSuccess(this.t('ord_send_result_sent'));
		} else if (outcome.status === 'queued') {
			this.notifier.showSuccess(this.t('ord_send_result_queued'));
		} else {
			this.notifier.showError(
				this.t('ord_send_result_not_sent', { why: this.t(`ord_send_why_${outcome.status}`) }),
			);
		}
	}

	async cancelRequest(request: PaymentRequest): Promise<void> {
		const order = this.order();
		if (!order) return;
		await this.run(`cancel:${request.id}`, async () => {
			await firstValueFrom(this.gateway.cancelRequest(order.id, request.id));
			await this.refresh('ord_request_cancelled_toast');
		});
	}

	async copy(text: string | null): Promise<void> {
		if (!text) return;
		try {
			await navigator.clipboard.writeText(text);
			this.notifier.showSuccess(this.transloco.translate('ord_link_copied'));
		} catch {
			this.notifier.showError(this.transloco.translate('ord_copy_failed'));
		}
	}

	async eDocument(kind: 'eInvoice' | 'eWayBill'): Promise<void> {
		const order = this.order();
		if (!order) return;
		await this.run(`raise:${kind}`, async () => {
			const raised = await firstValueFrom(
				kind === 'eInvoice' ? this.gateway.raiseEInvoice(order.id) : this.gateway.raiseEWayBill(order.id),
			);
			if (raised.outcome === 'raised') {
				await this.refresh('ord_edoc_saved');
				return;
			}
			// Generate on a packed order issues its tax invoice first (D1, EI5B): the card shows it, and the
			// by-hand popup names the invoice the server will record the details against (OS-11), since its number
			// is what goes on the portal. The server says which; the page picks none itself.
			await this.queryClient.invalidateQueries({ queryKey: INVOICE_KEYS.forOrder(order.id) });
			// A refusal is said, and the by-hand way stays open with the reason in it (owner, 23 Nov 2026: by hand is
			// always there beside a direct or provider path).
			const refused = raised.outcome === 'refused' ? edocRefusal(kind, raised.message, this.t) : null;
			if (refused) this.notifier.showError(refused);
			// No connection, or one that could not be used this time: the details are typed in by hand (owner,
			// 2026-11-20), and the pop-up says which of the two it is (AE7).
			const popup = this.modals.open(OrderEDocPopup, {
				centered: true,
				size: 'lg',
				windowClass: 'theme-modal',
				ariaLabelledBy: 'order_edoc_popup_title',
			});
			const box = popup.componentInstance as OrderEDocPopup;
			box.start(order, kind, raised.invoice?.number ?? null, refused);
			if (raised.outcome === 'notConnected' && raised.why) box.why.set(raised.why);
			if (await popup.result.catch(() => null)) await this.refresh('ord_edoc_saved');
		});
	}

	private async run(key: string, work: () => Promise<void>): Promise<void> {
		this.busy.set(key);
		try {
			await work();
		} catch (error) {
			this.notifier.showError(orderProblem(error, this.transloco));
		} finally {
			this.busy.set(null);
		}
	}

	/** EW1–EW7: an e-way bill action saved in its box reads the order again; the box says what it did, so no toast here. */
	async ewbChanged(): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
	}

	private async refresh(message: string): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
		this.notifier.showSuccess(this.transloco.translate(message));
	}

	/** B7-RF3: the order read again, and the amber toast; its fix link keeps it open until used or closed. */
	private async refreshWarning(warning: { title: string; message: string; fix: AdminToastFix }): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: [...ORDERS_KEY] });
		this.notifier.showWarning(warning.message, { title: warning.title, fix: warning.fix });
	}
}
