import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	type OnModuleInit,
} from '@nestjs/common';
import {
	type AdminOrderDetail,
	AttentionReason,
	type CreditNote,
	type DateStamp,
	type EInvoiceWrite,
	type EWayBillWrite,
	type InvoiceAddressWrite,
	type ManualPaymentWrite,
	type MarkPaymentReceivedWrite,
	type Order,
	type OrderHistoryEntry,
	type OrderLine,
	type OrderListQuery,
	type OrderListResponse,
	type OrderListRow,
	type OrderPayment,
	type RefundVoucher,
	type OrderSettings,
	type ParcelProgress,
	type ParcelStatusWrite,
	type ParcelWrite,
	type PaymentRequest,
	type RaiseEDocumentResult,
	type Shipment,
	type ParcelPiece,
	type ShipOnOrAfterWrite,
	type ShippedWrite,
	type StatusChangeWrite,
	type StockOutNote,
	type TaxInvoice,
} from '@saha-textile/contracts';
import {
	cashBuyerOf,
	type AdminOrderRepository,
	type AdminUserRepository,
	allowedNextStatuses,
	type AuditLogRepository,
	type BankRepository,
	type BankStatementRepository,
	type BusinessRepository,
	canMoveTo,
	countryAbroad,
	type CouponRepository,
	type CreditNoteRepository,
	type DateRecordFacts,
	derivePaymentStatus,
	dispatchWay,
	disputeHoldReason,
	disputeMoney,
	disputeOwedINR,
	giftCardUndoneOnCancel,
	invoicedPieces,
	invoiceMoney,
	lineTrail,
	paymentCameIn,
	replacedByOrders,
	invoicedTotalINR,
	LEFT_BEFORE_INVOICE,
	leftBeforeInvoice,
	leftOutOf,
	lineFrom,
	noteMoney,
	noteOutcomes,
	type OrderMoney,
	orderMoney,
	orderSummary,
	orderTotals,
	eDocumentsRequired,
	eWayBillGateReached,
	exportOn,
	type EInvoicePort,
	giftCardRefundPreviews,
	type EWayBillPort,
	isExport,
	isPlaceable,
	isRequestActive,
	isRequestOpen,
	istDay,
	itemsIn,
	type LedgerRepository,
	manualPaymentPrefill,
	openTooLong,
	orderSettingToShow,
	orderBalance,
	orderGiftCardsINR,
	type PlacedOrderNotice,
	type OrderPaymentRepository,
	type OrderSettingsRepository,
	packLines,
	packListIncomplete,
	orderMovedByParcels,
	parcelCanMove,
	parcelEnded,
	parcelOnTheWay,
	parcelPieces,
	parcelProblem,
	parcelStateOf,
	type PaymentDisputeRepository,
	type PaymentRequestRepository,
	type PaypalRefundRepository,
	piecesOf,
	placeIn,
	type PlaceReach,
	type PlaceSet,
	placesOf,
	placeVerdict,
	promoLeftPaise,
	refundablePayments,
	refundLeft,
	refundVoucherActions,
	requestsBeyondDue,
	type RefundVoucherRepository,
	remittanceFigures,
	roundMoney,
	type SettlementRepository,
	shipmentProgress,
	type ShipmentRepository,
	shipmentStatusOf,
	statusNotices,
	type ShippingRuleRepository,
	shrinkLine,
	STATUS_MESSAGES,
	type StatusMachineOrder,
	type StatusMachineSettings,
	type TaxInvoiceRepository,
	type TransactionContext,
	undecidedLines,
	type TransactionManagerPort,
	type StockOutNoteRepository,
	type WalletRepository,
	gstStateCodeOf,
	type LocationRepository,
} from '@saha-textile/core-domain';

import { EDocsService, type EWayBillChange } from '../edocs/edocs.service';
import { type PaidNow, paidNow } from '../documents/payment-line';
import { BooksDocumentsService } from '../invoicing/books-documents.service';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { AccountHoldService } from '../invoicing/account-hold.service';
import { CreditRemindersService } from './credit-reminders.service';
import { PayLinks } from './pay-links';
import { InvoicesService } from '../invoicing/invoices.service';
import { BooksPostingService } from '../ledger/books-posting';
import { AddressBookService } from '../addresses/address-book.service';
import { CashReceiptLimit } from '../cash/cash-receipt-limit';
import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import type { DatePerson } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import { firaFacts, paymentFacts } from '../date-rules/records-money';
import { portalPaperFacts, shippingBillFacts } from '../date-rules/records-order-papers';
import { deliveredOnFacts, shippedOnFacts } from '../date-rules/records-orders';
import { accountsRefusal } from '../ledger/accounts-refusal';
import {
	ADMIN_ORDER_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BANK_REPOSITORY,
	BANK_STATEMENT_REPOSITORY,
	BUSINESS_REPOSITORY,
	EINVOICE_PORT,
	EWAYBILL_PORT,
	LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	COUPON_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	PAYMENT_REQUEST_REPOSITORY,
	PAYPAL_REFUND_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SETTLEMENT_REPOSITORY,
	SHIPMENT_REPOSITORY,
	SHIPPING_RULE_REPOSITORY,
	STOCK_OUT_NOTE_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
	WALLET_REPOSITORY,
} from '../infra/tokens';
import { APP_CONFIG } from '../config/app-config';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { OrderPictures } from '../orders/order-pictures';
import { homeCountryOf } from '../shipping/home-country';
import { DEFAULT_SHIPPING_SETTINGS } from '../shipping/shipping-admin.service';
import { orderMoved, parcelMoved, refuseIfMoved } from './order-moved';
import { OrderNoticesService, type OrderNoticeFacts, parcelFactsOf } from './order-notices.service';
import { giveCouponUsesBack, spendCouponUses } from './coupon-uses';
import { OrderStock } from './order-stock';
import { ParcelChallansService } from './parcel-challans.service';
import { PieceHolds } from './piece-holds';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { auditOrdersChange, refuseStale } from '../orders-setup/orders-audit';

export interface Actor {
	id: string | null;
	name: string | null;
	/**
	 * Where the person may change something, from the place guard (Users and Roles round 3). Absent for the system,
	 * the courier's news and a job: then no location is checked. With it, a step that touches one location's part of
	 * an order (the pieces a parcel takes) or every location's part (a cancel) is refused outside these locations.
	 */
	act?: PlaceSet;
	/**
	 * A-22: the signed-in person may post into a month closed for staff (they hold `accounts.lock`), read from the
	 * session by the controller that built this. Absent for the system, a courier's news and a job: then no.
	 */
	mayPostWhenClosed?: boolean;
	/** What the person's rights change about the days they may enter (`datePersonOf`). Absent for the same three. */
	dates?: DatePerson;
}

/** What the status machine reads beside the order: its issued tax invoices, and whether tax invoices are on. */
export interface MachineFacts {
	/** The pieces of each line on the order's issued tax invoices (`invoicedPieces`). */
	invoiced?: ReadonlyMap<string, number>;
	/**
	 * Settings › Features › Tax invoices, as read for this request. Left out only where the service is built by hand
	 * without the invoices service (never in the running API): the switch is then not asked at all.
	 */
	taxInvoicesOn?: boolean;
	/**
	 * OS-11: whether an issued tax invoice of the order still has no IRN on record (an order from two places has two
	 * invoices, and each needs its own). Left out when the order has no issued invoice: its own copy decides, as before.
	 */
	irnMissing?: boolean;
}

/** Statuses in which every piece of an order is still with us (A-46: what a payment dispute can hold back). */
const STILL_HERE: readonly Order['status'][] = ['open', 'awaiting_payment', 'placed', 'processing', 'packed'];
/** A piece of the order is still here to be sent: all of them, or those no parcel holds yet. */
const stillToSend = (order: Order, parcels: Pick<ParcelProgress, 'canAddParcel'>): boolean =>
	STILL_HERE.includes(order.status) || parcels.canAddParcel;

/** What the pieces a stock-out note left out come to among the order's goods: they never travel, so need no e-way bill. */
const goodsLeftOut = (lines: Order['lines']): number =>
	lines.reduce(
		(sum, line) => sum + line.lineTotalINR - (shrinkLine(line, line.quantity - leftOutOf(line))?.lineTotalINR ?? 0),
		0,
	);

/** The status machine's view of an order. */
export function machineOrder(
	order: Order,
	shipments: readonly Shipment[] = [],
	facts: MachineFacts = {},
): StatusMachineOrder {
	const progress = shipmentProgress(order.lines, shipments);
	const invoiced = facts.invoiced ?? new Map<string, number>();
	return {
		status: order.status,
		buyerKind: order.buyer?.kind ?? 'person',
		invoiceAddressNeeded: order.addresses?.invoice.needed ?? false,
		// A line left out whole on its stock-out note has no piece that may still go.
		lines: order.lines
			.filter((line) => leftOutOf(line) < line.quantity)
			.map((line) => ({ madeToOrder: line.madeToOrder ?? false })),
		// OS-05: while tax invoices are on, Packed comes only from the stock-out notes' invoices.
		invoiceFirst: !!facts.taxInvoicesOn && undecidedLines(order, invoiced).length > 0,
		// Owner, 23 Dec 2026: with the switch off no tax invoice can be made, so Packed waits for the switch. Before, the
		// order then fell back to Pack list ticks, a list the order page no longer shows.
		taxInvoicesOff: facts.taxInvoicesOn === false && undecidedLines(order, invoiced).length > 0,
		// OS-04: with a tax invoice standing, a cancel goes with its credit note.
		invoiced: invoiced.size > 0,
		placeable: isPlaceable(order.paymentStatus),
		hasEInvoice: facts.irnMissing === undefined ? !!order.eInvoice : !facts.irnMissing,
		hasEWayBill: !!order.eWayBill,
		goodsINR: round2((order.balance?.goodsINR ?? order.subtotalINR) - goodsLeftOut(order.lines)),
		packListIncomplete: packListIncomplete(order),
		// OD11: pieces in no parcel yet. An order shipped before parcels were recorded has none, and is never held.
		unshippedItems: shipments.length ? progress.orderItems - progress.shippedItems : 0,
		undeliveredParcels: progress.undeliveredShipments,
		// A-46: an open or lost payment dispute holds the order, read from the order itself.
		disputeHold: disputeHoldReason(order),
	};
}

/** OD11: the parcels' progress for the order page ("2 of 5 items shipped", and whether another parcel can leave). */
export function parcelProgressOf(order: Order, shipments: readonly Shipment[]): ParcelProgress {
	const progress = shipmentProgress(order.lines, shipments);
	return {
		orderItems: progress.orderItems,
		shippedItems: progress.shippedItems,
		deliveredItems: progress.deliveredItems,
		unshippedLineIds: progress.unshippedLineIds,
		leftByLine: progress.leftByLine,
		itemsByShipment: Object.fromEntries(shipments.map((s) => [s.id, itemsIn(order.lines, s)])),
		piecesByShipment: Object.fromEntries(shipments.map((s) => [s.id, piecesOf(order.lines, s)])),
		canAddParcel:
			(order.status === 'shipped' || order.status === 'out_for_delivery') && progress.unshippedLineIds.length > 0,
	};
}

/** OD11 A9: the orders list's parcel line, only for an order in several parcels or with pieces still waiting. */
export function listParcels(order: Order, shipments: readonly Shipment[]): OrderListRow['parcels'] {
	if (!shipments.length) return null;
	const progress = shipmentProgress(order.lines, shipments);
	const waiting = progress.unshippedLineIds.length > 0;
	if (shipments.length < 2 && !waiting) return null;
	return {
		sent: shipments.length,
		waiting,
		orderItems: progress.orderItems,
		shippedItems: progress.shippedItems,
		deliveredItems: progress.deliveredItems,
	};
}

/**
 * A line's cost per piece once some of its pieces have left: the pieces sold earlier and these, weighted by count. The
 * first sale (or a line never costed) takes this sale's cost; a sale that drew no costed layer keeps what it had.
 */
function blendedCost(
	line: Order['lines'][number],
	before: number,
	count: number,
	cost: number | undefined,
): number | null {
	if (cost === undefined) return line.unitCostINR ?? null;
	if (!before || line.unitCostINR == null) return cost;
	return roundMoney((line.unitCostINR * before + cost * count) / (before + count));
}

/**
 * `eInvoiceEnabled`: whether this business's GSTIN is e-invoice enabled today (Settings › E-invoice and e-way bill,
 * accounts brief addendum 2). A GSTIN that isn't enabled can't get an IRN, so Shipped doesn't wait for one.
 * `eWayBillLimitINR`: Rule 138's limit for the order's movement today, from RS-GST (owner lock, 12 Dec 2026; null:
 * none in force, so no e-way bill).
 */
export function machineSettings(
	settings: OrderSettings,
	eInvoiceEnabled = true,
	eWayBillLimitINR: number | null = null,
): StatusMachineSettings {
	return {
		outForDeliveryOnlyFromCourier: settings.outForDeliveryOnlyFromCourier,
		eInvoiceRequired: eInvoiceEnabled && settings.eInvoiceRequired,
		eWayBillThresholdINR: eWayBillLimitINR,
		courierConnected: false,
	};
}

/** What the list's "Needs attention" filter finds, stored with each save (time-based reasons are worked out on read). */
export function metaOf(order: Order): { attention: AttentionReason[] } {
	const attention: AttentionReason[] = [];
	if (order.addresses?.invoice.needed) attention.push('invoiceAddressNeeded');
	if (order.paymentStatus === 'pending_at_bank') attention.push('pendingAtBank');
	if (order.paymentReview) attention.push('paymentReview');
	return { attention };
}

/**
 * Why an order waits on staff (ol03): worked out from the order, its payments and its requests. The reminder on open
 * orders only shows, so a list still opens without it while its setting cannot be read.
 */
export function attentionOf(
	order: Order,
	requests: readonly PaymentRequest[],
	settings: OrderSettings,
	now: Date,
): AttentionReason[] {
	const reasons: AttentionReason[] = [];
	if (order.addresses?.invoice.needed) reasons.push('invoiceAddressNeeded');
	if (
		order.status === 'awaiting_payment' &&
		requests.length > 0 &&
		!requests.some((request) => isRequestOpen(request, now)) &&
		requests.some((request) => request.status !== 'paid')
	) {
		reasons.push('requestExpiredUnpaid');
	}
	if (order.paymentStatus === 'pending_at_bank') reasons.push('pendingAtBank');
	if (order.paymentReview) reasons.push('paymentReview');
	const openOrders = order.status === 'open' ? orderSettingToShow(settings, 'openOrders') : null;
	if (openOrders?.enabled && order.openedAt && openTooLong(order.openedAt, now, openOrders.remindAfterDays)) {
		reasons.push('openTooLong');
	}
	return reasons;
}

/**
 * The line under the payment chip (ol02), as data: the live request, the last payment received, or
 * how an unpaid order will be paid (cash on delivery, on account with its due day).
 */
export function paymentDetailOf(
	payments: readonly OrderPayment[],
	requests: readonly PaymentRequest[],
	now: Date,
	order?: Pick<Order, 'paymentStatus' | 'onAccountDueOn'>,
): OrderListRow['paymentDetail'] {
	const live = requests.find((request) => isRequestActive(request, now));
	if (live) return { kind: 'request', gateway: live.gateway, until: live.expiresAt };
	if (order?.paymentStatus === 'due_on_delivery') return { kind: 'cashOnDelivery' };
	if (order?.paymentStatus === 'on_account') return { kind: 'onAccount', dueOn: order.onAccountDueOn ?? null };
	const last = [...payments].reverse().find((payment) => payment.state === 'received');
	if (!last) return null;
	return {
		kind: 'payment',
		method: last.method,
		referenceStart: last.reference ? last.reference.slice(0, 4) : null,
		reference: last.method === 'gateway' ? null : last.reference,
		gateway: last.gateway?.id ?? null,
	};
}

/**
 * When each reason started (ol03): the newest request that ran out unpaid, the payment the bank left
 * pending, the gateway answer under review, the day an open order was opened.
 */
export function attentionTimesOf(
	order: Order,
	reasons: readonly AttentionReason[],
	payments: readonly OrderPayment[],
	requests: readonly PaymentRequest[],
): OrderListRow['attentionAt'] {
	const at: OrderListRow['attentionAt'] = {};
	if (reasons.includes('requestExpiredUnpaid')) {
		const last = [...requests]
			.filter((request) => request.status !== 'paid')
			.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
			.pop();
		if (last) at.requestExpiredUnpaid = last.expiresAt;
	}
	if (reasons.includes('pendingAtBank')) {
		const pending = [
			...payments.filter((payment) => payment.state === 'pending').map((payment) => payment.recordedAt),
			...requests.flatMap((request) =>
				request.attempts.filter((attempt) => attempt.state === 'pending').map((attempt) => attempt.at),
			),
		].sort();
		const latest = pending.pop();
		if (latest) at.pendingAtBank = latest;
	}
	if (reasons.includes('paymentReview') && order.paymentReview) at.paymentReview = order.paymentReview.at;
	if (reasons.includes('openTooLong') && order.openedAt) at.openTooLong = order.openedAt;
	return at;
}

/**
 * The admin order list and order page (brief ol02–ol04, od05–od08, st01–st05; owner 2026-11-16 to
 * 2026-11-20): server search and date range, attention reasons, the status machine's menu, comments,
 * the staff-only invoice address, and the e-invoice / e-way bill details, typed by hand until an
 * integration exists (Raise asks the port first; "not connected" opens the manual popup).
 */
/** The moment a parcel left: its shipped day at noon in India, or now when that day is today or not given. */
export function dispatchedAt(shippedOn: string | null | undefined, now: string): string {
	if (!shippedOn || shippedOn === istDay(new Date(now))) return now;
	return new Date(`${shippedOn}T12:00:00+05:30`).toISOString();
}

/**
 * OS-27 (Users and Roles round 2): the permission the status step needs for its target: parcels need Order › Ship,
 * a cancel needs Order › Cancel (ROLES-A change 5: the status menu was a way to cancel on "Change order status").
 */
export function statusStepPermission(to: Order['status']): 'order.ship' | 'order.cancel' | 'order.update' {
	if (to === 'cancelled') return 'order.cancel';
	return to === 'shipped' || to === 'out_for_delivery' || to === 'delivered' ? 'order.ship' : 'order.update';
}

/**
 * The person an order page is read for: the reach the place guard left on the signed-in person (where they may
 * look and where they may act). A caller that is not a person reading a page passes none.
 */
export interface OrderReader {
	reach?: PlaceReach;
}

/** A step outside the locations the person works at is refused with the one place reason. */
export const refuseOutside = (actor: Actor, locations: readonly (string | null)[]): void => {
	const act = actor.act;
	if (!act || act.every) return;
	if (locations.some((id) => (id ? !placeIn(act, id) : !act.ids.length)))
		throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
};

@Injectable()
export class AdminOrdersService implements OnModuleInit {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: AdminOrderRepository,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: OrderPaymentRepository,
		@Inject(PAYMENT_REQUEST_REPOSITORY) private readonly requests: PaymentRequestRepository,
		@Inject(SHIPMENT_REPOSITORY) private readonly shipments: ShipmentRepository,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly settings: OrderSettingsRepository,
		@Inject(BUSINESS_REPOSITORY) private readonly businesses: BusinessRepository,
		@Inject(LEDGER_REPOSITORY) private readonly ledgers: LedgerRepository,
		@Inject(EINVOICE_PORT) private readonly eInvoice: EInvoicePort,
		@Inject(EWAYBILL_PORT) private readonly eWayBill: EWayBillPort,
		private readonly numbers: DocumentNumbersService,
		private readonly addressBook: AddressBookService,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly stock: OrderStock,
		@Optional() @Inject(ADMIN_USER_REPOSITORY) private readonly adminUsers: AdminUserRepository | null = null,
		@Optional() @Inject(OrderNoticesService) private readonly notices: OrderNoticesService | null = null,
		@Optional() @Inject(EDocsService) private readonly edocs: EDocsService | null = null,
		@Optional() @Inject(InvoicesService) private readonly invoicesSvc: InvoicesService | null = null,
		/** Received payments post to the books in the same transaction (Postings and Convert brief P1). */
		@Optional() @Inject(BooksPostingService) private readonly books: BooksPostingService | null = null,
		/** Brief 26 N10: an order cancelled (and its tax invoice with it) goes into the audit trail. */
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/** Brief 26 revision 8 (E3): the payout that paid each gateway payment; last, as they are optional. */
		@Optional()
		@Inject(SETTLEMENT_REPOSITORY)
		private readonly settlementsRepo: Pick<SettlementRepository, 'payoutsOf'> | null = null,
		@Optional() @Inject(BANK_REPOSITORY) private readonly bankAccounts: Pick<BankRepository, 'get'> | null = null,
		/** …and the day its bank line was matched. */
		@Optional()
		@Inject(BANK_STATEMENT_REPOSITORY)
		private readonly statements: Pick<BankStatementRepository, 'acceptedDays'> | null = null,
		/** Q1 case B (30 Nov): a split's extra charge on a debit note against the invoice that billed the parcel. */
		@Optional()
		@Inject(BooksDocumentsService)
		private readonly debitNotes: Pick<BooksDocumentsService, 'extraChargeDebitNote'> | null = null,
		@Optional()
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly taxInvoices: Pick<TaxInvoiceRepository, 'listForOrder'> | null = null,
		/** Brief 26 revision 9 (F4): the method and instrument picked in Record payment. */
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<PaymentMethodsService, 'resolve' | 'markUsed' | 'placeOf'> | null = null,
		/** Wallet brief W12–W18: who made the order's wallet entries, PayPal refunds and disputes, named on its page. */
		@Optional()
		@Inject(WALLET_REPOSITORY)
		private readonly walletEntries: Pick<WalletRepository, 'listForOrder'> | null = null,
		@Optional()
		@Inject(PAYPAL_REFUND_REPOSITORY)
		private readonly paypalRefunds: Pick<PaypalRefundRepository, 'listForOrder'> | null = null,
		@Optional()
		@Inject(PAYMENT_DISPUTE_REPOSITORY)
		private readonly disputes: Pick<PaymentDisputeRepository, 'listForOrder'> | null = null,
		/** Decision 7: Settings › Shipping › Orders abroad, which switches export (and its screens) on. */
		@Optional()
		@Inject(SHIPPING_RULE_REPOSITORY)
		private readonly shippingRules: Pick<ShippingRuleRepository, 'getSettings'> | null = null,
		/** Rule 138: the State the goods leave from, for a State's own e-way bill limit. */
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list'> | null = null,
		/** Copy check 5: what Cancel and refund already gave back on each payment, for the status menu's cancel check. */
		@Optional()
		@Inject(REFUND_VOUCHER_REPOSITORY)
		private readonly refundVouchers: Pick<RefundVoucherRepository, 'listForOrder'> | null = null,
		/** Order to Invoice brief: a cancelled order's open stock-out notes are cancelled with it. */
		@Optional()
		@Inject(STOCK_OUT_NOTE_REPOSITORY)
		private readonly stockOutNotes: Pick<StockOutNoteRepository, 'forOrder' | 'save'> | null = null,
		/** Order to Invoice brief, picture 17: a parcel of an invoice that leaves in several parcels gets a challan. */
		@Optional()
		@Inject(ParcelChallansService)
		private readonly challans: Pick<ParcelChallansService, 'issue'> | null = null,
		/** B10-PROMO: a cancelled order's promotional gift card money goes back to its cards in the cancel's step; last. */
		@Optional()
		@Inject(GiftCardsService)
		private readonly giftCards: Pick<GiftCardsService, 'givePromoBack' | 'card' | 'undoSale'> | null = null,
		/** The order money rule reads every credit note of the order (audit verdict, 23 Dec 2026); last, as optional. */
		@Optional()
		@Inject(CREDIT_NOTE_REPOSITORY)
		private readonly creditNotes: Pick<CreditNoteRepository, 'listForOrder'> | null = null,
		/** OS-14: a cancelled order's pieces already marked "Can't go" are held as marked, never put back on sale. */
		@Optional()
		@Inject(PieceHolds)
		private readonly pieceHolds: Pick<PieceHolds, 'leaveOut' | 'holdSwapped'> | null = null,
		/** OS-09: an order on account stops holding the business's credit once it is cancelled or nothing more is invoiced. */
		@Optional()
		@Inject(AccountHoldService)
		private readonly accountHold: Pick<AccountHoldService, 'letGo' | 'moneyFollows'> | null = null,
		/** Picture 18: what the Credit card says about an order's invoices on credit and their reminders. */
		@Optional()
		@Inject(CreditRemindersService)
		private readonly creditReminders: Pick<CreditRemindersService, 'picture'> | null = null,
		/** Our pay links are worked out, never stored (`PayLinks`): the order page's requests carry them; last. */
		@Optional()
		@Inject(APP_CONFIG)
		private readonly payLinkConfig: ConstructorParameters<typeof PayLinks>[0] | null = null,
		/** A-65: the limit on cash from one person. The app always wires it: a missing provider stops the start. */
		@Inject(CashReceiptLimit)
		private readonly cashReceipts: Pick<CashReceiptLimit, 'refuseOver'> | null = null,
		/** B-11: the order's coupon uses are spent when it is placed and come back when it is cancelled; last. */
		@Optional()
		@Inject(COUPON_REPOSITORY)
		private readonly coupons: Pick<CouponRepository, 'keepUse' | 'releaseUse'> | null = null,
		/** The date rules (Part 9): which days may be given. The app always wires them: a missing provider stops the start. */
		@Inject(DateRulesService)
		private readonly dates: Pick<DateRulesService, 'check' | 'checkRange' | 'problem'> | null = null,
		/** The pictures of the lines by their photos; the app always wires it: a missing provider stops the start. */
		@Inject(OrderPictures) private readonly pictures: Pick<OrderPictures, 'today'> | null = null,
	) {}

	/** What the status machine reads beside the order: its issued invoices, and whether tax invoices are on. */
	private async machineFacts(orderId: string): Promise<MachineFacts & Required<Pick<MachineFacts, 'invoiced'>>> {
		const issued = ((await this.taxInvoices?.listForOrder(orderId)) ?? []).filter((i) => i.status === 'issued');
		return {
			invoiced: invoicedPieces(issued),
			...(this.invoicesSvc ? { taxInvoicesOn: await this.invoicesSvc.enabled() } : {}),
			...(issued.length && this.edocs
				? { irnMissing: (await this.edocs.invoicesWithoutIrn(issued)).length > 0 }
				: {}),
		};
	}

	/**
	 * OS-11: the tax invoice an IRN typed or raised now is recorded against: the order's first issued invoice with no
	 * IRN yet; when every one has its own (an IRN entered again), the invoice waiting for its parcel, else the latest.
	 */
	private async eInvoiceTarget(orderId: string) {
		const issued = ((await this.taxInvoices?.listForOrder(orderId)) ?? []).filter((i) => i.status === 'issued');
		const [first] = this.edocs ? await this.edocs.invoicesWithoutIrn(issued) : [];
		return first ?? (await this.invoicesSvc?.currentFor(orderId)) ?? null;
	}

	/**
	 * A cancelled order's open stock-out notes are cancelled in the same transaction as the order, so no open note is
	 * left on it and its pieces stop counting as "Being checked". An invoiced note keeps its status. A piece marked at
	 * the same moment refuses the cancel, as a change to the order would. OS-14 (audit verdict, 23 Dec 2026): the pieces
	 * the notes already marked "Can't go" are held as marked first; the count of each line's pieces so held comes back,
	 * so the cancel puts only the others back on sale.
	 */
	private async cancelNotes(
		order: Order,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<{ heldAsMarked: Map<string, number>; open: StockOutNote[] }> {
		const repo = this.stockOutNotes;
		// Pieces of each line this step let go of and held as marked; the caller releases only the rest.
		const heldAsMarked = new Map<string, number>();
		const open: StockOutNote[] = [];
		if (!repo) return { heldAsMarked, open };
		for (const note of await repo.forOrder(order.id, context)) {
			if (note.status !== 'open') continue;
			open.push(note);
			// OS-14: a piece already marked "Can't go" and left out is held with its reason, by the same step the
			// invoice uses, before the order's other pieces go back on sale. (A swap's bad twin is held by the caller
			// once those are free again.)
			await this.pieceHolds?.leaveOut(order, note, actorId, at, context);
			if (this.pieceHolds)
				for (const outcome of noteOutcomes(note.rows))
					heldAsMarked.set(
						outcome.lineId,
						(heldAsMarked.get(outcome.lineId) ?? 0) +
							outcome.leftOut.reduce((sum, piece) => sum + piece.quantity, 0),
					);
			await repo.save({ ...note, status: 'cancelled', updatedAt: at }, note.revision, context).catch((error) => {
				if ((error as Error).message !== 'stock_out_note_changed') throw error;
				throw new ConflictException(
					codedRefusal('stale_revision', 'Someone else changed this order first', 'revision'),
				);
			});
		}
		return { heldAsMarked, open };
	}

	/**
	 * Rule 138's limit for this order's movement on a day (owner lock, 12 Dec 2026): from its ships-from location's State
	 * to its delivery State, read from RS-GST by the e-document service; without it (tests), none.
	 */
	private async eWayBillLimit(order: Order, day: string): Promise<number | null> {
		if (!this.edocs) return null;
		const delivery = order.addresses?.delivery as { gstStateCode?: string | null; state?: string } | undefined;
		const toState = delivery?.gstStateCode ?? gstStateCodeOf(delivery?.state);
		const from = order.shipsFromLocationId
			? (await this.locations?.list())?.find((l) => l.id === order.shipsFromLocationId)
			: undefined;
		return this.edocs.eWayBillLimit(day, from?.stateCode ?? null, toState);
	}

	/**
	 * Decision 7 (locations and money brief §5–6): whether export is on, and whether this order's goods go abroad under
	 * it. Export off (Saha Textile's setting) answers no to both, so nothing below changes for today's orders.
	 */
	private async exportFacts(order: Order): Promise<{ on: boolean; shipment: boolean }> {
		const settings = (await this.shippingRules?.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS;
		const delivery = order.addresses?.delivery as { country?: string; countryCode?: string | null } | undefined;
		return {
			on: exportOn(settings.abroadPolicy),
			shipment: isExport(
				settings.abroadPolicy,
				settings.homeCountry,
				countryAbroad(delivery, settings.homeCountry) ?? settings.homeCountry,
			),
		};
	}

	/**
	 * Brief 26 revision 8 (E3): which payout paid each of an order's gateway payments, into which bank, and the day of
	 * the bank line it was matched to.
	 */
	private async payoutsOf(payments: readonly OrderPayment[]): Promise<AdminOrderDetail['payouts']> {
		const ids = payments.filter((p) => p.gateway).map((p) => p.id);
		if (!this.settlementsRepo || !ids.length) return {};
		const found = await this.settlementsRepo.payoutsOf(ids);
		const vouchers = found.flatMap((f) => (f.voucherId ? [f.voucherId] : []));
		const matched = (await this.statements?.acceptedDays(vouchers)) ?? new Map<string, string>();
		const entries = await Promise.all(
			found.map(async (f) => {
				const bank = await this.bankAccounts?.get(f.bankAccountId);
				return [
					f.paymentId,
					{
						payoutReference: f.payoutReference,
						date: f.date,
						bankName: bank?.shortName ?? '',
						matchedOn: matched.get(f.voucherId ?? '') ?? null,
					},
				];
			}),
		);
		return Object.fromEntries(entries);
	}

	/** Without the e-document settings (tests), the old rule stands: business orders need an IRN. */
	private eInvoiceEnabled(): Promise<boolean> {
		return this.edocs ? this.edocs.eInvoiceEnabled() : Promise.resolve(true);
	}

	/**
	 * After a change is saved: the messages its status move tells the customer (order_confirmed when
	 * a payment placed it, and so on). Never inside a transaction, so nothing goes out for a change
	 * that was rolled back.
	 */
	async tell(before: Order, after: Order, facts: OrderNoticeFacts = {}): Promise<void> {
		await this.notices?.afterChange(before, after, facts);
	}

	/** In the step of a change that `tell` follows: its messages are written down, so none is lost when the server stops in between. */
	async keepTold(before: Order, after: Order, context: TransactionContext): Promise<void> {
		await this.notices?.wait(after, statusNotices(before.status, after.status), {}, context);
	}

	/** The history's "Customer told" for these messages: only the ones that have somewhere to go. */
	told(order: Order, templates: readonly string[], place?: string): PlacedOrderNotice[] {
		return this.notices?.plan(order, templates, false, place) ?? [];
	}

	/** Staff names by id for the order page; an unknown or removed account is simply left out. */
	private async staffNames(ids: ReadonlyArray<string | null | undefined>): Promise<Record<string, string>> {
		const names: Record<string, string> = {};
		if (!this.adminUsers) return names;
		for (const id of new Set(ids.filter((value): value is string => !!value))) {
			const user = await this.adminUsers.findById(id).catch(() => null);
			const name = user?.displayName?.trim() || user?.username?.trim() || user?.email?.split('@')[0];
			if (name) names[id] = name;
		}
		return names;
	}

	/**
	 * Wallet brief W12–W18: the staff behind the order's wallet entries, PayPal refunds and disputes (opened, confirmed,
	 * discarded, closed, each payment back, a write-off asked and approved). The page reads these from their own lists, so without
	 * them here it showed "—" for whoever made one and did nothing else on the order.
	 */
	private async moneyStaff(orderId: string): Promise<Array<string | null>> {
		const [entries, refunds, disputes] = await Promise.all([
			this.walletEntries?.listForOrder(orderId) ?? [],
			this.paypalRefunds?.listForOrder(orderId) ?? [],
			this.disputes?.listForOrder(orderId) ?? [],
		]);
		return [
			...entries.map((entry) => entry.by),
			...refunds.map((refund) => refund.createdBy),
			...disputes.flatMap((dispute) => [
				dispute.createdBy,
				dispute.confirmedBy,
				...(dispute.discards ?? []).map((discard) => discard.by),
				dispute.close?.by ?? null,
				...dispute.recoveries.map((recovery) => recovery.by),
				dispute.writeOff?.requestedBy ?? null,
				dispute.writeOff?.approvedBy ?? null,
			]),
		];
	}

	/**
	 * bz06: a business receipt's share of one order on account, recorded on the order as a payment with
	 * the receipt's number and settled (the order moves on when nothing is left due). Wallet brief W24: a refund set off
	 * against the order is recorded the same way with method `setOff` and no receipt number, so receipts, payment reports
	 * and Insights never count it as money in. A set-off between a business's two accounts names the payment's `id`, which
	 * it keeps with itself, so its undo takes back exactly that payment.
	 */
	async settleFromReceipt(
		orderId: string,
		share: {
			id?: string;
			amountINR: number;
			receiptNumber: string | null;
			reference: string;
			receivedOn: string;
			method?: 'onAccount' | 'setOff';
		},
		actor: Actor,
		context: TransactionContext,
		now = new Date(),
	): Promise<void> {
		const order = await this.get(orderId);
		const at = now.toISOString();
		const method = share.method ?? 'onAccount';
		await this.payments.save(
			{
				id: share.id ?? `pay_${randomUUID()}`,
				orderId,
				method,
				state: 'received',
				amountINR: share.amountINR,
				currency: 'INR',
				amount: share.amountINR,
				reference: share.reference,
				gateway: null,
				paypal: null,
				collector: null,
				collectedBy: null,
				receivedOn: share.receivedOn,
				receiptNumber: share.receiptNumber,
				note: null,
				proofMediaId: null,
				recordedBy: actor.id,
				recordedAt: at,
			},
			context,
		);
		await this.settle(order, order.revision, actor, at, context, {
			kind: 'payment',
			detail: {
				method,
				amountINR: share.amountINR,
				reference: share.reference,
				receipt: share.receiptNumber,
			},
		});
	}

	/** `reach`: the stores the user works for, null for every store (V-19). */
	async list(
		query: OrderListQuery,
		now = new Date(),
		reach: readonly string[] | null = null,
	): Promise<OrderListResponse> {
		const [{ orders, total }, counts, settings] = await Promise.all([
			this.orders.list(query, reach),
			this.orders.counts(query, reach),
			this.settings.get(),
		]);
		const items = await Promise.all(orders.map((order) => this.row(order, settings, now)));
		const count = (key: string) => counts[key] ?? 0;
		return {
			items,
			total,
			counts: Object.fromEntries(
				[
					'all',
					'needsAttention',
					'open',
					'awaitingPayment',
					'placed',
					'processing',
					'packed',
					'shipped',
					'partShipped',
					'partDelivered',
					'delivered',
					'notDelivered',
					'cancelled',
				].map((key) => [key, count(key)]),
			) as OrderListResponse['counts'],
			tiles: {
				needsAttention: count('needsAttention'),
				awaitingPayment: count('awaitingPayment'),
				toPack: count('toPack'),
				shippedNotDelivered: count('shipped'),
				attentionBy: Object.fromEntries(
					AttentionReason.options
						.map((reason) => [reason, count(`attention:${reason}`)] as const)
						.filter(([, value]) => value > 0),
				),
			},
		};
	}

	private async row(order: Order, settings: OrderSettings, now: Date): Promise<OrderListRow> {
		const shipped = ['shipped', 'out_for_delivery', 'delivered', 'not_delivered'].includes(order.status);
		const [payments, requests, shipments] = await Promise.all([
			this.payments.listByOrder(order.id),
			this.requests.listByOrder(order.id),
			shipped ? this.shipments.listByOrder(order.id) : Promise.resolve([]),
		]);
		const balance = order.balance;
		const attention = attentionOf(order, requests, settings, now);
		return {
			id: order.id,
			orderNumber: order.orderNumber,
			createdAt: order.createdAt ?? now.toISOString(),
			...(order.orderedOn ? { orderedOn: order.orderedOn } : {}),
			channel: order.channel,
			buyerName: order.buyer?.name ?? '',
			buyerKind: order.buyer?.kind ?? 'person',
			currency: order.currency,
			total: order.totalPaid,
			totalINR: order.totalINR,
			status: order.status,
			paymentStatus: order.paymentStatus,
			paymentDetail: paymentDetailOf(payments, requests, now, order),
			deliveryCountry:
				order.addresses?.delivery.countryCode ??
				order.addresses?.delivery.country ??
				order.shipping?.deliveryCountry ??
				null,
			attention,
			attentionAt: attentionTimesOf(order, attention, payments, requests),
			parcels: listParcels(order, shipments),
			open:
				order.status === 'open' && order.openedAt
					? {
							openedAt: order.openedAt,
							piecesHeld: order.lines
								.filter((line) => line.held)
								.reduce((sum, line) => sum + line.quantity, 0),
							goodsINR: balance?.goodsINR ?? order.subtotalINR,
							paidINR: balance?.paidINR ?? 0,
							dueINR: balance?.dueINR ?? 0,
							paidAheadINR: balance?.paidAheadINR ?? 0,
						}
					: null,
		};
	}

	async get(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(codedRefusal('order_missing', 'That order does not exist', 'id'));
		return order;
	}

	/**
	 * `reader` is the signed-in person the page is read for (the order page's own read passes them). What belongs to
	 * another order (the "Money left over" card's items, total and payments of the order the money went to) is given
	 * only to a reader whose locations let them see that order; with no reader (the answer of an action, a job) it is
	 * left out.
	 */
	async detail(id: string, now = new Date(), reader?: OrderReader): Promise<AdminOrderDetail> {
		const order = await this.get(id);
		const [payments, requests, shipments, settings, courierNames, moneyStaff] = await Promise.all([
			this.payments.listByOrder(id),
			this.requests.listByOrder(id),
			this.shipments.listByOrder(id),
			this.settings.get(),
			this.shipments.courierNames(20),
			this.moneyStaff(id),
		]);
		const facts = await this.machineFacts(id);
		const machine = machineOrder(order, shipments, facts);
		const rules = machineSettings(
			settings,
			await this.eInvoiceEnabled(),
			await this.eWayBillLimit(order, istDay(now)),
		);
		const exporting = await this.exportFacts(order);
		const moneyUsed = await this.moneyUsed(order, reader);
		const hidden = new Set(moneyUsed.filter((use) => use.outOfReach).map((use) => use.orderId));
		const giftCardRefunds = giftCardRefundPreviews(payments, istDay(now));
		const refundsDue = await this.refundsDue(id);
		// The page shows the order money rule's own figures, worked out at this read: no stored copy is trusted, so an
		// event that has not saved the order yet still shows right.
		const { money } = await this.moneyOf(order);
		const live = this.summaryOf(order, money, {
			activeRequest: requests.some((request) => isRequestActive(request, now)),
			pendingAtBank: payments.some((payment) => payment.state === 'pending'),
		});
		const parcels = parcelProgressOf(order, shipments);
		// A-46: by the payment status worked out just above, as the steps themselves will read it once it is saved.
		const held = disputeHoldReason({ ...order, ...live });
		const invoicedINR = await this.invoicedTotal(id);
		const payLinks = this.payLinkConfig ? new PayLinks(this.payLinkConfig) : null;
		const rows = await this.historyWithPrints(order);
		const history = (await this.notices?.withOutcomes({ id, history: rows })) ?? rows;
		return {
			// "On the invoice" is what the issued tax invoices state, added here so no screen adds invoices up itself.
			order: {
				...((await this.pictures?.today(order)) ?? order),
				...live,
				history,
				balance: live.balance && invoicedINR !== null ? { ...live.balance, invoicedINR } : live.balance,
			},
			payments,
			// Each request with our link built again for the page's copy box; the stored request holds none.
			requests: requests.map((request) => payLinks?.withLink(request) ?? request),
			shipments,
			parcels: { ...parcels, ...(await this.parcelPlaces(order, shipments)) },
			payouts: await this.payoutsOf(payments),
			// Each step with the permission its route asks, so the pop-up greys a step the person may not make.
			allowedNext: allowedNextStatuses(machine, rules).map((step) => ({
				...step,
				permission: statusStepPermission(step.to),
			})),
			attention: attentionOf(order, requests, settings, now),
			// Only shown here, so the page opens without it while it cannot be read.
			paypalCancelChargePercent: orderSettingToShow(settings, 'paypalCancelChargePercent') ?? undefined,
			// Brief "Gift cards" A3: the gift card share's new date and why, for Cancel and refund; absent without one.
			...(Object.keys(giftCardRefunds).length ? { giftCardRefunds } : {}),
			credit: await this.credit(order, money),
			eDocuments: {
				shown: eDocumentsRequired(machine, rules),
				eInvoice: {
					required: rules.eInvoiceRequired && machine.buyerKind === 'business',
					present: machine.hasEInvoice,
					connected: this.eInvoice.connected,
				},
				eWayBill: {
					required: eWayBillGateReached(machine, rules),
					present: machine.hasEWayBill,
					connected: this.eWayBill.connected,
				},
			},
			courierNames,
			staff: await this.staffNames([
				order.createdBy,
				...history.map((entry) => entry.by),
				...payments.map((payment) => payment.recordedBy),
				...requests.map((request) => request.createdBy),
				...moneyStaff,
			]),
			// Copy check 10, round 4 G4b: the Buyer card locks the invoice address and names the invoice; absent before.
			...((await this.issuedInvoice(id)) ?? {}),
			// Decision 7: only while export is on, so the page reads exactly as before while it is off.
			...(exporting.on ? { exportOn: true } : {}),
			...(exporting.shipment ? { exportShipment: true } : {}),
			// B7-RF3: refunds still owed (refused or unanswered); absent when there are none.
			...(refundsDue.length ? { refundsDue } : {}),
			// Picture 5: each line's rows (a line with pieces left out is two), from the one rule the buyer's page reads too.
			lineTrail: lineTrail(order, facts.invoiced),
			...(facts.taxInvoicesOn === false ? { taxInvoicesOff: true } : {}),
			...(held && stillToSend(order, parcels) ? { disputeHold: held } : {}),
			...(stillToSend(order, parcels) ? { shipAfter: shipAfterOf(order, now) } : {}),
			...(moneyUsed.length
				? {
						replacedBy: replacedByOrders(order).map((other) =>
							hidden.has(other.orderId) ? { ...other, outOfReach: true } : other,
						),
					}
				: {}),
			...(moneyUsed.length ? { moneyUsed } : {}),
		};
	}

	/**
	 * Picture 5: the order's history with each stock-out note's first print in its place by time, by whom and when. It
	 * is read from the note at each request and never copied to the order. A note keeps its first print only, so one
	 * printed or opened again adds no second row.
	 */
	private async historyWithPrints(order: Order): Promise<OrderHistoryEntry[]> {
		const history = [...order.history];
		for (const { number, printedAt, printedBy } of (await this.stockOutNotes?.forOrder(order.id)) ?? []) {
			if (!printedAt) continue;
			const row = historyEntry({ id: printedBy, name: null }, printedAt, 'notePrinted', {
				detail: { note: number },
			});
			history.splice(history.findLastIndex((entry) => entry.at <= printedAt) + 1, 0, row);
		}
		return history;
	}

	/**
	 * Picture 9: where each parcel left from, for an order whose parcels left from more than one place. Only the places'
	 * names, which whoever may open the order may read, also for a place they don't work at.
	 */
	private async parcelPlaces(
		order: Order,
		shipments: readonly Shipment[],
	): Promise<Pick<ParcelProgress, 'fromByShipment'>> {
		const from = shipments.map((shipment) => {
			const inside = new Set(piecesOf(order.lines, shipment).map((piece) => piece.lineId));
			const lines = order.lines.filter((line) => line.lineId && inside.has(line.lineId));
			return { id: shipment.id, places: new Set(lines.flatMap((line) => lineFrom(order, line) ?? [])) };
		});
		if (!this.locations || new Set(from.flatMap((parcel) => [...parcel.places])).size < 2) return {};
		const names = new Map((await this.locations.list()).map((place) => [place.id, place.name]));
		const named = from.map(
			({ id, places }) => [id, [...places].flatMap((place) => names.get(place) ?? [])] as const,
		);
		return { fromByShipment: Object.fromEntries(named.filter(([, places]) => places.length)) };
	}

	/**
	 * Picture 5, "Money left over": where this order's held money went when the buyer chose another item. The amount
	 * and day are this order's own record; the other order's items, total and what else came in on it are read from
	 * that order now (never copied here), so they follow a later change to it. An order that can no longer be read
	 * keeps its entry with its number and amount alone.
	 *
	 * The other order is another record with its own locations, so the location rule judges it by itself (core
	 * `placeVerdict`, as the place guard does for a record a route names): a reader who may not see it gets this
	 * order's own record alone (number, amount, day), marked `outOfReach`, and nothing of that order is read for them.
	 */
	private async moneyUsed(
		order: Order,
		reader: OrderReader | undefined,
	): Promise<NonNullable<AdminOrderDetail['moneyUsed']>> {
		const used: NonNullable<AdminOrderDetail['moneyUsed']> = [];
		for (const use of order.moneyLeft?.usedOn ?? []) {
			const other = await this.orders.findById(use.orderId);
			const own = { orderId: use.orderId, orderNumber: use.orderNumber, amountINR: use.amountINR, at: use.at };
			if (other && !(reader?.reach && placeVerdict(reader.reach, placesOf(other), 'see') === 'ok')) {
				used.push({
					...own,
					outOfReach: true,
					items: [],
					totalINR: use.amountINR,
					morePaidINR: 0,
					morePaid: [],
				});
				continue;
			}
			const payments = other ? await this.payments.listByOrder(other.id) : [];
			const more = payments.filter((payment) => payment.method !== 'heldMoney' && paymentCameIn(payment.state));
			used.push({
				...own,
				items: (other?.lines ?? [])
					.filter((line) => !line.parentLineId)
					.map((line) => line.title['en'] ?? Object.values(line.title)[0] ?? line.sku),
				totalINR: other?.totalINR ?? use.amountINR,
				morePaidINR: round2(more.reduce((sum, payment) => sum + payment.amountINR, 0)),
				morePaid: more.map(({ state, method, gateway }) => ({ state, method, gateway })),
			});
		}
		return used;
	}

	/**
	 * B7-RF3 (owner, 22 Dec 2026): the order's refund vouchers whose money has not gone back yet (still to send, waiting
	 * for the gateway, or refused), with the gateway's words when it refused. Read from the vouchers at each request (no
	 * copy is kept); none without the repository.
	 */
	private async refundsDue(id: string): Promise<NonNullable<AdminOrderDetail['refundsDue']>> {
		const vouchers = (await this.refundVouchers?.listForOrder(id)) ?? [];
		return vouchers.flatMap((voucher) =>
			voucher.status === 'failed' || voucher.status === 'waiting_for_gateway' || voucher.status === 'to_send'
				? [
						{
							id: voucher.id,
							number: voucher.number,
							paymentId: voucher.paymentId,
							status: voucher.status,
							amountINR: voucher.amountINR,
							refusal: voucher.refusal,
							// What may be done to it now, by the one rule the voucher's own page uses.
							actions: refundVoucherActions(voucher),
						},
					]
				: [],
		);
	}

	/**
	 * The order money rule's figures for an order as it stands (core-domain `orderMoney`; audit verdict, 23 Dec 2026):
	 * its payments, refund vouchers, credit notes, tax invoices and lost disputes are read where the caller stands, so inside a
	 * transaction they are that transaction's own view. One read after the other: a session takes one operation at a time.
	 */
	async moneyOf(order: Order): Promise<{
		money: OrderMoney;
		payments: OrderPayment[];
		vouchers: RefundVoucher[];
		creditNotes: CreditNote[];
	}> {
		const payments = await this.payments.listByOrder(order.id);
		const vouchers = (await this.refundVouchers?.listForOrder(order.id)) ?? [];
		const notes = (await this.creditNotes?.listForOrder(order.id)) ?? [];
		const disputes = (await this.disputes?.listForOrder(order.id)) ?? [];
		// A whole-rupee order's billed lines are read from its tax invoices, so its worth is what its papers say.
		const invoices = order.wholeRupees ? ((await this.taxInvoices?.listForOrder(order.id)) ?? []) : [];
		const money = orderMoney({
			cancelled: order.status === 'cancelled',
			// The whole-rupee rule (owner, 19 Dec 2026): an order placed under it is rounded to the rupee by the rule.
			wholeRupees: order.wholeRupees === true,
			lines: order.lines,
			couponINR: order.balance?.couponINR ?? 0,
			shippingINR: order.balance?.shippingINR ?? 0,
			// Gift cards bought on the order count in its total, less any given back to the buyer (7 Dec 2026).
			giftCardsINR: orderGiftCardsINR(order.giftCards),
			payments,
			refundVouchers: vouchers,
			creditNotes: notes.map((note) => noteMoney(note, !!order.buyer?.businessId)),
			invoices: invoices.map(invoiceMoney),
			disputesLost: disputes.flatMap(disputeMoney),
			owedOnDisputesINR: disputes.map(disputeOwedINR),
			heldUsedINR: round2((order.moneyLeft?.usedOn ?? []).reduce((sum, used) => sum + used.amountINR, 0)),
		});
		return { money, payments, vouchers, creditNotes: notes };
	}

	/** How an order has been paid, for the Payment line of a paper made in this step: read when the paper asks for it. */
	private paid(order: Order): PaidNow {
		return async () => paidNow(order, await this.moneyOf(order));
	}

	/**
	 * The summary an order keeps of its money, from the rule's figures. Copied values: `balance`, `paymentStatus` and the
	 * held amount follow their sources in the same transaction as the event that moved one (every caller saves the
	 * order in its own transaction). B7-RF3 (owner, 22 Dec 2026): a cancelled order owes nothing and is never paid
	 * ahead; its payment status follows once money has gone back (Part refunded, Refunded) and stays as it was before.
	 * Held money not yet settled shows the rule's own figure, never "paid less invoiced" (OS-08).
	 */
	private summaryOf(
		order: Order,
		money: OrderMoney,
		flags: { activeRequest: boolean; pendingAtBank: boolean },
	): Required<Pick<Order, 'balance'>> & Pick<Order, 'paymentStatus'> & Partial<Pick<Order, 'moneyLeft'>> {
		const cancelled = order.status === 'cancelled';
		const balance = orderSummary(money, cancelled);
		const left = order.moneyLeft;
		return {
			balance,
			paymentStatus:
				cancelled && money.goneBackINR <= 0
					? order.paymentStatus
					: derivePaymentStatus({
							balance,
							cashOnDelivery: !cancelled && order.placedWith === 'cashOnDelivery',
							onAccount: !cancelled && order.placedWith === 'onAccount',
							activeRequest: !cancelled && flags.activeRequest,
							pendingAtBank: !cancelled && flags.pendingAtBank,
							disputeOwedINR: money.disputeOwedINR,
						}),
			...(left && !left.settledAt ? { moneyLeft: { ...left, amountINR: money.heldINR } } : {}),
		};
	}

	/**
	 * The summary for an order a caller is about to save in its own transaction (an invoice from a stock-out note, with
	 * its left-out pieces): the rule's figures for the order as given, read where the caller stands.
	 */
	async summary(
		order: Order,
		now = new Date(),
	): Promise<Partial<Pick<Order, 'balance' | 'paymentStatus' | 'moneyLeft'>>> {
		const { money, payments } = await this.moneyOf(order);
		const requests = await this.requests.listByOrder(order.id);
		return this.summaryOf(order, money, {
			activeRequest: requests.some((request) => isRequestActive(request, now)),
			pendingAtBank: payments.some((payment) => payment.state === 'pending'),
		});
	}

	/**
	 * Money moved on this order without the order itself changing: a refund voucher's intent or answer, a credit note
	 * issued, cancelled, refunded or its refund undone, a debit note, a lost dispute. The order's summary is worked out
	 * again from the rule and saved in the caller's transaction (`context`), whatever the order's status (L-06, RR-11:
	 * no longer only when cancelled). The order is read inside that transaction and saved over the revision read there;
	 * when nothing changed, nothing is written.
	 */
	async moneyMoved(orderId: string, context: TransactionContext, now = new Date()): Promise<void> {
		const order = await this.orders.findById(orderId);
		if (!order) return;
		// R1-02: a refund sent or a dispute lost changes what a business owes on its account, in this same transaction.
		await this.accountHold?.moneyFollows(order, null, now.toISOString(), context);
		const { money, payments } = await this.moneyOf(order);
		const requests = await this.linksWithin(order, money, payments, now.toISOString(), context);
		const next: Order = {
			...order,
			...this.summaryOf(order, money, {
				activeRequest: requests.some((request) => isRequestActive(request, now)),
				pendingAtBank: payments.some((payment) => payment.state === 'pending'),
			}),
		};
		const same =
			JSON.stringify([next.balance, next.paymentStatus, next.moneyLeft ?? null]) ===
			JSON.stringify([order.balance, order.paymentStatus, order.moneyLeft ?? null]);
		if (same) return;
		await refuseStale(
			() => this.orders.update(next, order.revision, context, metaOf(next)),
			'Someone else changed this order first',
		);
	}

	private async credit(order: Order, money?: OrderMoney): Promise<AdminOrderDetail['credit']> {
		const businessId = order.buyer?.kind === 'business' ? order.buyer.businessId : null;
		if (!businessId) return null;
		const business = await this.businesses.findById(businessId);
		const customer = business?.roles.customer;
		if (!customer) return null;
		const used = await this.ledgers.balance(businessId, 'receivable');
		return {
			limitINR: customer.creditLimitINR,
			usedINR: Math.max(0, used),
			// Never below ₹0 on the page: past the limit (an approved one-off), Used shows by how much.
			availableINR: Math.max(0, customer.creditLimitINR - Math.max(0, used)),
			standing: customer.standing,
			creditDays: customer.creditDays,
			// Picture 18: the order's invoices on credit, what is due on each, and the reminders of the one unpaid.
			...(money && this.creditReminders && this.taxInvoices
				? await this.creditReminders.picture(await this.taxInvoices.listForOrder(order.id), money)
				: {}),
		};
	}

	/**
	 * The status menu's own step (`POST :id/status`). Copy check 5 (owner, C1, 19 Dec 2026): a cancel is refused while the
	 * order's tax invoice stands (a credit note corrects it) or a received payment still has money to give back (Cancel
	 * and refund gives it back). Cancel and refund cancels through `changeStatus` itself once its own checks have passed.
	 */
	async changeStatusFromMenu(id: string, input: StatusChangeWrite, actor: Actor, now = new Date()) {
		if (input.to === 'cancelled') {
			const order = await this.get(id);
			// A tab left open after the order moved on hears that first, before any reason a cancel is refused for.
			refuseIfMoved(order.status, input.from, orderMoved);
			// A cancel changes every location's part of the order, so it needs Works here at each of them (OS-10).
			refuseOutside(actor, placesOf(order));
			const refusal = await this.cancelRefusal(id);
			if (refusal) throw new ConflictException(accountsRefusal(refusal));
		}
		return this.changeStatus(id, input, actor, now);
	}

	/**
	 * Why the menu may not cancel an order, as Cancel and refund reads the same facts: an issued tax invoice first (Cancel
	 * and refund refuses it too), then a received payment with money left after its refund vouchers. Without the vouchers
	 * (tests), every received payment counts.
	 */
	private async cancelRefusal(
		id: string,
	): Promise<'refund_cancel_needs_credit_note' | 'refund_cancel_needs_cancel_and_refund' | null> {
		if (await this.issuedInvoice(id)) return 'refund_cancel_needs_credit_note';
		const vouchers = (await this.refundVouchers?.listForOrder(id)) ?? [];
		const left = refundablePayments(await this.payments.listByOrder(id)).some(
			(payment) => refundLeft(payment, vouchers).inrPaise > 0,
		);
		return left ? 'refund_cancel_needs_cancel_and_refund' : null;
	}

	/**
	 * The order's first tax invoice that stands (issued, not cancelled), as the order page names it; null with none, or
	 * none can be read without the repository.
	 */
	/**
	 * What the order's issued tax invoices come to, each total as its invoice states it; null until one is issued.
	 * Read from the invoices at each request, never kept on the order.
	 */
	private async invoicedTotal(id: string): Promise<number | null> {
		return invoicedTotalINR((await this.taxInvoices?.listForOrder(id)) ?? []);
	}

	private async issuedInvoice(id: string): Promise<{ invoiceIssued: { id: string; number: string } } | null> {
		const issued = ((await this.taxInvoices?.listForOrder(id)) ?? []).find(
			(invoice) => invoice.status === 'issued',
		);
		return issued ? { invoiceIssued: { id: issued.id, number: issued.number } } : null;
	}

	/** One step on the status machine; the server decides, the menu only shows its answer (K4). */
	async changeStatus(
		id: string,
		input: StatusChangeWrite,
		actor: Actor,
		now = new Date(),
		noticeFacts: Pick<OrderNoticeFacts, 'setOffINR' | 'toWalletAtRequest'> = {},
		/**
		 * Cancel and refund's own part of a cancel, run inside the cancel's transaction once the order's gift cards are
		 * undone and before its money is worked out: it saves the refund vouchers "to send" and takes each payment's cap,
		 * so the order's change, the vouchers and the caps stand or fall together (RR-02, A-76).
		 */
		within?: (context: TransactionContext, cancelled: Order) => Promise<void>,
		/**
		 * OS-04: Cancel and refund on an order whose tax invoice stands makes the credit note for every invoiced piece
		 * in `within` (the goods back in stock), so the cancel may go ahead; the menu's own step never passes this.
		 * `madeAgain`: the order is made again in rupees (`RupeeOrderService`). It runs inside the cancel's transaction,
		 * once this order's pieces are free, and answers what this order's history says of the new one. The customer is
		 * told nothing of the cancel: their order goes on under its new number.
		 */
		how: {
			withCreditNote?: boolean;
			madeAgain?: (order: Order, context: TransactionContext) => Promise<{ replacedBy: string; inRupees: true }>;
		} = {},
	): Promise<AdminOrderDetail> {
		const order = await this.get(id);
		// A page left open after the order moved on asks nothing of the order as it is now (owner, 23 Dec 2026): the
		// step is refused by name, with the status reached, before the machine is asked about a step from that status.
		refuseIfMoved(order.status, input.from, orderMoved);
		const settings = await this.settings.get();
		const parcelsBefore = await this.shipments.listByOrder(id);
		const verdict = canMoveTo(
			machineOrder(order, parcelsBefore, await this.machineFacts(id)),
			input.to,
			machineSettings(settings, await this.eInvoiceEnabled(), await this.eWayBillLimit(order, istDay(now))),
			how,
		);
		if (!verdict.allowed) {
			throw new ConflictException(
				codedRefusal('status_blocked', 'That step is not allowed yet', 'to', { reason: verdict.reason }),
			);
		}
		if (input.to === 'shipped' && !input.shipped) {
			throw new BadRequestException(
				codedRefusal('courier_needed', 'Type the courier and tracking number', 'shipped'),
			);
		}
		const shippedStamp = input.shipped ? await this.checkLeaving(order, input.shipped, actor, now) : null;
		if (input.to === 'delivered' && !input.delivered) {
			throw new BadRequestException(codedRefusal('delivered_on_needed', 'Give the delivery date', 'delivered'));
		}
		// Delivered as a whole: the parcel still on its way (the machine allows at most one) is delivered too. A parcel
		// that came back or was lost is not on its way and keeps its own end (A-37).
		const onTheWay = input.delivered
			? parcelsBefore.filter((shipment) => parcelOnTheWay(shipmentStatusOf(shipment)))
			: [];
		const deliveredStamp = input.delivered
			? await this.checkParcelDay('order.deliveredOn', input.delivered.deliveredOn, {
					record: deliveredOnFacts(order, onTheWay),
					path: 'delivered.deliveredOn',
					actor,
					now,
				})
			: null;
		if (input.to === 'cancelled' && !input.cancel) {
			throw new BadRequestException(codedRefusal('cancel_reason_needed', 'Give a reason', 'cancel'));
		}
		// Picked pieces the order no longer has are dropped, as the Shipped step always did; more than is left is refused.
		const physical = new Set(packLines(order.lines).flatMap((line) => (line.lineId ? [line.lineId] : [])));
		const picked =
			input.shipped?.pieces || input.shipped?.lineIds
				? parcelPieces(order.lines, parcelsBefore, {
						lineIds: input.shipped.lineIds?.filter((lineId) => physical.has(lineId)),
						pieces: input.shipped.pieces?.filter((piece) => physical.has(piece.lineId)),
					})
				: undefined;
		if (picked) this.refuseParcel(order, parcelsBefore, picked);
		const at = now.toISOString();
		// What the customer is told on reaching this status: the same list the menu's row shows for it.
		const tells = how.madeAgain ? [] : [...STATUS_MESSAGES[input.to]];
		// od06: "Customer told · Email · SMS": the messages that have somewhere to go (Settings ›
		// Communications can still hold one back when it is sent). OD11 Q4: the first parcel of a split sends email only.
		const before = shipmentProgress(order.lines, parcelsBefore);
		const splitting =
			!!picked &&
			picked.reduce((sum, piece) => sum + piece.quantity, 0) < before.orderItems - before.shippedItems;
		const told = this.notices?.plan(order, tells, splitting) ?? [];
		// The parcel that left with this step, if any (set inside the transaction).
		const leaving: { parcel: { shipment: Shipment; lines: Order['lines'] } | null } = { parcel: null };
		let again: { replacedBy: string; inRupees: true } | undefined;
		const saved = await this.transactions.withTransaction(async (context) => {
			// The same check on the order read inside the step's own transaction: of two copies sending one step at
			// once, the one that loses the save is run again by the database and is refused here by name.
			refuseIfMoved((await this.get(id)).status, input.from, orderMoved);
			let lines = order.lines;
			let parcelsAfter: readonly Shipment[] = parcelsBefore;
			let promo: Pick<Order, 'giftCardDiscounts' | 'promoBacks'> = {};
			// A-74: what undoing the order's bought gift cards changed on it (the cards, and the order's revision).
			let cards: Pick<Order, 'giftCards' | 'revision'> = { revision: input.revision };
			if (input.to === 'cancelled') {
				// The order as read before this transaction is the one the caller's revision names, and nobody has saved
				// it since: checked here, inside the transaction, because the cancel may save over a later revision of
				// its own making (gift cards undone, a credit note issued).
				if (order.revision !== input.revision || (await this.get(id)).revision !== order.revision)
					throw new ConflictException(
						codedRefusal('stale_revision', 'Someone else changed this order first', 'revision'),
					);
				cards = await this.undoGiftCards(order, input.revision, actor, now, context);
				promo = await this.promoBackOnCancel(order, actor, now, context);
				// OS-14: pieces the open notes marked "Can't go" are held as marked; the notes are cancelled.
				const { heldAsMarked, open } = await this.cancelNotes(order, actor.id, at, context);
				// Cancelled: the other kept pieces go back on sale at once.
				await this.stock.release(
					order,
					lines.flatMap((line) => {
						const rest = line.quantity - (line.lineId ? (heldAsMarked.get(line.lineId) ?? 0) : 0);
						return rest > 0 ? [{ ...line, quantity: rest }] : [];
					}),
					actor.id,
					context,
					at,
				);
				// OS-14: a piece marked bad with "Send another one of the same" is held too, now that the order's own
				// pieces are free again.
				for (const note of open) await this.pieceHolds?.holdSwapped(order, note, actor.id, at, context);
				lines = lines.map((line) => ({ ...line, held: false }));
				// OS-09 (copy check 5 before it): the business account stops holding credit for the order in this same
				// transaction, with a row that lets go of what is still held (entries are never edited).
				await this.accountHold?.letGo(order, 'order_cancelled', actor.id, at, context);
				again = await how.madeAgain?.(order, context);
			}
			if (input.shipped) {
				leaving.parcel = await this.shipParcel(
					order,
					lines,
					parcelsBefore,
					input.shipped,
					picked ?? parcelPieces(order.lines, parcelsBefore, {}),
					input.comment,
					actor,
					at,
					shippedStamp,
					context,
				);
				lines = leaving.parcel.lines;
				parcelsAfter = [...parcelsAfter, leaving.parcel.shipment];
			}
			if (input.delivered) {
				for (const open of onTheWay) {
					const done = this.delivered(open, input.delivered, 'staff', input.comment, at);
					await this.shipments.save(done, context);
					parcelsAfter = parcelsAfter.map((shipment) => (shipment.id === done.id ? done : shipment));
				}
				await this.listKeyedLate('order.delivered_on', order, onTheWay, deliveredStamp, actor, context);
			}
			// B7-RF3: a cancelled order owes nothing; its money is worked out by the one rule in this same step, after
			// Cancel and refund has saved its vouchers (so they count as money on its way back).
			let money: Partial<Pick<Order, 'balance' | 'paymentStatus' | 'moneyLeft'>> = {};
			if (input.to === 'cancelled') {
				const cancelled: Order = { ...order, ...promo, ...cards, lines, status: 'cancelled' };
				await within?.(context, cancelled);
				// A credit note issued in `within` works the order's money out and may save it: the cancel saves over the
				// revision that left (read in this transaction; the caller's own revision is checked before).
				if (within) cards = { ...cards, revision: (await this.get(id)).revision };
				const worked = await this.moneyOf(cancelled);
				await this.linksWithin(cancelled, worked.money, worked.payments, at, context);
				money = this.summaryOf(cancelled, worked.money, { activeRequest: false, pendingAtBank: false });
			}
			const next: Order = {
				...order,
				...money,
				...promo,
				...(cards.giftCards ? { giftCards: cards.giftCards } : {}),
				lines,
				// OD11 version 5: what the list's Part shipped and Part delivered read.
				parcelState: parcelStateOf(lines, parcelsAfter),
				status: input.to,
				statusTimeline: [
					...order.statusTimeline,
					{ status: input.to, at, ...(input.comment ? { note: input.comment } : {}) },
				],
				closedAt: input.to === 'cancelled' || input.to === 'delivered' ? at : (order.closedAt ?? null),
				history: [
					...order.history,
					historyEntry(actor, at, 'status', {
						from: order.status,
						to: input.to,
						comment: input.comment ?? input.cancel?.note ?? null,
						messages: told,
						detail: {
							...(input.cancel ? { reason: input.cancel.reason } : {}),
							...again,
							...(input.shipped
								? { courier: input.shipped.courierName, tracking: input.shipped.trackingNumber }
								: {}),
							// OD11 A8: the parcel that left with this step and how many items it holds.
							...(leaving.parcel
								? {
										parcel: leaving.parcel.shipment.number,
										items: itemsIn(order.lines, leaving.parcel.shipment),
									}
								: {}),
							...(input.delivered
								? {
										proof: input.delivered.receivedBy ?? input.delivered.podReference ?? null,
										deliveredOn: input.delivered.deliveredOn,
									}
								: {}),
						},
					}),
				],
			};
			const updated = await refuseStale(
				() => this.orders.update(next, cards.revision, context, metaOf(next)),
				'Someone else changed this order first',
			);
			// B-11: the coupon follows the order in this same step, placed or cancelled (Cancel and refund comes here too).
			if (this.coupons && input.to === 'placed') await spendCouponUses(this.coupons, updated, context);
			if (this.coupons) await giveCouponUsesBack(this.coupons, updated, parcelsBefore.length, context);
			// Refused above without `cancel`, so a cancelled order always carries its reason.
			const cancel = input.to === 'cancelled' ? input.cancel : undefined;
			if (cancel)
				await auditOrdersChange(
					this.audit,
					actor.id,
					'order.cancel',
					'order',
					id,
					{
						orderNumber: order.orderNumber,
						reason: cancel.reason,
						note: cancel.note ?? '',
						totalINR: order.totalINR,
						...again,
					},
					context,
				);
			await this.notices?.wait(
				updated,
				tells,
				leaving.parcel ? { shipmentId: leaving.parcel.shipment.id } : {},
				context,
			);
			return leaving.parcel && leaving.parcel.shipment.extraDeliveryINR > 0
				? this.chargeSplit(updated, leaving.parcel, actor, at, context)
				: updated;
		});
		await this.notices?.send(saved, tells, {
			...(await this.parcelFacts(saved, leaving.parcel?.shipment ?? null)),
			...noticeFacts,
		});
		return this.detail(id, now);
	}

	/**
	 * A-74 (audit verdict, 23 Dec 2026; lead's decision): cancelling an order that holds bought gift cards undoes each
	 * card nobody has added or spent, whatever its age (core `giftCardUndoneOnCancel`), inside the cancel's own
	 * transaction: its lot is emptied, its sale leaves the books, a scheduled send is stopped, and the
	 * order stops counting it, so its money goes back with the rest. A card someone has added or spent is kept: the
	 * order stays worth that card and its money is not refunded. Each undo saves the order (the card's line), so the
	 * cancel then saves over the revision the undos left; the cancel has checked the caller's own revision before this,
	 * as a version check for the whole step. Copied value: the order's `giftCards[].refundedAt` follows the card in this transaction.
	 */
	private async undoGiftCards(
		order: Order,
		revision: number,
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<Pick<Order, 'giftCards' | 'revision'>> {
		const giftCards = this.giftCards;
		const bought = (order.giftCards ?? []).filter((line) => line.cardId && !line.refundedAt);
		if (!giftCards || !bought.length) return { revision };
		let undone = 0;
		for (const line of bought) {
			const card = await giftCards.card(line.cardId as string, context);
			if (!giftCardUndoneOnCancel(card)) continue;
			await giftCards.undoSale(card.id, actor, context, now, 'order_cancelled');
			undone += 1;
		}
		if (!undone) return { revision };
		const fresh = await this.get(order.id);
		return { giftCards: fresh.giftCards, revision: fresh.revision };
	}

	/**
	 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own
	 * date; no money entry"): an order cancelled, from the menu or by Cancel and refund, gives all its promotional gift card
	 * money still out back to its cards in the cancel's own transaction, as promotional lots until each promotion's own
	 * date (or ended). Copied values: the draws' `refundedINR` and `promoBacks` are saved on the order in that same
	 * transaction; the order's revision stops a second copy, the entries' keys a retry. Nothing is posted.
	 */
	private async promoBackOnCancel(
		order: Order,
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<Pick<Order, 'giftCardDiscounts' | 'promoBacks'>> {
		const left = promoLeftPaise(order.giftCardDiscounts);
		if (left <= 0 || !this.giftCards) return {};
		const given = await this.giftCards.givePromoBack(
			order,
			left,
			{ key: `order:${order.id}:promo:cancel`, reason: 'order_cancelled', by: actor.id },
			context,
			now,
		);
		return { giftCardDiscounts: given.draws, promoBacks: [...(order.promoBacks ?? []), ...given.backs] };
	}

	/**
	 * Order to Invoice brief, the Held card's Refund (OS-07, OS-08, NA-31): the held money is claimed and its refund
	 * vouchers are saved in ONE transaction. The order is read inside it and saved over the revision the screen sent, so
	 * a second press, or a new order using the same held money at that moment (which also saves this order), loses on
	 * the revision and changes nothing. What is held is the rule's own figure at that moment, never a stored amount.
	 * `within` saves the vouchers "to send" for exactly that amount and takes each payment's cap; then the order records
	 * the give-back in its History with what was really given back, and the Held card closes. Copied values: the settled
	 * record keeps the amount given back as issued on purpose; the summary is worked out again in this transaction.
	 */
	async giveHeldBack(
		id: string,
		input: { revision: number; how: string },
		actor: Actor,
		now: Date,
		within: (
			context: TransactionContext,
			order: Order,
			heldINR: number,
		) => Promise<Pick<Order, 'giftCardDiscounts' | 'promoBacks'> | void>,
	): Promise<Order> {
		return this.transactions.withTransaction(async (context) => {
			const order = await this.get(id);
			const left = order.moneyLeft;
			if (!left || left.settledAt || order.status === 'cancelled')
				throw new BadRequestException(accountsRefusal('money_left_none'));
			if (input.revision !== order.revision) throw new ConflictException(accountsRefusal('order_changed'));
			const heldINR = (await this.moneyOf(order)).money.heldINR;
			if (heldINR <= 0) throw new BadRequestException(accountsRefusal('money_left_none'));
			const promo = (await within(context, order, heldINR)) ?? {};
			const at = now.toISOString();
			const settled: Order = {
				...order,
				...promo,
				moneyLeft: { ...left, amountINR: heldINR, settledAt: at },
				history: [
					...order.history,
					historyEntry(actor, at, 'moneyLeft', { detail: { amountINR: heldINR, how: input.how } }),
				],
			};
			const worked = await this.moneyOf(settled);
			const requests = await this.requests.listByOrder(id);
			const next: Order = {
				...settled,
				...this.summaryOf(settled, worked.money, {
					activeRequest: requests.some((request) => isRequestActive(request, now)),
					pendingAtBank: worked.payments.some((payment) => payment.state === 'pending'),
				}),
			};
			return refuseStale(
				() => this.orders.update(next, order.revision, context, metaOf(next)),
				'Someone else changed this order first',
			);
		});
	}

	async comment(
		id: string,
		comment: string,
		revision: number,
		actor: Actor,
		now = new Date(),
	): Promise<AdminOrderDetail> {
		const order = await this.get(id);
		const next = {
			...order,
			history: [...order.history, historyEntry(actor, now.toISOString(), 'comment', { comment })],
		};
		await refuseStale(
			() =>
				addingOnce(
					this.transactions,
					'orderComment',
					(context) => this.orders.update(next, revision, context, metaOf(next)),
					() => ({ id }),
				),
			'Someone else changed this order first',
		);
		return this.detail(id, now);
	}

	/**
	 * Ship on or after (date rules, QD): the day the customer asked to wait for, from today to the company's furthest plan;
	 * null clears it, whatever the day. It holds nothing back: checking, packing and shipping before it only warn.
	 */
	async setShipOnOrAfter(id: string, input: ShipOnOrAfterWrite, actor: Actor, now = new Date()) {
		const order = await this.get(id);
		const saved = order.shipOnOrAfter ?? null;
		if (!stillToSend(order, parcelProgressOf(order, await this.shipments.listByOrder(id)))) {
			throw new ConflictException(
				codedRefusal('nothing_to_ship', 'Everything on this order has left, or it was cancelled', 'day'),
			);
		}
		if (input.day)
			await this.dates?.check('order.shipOnOrAfter', input.day, {
				person: actor.dates ?? null,
				record: {},
				saved,
				now,
				path: 'day',
			});
		const entry = historyEntry(actor, now.toISOString(), 'shipOnOrAfter', { from: saved, to: input.day });
		const next: Order = { ...order, shipOnOrAfter: input.day, history: [...order.history, entry] };
		await refuseStale(
			() => this.orders.update(next, input.revision, undefined, metaOf(next)),
			'Someone else changed this order first',
		);
		return this.detail(id, now);
	}

	/**
	 * One Pack list tick (bundle builder brief E08): a line goes in the parcel or comes back out. Ticks are kept until
	 * Packed; a set's own line is never a piece, and a shipped or cancelled order has nothing left to pack.
	 */
	async packTick(id: string, input: { lineId: string; ticked: boolean; revision: number }, now = new Date()) {
		const order = await this.get(id);
		// OS-05: while tax invoices are on, pieces are checked on the stock-out note and the order is Packed by its
		// invoice; the older Pack list is kept only while tax invoices are off.
		if (!['placed', 'processing'].includes(order.status)) {
			throw new ConflictException(codedRefusal('pack_closed', 'This order is not being packed', 'status'));
		}
		if (await this.invoicesSvc?.enabled()) {
			throw new ConflictException(
				codedRefusal('pack_on_note', 'Its pieces are checked on the stock-out note', 'status'),
			);
		}
		if (!packLines(order.lines).some((line) => line.lineId === input.lineId)) {
			throw new BadRequestException(codedRefusal('pack_line_unknown', 'No such piece on this order', 'lineId'));
		}
		const ticks = new Set(order.packTicks);
		if (input.ticked) ticks.add(input.lineId);
		else ticks.delete(input.lineId);
		const next = { ...order, packTicks: [...ticks] };
		await refuseStale(
			() => this.orders.update(next, input.revision, undefined, metaOf(next)),
			'Someone else changed this order first',
		);
		return this.detail(id, now);
	}

	/**
	 * The staff-only invoice address (od04): checked like every address, recorded with how it was confirmed. Copy check
	 * 10 (owner, C1, 19 Dec 2026): once a tax invoice is issued it keeps the address it printed, on purpose, so the
	 * order's copy is locked with it; a credit note against the invoice and a new invoice correct it.
	 */
	async setInvoiceAddress(id: string, input: InvoiceAddressWrite, actor: Actor, now = new Date()) {
		const order = await this.get(id);
		if (!order.addresses) {
			throw new ConflictException(codedRefusal('no_addresses', 'This order has no addresses to add to', 'id'));
		}
		if (await this.issuedInvoice(id)) {
			throw new ConflictException(
				codedRefusal(
					'invoice_address_after_invoice',
					'The tax invoice is issued: correct the address with a credit note and a new invoice',
					'address',
				),
			);
		}
		const homeCountry = await homeCountryOf(this.shippingRules);
		if (countryAbroad(input.address, homeCountry)) {
			const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(homeCountry);
			throw new BadRequestException(
				codedRefusal('invoice_address_india', `The invoice address must be in ${name}`, 'address', {
					countryCode: homeCountry,
				}),
			);
		}
		// A number of a country listed after the order was placed may stay on its invoice address.
		const kept = order.addresses.invoice?.address ?? order.addresses.billing;
		const checked = await this.addressBook.check(input.address, kept);
		const at = now.toISOString();
		const next: Order = {
			...order,
			addresses: {
				...order.addresses,
				invoice: {
					source: 'staff',
					address: { ...checked, savedAddressId: null },
					needed: false,
					addedBy: actor.id,
					confirmedHow: input.confirmedHow,
					at,
				},
			},
			history: [...order.history, historyEntry(actor, at, 'invoiceAddress', { comment: input.confirmedHow })],
		};
		await refuseStale(
			() => this.orders.update(next, input.revision, undefined, metaOf(next)),
			'Someone else changed this order first',
		);
		return this.detail(id, now);
	}

	/** Raise e-invoice / e-way bill: the integration when one is connected, else the manual popup. */
	async raise(
		id: string,
		kind: 'eInvoice' | 'eWayBill',
		actor: Actor,
		now = new Date(),
	): Promise<RaiseEDocumentResult> {
		const order = await this.get(id);
		// A-46: no tax invoice is made while a payment dispute holds the order; one made before still gets its IRN in time.
		if (disputeHoldReason(order) && !(await this.issuedInvoice(id)))
			throw new ConflictException(accountsRefusal('order_held_by_dispute'));
		// The portal needs the tax invoice's number: on a packed order it is issued now (D1, EI5B).
		await this.invoicesSvc?.issueBeforeDispatch(order, actor.id ?? null, now.toISOString(), this.paid(order));
		const port = kind === 'eInvoice' ? this.eInvoice : this.eWayBill;
		// OS-11: the invoice named when the details are typed by hand next, also after a refusal.
		const waiting =
			kind === 'eInvoice' ? await this.eInvoiceTarget(id) : ((await this.invoicesSvc?.currentFor(id)) ?? null);
		const outcome = await port.raise(order);
		const named = waiting?.number ? { id: waiting.id, number: waiting.number } : null;
		if (outcome.kind === 'notConnected')
			return { outcome: 'notConnected', ...(outcome.why ? { why: outcome.why } : {}), invoice: named };
		if (outcome.kind === 'refused') return { outcome: 'refused', message: outcome.message, invoice: named };
		const at = now.toISOString();
		const record = { ...outcome.record, by: actor.id ?? 'unknown', at };
		const next: Order = {
			...order,
			...(kind === 'eInvoice'
				? { eInvoice: record as Order['eInvoice'] }
				: { eWayBill: record as Order['eWayBill'] }),
			history: [...order.history, historyEntry(actor, at, 'eDocument', { detail: { kind, source: 'api' } })],
		};
		const saved = await this.saveWithRecord(
			next,
			order.revision,
			kind,
			kind === 'eInvoice' ? 'irpDirect' : 'ewbDirect',
			actor,
			// The one the portal was sent: another person's IRN may be recorded since the read above.
			outcome.invoice,
		);
		return { outcome: 'raised', order: saved };
	}

	/** An IRN or e-way bill on the order and its record among the e-documents: one step, both or neither. */
	private saveWithRecord(
		next: Order,
		revision: number,
		kind: 'eInvoice' | 'eWayBill',
		path: Parameters<EDocsService['recordForOrder']>[2],
		actor: Actor,
		invoice: Parameters<EDocsService['recordForOrder']>[4],
	): Promise<Order> {
		return this.transactions.withTransaction(async (context) => {
			const saved = await this.orders.update(next, revision, context, metaOf(next));
			await this.edocs?.recordForOrder(saved, kind, path, actor.id ?? 'unknown', invoice);
			return saved;
		});
	}

	async setEInvoice(id: string, input: EInvoiceWrite, actor: Actor, now = new Date()) {
		const order = await this.get(id);
		// OS-11: the invoice this IRN is for, read before it is recorded.
		const invoice = await this.eInvoiceTarget(id);
		await this.dates?.check('eInvoice.ackDate', istDay(new Date(input.ackDate)), {
			person: actor.dates ?? null,
			record: portalPaperFacts(order, invoice),
			now,
		});
		const at = now.toISOString();
		const { revision, ...fields } = input;
		const next: Order = {
			...order,
			eInvoice: { ...fields, signedQr: fields.signedQr ?? null, source: 'manual', by: actor.id ?? 'unknown', at },
			history: [
				...order.history,
				historyEntry(actor, at, 'eDocument', { detail: { kind: 'eInvoice', ackNo: input.ackNo } }),
			],
		};
		await refuseStale(
			() => this.saveWithRecord(next, revision, 'eInvoice', 'manual', actor, invoice),
			'Someone else changed this order first',
		);
		return this.detail(id, now);
	}

	async setEWayBill(id: string, input: EWayBillWrite, actor: Actor, now = new Date()) {
		const order = await this.get(id);
		const invoice = (await this.invoicesSvc?.currentFor(id)) ?? null;
		await this.dates?.checkRange(
			{ from: 'eWayBill.generatedOn', to: 'eWayBill.validUntil' },
			{ from: istDay(new Date(input.generatedOn)), to: istDay(new Date(input.validUntil)) },
			{ person: actor.dates ?? null, record: portalPaperFacts(order, invoice), now },
		);
		const at = now.toISOString();
		const { revision, ...fields } = input;
		const next: Order = {
			...order,
			eWayBill: { ...fields, source: 'manual', by: actor.id ?? 'unknown', at },
			history: [
				...order.history,
				historyEntry(actor, at, 'eDocument', { detail: { kind: 'eWayBill', number: input.number } }),
			],
		};
		await refuseStale(
			() => this.saveWithRecord(next, revision, 'eWayBill', 'manual', actor, invoice),
			'Someone else changed this order first',
		);
		return this.detail(id, now);
	}

	/** E-way bill actions brief (EW1–EW7, approved 1 Dec): the order keeps step with its e-way bill's Part B, extension and cancel. */
	onModuleInit(): void {
		this.edocs?.onEWayBillChange((change) =>
			change.orderId ? this.eWayBillChanged(change.orderId, change) : Promise.resolve(),
		);
	}

	/**
	 * A vehicle change or an extension updates the order's e-way bill; a cancel clears it, so the card offers Generate
	 * again and Shipped waits for a new one (EB-D4). Each is a row in the order's history. In the step that saves the
	 * bill's record, which the database runs again when someone saves the order at that moment.
	 */
	async eWayBillChanged(orderId: string, change: EWayBillChange): Promise<void> {
		const order = await this.get(orderId);
		const current = order.eWayBill ?? null;
		const eWayBill =
			change.action === 'cancel' || !current
				? null
				: {
						...current,
						validUntil: change.validUntil ?? current.validUntil,
						vehicleOrDocumentNo: change.vehicleOrDocumentNo ?? current.vehicleOrDocumentNo,
					};
		const next: Order = {
			...order,
			eWayBill,
			history: [
				...order.history,
				historyEntry({ id: change.by, name: null }, change.at, 'eDocument', {
					detail: {
						kind: 'eWayBill',
						action: change.action,
						number: change.ewbNumber,
						vehicle: change.vehicleOrDocumentNo,
						validUntil: change.validUntil,
						place: change.place,
						remainingKm: change.remainingKm,
						reason: change.reason,
						byHand: change.byHand,
					},
				}),
			],
		};
		await this.orders.update(next, order.revision, undefined, metaOf(next));
	}

	/* ------------------------------------------------------------------------------------------ */
	/* Payments typed by hand (ck03–ck05, od08, oo03–oo05; K3: always rupees at rupee prices)      */
	/* ------------------------------------------------------------------------------------------ */

	/** What the Record payment popup opens with: the amount due now. */
	async paymentPrefill(id: string): Promise<{ amountINR: number }> {
		const order = await this.get(id);
		return { amountINR: order.balance ? manualPaymentPrefill(order.balance) : order.totalINR };
	}

	async recordPayment(id: string, input: ManualPaymentWrite, actor: Actor, now = new Date()) {
		const order = await this.get(id);
		const settings = await this.settings.get();
		// Brief 26 revision 9 (F4): a method picked from Settings › Payment methods is checked there; a screen that sent
		// none keeps the order settings' switches (and has no card machine to offer).
		// Revision 11 (Q-b): the list follows where the payment was taken, never where the order ships from.
		const place = this.paymentMethods ? await this.paymentMethods.placeOf(actor.id, input.placeLocationId) : null;
		const methods = input.methodId ? this.paymentMethods : null;
		const picked = methods
			? {
					methods,
					pick: await methods.resolve(
						'recordPayment',
						place?.locationId ?? undefined,
						input.method,
						input.methodId,
						input.instrumentId,
					),
				}
			: null;
		if (!picked && (input.method === 'card' || !settings.adminPaymentMethods[input.method])) {
			throw new ConflictException(
				codedRefusal('method_off', 'That payment method is switched off', 'method', { reason: 'switchedOff' }),
			);
		}
		if (order.status === 'cancelled') {
			throw new ConflictException(codedRefusal('order_cancelled', 'This order is cancelled', 'id'));
		}
		// One still on its way has no day yet: "Mark received" gives it one.
		const stamp = input.received
			? await this.checkMoneyDay('payment.receivedOn', input.receivedOn, {
					record: paymentFacts(order),
					actor,
					now,
				})
			: null;
		const abroad = input.abroad ? await this.abroadOf(order, input) : null;
		if (abroad)
			await this.checkMoneyDay('payment.firaDate', abroad.firaDate, {
				record: firaFacts(input.receivedOn),
				actor,
				now,
				path: 'abroad.firaDate',
			});
		// Brief 26 B9: split payments add up to the balance (worked out as settling does); more only as an advance.
		// Payments recorded but not yet arrived count against it too, so two waiting transfers can't both take it all.
		const recorded = await this.payments.listByOrder(id);
		const waitingINR = recorded.filter((p) => p.state === 'pending').reduce((sum, p) => sum + p.amountINR, 0);
		const due =
			manualPaymentPrefill(
				orderBalance({
					lineTotalsINR: order.lines.map((line) => line.lineTotalINR),
					couponINR: order.balance?.couponINR ?? 0,
					shippingINR: order.balance?.shippingINR ?? 0,
					giftCardsINR: orderGiftCardsINR(order.giftCards),
					payments: recorded,
					wholeRupees: order.wholeRupees === true,
				}),
			) - waitingINR;
		if (input.amountINR > due + 0.005 && !input.advance) {
			throw new ConflictException(
				codedRefusal('payment_over_balance', 'That is more than is due: mark it as an advance', 'amountINR', {
					dueINR: roundMoney(Math.max(0, due)),
				}),
			);
		}
		const at = now.toISOString();
		// od08: a payment received on an order already placed gets a receipt email; a payment that
		// places the order is in its Order confirmed message instead.
		const receipt = input.received && order.status !== 'awaiting_payment' ? ['payment_receipt'] : [];
		const collector = input.method === 'cashOnDelivery' ? (input.collector ?? 'staff') : null;
		const record = async (context: TransactionContext) => {
			if (input.received && collector === 'staff')
				await this.refuseCashOver(order, input.amountINR, input.receivedOn, context);
			const paymentId = `pay_${randomUUID()}`;
			const payment: OrderPayment = {
				id: paymentId,
				orderId: id,
				method: input.method,
				state: input.received ? 'received' : 'pending',
				amountINR: input.amountINR,
				// Money from abroad (decision 7) is in the buyer's currency, with the bank's figures beside it.
				currency: abroad?.currency ?? 'INR',
				amount: abroad?.amountSent ?? input.amountINR,
				reference: input.reference,
				gateway: null,
				paypal: null,
				...(abroad ? { abroad } : {}),
				collector,
				collectedBy: input.method === 'cashOnDelivery' ? (input.collectedBy ?? null) : null,
				receivedOn: input.received ? input.receivedOn : null,
				// N4: a receipt voucher while the order has no tax invoice (an advance), a money receipt after; a voucher is
				// counted by the GST registration of the place the order ships from, else of the place the money was taken.
				receiptNumber: input.received
					? await this.numbers.issue(
							{ money: 'order', orderId: id },
							{
								// N7: the day it was received, as typed; core `PAPER_KINDS` says which day dates the paper.
								date: input.receivedOn,
								locationId: order.shipsFromLocationId ?? place?.locationId ?? null,
								holder: { kind: 'payment', id: paymentId },
								by: actor.id,
							},
							context,
						)
					: null,
				note: input.note,
				proofMediaId: input.proofMediaId,
				...(picked
					? {
							methodId: picked.pick.methodId,
							instrumentId: picked.pick.instrumentId,
							methodName: picked.pick.methodName,
							instrumentName: picked.pick.instrumentName,
						}
					: {}),
				...(place ? { placeLocationId: place.locationId, placeName: place.name } : {}),
				recordedBy: actor.id,
				recordedAt: at,
			};
			await this.payments.save(payment, context);
			if (picked) await picked.methods.markUsed([picked.pick.methodId, picked.pick.instrumentId], context);
			// A payment still on its way posts nothing; the books refuse in words when they can't take it (AP2). In a month
			// shut for receipts the refusal offers the first open day, taken once the person sends it back (`bookOn`).
			await this.books?.paymentReceived(payment, order, context, actor.id, {
				keepCustomerPayment: true,
				mayPostWhenClosed: actor.mayPostWhenClosed,
				bookOn: input.bookOn,
				stamp,
				party: order.buyer?.name,
			});
			const saved = await this.settle(order, input.revision, actor, at, context, {
				kind: 'payment',
				comment: input.note,
				messages: this.told(order, receipt, paymentId),
				detail: {
					method: input.method,
					amountINR: input.amountINR,
					reference: input.reference,
					received: input.received,
					...(abroad ? { currency: abroad.currency, amount: abroad.amountSent } : {}),
				},
			});
			await this.notices?.wait(saved, receipt, { paymentId }, context, paymentId);
			return { saved, payment };
		};
		const { saved, payment } = await addingOnce(this.transactions, 'orderPayment', record, (added) => ({
			id: added.payment.id,
			number: added.payment.receiptNumber,
		}));
		await this.tell(order, saved);
		if (receipt.length) await this.notices?.send(saved, receipt, { payment }, payment.id);
		return this.detail(id, now);
	}

	/**
	 * Money from abroad (decision 7): taken only while export is on, as a bank transfer already in the bank; what reached
	 * the bank is worked out here from the bank's figures, never taken from the screen.
	 */
	private async abroadOf(order: Order, input: ManualPaymentWrite): Promise<OrderPayment['abroad']> {
		const abroad = input.abroad as NonNullable<ManualPaymentWrite['abroad']>;
		if (!(await this.exportFacts(order)).on) {
			throw new ConflictException(
				codedRefusal('abroad_export_off', 'Money from abroad is taken only while export is on', 'abroad'),
			);
		}
		if (input.method !== 'bankTransfer' || !input.received) {
			throw new BadRequestException(
				codedRefusal('abroad_bank_transfer_only', 'Money from abroad is a bank transfer already in', 'method'),
			);
		}
		const credited = remittanceFigures(abroad).creditedPaise;
		if (credited <= 0) {
			throw new BadRequestException(
				codedRefusal('abroad_nothing_credited', 'The charges take everything that was sent', 'abroad'),
			);
		}
		return { ...abroad, rupeesCreditedINR: credited / 100 };
	}

	/**
	 * A-65: cash our own staff took on an order, beside the same buyer's other cash of that day and this order's cash of
	 * any day, against the limit on cash from one person. Called first in the payment's transaction, so a refusal comes
	 * before anything is written and two payments at once are judged in turn.
	 */
	private async refuseCashOver(
		order: Order,
		cashINR: number,
		day: string,
		context: TransactionContext,
	): Promise<void> {
		await this.cashReceipts?.refuseOver(
			{ day, buyer: cashBuyerOf(order), cashINR, orders: [{ orderId: order.id, cashINR }] },
			context,
		);
	}

	/**
	 * The day an order's money came in, or its certificate was made: the same limits its calendar shows, whoever sends it.
	 * Answers the day's stamp, which the money's own voucher carries into the edit log.
	 */
	private async checkMoneyDay(
		field: 'payment.receivedOn' | 'payment.firaDate',
		day: string,
		how: { record: DateRecordFacts; actor: Actor; now: Date; path?: string },
	): Promise<DateStamp | null> {
		const { actor, ...rest } = how;
		return (await this.dates?.check(field, day, { person: actor.dates ?? null, ...rest })) ?? null;
	}

	/** A bank transfer recorded as not yet arrived, now in the bank. */
	async markReceived(id: string, paymentId: string, input: MarkPaymentReceivedWrite, actor: Actor, now = new Date()) {
		const order = await this.get(id);
		const payment = await this.payments.findById(paymentId);
		if (!payment || payment.orderId !== id) {
			throw new NotFoundException(codedRefusal('payment_missing', 'That payment does not exist', 'paymentId'));
		}
		if (payment.state !== 'pending' || payment.gateway) {
			throw new ConflictException(
				codedRefusal('payment_not_pending', 'That payment is not waiting', 'paymentId'),
			);
		}
		const stamp = await this.checkMoneyDay('payment.receivedOn', input.receivedOn, {
			record: paymentFacts(order),
			actor,
			now,
		});
		const at = now.toISOString();
		const receipt = order.status !== 'awaiting_payment' ? ['payment_receipt'] : [];
		const { saved, received } = await this.transactions.withTransaction(async (context) => {
			if (payment.method === 'cashOnDelivery' && payment.collector !== 'courier')
				await this.refuseCashOver(order, payment.amountINR, input.receivedOn, context);
			const received: OrderPayment = {
				...payment,
				state: 'received',
				reference: input.reference,
				receivedOn: input.receivedOn,
				// N4: as Record payment numbers it (a receipt voucher before the order's tax invoice, a money receipt after).
				receiptNumber: await this.numbers.issue(
					{ money: 'order', orderId: id },
					{
						// N7: the day it was received, as typed; core `PAPER_KINDS` says which day dates the paper.
						date: input.receivedOn,
						locationId: order.shipsFromLocationId ?? payment.placeLocationId ?? null,
						holder: { kind: 'payment', id: payment.id },
						by: actor.id,
					},
					context,
				),
			};
			await this.payments.save(received, context);
			await this.books?.paymentReceived(received, order, context, actor.id, {
				keepCustomerPayment: true,
				mayPostWhenClosed: actor.mayPostWhenClosed,
				bookOn: input.bookOn,
				stamp,
				party: order.buyer?.name,
			});
			const saved = await this.settle(order, input.revision, actor, at, context, {
				kind: 'payment',
				messages: this.told(order, receipt, paymentId),
				detail: { paymentId, received: true, reference: input.reference },
			});
			await this.notices?.wait(saved, receipt, { paymentId }, context, paymentId);
			return { saved, received };
		});
		await this.tell(order, saved);
		if (receipt.length) await this.notices?.send(saved, receipt, { payment: received }, received.id);
		return this.detail(id, now);
	}

	/** Saves an order the caller built whole, with the revision check and the stored attention list. */
	updateRaw(next: Order, revision: number, context?: TransactionContext): Promise<Order> {
		return refuseStale(
			() => this.orders.update(next, revision, context, metaOf(next)),
			'Someone else changed this order first',
		);
	}

	/* ------------------------------------------------------------------ split shipments (OD11) */

	/** A parcel may take only pieces of the order that no parcel holds yet. */
	private refuseParcel(order: Order, shipments: readonly Shipment[], pieces: readonly ParcelPiece[]): void {
		const problem = parcelProblem(order.lines, shipments, pieces);
		if (problem) {
			throw new BadRequestException(
				codedRefusal(`parcel_${problem}`, 'Those pieces can’t go in this parcel', 'lineIds'),
			);
		}
	}

	/**
	 * The day a parcel left or came, as staff give it (date rules, Part 9; OS-16 before them): the same limits its calendar
	 * shows. Answers the day's stamp for `listKeyedLate`.
	 */
	private async checkParcelDay(
		field: 'order.shippedOn' | 'order.deliveredOn',
		day: string,
		how: { record: DateRecordFacts; path: string; actor: Actor; now: Date },
	): Promise<DateStamp | null> {
		const { record, path, actor, now } = how;
		return (await this.dates?.check(field, day, { person: actor.dates ?? null, record, now, path })) ?? null;
	}

	/** The days typed as a parcel leaves: its own, and its shipping bill's when it goes abroad. Answers the parcel's stamp. */
	private async checkLeaving(
		order: Order,
		shipped: ShippedWrite,
		actor: Actor,
		now: Date,
	): Promise<DateStamp | null> {
		if (shipped.export)
			await this.dates?.check('shippingBill.date', shipped.export.shippingBillDate, {
				person: actor.dates ?? null,
				record: shippingBillFacts(order),
				now,
				path: 'shipped.export.shippingBillDate',
			});
		return this.checkParcelDay('order.shippedOn', shipped.shippedOn, {
			record: shippedOnFacts(order),
			path: 'shipped.shippedOn',
			actor,
			now,
		});
	}

	/** One row for a parcel that left: named for its invoice where that was made later, else only when keyed late. */
	private async listShipped(
		order: Order,
		shipment: Shipment,
		invoices: readonly TaxInvoice[],
		stamp: DateStamp | null,
		actor: Actor,
		context: TransactionContext,
	): Promise<void> {
		const before = leftBeforeInvoice(shipment, invoices);
		await this.listKeyedLate(
			before ? LEFT_BEFORE_INVOICE : 'order.shipped_on',
			order,
			[shipment],
			stamp,
			actor,
			context,
			before ?? {},
		);
	}

	/**
	 * A day keyed after it happened goes into the audit log with how many days later, in the step's own transaction:
	 * what the accountant's lists of backdated and late entries read. One keyed on its own day needs no row.
	 */
	private async listKeyedLate(
		action: 'order.shipped_on' | typeof LEFT_BEFORE_INVOICE | 'order.delivered_on',
		order: Order,
		parcels: readonly Shipment[],
		stamp: DateStamp | null,
		actor: Actor,
		context: TransactionContext,
		facts: Record<string, unknown> = {},
	): Promise<void> {
		if (!stamp?.keyedLate) return;
		const parcel = parcels.map(({ number }) => number).join(', ');
		await auditOrdersChange(
			this.audit,
			actor.id,
			action,
			'order',
			order.id,
			stamped({ orderNumber: order.orderNumber, parcel, ...facts }, stamp, {
				what: action === 'order.delivered_on' ? 'delivered' : 'shipped',
				documentId: order.id,
				number: parcel,
				party: order.buyer?.name ?? null,
				amountPaise: null,
				locationId: order.shipsFromLocationId ?? null,
				voucherId: null,
				reason: null,
			}),
			context,
		);
	}

	/**
	 * One parcel leaves (the Shipped step, or another parcel later): its number hangs off the order (/P1, /P2) and it
	 * travels with its delivery challans. One parcel with every piece is the default.
	 *
	 * OS-05 (audit verdict, 23 Dec 2026): a piece already on its stock-out note's tax invoice was sold there, so
	 * dispatch neither sells nor invoices it; the parcel is only tied to that invoice. The older way (sold from the
	 * oldest layers and invoiced as the parcel leaves) is kept ONLY for a line that was never listed on any stock-out
	 * note: an order packed before the Order to Invoice flow, or a made-to-order line of an order whose note was
	 * invoiced before such lines joined notes; with tax invoices off, every line. A line on a note that has not become
	 * an invoice yet cannot leave. OS-16: an invoice or supplementary invoice made here carries today's date and the
	 * stock leaves on that day; the shipped day typed is only the parcel's own fact (and its challan's day).
	 */
	private async shipParcel(
		order: Order,
		lines: Order['lines'],
		existing: readonly Shipment[],
		shipped: ShippedWrite,
		pieces: readonly ParcelPiece[],
		comment: string | null,
		actor: Actor,
		at: string,
		/** The shipped day as checked, for its audit row. */
		stamp: DateStamp | null,
		context: TransactionContext,
	): Promise<{ shipment: Shipment; lines: Order['lines'] }> {
		// Decision 7: a parcel going abroad while export is on leaves with its shipping bill and port; otherwise none.
		const exporting = (await this.exportFacts(order)).shipment;
		if (exporting && !shipped.export) {
			throw new BadRequestException(
				codedRefusal('export_details_needed', 'Type the shipping bill and port code', 'export'),
			);
		}
		const left = new Map(Object.entries(shipmentProgress(order.lines, existing).leftByLine));
		const taking = new Map<string, number>();
		for (const piece of pieces) taking.set(piece.lineId, (taking.get(piece.lineId) ?? 0) + piece.quantity);
		// Every piece left in one parcel: the whole order goes, as it always did; a split sells only its own pieces, by
		// quantity (1 of 2 sarees now, the other later).
		const whole = [...left].every(([lineId, count]) => count === taking.get(lineId) || count === 0);
		// A line no parcel counts goes with the whole order (a set's own line), but never one its note left out whole.
		const going = (line: Order['lines'][number]): number => {
			if (line.lineId && left.has(line.lineId)) return taking.get(line.lineId) ?? 0;
			return whole && leftOutOf(line) < line.quantity ? line.quantity : 0;
		};
		// OS-10: a parcel takes pieces only from locations the person works at (each line goes from one location).
		refuseOutside(
			actor,
			lines.filter((line) => going(line) > 0).map((line) => lineFrom(order, line)),
		);
		// OS-05: how each line of the parcel leaves, read inside this transaction.
		const issued = ((await this.taxInvoices?.listForOrder(order.id)) ?? []).filter((i) => i.status === 'issued');
		const invoiced = invoicedPieces(issued);
		const notes = ((await this.stockOutNotes?.forOrder(order.id, context)) ?? []).filter(
			(note) => note.status !== 'cancelled',
		);
		const way = (line: Order['lines'][number]) => dispatchWay(line, invoiced, notes);
		const blocked = lines.find((line) => going(line) > 0 && line.role !== 'bundle' && way(line) === 'refused');
		if (blocked)
			throw new ConflictException(
				codedRefusal(
					'parcel_needs_invoice',
					`${blocked.sku} is on a stock-out note with no tax invoice yet`,
					'pieces',
					{ sku: blocked.sku },
				),
			);
		// Sold now: only the lines that go the older way. The rest were sold on their tax invoice.
		const sold = (line: Order['lines'][number]): number => (way(line) === 'at_dispatch' ? going(line) : 0);
		const leaving = lines.flatMap((line) => (sold(line) ? [{ ...line, quantity: sold(line) }] : []));
		// Audit V-11: the pieces leave stock on the day the parcel's invoice is dated (today: OS-16), so stock value
		// ties to the books.
		const costs = await this.stock.sell(order, leaving, actor.id, context, at, istDay(new Date(at)));
		const next = lines.map((line) => {
			const count = sold(line);
			if (!count) return line;
			const here = line.lineId ? left.get(line.lineId) : undefined;
			const cost = line.lineId ? costs.get(line.lineId) : undefined;
			return {
				...line,
				// A line with pieces still here stays held for them.
				held: here !== undefined && here > count ? line.held : false,
				// Pieces of this line sold with earlier parcels (none for a line no parcel counts, such as a set's own).
				unitCostINR: blendedCost(line, line.quantity - (here ?? line.quantity), count, cost),
			};
		});
		// The whole-rupee rule (owner, 19 Dec 2026): an extra delivery charge is asked of the buyer, so it has no paise
		// (the order's total and its supplementary invoice then agree to the rupee).
		if (order.wholeRupees && Math.round(shipped.extraDeliveryINR * 100) % 100 !== 0)
			throw new BadRequestException(
				codedRefusal(
					'parcel_extra_whole_rupees',
					'An extra delivery charge is asked in whole rupees',
					'extraDeliveryINR',
				),
			);
		const shipment: Shipment = {
			id: `shp_${randomUUID()}`,
			orderId: order.id,
			number: await this.numbers.childNumber('parcel', order.orderNumber, existing.length + 1),
			lineIds: [...taking.keys()],
			pieces: [...taking].map(([lineId, quantity]) => ({ lineId, quantity })),
			mode: shipped.mode,
			provider: null,
			courierName: shipped.courierName,
			trackingNumber: shipped.trackingNumber,
			trackingUrl: shipped.trackingUrl,
			shippedOn: shipped.shippedOn,
			deliveredOn: null,
			pod: null,
			events: [{ at, status: 'shipped', note: comment }],
			status: 'shipped',
			endedOn: null,
			corrections: [],
			extraDeliveryINR: shipped.extraDeliveryINR,
			extraBilledBy: null,
			...(exporting ? { export: shipped.export } : {}),
			challans: [],
			createdBy: actor.id,
			createdAt: at,
		};
		await this.shipments.save(shipment, context);
		// The parcel's tax invoice: the one its pieces are already on is tied to it; lines going the older way are
		// invoiced now, dated today (OS-16: the shipped day typed never back-dates an invoice).
		// Q1 (developer, 30 Nov): a split's extra delivery charge, kept on the parcel it was set on, is billed on the
		// invoice of the parcel sent separately: the next one to leave.
		const unbilled = existing.filter((parcel) => parcel.extraDeliveryINR > 0 && !parcel.extraBilledBy);
		const invoice = await this.invoicesSvc?.issueAtDispatch(
			{
				order: { ...order, lines: next },
				shipmentId: shipment.id,
				// A line split across parcels is invoiced whole with its first parcel (an invoice may come before the
				// goods leave, never after: CGST s.31).
				lineIds: shipment.lineIds,
				actorId: actor.id,
				at,
				extraDeliveryINR: unbilled.reduce((sum, parcel) => sum + parcel.extraDeliveryINR, 0),
				sellNow: leaving.flatMap((line) => (line.lineId ? [line.lineId] : [])),
				paid: this.paid(order),
			},
			context,
		);
		// OS-16: a shipped day earlier than the day of an invoice the parcel's pieces are on is accepted (the invoice
		// was made after the courier took the parcel) and listed for the accountant in Accounts › Reports › Audit report.
		await this.listShipped(
			order,
			shipment,
			[...issued, ...(invoice && !issued.some((i) => i.id === invoice.id) ? [invoice] : [])],
			stamp,
			actor,
			context,
		);
		// Billed once: the parcels whose charge that invoice carries say so.
		const extraINR = unbilled.reduce((sum, parcel) => sum + parcel.extraDeliveryINR, 0);
		let billedBy: Shipment['extraBilledBy'] = invoice?.extraDeliveryINR
			? { kind: 'taxInvoice', id: invoice.id, number: invoice.number }
			: null;
		if (!billedBy && extraINR > 0)
			billedBy = await this.extraOnDebitNote(order, shipment, extraINR, actor, shipped, at, context);
		if (billedBy)
			for (const parcel of unbilled) await this.shipments.save({ ...parcel, extraBilledBy: billedBy }, context);
		// Order to Invoice brief, picture 17: the delivery challans this parcel travels with, in this same transaction.
		const challans =
			(await this.challans?.issue(
				{
					order,
					shipment,
					earlier: existing,
					invoice: invoice ?? null,
					at: new Date(dispatchedAt(shipped.shippedOn, at)),
					by: actor.id,
				},
				context,
			)) ?? [];
		if (!challans.length) return { shipment, lines: next };
		const sent: Shipment = { ...shipment, challans };
		await this.shipments.save(sent, context);
		return { shipment: sent, lines: next };
	}

	/**
	 * Q1 case B (30 Nov; accounts side's design, CA D20.2): the parcel sent separately had nothing new to invoice, its
	 * pieces billed on an earlier invoice, so the extra charge goes on a debit note against that invoice (s.34(3)) at
	 * the highest rate of the parcel's goods on it. Null when no issued invoice holds the parcel's pieces.
	 */
	private async extraOnDebitNote(
		order: Order,
		shipment: Shipment,
		extraINR: number,
		actor: Actor,
		shipped: ShippedWrite,
		at: string,
		context: TransactionContext,
	): Promise<Shipment['extraBilledBy']> {
		if (!this.debitNotes || !this.taxInvoices) return null;
		const holding = (await this.taxInvoices.listForOrder(order.id)).find(
			(invoice) =>
				invoice.status === 'issued' && invoice.lines.some((line) => shipment.lineIds.includes(line.lineId)),
		);
		if (!holding) return null;
		const ratePercent = Math.max(
			0,
			...holding.lines.filter((line) => shipment.lineIds.includes(line.lineId)).map((line) => line.ratePercent),
		);
		const note = await this.debitNotes.extraChargeDebitNote(
			{
				orderId: order.id,
				invoiceId: holding.id,
				shipmentId: shipment.id,
				amountINR: extraINR,
				ratePercent,
				reason: `Extra delivery for parcel ${shipment.number}`,
			},
			actor.id,
			context,
			// OS-16: a supplementary invoice is dated the day it is made, never the shipped day typed.
			new Date(at),
			this.paid(order),
		);
		// Picture 17: "Billed on supplementary invoice DN/…, for tax invoice TI/…" (numbers kept as issued on purpose).
		return { kind: 'debitNote', id: note.id, number: note.number, invoiceNumber: holding.number };
	}

	/** OD11: the extra delivery charge for a split goes on the order's delivery, and the balance is worked out again. */
	private chargeSplit(
		order: Order,
		parcel: { shipment: Shipment },
		actor: Actor,
		at: string,
		context: TransactionContext,
	): Promise<Order> {
		const extra = parcel.shipment.extraDeliveryINR;
		const balance =
			order.balance ?? orderBalance({ lineTotalsINR: [], couponINR: 0, shippingINR: 0, payments: [] });
		return this.settle(
			{ ...order, balance: { ...balance, shippingINR: balance.shippingINR + extra } },
			order.revision,
			actor,
			at,
			context,
			{ kind: 'shipment', detail: { parcel: parcel.shipment.number, extraDeliveryINR: extra } },
		);
	}

	/** A parcel marked delivered, by staff or by its courier. */
	private delivered(
		shipment: Shipment,
		proof: { deliveredOn: string; receivedBy: string | null; podReference: string | null },
		source: 'staff' | 'courier',
		comment: string | null,
		at: string,
	): Shipment {
		return {
			...shipment,
			status: 'delivered',
			deliveredOn: proof.deliveredOn,
			pod: { source, reference: proof.podReference, receivedBy: proof.receivedBy, url: null, note: null },
			events: [...shipment.events, { at, status: 'delivered', note: comment }],
		};
	}

	/** What the parcel messages carry: this parcel and the order ("2 of 5 items shipped"). */
	private async parcelFacts(order: Order, parcel: Shipment | null | undefined): Promise<OrderNoticeFacts> {
		return parcel ? parcelFactsOf(order, await this.shipments.listByOrder(order.id), parcel) : {};
	}

	/** OD11: another parcel leaves for pieces still at the shop, once the order has shipped. */
	async addParcel(id: string, input: ParcelWrite, actor: Actor, now = new Date()): Promise<AdminOrderDetail> {
		const order = await this.get(id);
		const existing = await this.shipments.listByOrder(id);
		if (!parcelProgressOf(order, existing).canAddParcel) {
			throw new ConflictException(codedRefusal('parcel_not_now', 'No pieces are waiting for a parcel', 'id'));
		}
		// A-46: the order's other pieces wait too. The parcel is saved over this revision, which every dispute step moves.
		if (disputeHoldReason(order)) throw new ConflictException(accountsRefusal('order_held_by_dispute'));
		const pieces = parcelPieces(order.lines, existing, input.shipped);
		this.refuseParcel(order, existing, pieces);
		const stamp = await this.checkLeaving(order, input.shipped, actor, now);
		const at = now.toISOString();
		const place = `parcel:${existing.length + 1}`;
		const leaving = async (context: TransactionContext) => {
			const parcel = await this.shipParcel(
				order,
				order.lines,
				existing,
				input.shipped,
				pieces,
				input.comment,
				actor,
				at,
				stamp,
				context,
			);
			const next: Order = {
				...order,
				lines: parcel.lines,
				parcelState: parcelStateOf(parcel.lines, [...existing, parcel.shipment]),
				history: [
					...order.history,
					historyEntry(actor, at, 'shipment', {
						comment: input.comment,
						// OD11 Q4: a parcel before the last sends email only.
						messages:
							this.notices?.plan(
								order,
								['order_shipped'],
								!shipmentProgress(order.lines, [...existing, parcel.shipment]).allShipped,
								place,
							) ?? [],
						detail: {
							parcel: parcel.shipment.number,
							courier: input.shipped.courierName,
							tracking: input.shipped.trackingNumber,
							items: itemsIn(order.lines, parcel.shipment),
						},
					}),
				],
			};
			const updated = await refuseStale(
				() => this.orders.update(next, input.revision, context, metaOf(next)),
				'Someone else changed this order first',
			);
			const { shipment } = parcel;
			const saved =
				shipment.extraDeliveryINR > 0 ? await this.chargeSplit(updated, parcel, actor, at, context) : updated;
			await this.notices?.wait(saved, ['order_shipped'], { shipmentId: shipment.id }, context, place);
			return { saved, shipment };
		};
		const { saved, shipment } = await addingOnce(
			this.transactions,
			'orderParcel',
			leaving,
			(added) => added.shipment,
		);
		await this.notices?.send(saved, ['order_shipped'], await this.parcelFacts(saved, shipment), place);
		return this.detail(id, now);
	}

	/**
	 * OD11: one parcel moves on, by staff or by a connected courier: both come through here, so the manual and the
	 * courier paths converge. The order's status follows its parcels (`orderStatusFromParcels`): Delivered by itself once
	 * every piece has shipped, no parcel is still on its way and at least one reached the buyer.
	 */
	async moveParcel(
		id: string,
		shipmentId: string,
		input: ParcelStatusWrite,
		actor: Actor,
		now = new Date(),
		source: 'staff' | 'courier' = 'staff',
	): Promise<AdminOrderDetail> {
		const order = await this.get(id);
		const shipments = await this.shipments.listByOrder(id);
		const shipment = shipments.find((row) => row.id === shipmentId);
		if (!shipment)
			throw new NotFoundException(codedRefusal('parcel_missing', 'No such parcel on this order', 'shipmentId'));
		const status = shipmentStatusOf(shipment);
		// A parcel pop-up left open after the parcel moved on asks nothing of it as it is now (owner, 23 Dec 2026).
		refuseIfMoved(status, input.from, parcelMoved);
		// Courier details count as a correction only when they differ from the parcel's own: the Update popup sends them
		// with every status change, which is not a correction (review A10).
		const sent = input.courier;
		const courier =
			sent &&
			(sent.courierName !== shipment.courierName ||
				sent.trackingNumber !== shipment.trackingNumber ||
				sent.trackingUrl !== shipment.trackingUrl)
				? sent
				: null;
		// A parcel that came back or was lost takes no step and no correction: a wrong mark is set back first (A-37).
		if (parcelEnded(status)) {
			throw new ConflictException(
				codedRefusal('parcel_ended', 'That parcel came back or was lost', input.to ? 'to' : 'courier', {
					status,
				}),
			);
		}
		// The courier, number and link can be corrected on any parcel still on its way.
		if (courier && status === 'delivered') {
			throw new ConflictException(codedRefusal('parcel_delivered', 'That parcel has been delivered', 'courier'));
		}
		if (input.to && !parcelCanMove(status, input.to)) {
			throw new ConflictException(codedRefusal('parcel_cannot_move', 'That parcel can’t go back a step', 'to'));
		}
		const settings = await this.settings.get();
		if (input.to === 'out_for_delivery' && source === 'staff' && settings.outForDeliveryOnlyFromCourier) {
			throw new ConflictException(
				codedRefusal('status_blocked', 'Only the courier says this', 'to', { reason: 'onlyFromCourier' }),
			);
		}
		if (input.to === 'delivered' && !input.deliveredOn) {
			throw new BadRequestException(codedRefusal('delivered_on_needed', 'Give the delivery date', 'deliveredOn'));
		}
		// The day staff give is checked. A courier's own message is never refused, whatever day it names: the parcel has
		// come, and a day that can't be is kept as it was sent and listed in Accounts › Reports › Audit report.
		const dayFacts = { record: deliveredOnFacts(order, [shipment]), path: 'deliveredOn', actor, now };
		const day = input.to === 'delivered' ? input.deliveredOn : null;
		const stamp = day && source === 'staff' ? await this.checkParcelDay('order.deliveredOn', day, dayFacts) : null;
		const oddDay =
			day && source === 'courier'
				? await this.dates?.problem('order.deliveredOn', day, { ...dayFacts, person: null })
				: null;
		const at = now.toISOString();
		const corrected: Shipment = courier ? { ...shipment, ...courier } : shipment;
		const moved: Shipment =
			input.to === 'delivered'
				? this.delivered(
						corrected,
						{
							deliveredOn: input.deliveredOn as string,
							receivedBy: input.receivedBy,
							podReference: input.podReference,
						},
						source,
						input.comment,
						at,
					)
				: input.to === 'out_for_delivery'
					? {
							...corrected,
							status: 'out_for_delivery',
							events: [...shipment.events, { at, status: 'out_for_delivery', note: input.comment }],
						}
					: corrected;
		const after = shipments.map((row) => (row.id === shipmentId ? moved : row));
		// The order's status is what its parcels make it, by the one rule every parcel step uses.
		const reached = orderMovedByParcels(order, after, at);
		const tells = input.to === 'delivered' ? ['order_delivered'] : [];
		const place = `parcel:${shipmentId}:delivered`;
		const saved = await this.transactions.withTransaction(async (context) => {
			// The same check on the parcel read inside the step's own transaction: of two copies moving one parcel at
			// once, the one that loses the save is run again by the database and is refused here by name.
			for (const parcel of await this.shipments.listByOrder(id))
				if (parcel.id === shipmentId) refuseIfMoved(shipmentStatusOf(parcel), input.from, parcelMoved);
			await this.shipments.save(moved, context);
			await this.listKeyedLate('order.delivered_on', order, [shipment], stamp, actor, context);
			if (oddDay)
				await auditOrdersChange(
					this.audit,
					actor.id,
					'order.courier_day_off',
					'order',
					order.id,
					{
						orderNumber: order.orderNumber,
						parcel: shipment.number,
						deliveredOn: day,
						why: oddDay.why,
						boundary: oddDay.boundary,
					},
					context,
				);
			const entry = historyEntry(actor, at, 'shipment', {
				comment: input.comment,
				// OD11 Q4: a parcel delivered before the last sends email only.
				messages:
					this.notices?.plan(order, tells, !shipmentProgress(order.lines, after).allDelivered, place) ?? [],
				detail: {
					parcel: shipment.number,
					to: input.to,
					source,
					...(courier
						? {
								corrected: true,
								courier: courier.courierName,
								tracking: courier.trackingNumber,
							}
						: {}),
				},
			});
			const next: Order = {
				...order,
				...reached,
				parcelState: parcelStateOf(order.lines, after),
				history: [
					...order.history,
					entry,
					...(reached ? [historyEntry(actor, at, 'status', { from: order.status, to: reached.status })] : []),
				],
			};
			const updated = await refuseStale(
				() => this.orders.update(next, input.revision, context, metaOf(next)),
				'Someone else changed this order first',
			);
			await this.notices?.wait(updated, tells, { shipmentId }, context, place);
			return updated;
		});
		if (tells.length) await this.notices?.send(saved, tells, await this.parcelFacts(saved, moved), place);
		return this.detail(id, now);
	}

	/**
	 * OD11 Q2 (brief approved 28 Nov): once a parcel has left, pieces still waiting for one can be cancelled. The line
	 * keeps its other pieces (its money and tax shrink by the same share) or goes when none are left; the balance is
	 * worked out again, so money paid for them shows as paid ahead for the refund. A piece of a set, or a line with
	 * pieces beneath it, is not cancelled this way.
	 *
	 * OS-03 (audit verdict, 23 Dec 2026): a piece still kept for the order goes back on sale here at once. A piece its
	 * stock-out note's tax invoice already sold is no longer kept: it comes back into stock, at its recorded cost, on
	 * the "not sent" credit note that `within` issues in this same transaction. That note works the order's money out
	 * and may save the order, so the order is read again inside the transaction and saved over the revision it has then.
	 */
	async cancelWaiting(
		id: string,
		input: {
			pieces: readonly ParcelPiece[];
			cancel: { reason: string; note: string | null };
			comment: string | null;
			revision: number;
		},
		actor: Actor,
		now = new Date(),
		/**
		 * Cancel pieces' own part, run inside this transaction once the pieces are off the lines and before the order's
		 * money is worked out: it drafts the credit notes for pieces already invoiced, saves the refund vouchers "to send"
		 * and takes each payment's cap, so they stand or fall with the cancel (RR-02, RR-05). What it returns is saved on
		 * the order with the cancel (promotional money given back for the pieces).
		 */
		within?: (
			context: TransactionContext,
			shrunk: Order,
		) => Promise<Pick<Order, 'giftCardDiscounts' | 'promoBacks'> | void>,
	): Promise<Order> {
		const order = await this.get(id);
		const shipments = await this.shipments.listByOrder(id);
		if (!shipments.length || (order.status !== 'shipped' && order.status !== 'out_for_delivery')) {
			throw new ConflictException(
				codedRefusal('parcel_cancel_not_now', 'Pieces can be cancelled here only once a parcel has left', 'id'),
			);
		}
		this.refuseParcel(order, shipments, input.pieces);
		const taking = new Map<string, number>();
		for (const piece of input.pieces) taking.set(piece.lineId, (taking.get(piece.lineId) ?? 0) + piece.quantity);
		const linked = order.lines.some(
			(line) =>
				!!line.lineId &&
				taking.has(line.lineId) &&
				(!!line.parentLineId || order.lines.some((child) => child.parentLineId === line.lineId)),
		);
		if (linked) {
			throw new BadRequestException(
				codedRefusal('parcel_cancel_linked', 'A piece of a set is cancelled with its set', 'pieces'),
			);
		}
		const at = now.toISOString();
		const place = `order:${id}:delivered`;
		const cancelled = order.lines.flatMap((line) => {
			const count = line.lineId ? (taking.get(line.lineId) ?? 0) : 0;
			return count ? [{ line, count }] : [];
		});
		const saved = await this.transactions.withTransaction(async (context) => {
			// The order as read before this transaction is the one the caller's revision names, and nobody has saved it
			// since (checked inside the transaction: the save below goes over a later revision of this step's own making).
			if (order.revision !== input.revision || (await this.get(id)).revision !== order.revision)
				throw new ConflictException(
					codedRefusal('stale_revision', 'Someone else changed this order first', 'revision'),
				);
			// Only pieces the order still keeps are let go of (`release` skips a line nothing is kept for).
			await this.stock.release(
				order,
				cancelled.map(({ line, count }) => ({ ...line, quantity: count })),
				actor.id,
				context,
				at,
			);
			const lines = order.lines.flatMap((line) => {
				const count = line.lineId ? (taking.get(line.lineId) ?? 0) : 0;
				if (!count) return [line];
				const kept = shrinkLine(line, line.quantity - count);
				return kept ? [kept] : [];
			});
			// Delivery charges brief SC6 (approved 30 Nov): with no piece left to send, a split's extra delivery charge not
			// billed yet goes too: ₹0 on its parcel and off the order's delivery, so what was paid of it comes back with
			// the refund and what wasn't is no longer due.
			const dropped = shipmentProgress(lines, shipments).allShipped
				? shipments.filter((parcel) => parcel.extraDeliveryINR > 0 && !parcel.extraBilledBy)
				: [];
			const droppedINR = round2(dropped.reduce((sum, parcel) => sum + parcel.extraDeliveryINR, 0));
			for (const parcel of dropped) await this.shipments.save({ ...parcel, extraDeliveryINR: 0 }, context);
			// The order's coupon shrinks by the cancelled pieces' share, so they come back at what was paid for them,
			// never at their price before the coupon (review A2, 30 Nov).
			const couponINR = lineCoupons(lines);
			const balance = order.balance && {
				...order.balance,
				couponINR: round2(Math.max(0, order.balance.couponINR - (lineCoupons(order.lines) - couponINR))),
				shippingINR: round2(Math.max(0, order.balance.shippingINR - droppedINR)),
			};
			const shrunk: Order = {
				...order,
				lines,
				parcelState: parcelStateOf(lines, shipments),
				...(balance ? { balance } : {}),
			};
			const promo = (await within?.(context, shrunk)) ?? {};
			// OS-09: with nothing more to invoice, an order on account holds no more of the business's credit.
			const facts = await this.machineFacts(id);
			if (!undecidedLines(shrunk, facts.invoiced).length)
				await this.accountHold?.letGo(shrunk, 'pieces_cancelled', actor.id, at, context);
			const revision = within ? (await this.get(id)).revision : input.revision;
			const settled = await this.settle({ ...shrunk, ...promo }, revision, actor, at, context, {
				kind: 'lineRemoved',
				comment: input.comment ?? input.cancel.note,
				detail: {
					reason: input.cancel.reason,
					waiting: true,
					sku: cancelled.map(({ line }) => line.sku).join(','),
					quantity: cancelled.reduce((sum, { count }) => sum + count, 0),
					title: cancelled.map(({ line }) => line.title.en).join(', '),
					amountINR: round2(
						cancelled.reduce(
							(sum, { line, count }) =>
								sum + ((line.lineTotalINR - line.couponINR) * count) / line.quantity,
							0,
						),
					),
					...(droppedINR > 0
						? {
								extraDroppedINR: droppedINR,
								extraParcels: dropped.map((parcel) => parcel.number).join(','),
							}
						: {}),
				},
			});
			// The last waiting pieces gone and no parcel still on its way: the order's status is what its parcels make it
			// (review A5), as a parcel's own end would have made it: Delivered, or Not delivered when each parcel came
			// back or was lost.
			const reached = orderMovedByParcels(settled, shipments, at);
			if (!reached) return { order: settled, came: undefined };
			const done: Order = {
				...settled,
				...reached,
				history: [
					...settled.history,
					historyEntry(actor, at, 'status', { from: settled.status, to: reached.status }),
				],
			};
			const updated = await this.orders.update(done, settled.revision, context, metaOf(done));
			// Delivered is told for the last parcel that came.
			const came =
				reached.status === 'delivered'
					? shipments.findLast((row) => shipmentStatusOf(row) === 'delivered')
					: undefined;
			if (came) await this.notices?.wait(updated, ['order_delivered'], { shipmentId: came.id }, context, place);
			return { order: updated, came };
		});
		if (saved.came)
			await this.notices?.send(
				saved.order,
				['order_delivered'],
				await this.parcelFacts(saved.order, saved.came),
				place,
			);
		return saved.order;
	}

	/**
	 * The courier path (OD11): a connected courier's tracking event for one of our parcels goes through the same step
	 * as staff, recorded as from the courier. No courier is connected yet; its webhook will call this.
	 */
	async courierParcelEvent(
		id: string,
		shipmentId: string,
		event: { to: 'out_for_delivery' | 'delivered'; deliveredOn: string | null; reference: string | null },
		now = new Date(),
	): Promise<AdminOrderDetail> {
		const order = await this.get(id);
		return this.moveParcel(
			id,
			shipmentId,
			{
				to: event.to,
				courier: null,
				deliveredOn: event.deliveredOn,
				receivedBy: null,
				podReference: event.reference,
				comment: null,
				revision: order.revision,
			},
			{ id: null, name: 'Courier' },
			now,
			'courier',
		);
	}

	/**
	 * The order's payment requests, once each that asks for more than the order now owes has ended (audit A-40; delivery
	 * charges brief SC6): paid another way, reduced, or cancelled, when it owes nothing. They end in the transaction that
	 * changed the order, so a buyer can't pay a link our page still shows for money nobody asks for any more; the gateway's
	 * own link is stopped after it, by the round that asks about every request ended here (`askAgainAt`).
	 */
	private async linksWithin(
		order: Order,
		money: OrderMoney,
		payments: readonly OrderPayment[],
		at: string,
		context: TransactionContext,
	): Promise<PaymentRequest[]> {
		const requests = await this.requests.listByOrder(order.id);
		const { dueINR } = orderSummary(money, order.status === 'cancelled');
		const beyond = requestsBeyondDue(requests, payments, dueINR);
		for (const { id } of beyond)
			await this.requests.change(id, ['active', 'making'], { status: 'cancelled', askAgainAt: at }, context);
		return requests.map((request) => (beyond.includes(request) ? { ...request, status: 'cancelled' } : request));
	}

	/**
	 * Works the balance and payment status out again from every payment, places an order that was
	 * waiting for its money, and records the change in the history.
	 */
	async settle(
		order: Order,
		revision: number,
		actor: Actor,
		at: string,
		context: TransactionContext,
		entry: Partial<Omit<OrderHistoryEntry, 'at' | 'by' | 'byName'>> & { kind: OrderHistoryEntry['kind'] },
	): Promise<Order> {
		// One read after the other: settle runs inside the caller's transaction, and both reads join its session, which
		// takes one operation at a time (MC-04).
		const { money, payments } = await this.moneyOf(order);
		const requests = await this.linksWithin(order, money, payments, at, context);
		// The one order money rule: refund vouchers, credit notes, lost disputes, left-out pieces and held money count
		// with the payments (A-38, A-58, L-06).
		const summary = this.summaryOf(order, money, {
			activeRequest: requests.some((request) => isRequestActive(request, new Date(at))),
			pendingAtBank: payments.some((payment) => payment.state === 'pending'),
		});
		const { paymentStatus } = summary;
		const placeNow = order.status === 'awaiting_payment' && isPlaceable(paymentStatus);
		const { kind, ...extra } = entry;
		const next: Order = {
			...order,
			...summary,
			// An open order's totals follow its lines and balance, in this same transaction. Once it is closed they stay as
			// asked for, like those of an order placed in one go: an extra delivery is shown beside them.
			...(order.status === 'open' ? orderTotals(order, summary.balance) : {}),
			status: placeNow ? 'placed' : order.status,
			statusTimeline: placeNow ? [...order.statusTimeline, { status: 'placed', at }] : order.statusTimeline,
			history: [
				...order.history,
				historyEntry(actor, at, kind, extra),
				...(placeNow
					? [
							historyEntry(actor, at, 'status', {
								from: order.status,
								to: 'placed',
								messages: this.told(order, ['order_confirmed']),
							}),
						]
					: []),
			],
		};
		// Stored with the order so the list's "Needs attention" filter finds an unpaid request that ran out.
		const meta = metaOf(next);
		const nowAt = new Date(at);
		if (
			next.status === 'awaiting_payment' &&
			requests.length > 0 &&
			!requests.some((request) => isRequestOpen(request, nowAt)) &&
			requests.some((request) => request.status !== 'paid')
		) {
			meta.attention.push('requestExpiredUnpaid');
		}
		const saved = await refuseStale(
			() => this.orders.update(next, revision, context, meta),
			'Someone else changed this order first',
		);
		// B-11: placed by this money, whoever recorded it: the order's coupon uses are spent in the same step.
		if (this.coupons && placeNow) await spendCouponUses(this.coupons, saved, context);
		if (placeNow) await this.notices?.wait(saved, ['order_confirmed'], {}, context);
		// R1-02: whoever recorded the payment, a business's account follows it in the same transaction.
		await this.accountHold?.moneyFollows(saved, actor.id, at, context);
		return saved;
	}
}

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);

/** The coupon shares the order's lines carry, in rupees. */
function lineCoupons(lines: readonly OrderLine[]): number {
	return round2(lines.reduce((sum, line) => sum + line.couponINR, 0));
}

/** The day the customer asked to wait for, and whether it is still to come in India. */
function shipAfterOf(order: Pick<Order, 'shipOnOrAfter'>, now: Date): NonNullable<AdminOrderDetail['shipAfter']> {
	const day = order.shipOnOrAfter ?? null;
	return { day, ahead: day !== null && day > istDay(now) };
}

export function historyEntry(
	actor: Actor,
	at: string,
	kind: OrderHistoryEntry['kind'],
	extra: Partial<Omit<OrderHistoryEntry, 'at' | 'by' | 'byName' | 'kind'>> = {},
): OrderHistoryEntry {
	return {
		at,
		by: actor.id,
		byName: actor.name,
		kind,
		from: extra.from ?? null,
		to: extra.to ?? null,
		comment: extra.comment ?? null,
		messages: extra.messages ?? [],
		detail: extra.detail ?? {},
	};
}

/** "3 × Blush Pink Georgette Saree, 1 × …" for the history (oo02); long lists end with "+N more". */
export function linesSummary(lines: ReadonlyArray<Pick<Order['lines'][number], 'quantity' | 'title'>>): string {
	const shown = lines.slice(0, 3).map((line) => `${line.quantity} × ${line.title.en}`);
	return lines.length > 3 ? `${shown.join(', ')} +${lines.length - 3}` : shown.join(', ');
}
