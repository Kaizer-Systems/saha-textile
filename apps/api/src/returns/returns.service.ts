import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
} from '@nestjs/common';
import type { z } from 'zod';
import {
	type CourierClaimWrite,
	CreditNote,
	type CreditNoteBackWay,
	type CreditNoteCancel,
	type PersonsKeptCreditNotes,
	type CreditNoteCancelChecks,
	type CreditNoteDraftWrite,
	type CreditNoteGaveBack,
	type CreditNoteLine,
	type CreditNoteRefund,
	type CreditNoteRefundClaim,
	type CreditNoteRefundUndoChecks,
	type CreditNoteRefundUndoWrite,
	type CreditNoteRefundPart,
	type CreditNoteRefundSplit,
	type CreditNoteRefundWrite,
	type CreditNoteView,
	DebitNote,
	type DebitNoteWrite,
	filingMonths,
	GST_RETURN_LOCKS,
	InventoryCostLayer,
	LedgerEntry,
	type LostParcelWrite,
	type GiftCardPromoBack,
	type JournalVoucher,
	type Order,
	type OrderDocumentRow,
	type OrderLine,
	type OrderPayment,
	OrderReturn,
	type OrderReturnsView,
	type PriceAdjustmentWrite,
	type RefundTo,
	type ReturnCheck,
	type ReturnOutcome,
	type Shipment,
	ReturnSettings,
	type ReturnStart,
	type ReturnStatus,
	type ReturnStep,
	type TaxInvoice,
	type VoucherSourceType,
	type WalletEntryPart,
} from '@saha-textile/contracts';
import {
	annualFiledOn,
	financialYear,
	type AdminOrderRepository,
	type AuditLogRepository,
	anythingToCredit,
	chargedToAccount,
	claimMinor,
	creditLinesFor,
	creditNoteCancelAllowed,
	creditNoteDeadline,
	creditNoteRefundShares,
	creditNotePosting,
	creditNoteProblems,
	creditedAgain,
	creditNoteStands,
	creditNotesTook,
	CREDIT_NOTE_GST_BORNE,
	creditedByLines,
	invoiceLeft,
	isCommercialNote,
	noteGstINR,
	type CreditNoteRepository,
	CUSTOMER_WALLET_LEDGER_NAME,
	debitNotePosting,
	type DebitNoteRepository,
	deliveryShareLine,
	formatRupees,
	fromPaise,
	gatewayRefundReference,
	gaveBackINR,
	gaveBackWith,
	type GstReturnRepository,
	inputTaxReversalPosting,
	type InventoryCostLayerRepository,
	istDay,
	ledgerClass,
	type LedgerRepository,
	type LineMoney,
	linesByWhatIsLeft,
	linesOverTheirInvoice,
	moneyTakenBefore,
	noteGaveBack,
	noteLeftINR,
	noteMovedINR,
	noteRefundableINR,
	piecesGoneBefore,
	cancelsPieces,
	keepsPieces,
	keptPieceLines,
	countryAbroad,
	refundLookup,
	notePromoBack,
	noteTotals,
	NOT_SENT_REASON,
	notSentLines,
	takesPiecesOffOrder,
	oppositePosting,
	type OrderPaymentRepository,
	type OrderReturnRepository,
	type PeriodLockRepository,
	periodStateOf,
	parcelEnded,
	partOfInvoice,
	type ParcelEndState,
	piecesOf,
	priceAdjustmentLines,
	type ProductVariantRepository,
	promoCarryingPaise,
	promoLeftPaise,
	linesCarryPromo,
	promoBefore,
	promoKept,
	promoBackTaken,
	promoShareOf,
	promoSharePaise,
	refundLeft,
	refundPart,
	refundLedgerRefusal,
	refundsToGiftCard,
	refundsToWallet,
	refundWayRefusal,
	GIFT_CARDS_OUTSTANDING_LEDGER_NAME,
	type LedgerRef,
	roundMoney,
	rupeeShareToWallet,
	buyerAskedRecord,
	markupBackOnCreditNote,
	markupPaise as markupOn,
	PAYPAL_MARKUP_LEDGER_NAME,
	type RefundVoucherRepository,
	restockCost,
	returnTaken,
	returnWindow,
	rolesOf,
	type ShipmentRepository,
	type ShippingRuleRepository,
	shipmentStatusOf,
	spreadAsPaid,
	type SiteSettingsRepository,
	type StockHoldRepository,
	type StockMovementPort,
	StockMovementRefusedError,
	type StockOutNoteRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransactionManagerPort,
	WALLET_NEEDS_BUYER_REQUEST,
	walletOwner,
	writeOffInputTax,
	toPaise,
} from '@saha-textile/core-domain';

import { type CheckoutGateways, gatewayNamed } from '../infra/payment-gateway-factory';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { AdminOrdersService, metaOf } from '../admin-orders/admin-orders.service';
import { ParcelEndStatesService } from '../admin-orders/parcel-end-states.service';
import { CommissionEntriesService } from '../commission/commission-entries.service';

/** A credit note refund's claim on one payment (contracts `CreditNoteRefundClaim`). */
type Claim = CreditNoteRefundClaim;
/** The same part of a refund: the same payment, rupees and reference at its gateway. */
const claimKey = (claim: Claim): string => JSON.stringify([claim.paymentId, claim.paise, claim.gatewayReference]);

/** The claims of a refund that has started. */
const claimsSent = (note: CreditNote): Claim[] =>
	(note.refund?.sending as NonNullable<CreditNoteRefund['sending']>).claims;

/** An earlier refund of the note that a new request replaces: its claims, and those a gateway has already refunded. */
type Replaced = { claims: readonly Claim[]; made: readonly Claim[] };
import { refuseStale } from '../orders-setup/orders-audit';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { CashPayments } from '../cash/cash-payments';
import { codedRefusal, namesInWords } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import type { DatePerson } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { courierClaimFacts } from '../date-rules/records-money';
import { cameBackFacts } from '../date-rules/records-order-papers';
import { gstLaw } from '../gst/gst-law-entries';
import { GstLocations } from '../gst/gst-locations';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CHECKOUT_GATEWAYS,
	CREDIT_NOTE_REPOSITORY,
	DEBIT_NOTE_REPOSITORY,
	GST_RETURN_REPOSITORY,
	INVENTORY_COST_LAYER_REPOSITORY,
	LEDGER_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	ORDER_RETURN_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SHIPMENT_REPOSITORY,
	SHIPPING_RULE_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
	STOCK_HOLD_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_OUT_NOTE_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { REASON_WORDS } from '../documents/credit-note-print';
import { notePaymentLine } from '../documents/payment-line';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { WalletService } from '../wallet/wallet.service';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';
import { homeCountryOf } from '../shipping/home-country';
import { refuseOthersCashBox } from './refund-cash-box';
import { SetOffService } from './set-off.service';

/** The cash and bank ledgers a refund names to be paid from by hand, a set-off's rest included. */
const ledgersNamed = (write: CreditNoteRefundWrite): string[] => {
	if (write.how === 'by_hand') return [write.ledgerId];
	if (write.how === 'each') return write.payments.flatMap(({ way }) => ('ledgerId' in way ? [way.ledgerId] : []));
	return write.how === 'set_off' && write.rest ? ledgersNamed(write.rest) : [];
};

/** A goods line that put pieces back in stock (or into held) when its note was issued. */
const backInStock = (line: CreditNoteLine): boolean =>
	!line.delivery && (line.outcome === 'restock' || line.outcome === 'damaged');

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);

/** B1 Documents card: one row; a document simply in force (issued) carries no status. */
const row = (
	kind: OrderDocumentRow['kind'],
	id: string,
	number: string | null,
	date: string | null,
	amountINR: number | null,
	status: string | null,
): OrderDocumentRow => ({
	kind,
	id,
	number,
	date,
	amountINR,
	status: status === 'issued' ? null : status,
	creditNoteId: null,
	commercial: false,
});

/**
 * A-78: the steps a return can be withdrawn from: before its pieces arrive. Once they are received they are back in the
 * shop, and withdrawing would leave them outside stock with nothing recording whether they went back to the buyer or
 * were kept (the goods choice for a received return waits for the owner's answer on A-78).
 */
const WITHDRAWABLE: readonly ReturnStatus[] = ['asked', 'pickup_booked'];
/** A-78: the steps at which a return's pieces are back in the shop. */
const ARRIVED: readonly ReturnStatus[] = ['received', 'checked'];
/** A-73: where a note's pieces go back into stock, and are taken from again when it is undone. */
const stockPlace = (note: Pick<CreditNote, 'locationId' | 'stockLocationId'>): string =>
	note.stockLocationId ?? note.locationId;

/** F-17's list reads every issued credit note, a page at a time, between technical bounds (not law dates). */
const NOTE_PAGE = 100;
const NOTES_FROM = '2000-01-01'; // law-values:allow open start of a list range: it filters, decides nothing
const NOTES_TO = '9999-12-31';

/** Notes still in force against an invoice: issued, not cancelled and not undone by a debit note. */
const inForce = (note: CreditNote): boolean => note.status === 'issued' && !note.debitNoteId;

/** What the notes in force on an invoice took: pieces and money of each line, and what the notes come to together. */
interface Credited {
	pieces: Map<string, number>;
	money: number;
	notes: readonly CreditNote[];
	taken: Map<string, LineMoney>;
}

/** Every amount on a note, to tell whether working it out again changed it. */
const figuresOf = (note: CreditNote): string =>
	[note, ...note.lines]
		.flatMap(({ taxableINR, cgstINR, sgstINR, igstINR, totalINR }) => [
			taxableINR,
			cgstINR,
			sgstINR,
			igstINR,
			totalINR,
		])
		.join(' ');

/** B7-ED5: how many times a credit note's paid refund was undone; the next refund is the next round. */
const refundUndos = (note: Pick<CreditNote, 'refund'>): number => note.refund?.undone?.length ?? 0;
/** The suffix a refund's entry keys carry after an undo, so the next refund is never taken for an earlier one. */
const refundRound = (note: Pick<CreditNote, 'refund'>): string => (refundUndos(note) ? `~${refundUndos(note)}` : '');
/** A gateway or wallet reference's prefix after an undo: the reference keeps 30 letters, so the round leads. */
const roundPrefix = (base: string, note: Pick<CreditNote, 'refund'>): string =>
	refundUndos(note) ? `${base}G${refundUndos(note)}` : base;
/** The undos a new refund keeps, when there were any. */
const undosOf = (note: Pick<CreditNote, 'refund'>): Pick<CreditNoteRefund, 'undone'> =>
	note.refund?.undone ? { undone: note.refund.undone } : {};
const isPaypal = (payment: OrderPayment): boolean => payment.method === 'gateway' && payment.gateway?.id === 'paypal';
/** How a refund went, part by part: money by hand, through a gateway, card machine or PayPal, or the rest. */
const BY_HAND: ReadonlySet<string> = new Set(['bank_transfer', 'upi', 'cash']);
const OUTSIDE: ReadonlySet<string> = new Set(['gateway', 'card_machine', 'paypal']);
/**
 * The rupees of a note's refund that have left us, however they went; money kept on the buyer's own account has not. A
 * settled refund that does not say how much is read by the note's total.
 */
const wentBackINR = (note: Pick<CreditNote, 'refund' | 'totalINR'>): number => {
	const back = noteGaveBack(note.refund);
	if (back) return gaveBackINR(back.filter((one) => one.way !== 'account'));
	return note.refund?.status === 'kept' && !note.refund.method ? 0 : note.totalINR;
};

/** What an undo of a refund never brings back: a lost dispute's share, a set-off, and money on the buyer's account. */
const STAYS_BACK: ReadonlySet<CreditNoteBackWay> = new Set(['dispute', 'set_off', 'account']);

/**
 * What undoing a note's refund brings back, in rupees: what the refund really gave back, less what stays. A refund saved
 * before its amount was kept, whose documents do not prove it, is read by the note's total, as it always was.
 */
const undoableINR = (note: Pick<CreditNote, 'refund' | 'totalINR'>): number => {
	const back = noteGaveBack(note.refund);
	return back ? gaveBackINR(back.filter((one) => !STAYS_BACK.has(one.way))) : note.totalINR;
};

/**
 * A refund of the note was started and has not finished: a gateway may have paid a part of it already, so the note is
 * not cancelled, undone by a debit note, set off, recorded as refunded in PayPal or settled by a lost dispute until that
 * refund is finished (Refund now again, the same way) or the gateway says it made none of it.
 */
export function refuseWhileRefundIsSent(note: Pick<CreditNote, 'refund'>): void {
	if (note.refund?.sending) throw new ConflictException(accountsRefusal('credit_note_refund_being_sent'));
}

/** Paise given back by one way. */
type Given = { way: CreditNoteBackWay; paise: number };
/** A payment and its share of a refund, in paise; never an empty one. */
type PaymentShare = [OrderPayment, number];
const sharePaise = (shares: readonly PaymentShare[]) => shares.reduce((sum, [, paise]) => sum + paise, 0);
/** What a credit note's refund gives back now, and through which payments, each group on its own. */
interface RefundShares {
	walletPays: OrderPayment[];
	otherPays: OrderPayment[];
	giftPays: OrderPayment[];
	walletShares: PaymentShare[];
	restShares: PaymentShare[];
	giftShares: PaymentShare[];
	walletPaise: number;
	giftPaise: number;
	restPaise: number;
	/** What an earlier set-off paid: it stays on the business account. */
	keptPaise: number;
	/** Every payment's share as it is saved when the refund starts. */
	shares: NonNullable<NonNullable<CreditNoteRefund['sending']>['shares']>;
}

/**
 * F-17 (audit, 12 Dec 2026; `DEC-CUSTOMER-CREDIT`): "kept on the customer's account" means a business buyer's own
 * account (its receivable ledger). A buyer without one has nowhere to keep the money, so it is refused.
 */
function refuseAccountWithoutBusiness(refundTo: RefundTo, order: Pick<Order, 'buyer'>): void {
	if (refundTo === 'customer_account' && !order.buyer?.businessId)
		throw new BadRequestException(accountsRefusal('refund_customer_account_business_only'));
}

/**
 * Returns, credit notes and debit notes (accounts brief B1–B11, D4; owner-approved 2026-11-23). A return moves
 * nothing until its credit note is issued; Issue does it all in one transaction: the number, stock back at its own
 * cost (held when damaged), the posting, and the return's step. A note is undone by Cancel while its month is open,
 * or by a debit note in the current month once it isn't.
 */
@Injectable()
export class ReturnsService {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(SHIPMENT_REPOSITORY) private readonly shipments: Pick<ShipmentRepository, 'listByOrder'>,
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder' | 'get'>,
		@Inject(ORDER_RETURN_REPOSITORY) private readonly returns: OrderReturnRepository,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly notes: CreditNoteRepository,
		@Inject(DEBIT_NOTE_REPOSITORY) private readonly debits: DebitNoteRepository,
		@Inject(STOCK_MOVEMENT) private readonly stock: Pick<StockMovementPort, 'move' | 'consumeLayer'>,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY)
		private readonly layers: Pick<InventoryCostLayerRepository, 'createLayer'>,
		@Inject(STOCK_HOLD_REPOSITORY) private readonly holds: Pick<StockHoldRepository, 'save' | 'findById'>,
		@Inject(PRODUCT_VARIANT_REPOSITORY) private readonly variants: Pick<ProductVariantRepository, 'listForProduct'>,
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: Pick<SiteSettingsRepository, 'get'>,
		@Inject(PERIOD_LOCK_REPOSITORY) private readonly periods: Pick<PeriodLockRepository, 'list'>,
		@Inject(GST_RETURN_REPOSITORY) private readonly filings: Pick<GstReturnRepository, 'list'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly numbers: DocumentNumbersService,
		private readonly ledger: LedgerService,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<
			OrderPaymentRepository,
			'listByOrder' | 'save' | 'claimRefund' | 'releaseRefund'
		>,
		@Inject(LEDGER_REPOSITORY) private readonly accounts: Pick<LedgerRepository, 'append' | 'forDocument'>,
		@Inject(REFUND_VOUCHER_REPOSITORY) private readonly refunds: Pick<RefundVoucherRepository, 'listForOrder'>,
		@Optional()
		@Inject(CHECKOUT_GATEWAYS)
		private readonly gateways: CheckoutGateways | null = null,
		// Owner, 29 Nov: an order paid through PayPal is refunded to the customer's wallet, never through PayPal.
		@Optional()
		@Inject(WalletService)
		private readonly wallet: Pick<WalletService, 'move' | 'availableToUndo'> | null = null,
		// Wallet brief W24: Refund now set off against the business account's unpaid tax invoices.
		@Optional() @Inject(SetOffService) private readonly setOff: Pick<SetOffService, 'view' | 'apply'> | null = null,
		// Gift cards (7 Dec 2026): a gift card payment's share of a refund comes back to the gift card balance as new lots.
		@Optional()
		@Inject(GiftCardsService)
		private readonly giftCards: Pick<
			GiftCardsService,
			| 'refundToCards'
			| 'refundPreview'
			| 'refundLotsWhole'
			| 'takeBackRefund'
			| 'givePromoBack'
			| 'promoLotsWhole'
			| 'takeBackPromo'
		> | null = null,
		// Owner lock 12 Dec 2026: the s.34(2) credit-note limit is RS-GST rule data, read by the original invoice's date.
		@Optional()
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		// Brief "Refunds, fees and draft entries" §1: a card machine refund goes against that machine's clearing; last.
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<PaymentMethodsService, 'landingFor'> | null = null,
		/** Order to Invoice brief, picture 17: the order's stock-out notes in its Documents card. */
		@Optional()
		@Inject(STOCK_OUT_NOTE_REPOSITORY)
		private readonly stockOutNotes: Pick<StockOutNoteRepository, 'forOrder'> | null = null,
		/** The order money rule and the order's summary, worked out again when a note moves money (A-58, L-06); last. */
		@Optional()
		@Inject(AdminOrdersService)
		private readonly orderMoney: Pick<AdminOrdersService, 'moneyOf' | 'moneyMoved'> | null = null,
		/**
		 * Salesman and commission brief (S7): a counter bill's commission follows its credit notes; last. Not optional
		 * where the app wires it (a missing one stops the start-up instead of silently skipping take-backs).
		 */
		@Inject(CommissionEntriesService)
		private readonly commission: Pick<CommissionEntriesService, 'takeBack' | 'restore'> | null = null,
		/**
		 * A-37, C4-3.12: a parcel that came back or was lost is marked so, and its order's status worked out from its
		 * parcels, in the transaction that drafts its credit note; last. Not optional where the app wires it.
		 */
		@Inject(ParcelEndStatesService)
		private readonly parcelEnds: Pick<ParcelEndStatesService, 'end'> | null = null,
		/** The company's own country, for whether an order was delivered abroad; last. Not optional where the app wires it. */
		@Inject(SHIPPING_RULE_REPOSITORY)
		private readonly shippingRules: Pick<ShippingRuleRepository, 'getSettings'> | null = null,
		/** The date rules (Part 9): which days money may be given. The app always wires them: a missing provider stops the start. */
		@Inject(DateRulesService)
		private readonly dates: Pick<DateRulesService, 'check'> | null = null,
		/** The gateway's own clearing, which its refunds come out of; last. Not optional where the app wires it. */
		@Inject(BooksPostingService)
		private readonly books: Pick<BooksPostingService, 'gatewayMoney'> | null = null,
		/** A-73: the locations of the invoice's GST registration; last. Not optional where the app wires it. */
		@Inject(GstLocations)
		private readonly gstPlaces: Pick<GstLocations, 'under'> | null = null,
		/** R4-18: whose cash box a person may pay out of; last. Not optional where the app wires it: without it cash is refused. */
		@Inject(CashPayments)
		private readonly cash: Pick<CashPayments, 'leaves'> | null = null,
	) {}

	/**
	 * s.34(2): the last day a credit note on an invoice can be declared, from RS-GST by the original invoice's date, or
	 * the day its GSTIN's annual return (GSTR-9) of that year was filed, if earlier. Null with no rule in force.
	 */
	private async noteDeadline(invoice: Pick<TaxInvoice, 'date' | 'gstRegistrationId'>): Promise<string | null> {
		// One read after the other: the returns view is also read inside a transaction (MC-04, as A-07).
		const law = this.templates ? await gstLaw(this.templates) : [];
		const filings = await this.filings.list();
		const annual = annualFiledOn(filings, invoice.gstRegistrationId, law);
		const year = financialYear(invoice.date.slice(0, 7), law);
		return creditNoteDeadline(invoice.date, law, (year && annual.get(year.label)) ?? null);
	}

	/**
	 * Date rules, QG: the last day a note on this invoice can lower GST, as read now, and whether one issued on `day` is
	 * a commercial note. `kept` is the draft's own deadline, for books whose rule set gives none any more.
	 */
	private async kindOn<Kept extends string | null>(
		invoice: Pick<TaxInvoice, 'date' | 'gstRegistrationId'>,
		day: string,
		kept: Kept,
	): Promise<{ deadline: string | Kept; commercial: boolean }> {
		const deadline: string | Kept = (await this.noteDeadline(invoice)) ?? kept;
		return { deadline, commercial: isCommercialNote(deadline, day) };
	}

	async returnSettings(): Promise<ReturnSettings> {
		return ReturnSettings.parse((await this.settings.get('accounts.returns')) ?? {});
	}

	/**
	 * Owner, 24 Dec 2026 ("in international we dont allow user to return"), as the approved Refund & Returns page says:
	 * parcels delivered outside the company's own country are not taken back while `acceptFromAbroad` is off. The
	 * company's country is the one its delivery zones, invoice address and exports go by (Settings › Shipping): GST
	 * registrations and locations keep a State, no country. Goods handed over at the counter were delivered here.
	 */
	private async refusedFromAbroad(
		order: Order,
		settings: ReturnSettings,
	): Promise<OrderReturnsView['noReturnFromAbroad']> {
		if (settings.acceptFromAbroad || order.channel === 'counter') return undefined;
		const homeCountry = await homeCountryOf(this.shippingRules);
		const deliveryCountry = countryAbroad(order.addresses?.delivery, homeCountry);
		return deliveryCountry ? { deliveryCountry, homeCountry } : undefined;
	}

	/** B1: the invoice's credit note deadline, and whether it has passed (QG): a note made now is a commercial one. */
	private async deadlineShown(
		invoice: TaxInvoice | null,
		today: string,
	): Promise<Pick<OrderReturnsView, 'deadline' | 'deadlinePassed'>> {
		if (!invoice) return { deadline: null, deadlinePassed: false };
		const { deadline, commercial } = await this.kindOn(invoice, today, null);
		return { deadline, deadlinePassed: commercial };
	}

	private async order(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		return order;
	}

	/**
	 * B1: what can still come back, the window and the deadline, and every return and note of the order. The reads run
	 * one after the other: the view is also read inside a transaction (a return's start, a set-off), and a session takes
	 * one operation at a time (MongoDB refuses concurrent first operations on one session; as A-07).
	 */
	async view(orderId: string, today = istDay(new Date())): Promise<OrderReturnsView> {
		const order = await this.order(orderId);
		const allInvoices = await this.invoices.listForOrder(orderId);
		const shipments = await this.shipments.listByOrder(orderId);
		const returns = await this.returns.listForOrder(orderId);
		const creditNotes = await this.notes.listForOrder(orderId);
		const debitNotes = await this.debits.listForOrder(orderId);
		const settings = await this.returnSettings();
		const payments = await this.payments.listByOrder(orderId);
		const refunds = await this.refunds.listForOrder(orderId);
		const notes = (await this.stockOutNotes?.forOrder(orderId)) ?? [];
		const invoices = allInvoices.filter((i) => i.status === 'issued');
		const invoice = invoices[0] ?? null;
		// A counter sale has no parcel: it is handed over at the counter, so it counts as delivered on the day of its bill
		// (brief 26 B13: without this the return window never opened and no counter exchange could be made).
		const deliveredOn =
			shipments
				.map((s) => s.deliveredOn)
				.filter((d): d is string => !!d)
				.sort()
				.at(-1) ?? (order.channel === 'counter' && order.createdAt ? istDay(new Date(order.createdAt)) : null);
		const window = returnWindow(deliveredOn, settings.windowDays, today);
		const noReturnFromAbroad = await this.refusedFromAbroad(order, settings);
		const asked = this.piecesAsked(returns);
		// NA-30: pieces invoiced and then cancelled before they left were never the buyer's to return; their note (a
		// draft still counts: the pieces are off the order already) takes them out of what was bought. So does a note for
		// pieces refunded in full that the buyer keeps, because the fault was ours.
		const cancelled = piecesGoneBefore(
			(await this.notes.listForOrder(orderId)).filter(
				(note) =>
					(takesPiecesOffOrder(note) || keepsPieces(note)) &&
					note.status !== 'cancelled' &&
					!note.debitNoteId,
			),
		);
		return {
			invoiceId: invoice?.id ?? null,
			invoiceNumber: invoice?.number ?? null,
			deliveredOn,
			windowEnds: window.ends,
			windowOpen: window.open,
			...(noReturnFromAbroad ? { noReturnFromAbroad } : {}),
			...(await this.deadlineShown(invoice, today)),
			returnable: invoices.flatMap((inv) =>
				inv.lines.map((line) => {
					const orderLine = order.lines.find((l) => l.lineId === line.lineId);
					return {
						lineId: line.lineId,
						sku: line.sku,
						title: line.title,
						bought: Math.max(0, line.quantity - (cancelled.get(line.lineId) ?? 0)),
						returnedBefore: asked.get(line.lineId) ?? 0,
						unit: line.unit,
						// As sold. A line with no answer (sold before order lines carried it) can be returned.
						returnable: orderLine?.returnable !== false,
						categoryName: null,
						unitPriceINR: line.unitPriceINR,
						invoiced: { quantity: line.quantity, totalINR: line.totalINR },
					};
				}),
			),
			parcels: shipments.map((s) => {
				// OD11 Q3: a parcel's pieces can come back within the window from its own delivery day.
				const own = returnWindow(s.deliveredOn, settings.windowDays, today);
				return {
					shipmentId: s.id,
					number: s.number,
					courier: [s.courierName, s.trackingNumber].filter(Boolean).join(' · '),
					delivered: !!s.deliveredOn,
					status: shipmentStatusOf(s),
					deliveredOn: s.deliveredOn,
					windowEnds: own.ends,
					windowOpen: own.open,
					pieces: piecesOf(order.lines, s),
				};
			}),
			returns,
			creditNotes,
			debitNotes,
			documents: [
				...allInvoices.map((i) => row('taxInvoice', i.id, i.number, i.date, i.totalINR, i.status)),
				// Picture 17: each parcel's delivery challan, with its share of the invoice.
				...shipments.flatMap((s) =>
					s.challans.map((c) => row('deliveryChallan', c.id, c.number, c.date, c.totalINR, null)),
				),
				...payments
					.filter((p) => !!p.receiptNumber)
					.map((p) => row('receipt', p.id, p.receiptNumber, p.receivedOn, p.amountINR, null)),
				// A packing slip is the paper of orders packed before stock-out notes; picture 17 lists the note instead.
				...(notes.length
					? []
					: shipments.map((s) => row('packingSlip', s.id, s.number, s.shippedOn, null, null))),
				...returns.map((r) =>
					row(
						'return',
						r.id,
						r.number,
						istDay(new Date(r.createdAt)),
						partOfInvoice(
							allInvoices.filter((i) => i.id === r.invoiceId).flatMap((i) => i.lines),
							r.lines,
						),
						r.status,
					),
				),
				...creditNotes.map((n) => ({
					...row('creditNote', n.id, n.number, n.date, n.totalINR, n.status),
					// A draft's kind is decided when it is issued, so only an issued note is named by it (QG).
					commercial: n.commercial && n.status !== 'draft',
				})),
				// Picture 17: an extra charge's debit note prints as the supplementary invoice it is.
				...debitNotes.map((d) =>
					d.kind === 'extra_charge'
						? row('supplementaryInvoice', d.id, d.number, d.date, d.totalINR, null)
						: {
								...row('debitNote', d.id, d.number, d.date, d.totalINR, null),
								creditNoteId: d.creditNoteId,
								commercial: d.commercial,
							},
				),
				...refunds.map((r) =>
					row(
						'refundVoucher',
						r.id,
						r.number,
						r.date,
						r.amountINR,
						r.status === 'refunded' ? null : r.status,
					),
				),
				...notes
					.filter((n) => n.status !== 'cancelled')
					.map((n) => row('stockOutNote', n.id, n.number, istDay(new Date(n.createdAt)), null, null)),
			],
		};
	}

	/**
	 * OD11 Q3: the pieces whose own parcel's window is still open, per order line any parcel holds (only that parcel's
	 * when one is named; 0 when its windows have closed). Null when the order has no parcels (a counter sale), and a
	 * line no parcel holds is not in the map: the order's own window decides for them.
	 */
	private piecesInWindow(view: OrderReturnsView, shipmentId: string | null): Map<string, number> | null {
		if (!view.parcels.length) return null;
		const parcels = shipmentId ? view.parcels.filter((p) => p.shipmentId === shipmentId) : view.parcels;
		if (!parcels.length) throw new BadRequestException(accountsRefusal('return_parcel_unknown'));
		const counts = new Set(parcels.filter((p) => p.windowOpen).map((p) => p.shipmentId));
		const open = new Map<string, number>();
		for (const parcel of view.parcels)
			for (const piece of parcel.pieces) {
				const here = counts.has(parcel.shipmentId) ? piece.quantity : 0;
				open.set(piece.lineId, (open.get(piece.lineId) ?? 0) + here);
			}
		// Pieces already asked back leave the window (review A9): a return named to a parcel takes them off that parcel
		// when it counts here; one named to none takes them off the open pieces first, the shop's safe side.
		for (const entry of view.returns.filter((r) => r.status !== 'cancelled'))
			if (!entry.shipmentId || counts.has(entry.shipmentId))
				for (const line of entry.lines) {
					const left = open.get(line.lineId);
					if (left !== undefined) open.set(line.lineId, Math.max(0, left - line.quantity));
				}
		return open;
	}

	/** Pieces already asked back, per order line, across returns not cancelled. */
	private piecesAsked(returns: readonly OrderReturn[]): Map<string, number> {
		const asked = new Map<string, number>();
		for (const entry of returns.filter((r) => r.status !== 'cancelled'))
			for (const line of entry.lines) asked.set(line.lineId, (asked.get(line.lineId) ?? 0) + line.quantity);
		return asked;
	}

	/** B2: a return is asked for; nothing changes in stock or the books yet. */
	async start(orderId: string, write: ReturnStart, actorId: string | null, now = new Date()): Promise<OrderReturn> {
		const view = await this.view(orderId, istDay(now));
		// Whatever the reason: a defect or a wrong piece is refunded with a price adjustment, and the buyer keeps it.
		if (view.noReturnFromAbroad) throw new BadRequestException(accountsRefusal('return_delivered_abroad'));
		if (!view.windowOpen) throw new BadRequestException(accountsRefusal('return_window_closed'));
		const picked = write.lines.filter((l) => l.quantity > 0);
		if (!picked.length) throw new BadRequestException(accountsRefusal('return_nothing_picked'));
		const inWindow = this.piecesInWindow(view, write.shipmentId);
		const invoices = (await this.invoices.listForOrder(orderId)).filter((i) => i.status === 'issued');
		const invoiceOf = (lineId: string) => invoices.find((inv) => inv.lines.some((l) => l.lineId === lineId));
		const invoice = invoiceOf(picked[0]!.lineId);
		const lines = [];
		for (const pick of picked) {
			const row = view.returnable.find((r) => r.lineId === pick.lineId);
			if (!row || invoiceOf(pick.lineId) !== invoice)
				throw new BadRequestException(accountsRefusal('return_line_unknown'));
			if (!returnTaken(row.returnable, write.reason))
				throw new BadRequestException(accountsRefusal(`return_not_returnable:${row.sku}`));
			if (pick.quantity > row.bought - row.returnedBefore)
				throw new BadRequestException(accountsRefusal(`return_too_many:${row.sku}`));
			const open = inWindow?.get(pick.lineId);
			if (open !== undefined && pick.quantity > open)
				throw new BadRequestException(accountsRefusal(`return_window_closed:${row.sku}`));
			lines.push({
				lineId: row.lineId,
				sku: row.sku,
				title: row.title,
				quantity: pick.quantity,
				unit: row.unit,
				unitPriceINR: row.unitPriceINR,
			});
		}
		const order = await this.order(orderId);
		refuseAccountWithoutBusiness(write.refundTo, order);
		// A-78: pieces whose price was all given back already (a price adjustment) would come back with nothing to
		// credit, and the return could never be finished. Pieces a discount paid in full come back on a note of ₹0.
		const credited = await this.credited(invoice!.id, null);
		const worth = creditLinesFor(invoice!.lines, lines, credited.pieces, credited.taken);
		if (!anythingToCredit(worth, invoice!.lines))
			throw new BadRequestException(accountsRefusal('return_nothing_left_to_credit'));
		const at = now.toISOString();
		// Owner, 7 Dec 2026: the wallet for this refund only when the buyer asked, recorded with how and their words, and
		// only for an order with a customer account to hold it; checked before anything is saved.
		const toWallet = write.refundTo === 'wallet';
		if (toWallet && !rupeeShareToWallet(write.buyerAsked))
			throw new BadRequestException(accountsRefusal(WALLET_NEEDS_BUYER_REQUEST));
		if (toWallet && (!walletOwner(order.buyer) || !this.wallet))
			throw new ConflictException(accountsRefusal('refund_wallet_needs_customer'));
		const buyerAsked = toWallet && write.buyerAsked ? buyerAskedRecord(write.buyerAsked, actorId, at) : null;
		const entry = OrderReturn.parse({
			id: `ret_${randomUUID()}`,
			number: await this.numbers.childNumber('return', order.orderNumber, view.returns.length + 1),
			orderId,
			orderNumber: order.orderNumber,
			invoiceId: invoice!.id,
			invoiceNumber: invoice!.number,
			status: 'asked',
			timeline: [{ status: 'asked', at, by: actorId }],
			lines,
			reason: write.reason,
			how: write.how,
			refundTo: write.refundTo,
			buyerAsked,
			// The refund table's pick for each payment (19 Dec 2026), for the credit note's Refund now to start from.
			...(write.refundWays?.length ? { refundWays: write.refundWays } : {}),
			note: write.note,
			shipmentId: write.shipmentId,
			createdAt: at,
			createdBy: actorId,
			updatedAt: at,
		});
		const asked = async (context: TransactionContext) => {
			// Judged above on the order as it stood then: a return asked for meanwhile has this one's number, and the
			// unique number refuses the second.
			await this.returns.insert(entry, context);
			await this.log(
				actorId,
				'returns.start',
				'orderReturn',
				entry.id,
				{ number: entry.number, orderId },
				context,
			);
			if (buyerAsked)
				await this.log(
					actorId,
					'orderReturn.buyer_asked',
					'orderReturn',
					entry.id,
					{ how: buyerAsked.how, words: buyerAsked.words },
					context,
				);
			return entry;
		};
		return addingOnce(this.tx, 'orderReturn', asked, (added) => added);
	}

	async getReturn(id: string): Promise<OrderReturn> {
		const entry = await this.returns.get(id);
		if (!entry) throw new NotFoundException(accountsRefusal('return_not_found'));
		return entry;
	}

	/** Pickup booked, then Received; a parcel the customer sends goes straight to Received. */
	async step(id: string, write: ReturnStep, actorId: string | null, now = new Date()): Promise<OrderReturn> {
		const entry = await this.getReturn(id);
		if (write.to === 'cancelled') return this.withdraw(entry, write.reason, actorId, now);
		const allowed = write.to === 'pickup_booked' ? ['asked'] : ['asked', 'pickup_booked'];
		if (!allowed.includes(entry.status)) throw new ConflictException(accountsRefusal('return_step_refused'));
		const at = write.to === 'received' && write.atLocationId ? await this.arrivedAt(entry, write.atLocationId) : {};
		return this.saveReturn(entry, { status: write.to, ...at }, actorId, now);
	}

	/**
	 * A-73 (audit, 12 Dec 2026): the store the pieces were handed in at, when it isn't the invoice's own location: they
	 * go into that store's stock. It has to be open and of the invoice's GST registration, as goods can't be taken back
	 * under another GSTIN without a document between the two.
	 */
	private async arrivedAt(
		entry: OrderReturn,
		locationId: string,
	): Promise<Pick<OrderReturn, 'receivedAtLocationId'>> {
		const invoice = await this.invoice(entry.invoiceId);
		if (locationId === invoice.locationId) return {};
		const places = await this.gstPlaces?.under(invoice.gstRegistrationId);
		if (!places?.all.some((place) => place.id === locationId && place.active))
			throw new BadRequestException(accountsRefusal('return_place_unknown'));
		if (!places.here.has(locationId))
			throw new ConflictException(accountsRefusal('return_place_other_gstin', { gstin: invoice.gstin }));
		return { receivedAtLocationId: locationId };
	}

	/**
	 * A-78 (audit, 12 Dec 2026): a return withdrawn before its pieces arrive, with the reason, logged. Nothing has moved
	 * in stock or the books, nothing is physically back in the shop, and its pieces are free to be returned again. A
	 * return whose pieces were received is refused `return_withdraw_after_receipt`: it ends with its credit note.
	 */
	private async withdraw(entry: OrderReturn, reason: string, actorId: string | null, now: Date) {
		if (!entry.creditNoteId && ARRIVED.includes(entry.status))
			throw new ConflictException(
				codedRefusal(
					'return_withdraw_after_receipt',
					'The pieces of this return have arrived, so it can no longer be withdrawn; finish it with its credit note.',
					'to',
				),
			);
		if (entry.creditNoteId || !WITHDRAWABLE.includes(entry.status))
			throw new ConflictException(accountsRefusal('return_step_refused'));
		return this.tx.withTransaction(async (context) => {
			const next = await this.saveReturn(entry, { status: 'cancelled' }, actorId, now, context);
			const why = { number: entry.number, reason };
			await this.log(actorId, 'returns.withdraw', 'orderReturn', entry.id, why, context);
			return next;
		});
	}

	/** B3: each piece back to stock, damaged and kept, or written off. */
	async check(id: string, write: ReturnCheck, actorId: string | null, now = new Date()): Promise<OrderReturn> {
		const entry = await this.getReturn(id);
		if (entry.status !== 'received' && entry.status !== 'checked')
			throw new ConflictException(accountsRefusal('return_not_received'));
		const lines = entry.lines.map((line) => {
			const checked = write.lines.find((l) => l.lineId === line.lineId);
			return checked ? { ...line, outcome: checked.outcome, note: checked.note } : line;
		});
		if (lines.some((l) => !l.outcome)) throw new BadRequestException(accountsRefusal('return_check_incomplete'));
		return this.saveReturn(entry, { status: 'checked', lines }, actorId, now);
	}

	/** Saves a step of a return with its line in the edit log: one step of its own, or a part of the caller's. */
	private async saveReturn(
		entry: OrderReturn,
		change: Partial<OrderReturn>,
		actorId: string | null,
		now: Date,
		context?: TransactionContext,
	): Promise<OrderReturn> {
		if (!context) return this.tx.withTransaction((own) => this.saveReturn(entry, change, actorId, now, own));
		const at = now.toISOString();
		const status = change.status ?? entry.status;
		const next = OrderReturn.parse({
			...entry,
			...change,
			timeline: status === entry.status ? entry.timeline : [...entry.timeline, { status, at, by: actorId }],
			updatedAt: at,
		});
		// Two people on one return: the second hears that it changed, as every other step of a return says it.
		await this.returns.save(next, entry.updatedAt, context).catch((error: Error) => {
			throw error.message === 'return_changed' ? new ConflictException(accountsRefusal('return_changed')) : error;
		});
		if (status !== entry.status)
			await this.log(
				actorId,
				'returns.step',
				'orderReturn',
				entry.id,
				{ from: entry.status, to: status },
				context,
			);
		return next;
	}

	/** Pieces and money already given back on an invoice by notes in force. */
	private async credited(invoiceId: string, skip: string | null, context?: TransactionContext): Promise<Credited> {
		const notes = (await this.notes.listForInvoice(invoiceId, context)).filter((n) => inForce(n) && n.id !== skip);
		return {
			// NA-30: pieces that came back, never arrived or were lost, and pieces a price-adjustment note cancelled.
			pieces: piecesGoneBefore(notes),
			money: notes.reduce((sum, n) => sum + Math.round(n.totalINR * 100), 0) / 100,
			// OS-15: the notes themselves, for what the invoice still has to give back as stated and to the paisa.
			notes,
			// V-21: each line's money already given back, price adjustments included, so a return credits what is left.
			taken: moneyTakenBefore(notes),
		};
	}

	private async invoice(id: string): Promise<TaxInvoice> {
		const invoice = await this.invoices.get(id);
		if (!invoice) throw new NotFoundException(accountsRefusal('invoice_not_found'));
		return invoice;
	}

	/**
	 * A draft from its invoice (B4): goods or price lines, the ₹0 delivery share, totals and the s.34 deadline, with the
	 * kind it would be if it were issued today (QG). Issue decides both again.
	 */
	private async draft(
		invoice: TaxInvoice,
		credited: Credited,
		input: Pick<CreditNote, 'kind' | 'reason' | 'refundTo' | 'returnId' | 'shipmentId'> &
			Partial<Pick<CreditNote, 'buyerAsked' | 'refundWays' | 'fault' | 'stockLocationId'>>,
		lines: CreditNoteLine[],
		actorId: string | null,
		now: Date,
	): Promise<CreditNote> {
		// A "not sent" note brings its own delivery line when the delivery was never supplied (OS-04).
		const all =
			input.kind === 'price_adjustment' || input.kind === 'not_sent'
				? lines
				: [...lines, deliveryShareLine(invoice)];
		const date = istDay(now);
		return CreditNote.parse({
			id: `cn_${randomUUID()}`,
			status: 'draft',
			...input,
			date,
			invoiceId: invoice.id,
			invoiceNumber: invoice.number,
			invoiceDate: invoice.date,
			gstRegistrationId: invoice.gstRegistrationId,
			gstin: invoice.gstin,
			locationId: invoice.locationId,
			orderId: invoice.orderId,
			orderNumber: invoice.orderNumber,
			buyer: invoice.buyer,
			placeOfSupply: invoice.placeOfSupply,
			interState: invoice.interState,
			lines: all,
			// OS-15 (audit verdict, 23 Dec 2026): a note that takes everything its invoice has left takes exactly that.
			...noteTotals(all, invoiceLeft(invoice, credited.notes)),
			...(await this.kindOn(invoice, date, null)),
			ratesPendingCa: invoice.ratesPendingCa,
			createdAt: now.toISOString(),
			createdBy: actorId,
		});
	}

	private refuseIfProblems(note: CreditNote, invoice: TaxInvoice, credited: Credited) {
		const [problem] = creditNoteProblems({
			lines: note.lines,
			invoice,
			creditedINR: credited.money,
			// OS-15: lines are compared with the invoice's lines to the paisa, so an invoice rounded down to the rupee
			// can be credited in full.
			creditedExactINR: creditedByLines(credited.notes),
			creditedPieces: credited.pieces,
			kind: note.kind,
		});
		// Each line gives back at most what it has left: what one line has no room for is never another line's money.
		const over = linesOverTheirInvoice(note.lines, invoice.lines, credited.taken);
		if (over.length) {
			const left = namesInWords(over.map(({ sku, leftINR }) => `${sku} ${formatRupees(leftINR)}`));
			throw new BadRequestException(accountsRefusal(`credit_note_problem:more_than_the_line:${left}`));
		}
		if (problem) throw new BadRequestException(accountsRefusal(`credit_note_problem:${problem}`));
	}

	/**
	 * The other drafts of an invoice, worked out again in the step that issued, cancelled or undid a note on it. A draft's
	 * figures are a copy of what its invoice had left when it was made; this is how they follow it. One whose figures
	 * change moves on a version, so somebody who has the old ones open is told, and its edit log says what it came to
	 * before and after. Runs before the order's money is worked out, which counts the draft for cancelled pieces.
	 */
	private async draftsFollow(invoice: TaxInvoice, context: TransactionContext): Promise<void> {
		const credited = await this.credited(invoice.id, null, context);
		const left = invoiceLeft(invoice, credited.notes);
		for (const draft of await this.notes.listForInvoice(invoice.id, context)) {
			if (draft.status !== 'draft') continue;
			const lines = linesByWhatIsLeft(invoice.lines, draft, credited.pieces, credited.taken);
			const next = CreditNote.parse({ ...draft, lines, ...noteTotals(lines, left) });
			if (figuresOf(next) === figuresOf(draft)) continue;
			await this.saveNote(next, draft.version, context);
			const diffs = [
				{ field: 'total', before: draft.totalINR, after: next.totalINR },
				{ field: 'taxable', before: draft.taxableINR, after: next.taxableINR },
			].filter(({ before, after }) => before !== after);
			await this.log(null, 'creditNote.save', 'creditNote', draft.id, { lines: lines.length }, context, diffs);
		}
	}

	/** Make the credit note (B3 → B4): a draft from the checked return, at the pieces' own cost. */
	async fromReturn(returnId: string, actorId: string | null, now = new Date()): Promise<CreditNote> {
		const entry = await this.getReturn(returnId);
		if (entry.status !== 'checked') throw new ConflictException(accountsRefusal('return_not_checked'));
		if (entry.creditNoteId) return this.creditNote(entry.creditNoteId);
		const [invoice, order] = await Promise.all([this.invoice(entry.invoiceId), this.order(entry.orderId)]);
		const credited = await this.credited(invoice.id, null);
		const cost = (lineId: string) => order.lines.find((l) => l.lineId === lineId)?.unitCostINR ?? null;
		const lines = creditLinesFor(
			invoice.lines,
			entry.lines.map((l) => ({
				lineId: l.lineId,
				quantity: l.quantity,
				outcome: l.outcome,
				unitCostINR: cost(l.lineId),
				note: l.note,
			})),
			credited.pieces,
			credited.taken,
		);
		const note = await this.draft(
			invoice,
			credited,
			{
				kind: 'goods_returned',
				reason: REASON_WORDS[entry.reason],
				refundTo: entry.refundTo,
				// Owner, 7 Dec 2026: the buyer's request for the wallet goes with the note, for Refund now to start from.
				buyerAsked: entry.buyerAsked,
				// And the refund table's pick for each payment (19 Dec 2026).
				...(entry.refundWays?.length ? { refundWays: entry.refundWays } : {}),
				// A-73: a return handed in at another store goes into that store's stock.
				...(entry.receivedAtLocationId ? { stockLocationId: entry.receivedAtLocationId } : {}),
				returnId: entry.id,
				shipmentId: null,
			},
			lines,
			actorId,
			now,
		);
		this.refuseIfProblems(note, invoice, credited);
		// B-13: the draft and the return's link to it are one transaction over the return as it was read, so of two
		// presses one makes the draft and the other's draft is undone with its refusal.
		await this.tx.withTransaction(async (context) => {
			await this.notes.insert(note, context);
			await this.saveReturn(entry, { creditNoteId: note.id }, actorId, now, context);
			await this.log(actorId, 'creditNote.draft', 'creditNote', note.id, { from: entry.number }, context);
		});
		return note;
	}

	/**
	 * B10: a price agreed lower after the sale; no goods move. With `fault`, a faulty or wrong piece the buyer keeps
	 * (owner, 30 Nov 2026 Q8): all of what is left of its price goes back, and the PayPal mark-up with the refund.
	 */
	async priceAdjustment(
		orderId: string,
		write: PriceAdjustmentWrite,
		actorId: string | null,
		now = new Date(),
	): Promise<CreditNote> {
		const invoices = (await this.invoices.listForOrder(orderId)).filter((i) => i.status === 'issued');
		const { fault } = write;
		const wanted = fault
			? fault.pieces.map((piece) => piece.lineId)
			: write.lines.filter((line) => line.lowerByINR > 0).map((line) => line.lineId);
		const invoice = this.oneInvoiceOf(invoices, wanted);
		refuseAccountWithoutBusiness(write.refundTo, await this.order(orderId));
		const before = await this.credited(invoice.id, null);
		if (fault) await this.refuseKeptPieces(orderId, fault.pieces, istDay(now));
		const lines = fault
			? keptPieceLines(invoice.lines, fault.pieces, before.pieces, before.taken)
			: priceAdjustmentLines(invoice.lines, write.lines, before.pieces, before.taken);
		const note = await this.draft(
			invoice,
			before,
			{
				kind: 'price_adjustment',
				reason: write.reason,
				...(fault ? { fault: fault.reason } : {}),
				refundTo: write.refundTo,
				returnId: null,
				shipmentId: null,
			},
			lines,
			actorId,
			now,
		);
		this.refuseIfProblems(note, invoice, before);
		const drafted = async (context: TransactionContext) => {
			// Judged above on the invoice as it stood then; what a draft may credit is judged again when it is issued.
			await this.notes.insert(note, context);
			await this.log(
				actorId,
				'creditNote.draft',
				'creditNote',
				note.id,
				{ kind: 'price_adjustment', ...(fault ? { fault: fault.reason } : {}) },
				context,
			);
			return note;
		};
		return addingOnce(this.tx, 'creditNote', drafted, (added) => added);
	}

	/**
	 * The one issued invoice that holds every line a price adjustment names: a credit note quotes one invoice, so lines of
	 * another are refused by their SKUs, never left out of the note without a word (audit R1-11).
	 */
	private oneInvoiceOf(invoices: readonly TaxInvoice[], lineIds: readonly string[]): TaxInvoice {
		const holds = (invoice: TaxInvoice, lineId: string) => invoice.lines.find((line) => line.lineId === lineId);
		const invoice = invoices.find((one) => lineIds.some((lineId) => holds(one, lineId)));
		if (!invoice) throw new BadRequestException(accountsRefusal('credit_note_problem:nothing_to_credit'));
		const elsewhere = lineIds
			.filter((lineId) => !holds(invoice, lineId))
			.map((lineId) => invoices.flatMap((one) => holds(one, lineId) ?? [])[0]?.sku);
		if (elsewhere.includes(undefined)) throw new BadRequestException(accountsRefusal('return_line_unknown'));
		if (elsewhere.length)
			throw new BadRequestException(
				accountsRefusal(`credit_note_problem:one_invoice_only:${namesInWords(elsewhere as string[])}`),
			);
		return invoice;
	}

	/** Pieces the buyer keeps, checked before their note: none that a return has already asked back or a note refunded. */
	private async refuseKeptPieces(
		orderId: string,
		pieces: readonly { lineId: string; quantity: number }[],
		today: string,
	): Promise<void> {
		const { returnable } = await this.view(orderId, today);
		for (const piece of pieces) {
			const left = returnable
				.filter((row) => row.lineId === piece.lineId)
				.reduce((sum, row) => sum + row.bought - row.returnedBefore, 0);
			if (piece.quantity > left)
				throw new BadRequestException(accountsRefusal('credit_note_problem:too_many_pieces'));
		}
	}

	/**
	 * OS-03, OS-04 (audit verdict, 23 Dec 2026; owner: "after the invoice, always a credit note"): the credit note for
	 * pieces on a tax invoice that were cancelled before any parcel took them, drafted inside the caller's transaction
	 * (the cancel's own step, which issues it at once with `issue`). A piece the invoice sold out of stock goes back in
	 * at the cost the invoice recorded; `delivery` credits the invoice's delivery charge in full, for an order none of
	 * which has left. One note per invoice.
	 */
	async notSent(
		orderId: string,
		write: {
			invoiceId: string;
			pieces: readonly { lineId: string; quantity: number }[];
			delivery: boolean;
			refundTo: RefundTo;
		},
		actorId: string | null,
		now = new Date(),
	): Promise<CreditNote> {
		const invoice = await this.invoice(write.invoiceId);
		if (invoice.orderId !== orderId || invoice.status !== 'issued')
			throw new BadRequestException(accountsRefusal('credit_note_problem:nothing_to_credit'));
		const order = await this.order(orderId);
		refuseAccountWithoutBusiness(write.refundTo, order);
		const credited = await this.credited(invoice.id, null);
		const deliveryBefore = (await this.notes.listForInvoice(invoice.id))
			.filter(inForce)
			.flatMap((note) => note.lines.filter((line) => line.delivery))
			.reduce((sum, line) => sum + Math.round(line.totalINR * 100), 0);
		const lines = notSentLines(
			invoice,
			write.pieces.map((piece) => {
				const line = order.lines.find((row) => row.lineId === piece.lineId);
				// Sold by its stock-out note's invoice (nothing is kept for the order any more), at the cost recorded.
				return { ...piece, sold: !!line && !line.held, unitCostINR: line?.unitCostINR ?? null };
			}),
			credited.pieces,
			credited.taken,
			{ credit: write.delivery, creditedBeforeINR: deliveryBefore / 100 },
		);
		const note = await this.draft(
			invoice,
			credited,
			{ kind: 'not_sent', reason: NOT_SENT_REASON, refundTo: write.refundTo, returnId: null, shipmentId: null },
			lines,
			actorId,
			now,
		);
		this.refuseIfProblems(note, invoice, credited);
		await this.notes.insert(note);
		await this.log(actorId, 'creditNote.draft', 'creditNote', note.id, { kind: 'not_sent' });
		return note;
	}

	/** B11: a parcel the courier brought back: its invoice's pieces, back to stock. */
	async undelivered(
		orderId: string,
		shipmentId: string,
		actorId: string | null,
		now = new Date(),
	): Promise<CreditNote> {
		return this.parcelNote(
			orderId,
			shipmentId,
			{ kind: 'undelivered', reason: 'Parcel came back undelivered', outcome: 'restock', lost: false },
			actorId,
			now,
		);
	}

	/**
	 * CA D14 / D14.2 (recommended, built): a parcel the courier lost or damaged. The buyer gets every piece's money back
	 * on a credit note; lost pieces are written off (their input tax reversed on Issue), damaged ones held as damaged or
	 * written off as checked. What the courier pays us is recorded later on the note (`courierClaim`).
	 */
	async lostInTransit(
		orderId: string,
		shipmentId: string,
		write: LostParcelWrite,
		actorId: string | null,
		now = new Date(),
	): Promise<CreditNote> {
		const reason = write.cause === 'lost' ? 'Parcel lost by the courier' : 'Parcel damaged by the courier';
		return this.parcelNote(
			orderId,
			shipmentId,
			{
				kind: 'lost_in_transit',
				reason: write.note ? `${reason} · ${write.note}` : reason,
				outcome: write.outcome,
				lost: write.cause === 'lost',
			},
			actorId,
			now,
		);
	}

	/**
	 * What a parcel note makes of its parcel: come back undelivered, it is `returned`; lost or damaged by the courier
	 * before it reached the buyer, it is `lost`. A parcel the buyer received damaged stays delivered (null). Refused
	 * for a parcel that already ended another way: a delivered parcel never "came back" (its pieces come back as a
	 * return) and was never lost (a courier's wrong "delivered" is set back to on the way first).
	 */
	private parcelEndFor(
		shipment: Pick<Shipment, 'status' | 'deliveredOn'>,
		input: { kind: 'undelivered' | 'lost_in_transit'; lost: boolean },
	): ParcelEndState | null {
		const at = shipmentStatusOf(shipment);
		const to: ParcelEndState = input.kind === 'undelivered' ? 'returned' : 'lost';
		if (at === 'delivered') {
			// A-37 (audit 2): a parcel the buyer received never "came back undelivered"; its pieces come back as a return.
			if (input.kind === 'undelivered')
				throw new ConflictException(accountsRefusal('credit_note_parcel_delivered'));
			if (input.lost) throw new ConflictException(accountsRefusal('credit_note_parcel_delivered_not_lost'));
			return null;
		}
		// Marked the other way: that mark (and its credit note) is put right first.
		if (parcelEnded(at) && at !== to)
			throw new ConflictException(accountsRefusal('credit_note_parcel_ended_otherwise'));
		return to;
	}

	/**
	 * One parcel's pieces, not yet credited, on a draft credit note (B11, D14): exactly the pieces that travelled in it,
	 * found on the invoice that holds each line (a line is invoiced once, with its first parcel), so a later parcel with
	 * no invoice of its own is credited on the first one's (review A3, 30 Nov). Pieces on two invoices make one note
	 * each; the first is returned, the others are on the order's documents.
	 *
	 * The parcel's own end (come back, lost) is marked in this same transaction, before any note is drafted, by a save
	 * that lands only while the parcel is still on its way; the order's status follows from its parcels there. So of
	 * two presses, or two API copies, one ends the parcel and drafts its notes, and the other is run again by the
	 * database, finds the parcel ended and returns the same notes. A note's id is the parcel's, so even an insert that
	 * meets another's is answered with the note already there.
	 */
	private async parcelNote(
		orderId: string,
		shipmentId: string,
		input: { kind: 'undelivered' | 'lost_in_transit'; reason: string; outcome: ReturnOutcome; lost: boolean },
		actorId: string | null,
		now: Date,
	): Promise<CreditNote> {
		const run = () =>
			this.tx.withTransaction((context) => this.parcelNoteIn(orderId, shipmentId, input, actorId, now, context));
		try {
			return await run();
		} catch (error) {
			// Another request's note for this parcel and invoice landed first (its id is the same): read as it stands now.
			if ((error as Error).message !== 'duplicate_credit_note') throw error;
			return run();
		}
	}

	private async parcelNoteIn(
		orderId: string,
		shipmentId: string,
		input: { kind: 'undelivered' | 'lost_in_transit'; reason: string; outcome: ReturnOutcome; lost: boolean },
		actorId: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<CreditNote> {
		// One read after the other: a session takes one operation at a time.
		const order = await this.order(orderId);
		const shipments = await this.shipments.listByOrder(orderId);
		const issued = (await this.invoices.listForOrder(orderId)).filter((i) => i.status === 'issued');
		const shipment = shipments.find((row) => row.id === shipmentId);
		if (!shipment) throw new NotFoundException(accountsRefusal('invoice_not_found'));
		const byInvoice = new Map<string, { invoice: TaxInvoice; pieces: Map<string, number> }>();
		for (const piece of piecesOf(order.lines, shipment)) {
			const invoice = issued.find((i) => i.lines.some((l) => l.lineId === piece.lineId));
			if (!invoice) continue;
			const group = byInvoice.get(invoice.id) ?? { invoice, pieces: new Map<string, number>() };
			group.pieces.set(piece.lineId, (group.pieces.get(piece.lineId) ?? 0) + piece.quantity);
			byInvoice.set(invoice.id, group);
		}
		if (!byInvoice.size) throw new NotFoundException(accountsRefusal('invoice_not_found'));
		const ends = this.parcelEndFor(shipment, input);
		// A-37, C4-3.12: the parcel is marked come back or lost here, once, and the order's status follows its parcels.
		if (ends)
			await this.parcelEnds?.end(
				orderId,
				shipmentId,
				ends,
				{ note: input.reason },
				{ id: actorId, name: null },
				now,
				context,
			);
		const notes: CreditNote[] = [];
		for (const { invoice, pieces } of byInvoice.values()) {
			const parcelNotes = (await this.notes.listForInvoice(invoice.id, context)).filter(
				(n) => n.shipmentId === shipmentId,
			);
			const existing = parcelNotes.find(creditNoteStands);
			if (existing) {
				if (existing.kind !== input.kind)
					throw new ConflictException(accountsRefusal('credit_note_parcel_already_credited'));
				notes.push(existing);
				continue;
			}
			const credited = await this.credited(invoice.id, null, context);
			const lines = creditLinesFor(
				invoice.lines,
				invoice.lines.map((l) => ({
					lineId: l.lineId,
					quantity: Math.min(pieces.get(l.lineId) ?? 0, l.quantity - (credited.pieces.get(l.lineId) ?? 0)),
					outcome: input.outcome,
					unitCostINR: order.lines.find((o) => o.lineId === l.lineId)?.unitCostINR ?? null,
				})),
				credited.pieces,
				credited.taken,
			);
			const note = {
				...(await this.draft(
					invoice,
					credited,
					{
						kind: input.kind,
						reason: input.reason,
						refundTo: 'original_payment',
						returnId: null,
						shipmentId,
					},
					lines,
					actorId,
					now,
				)),
				// A-37 (audit 2): one draft per parcel and invoice, even for two presses at once: the id is the parcel's
				// (a parcel whose note was undone gets the next one), so a second insert meets the first and is answered with it.
				id: `cn_parcel_${shipmentId}_${invoice.id}_${parcelNotes.length}`,
			};
			this.refuseIfProblems(note, invoice, credited);
			await this.notes.insert(note, context);
			await this.log(
				actorId,
				'creditNote.draft',
				'creditNote',
				note.id,
				{ kind: input.kind, shipmentId },
				context,
			);
			notes.push(note);
		}
		return notes[0] as CreditNote;
	}

	/**
	 * D14.2 (a): the courier's compensation for a lost or damaged parcel, once it lands: Other income (outside GST)
	 * against the cash or bank ledger it came into. Recorded once per note; the buyer's refund is untouched. Money that
	 * came in a shut month goes into the books on the first open day, once the person accepts it, as other money does.
	 */
	async courierClaim(
		id: string,
		{ bookOn, ...write }: CourierClaimWrite,
		actorId: string | null,
		now = new Date(),
		/** A-22: the signed-in person may post into a month closed for staff (from the session, never from the id). */
		mayPostWhenClosed = false,
		/** The person at the screen, for whose cash box the money came into (R4-18). */
		principal?: AuthenticatedPrincipal,
	): Promise<CreditNote> {
		const note = await this.creditNote(id);
		if (note.kind !== 'lost_in_transit' || note.status !== 'issued')
			throw new ConflictException(accountsRefusal('credit_note_courier_claim_not_open'));
		if (note.courierClaim) throw new ConflictException(accountsRefusal('credit_note_courier_claim_recorded'));
		// Whoever records it posts by hand already, so nobody's rights change its day.
		const stamp = await this.dates?.check('courierClaim.receivedOn', write.receivedOn, {
			person: null,
			record: courierClaimFacts(note, await this.shipments.listByOrder(note.orderId)),
			now,
		});
		const chart = await this.ledger.chart();
		const into = chart.ledgers.find((l) => l.id === write.ledgerId);
		// Cash, a bank, or the COD ledger when the courier nets it into a COD remittance (accounts chat, 29 Nov).
		const cod = !!into && rolesOf(into).includes('cod_receivable');
		if (!into || (ledgerClass(into, chart.groups) === 'other' && !cod))
			throw new BadRequestException(accountsRefusal('credit_note_refund_needs_cash_or_bank'));
		await refuseOthersCashBox(this.cash, chart, into.id, actorId, principal);
		const amount = Math.round(write.amountINR * 100);
		return this.tx.withTransaction(async (context) => {
			const voucher = await this.ledger.post(
				{
					date: write.receivedOn,
					narration: `Courier compensation for credit note ${note.number} · ${write.reference}`,
					lines: [
						{ ledger: { id: write.ledgerId }, locationId: note.locationId, debitPaise: amount },
						{ ledger: { role: 'other_income' }, locationId: note.locationId, creditPaise: amount },
					],
					source: { type: 'courierClaim', id: note.id, number: note.number },
					idempotencyKey: `courierClaim:${note.id}`,
					mayPostWhenClosed,
					stamp,
					about: { party: note.buyer.name },
					...(bookOn ? { late: { bookOn } } : {}),
				},
				context,
				actorId,
			);
			const next = await this.saveNote(
				CreditNote.parse({
					...note,
					courierClaim: { ...write, voucherId: voucher.id, at: now.toISOString(), by: actorId },
				}),
				note.version,
				context,
			);
			await this.log(
				actorId,
				'creditNote.courierClaim',
				'creditNote',
				id,
				{ amountINR: write.amountINR, reference: write.reference },
				context,
			);
			return next;
		});
	}

	async creditNote(id: string): Promise<CreditNote> {
		const note = await this.notes.get(id);
		if (!note) throw new NotFoundException(accountsRefusal('credit_note_not_found'));
		return note;
	}

	async debitNoteById(id: string): Promise<DebitNote> {
		const note = await this.debits.get(id);
		if (!note) throw new NotFoundException(accountsRefusal('debit_note_not_found'));
		return note;
	}

	/** Picture 24: how a supplementary invoice's charge was paid, read as it prints; null on every other debit note. */
	paymentLineOf(note: DebitNote): Promise<string | null> {
		return notePaymentLine(note, { orders: this.orders, payments: this.payments });
	}

	listCreditNotes(query: Parameters<CreditNoteRepository['list']>[0]) {
		return this.notes.list(query);
	}

	/**
	 * Audit F-17 (option a): the one-time list of issued credit notes still "kept on the customer's account" for a buyer
	 * with no business account (kept before that was refused), oldest last; Refund now pays each out (`refundOpen`).
	 * Read-only: it changes nothing.
	 */
	async personsKeptNotes(locationIds: readonly string[] | null = null): Promise<PersonsKeptCreditNotes> {
		const items: PersonsKeptCreditNotes['items'] = [];
		for (let page = 1; ; page += 1) {
			const found = await this.notes.list({
				from: NOTES_FROM,
				to: NOTES_TO,
				search: '',
				status: 'issued',
				// The notes of the locations the reader may see; null (the default, for a job) is every location.
				locationIds,
				page,
				pageSize: NOTE_PAGE,
			});
			for (const note of found.items) {
				if (note.refund?.status !== 'kept' || note.debitNoteId || !(await this.refundOpen(note))) continue;
				items.push({
					id: note.id,
					number: note.number,
					date: note.date,
					orderId: note.orderId,
					orderNumber: note.orderNumber,
					buyerName: note.buyer.name,
					totalINR: note.totalINR,
				});
			}
			if (page * NOTE_PAGE >= found.total) return { items };
		}
	}

	/** B4 Save draft: fewer pieces on a goods line (0 takes it off), or a new reason. */
	async saveDraft(id: string, write: CreditNoteDraftWrite, actorId: string | null): Promise<CreditNote> {
		const note = await this.creditNote(id);
		if (note.status !== 'draft') throw new ConflictException(accountsRefusal('credit_note_not_draft'));
		const invoice = await this.invoice(note.invoiceId);
		const credited = await this.credited(invoice.id, note.id);
		// Fewer pieces where the person said so; then the whole draft by what the invoice has left.
		const asked = note.lines.map((line) => {
			const typed = write.lines.find((row) => row.lineId === line.lineId)?.quantity;
			return note.kind === 'price_adjustment' || line.delivery || typed === undefined
				? line
				: { ...line, quantity: Math.min(line.quantity, typed) };
		});
		const lines = linesByWhatIsLeft(
			invoice.lines,
			{ kind: note.kind, lines: asked.filter((line) => line.quantity > 0) },
			credited.pieces,
			credited.taken,
		);
		const next = CreditNote.parse({
			...note,
			lines,
			...noteTotals(lines, invoiceLeft(invoice, credited.notes)),
			reason: write.reason ?? note.reason,
		});
		this.refuseIfProblems(next, invoice, credited);
		const diffs = [
			...note.lines
				.filter((l) => !l.delivery)
				.flatMap((l) => {
					const after = lines.find((x) => x.lineId === l.lineId && !x.delivery)?.quantity ?? 0;
					return after === l.quantity ? [] : [{ field: `quantity:${l.title}`, before: l.quantity, after }];
				}),
			...(next.reason === note.reason ? [] : [{ field: 'reason', before: note.reason, after: next.reason }]),
		];
		return this.tx.withTransaction(async (context) => {
			const saved = await this.saveNote(next, write.version, context);
			await this.log(actorId, 'creditNote.save', 'creditNote', id, { lines: lines.length }, context, diffs);
			return saved;
		});
	}

	async deleteDraft(id: string, actorId: string | null): Promise<void> {
		const note = await this.creditNote(id);
		// The pieces this draft is for have left the order already (Cancel pieces): without it their money would have
		// no way back, so it is issued, never deleted.
		if (note.status === 'draft' && note.kind === 'price_adjustment' && cancelsPieces(note))
			throw new ConflictException(accountsRefusal('credit_note_draft_for_cancelled_pieces'));
		await this.tx.withTransaction(async (context) => {
			await this.notes.deleteDraft(id).catch((error: Error) => {
				if (error.message !== 'credit_note_not_draft') throw error;
				throw new ConflictException(accountsRefusal('credit_note_not_draft'));
			});
			if (note.returnId) {
				const entry = await this.getReturn(note.returnId);
				// B-13: only the return's own note is unlinked; a stray second draft leaves the link alone.
				if (entry.creditNoteId === id)
					await this.saveReturn(entry, { creditNoteId: null }, actorId, new Date(), context);
			}
			await this.log(actorId, 'creditNote.delete', 'creditNote', id, {}, context);
		});
	}

	/** The variant a line holds stock on (its option, or the product's base variant). */
	private async variantIdOf(line: OrderLine): Promise<string> {
		if (line.variationId) return line.variationId;
		const rows = await this.variants.listForProduct(line.productId, 'admin');
		const base = rows.find((row) => row.isBaseVariant) ?? rows[0];
		if (!base) throw new ConflictException(accountsRefusal(`variant_missing:${line.sku}`, { sku: line.sku }));
		return base.id;
	}

	/**
	 * Puts a returned line's pieces back at the invoice's location, or the store they were handed in at (A-73): a cost
	 * layer at their own cost, held when damaged.
	 * `on` is the note's voucher day, so stock value on a past day counts them back when the books do (audit V-11).
	 */
	private async putBack(
		note: CreditNote,
		number: string,
		line: CreditNoteLine,
		order: Order,
		actorId: string | null,
		at: string,
		on: string,
		context: TransactionContext,
	): Promise<CreditNoteLine> {
		const orderLine = order.lines.find((l) => l.lineId === line.lineId);
		if (!orderLine)
			throw new ConflictException(accountsRefusal(`order_line_missing:${line.sku}`, { sku: line.sku }));
		const variantId = await this.variantIdOf(orderLine);
		const damaged = line.outcome === 'damaged';
		await this.stock.move(
			{
				variantId,
				productId: orderLine.productId,
				quantityDelta: line.quantity,
				heldDelta: damaged ? line.quantity : 0,
				source: 'return_restocked',
				reasonCode: line.outcome,
				note: `Credit note ${number}`,
				referenceType: 'creditNote',
				referenceId: note.id,
				referenceNumber: number,
				actorUserId: actorId,
				approverUserId: null,
				at,
				on,
				locationId: stockPlace(note),
			},
			context,
		);
		const layer = await this.layers.createLayer(
			InventoryCostLayer.parse({
				id: `lay_${randomUUID()}`,
				variantId,
				sourceType: 'return_restock',
				sourceNumber: number,
				unitCostINR: line.unitCostINR ?? 0,
				quantityReceived: line.quantity,
				quantityRemaining: line.quantity,
				receivedAt: at,
				createdAt: at,
				locationId: stockPlace(note),
			}),
			context,
			on,
		);
		let holdId: string | null = null;
		if (damaged) {
			holdId = `hold_${randomUUID()}`;
			await this.holds.save(
				{
					id: holdId,
					variantId,
					productId: orderLine.productId,
					quantity: line.quantity,
					reason: 'damaged',
					note: `Returned damaged · ${number}`,
					since: at,
					byId: actorId,
					status: 'open',
					closedAt: null,
					closedBy: null,
					entryId: null,
					// Held where the return came back (brief "Locations, refunds and money from abroad" §2).
					locationId: stockPlace(note),
				},
				context,
			);
		}
		return { ...line, layerId: layer.id, holdId };
	}

	/**
	 * Takes back out what a note put back (Cancel, or a debit note): the pieces, their layer and any hold. `on` is the
	 * day the undoing voucher is dated (the note's own day for Cancel, the debit note's day), as for stock value (V-11).
	 */
	private async takeOut(
		note: CreditNote,
		number: string,
		why: string,
		order: Order,
		actorId: string | null,
		at: string,
		on: string,
		context: TransactionContext,
	): Promise<void> {
		for (const line of note.lines.filter(backInStock)) {
			const orderLine = order.lines.find((l) => l.lineId === line.lineId);
			if (!orderLine)
				throw new ConflictException(accountsRefusal(`order_line_missing:${line.sku}`, { sku: line.sku }));
			const variantId = await this.variantIdOf(orderLine);
			// A hold still open ends here, with what it still holds. Pieces let go from it since are free ones and leave as
			// those, so what the item says it holds stays what its open holds add up to.
			const hold = line.holdId ? await this.holds.findById(line.holdId, context) : null;
			const open = hold?.status === 'open' ? hold : null;
			try {
				await this.stock.move(
					{
						variantId,
						productId: orderLine.productId,
						quantityDelta: -line.quantity,
						heldDelta: open ? -open.quantity : 0,
						source: 'return_restocked',
						reasonCode: 'undone',
						note: why,
						referenceType: 'creditNote',
						referenceId: note.id,
						referenceNumber: number,
						actorUserId: actorId,
						approverUserId: null,
						at,
						on,
						locationId: stockPlace(note),
						// A-49: the pieces leave the place the note put them back at, whose own row covers them.
						guardLocation: true,
					},
					context,
				);
				if (line.layerId) await this.stock.consumeLayer(line.layerId, line.quantity, context, on);
			} catch (error) {
				if (!(error instanceof StockMovementRefusedError)) throw error;
				throw new ConflictException(accountsRefusal(`credit_note_pieces_gone:${line.sku}`));
			}
			if (open) await this.holds.save({ ...open, status: 'released', closedAt: at, closedBy: actorId }, context);
		}
	}

	/** A note's lines at its own location; the stock's at the place its pieces are, when that is another (A-73). */
	private posting(
		rows: { role: string; debitPaise?: number; creditPaise?: number }[],
		locationId: string,
		stockAt = locationId,
	) {
		return rows.map((row) => ({
			ledger: { role: row.role },
			locationId: row.role === 'stock_in_hand' ? stockAt : locationId,
			...row,
		}));
	}

	/**
	 * A note's entry in the step that saves the note. None when it moves nothing in the books: pieces a coupon or
	 * promotional gift card money paid in full, of a cost not known. The note then stands without one (`voucherId` null),
	 * as their invoice does.
	 */
	private async enter(
		rows: { role: string; debitPaise?: number; creditPaise?: number }[],
		note: Pick<CreditNote, 'locationId' | 'stockLocationId'>,
		entry: Omit<Parameters<LedgerService['post']>[0], 'lines'>,
		actorId: string | null,
		context: TransactionContext,
	): Promise<JournalVoucher | null> {
		if (!rows.length) return null;
		const lines = this.posting(rows, note.locationId, stockPlace(note));
		return this.ledger.post({ ...entry, lines }, context, actorId);
	}

	/**
	 * QG: the number of a credit note or of the debit note undoing one. A commercial one counts in the company's own
	 * series, never in the GST registration's (rule 53's papers, GSTR-1 table 13).
	 */
	private noteNumber(
		paper: 'creditNote' | 'debitNote',
		note: Pick<CreditNote, 'commercial' | 'gstRegistrationId'>,
		holder: string,
		now: Date,
		by: string | null,
		context: TransactionContext,
	): Promise<string> {
		const on = { date: now, holder: { kind: paper, id: holder }, by };
		if (note.commercial)
			return this.numbers.issue(
				paper === 'creditNote' ? 'commercialCreditNote' : 'commercialDebitNote',
				on,
				context,
			);
		return this.numbers.issue(paper, { ...on, gstRegistrationId: note.gstRegistrationId }, context);
	}

	/**
	 * B4 Issue: the number, stock, the posting and the return's step in one transaction. Which kind of note it is, a GST
	 * credit note or a commercial one, is decided here, from the deadline as it is today (QG): `seen` is the kind the
	 * person's screen showed, and a note that has changed kind since is not issued unseen. What issues a note by itself
	 * (a cancel, an exchange) shows none.
	 */
	async issue(
		id: string,
		version: number,
		actorId: string | null,
		now = new Date(),
		seen?: boolean,
	): Promise<CreditNote> {
		const at = now.toISOString();
		const date = istDay(now);
		const issued = await this.tx.withTransaction(async (context) => {
			const drafted = await this.notes.get(id, context);
			if (!drafted) throw new NotFoundException(accountsRefusal('credit_note_not_found'));
			if (drafted.status !== 'draft') throw new ConflictException(accountsRefusal('credit_note_not_draft'));
			if (drafted.version !== version) throw new ConflictException(accountsRefusal('credit_note_changed'));
			const invoice = await this.invoice(drafted.invoiceId);
			const credited = await this.credited(invoice.id, drafted.id, context);
			// Worked out once more by the notes in force now: what it takes is what its invoice has left, whatever the draft
			// said when it was made.
			const note = {
				...drafted,
				lines: linesByWhatIsLeft(invoice.lines, drafted, credited.pieces, credited.taken),
			};
			this.refuseIfProblems(note, invoice, credited);
			const kind = await this.kindOn(invoice, date, note.deadline);
			if (seen !== undefined && seen !== kind.commercial)
				throw new ConflictException(accountsRefusal('credit_note_kind_changed'));
			const number = await this.noteNumber(
				'creditNote',
				{ ...kind, gstRegistrationId: note.gstRegistrationId },
				id,
				now,
				actorId,
				context,
			);
			// QG: the GST the shop gives back and still pays has its own ledger, made the first time.
			if (kind.commercial)
				await this.ledger.ensureRoleLedger(
					CREDIT_NOTE_GST_BORNE.role,
					CREDIT_NOTE_GST_BORNE.name,
					CREDIT_NOTE_GST_BORNE.groupKey,
					actorId,
				);
			const order = await this.order(note.orderId);
			const lines: CreditNoteLine[] = [];
			for (const line of note.lines)
				lines.push(
					backInStock(line)
						? await this.putBack(note, number, line, order, actorId, at, date, context)
						: line,
				);
			const totals = noteTotals(lines, invoiceLeft(invoice, credited.notes));
			const voucher = await this.enter(
				creditNotePosting({ totals, restockCostINR: restockCost(lines), commercial: kind.commercial }),
				note,
				{
					date,
					narration: kind.commercial
						? `Commercial credit note ${number} · invoice ${note.invoiceNumber} · GST not reduced`
						: `Credit note ${number} · invoice ${note.invoiceNumber}`,
					source: { type: 'creditNote', id: note.id, number },
					idempotencyKey: `creditNote:${note.id}`,
				},
				actorId,
				context,
			);
			// F-17: money is kept on the account only for a business buyer (its receivable ledger); a person has none.
			const refundStatus = note.refundTo === 'customer_account' && order.buyer?.businessId ? 'kept' : 'due';
			const source = { type: 'creditNoteInputTax' as const, id: note.id, number };
			await this.inputTax(lines, note.locationId, date, source, false, actorId, context);
			await this.account(order, { id: note.id, number }, 'creditNote', -totals.totalINR, actorId, at, context);
			const inForceNow = await this.saveNote(
				CreditNote.parse({
					...note,
					...kind,
					number,
					date,
					status: 'issued',
					lines,
					voucherId: voucher?.id ?? null,
					refund: { status: 'due' },
					issuedAt: at,
					issuedBy: actorId,
				}),
				note.version,
				context,
			);
			await this.draftsFollow(invoice, context);
			// Kept on the account: only the money received above what the order is now worth moves there; the rest of the
			// note has lowered what the buyer owes on this order. Read with the note in force, in this transaction.
			const next =
				refundStatus === 'kept'
					? await this.saveRefund(
							inForceNow,
							{ status: 'kept' },
							[{ way: 'account', paise: toPaise(await this.refundableINR(inForceNow)) }],
							context,
						)
					: inForceNow;
			// A-58, L-06: the order's worth and what it owes follow the note in this same transaction.
			await this.moneyFollows(next, actorId, now, context);
			await this.promoBackWithNote(next, actorId, now, context);
			// S7: the salesman's commission on the pieces that came back is taken back, in this same transaction.
			await this.commission?.takeBack(next, actorId, now, context);
			if (note.returnId) {
				const entry = await this.returns.get(note.returnId, context);
				if (entry) {
					const noted = await this.saveReturn(entry, { status: 'credit_note' }, actorId, now, context);
					// A note of ₹0 gives no money back, so no refund will ever end its return: it ends with the note.
					if (next.totalINR === 0)
						await this.saveReturn(noted, { status: 'refunded' }, actorId, now, context);
				}
			}
			await this.log(
				actorId,
				'creditNote.issue',
				'creditNote',
				id,
				{ number, totalINR: next.totalINR },
				context,
				[{ field: 'number', after: number }],
			);
			await this.log(
				null,
				'creditNote.posted',
				'creditNote',
				id,
				{
					stock: lines.filter(backInStock).map((l) => ({ sku: l.sku, quantity: l.quantity })),
					outputTaxINR: noteGstINR({ ...totals, commercial: kind.commercial }).taxINR,
					...(kind.commercial ? { gstBorneINR: noteGstINR({ ...totals, commercial: false }).taxINR } : {}),
					inputTaxINR: writeOffInputTax(lines),
					refund: refundStatus,
					totalINR: totals.totalINR,
				},
				context,
			);
			return next;
		});
		return issued;
	}

	/** B8's checks for this person. */
	async cancelChecks(id: string, principal: AuthenticatedPrincipal | undefined): Promise<CreditNoteCancelChecks> {
		const note = await this.creditNote(id);
		const month = note.date.slice(0, 7);
		const [locks, filings, superAdmin] = await Promise.all([
			this.periods.list(),
			this.filings.list(),
			this.ledger.isSuperAdmin(principal),
		]);
		const checks = {
			monthFiled: filings.some(
				(f) =>
					f.gstRegistrationId === note.gstRegistrationId &&
					filingMonths(f).includes(month) &&
					GST_RETURN_LOCKS[f.returnType].includes('sales'),
			),
			booksClosed: periodStateOf(locks, month, 'sales') !== 'open',
			refundPaid: note.refund?.status === 'paid' || wentBackINR(note) > 0,
			refundSending: !!note.refund?.sending,
			superAdmin,
		};
		return { ...checks, allowed: creditNoteCancelAllowed(checks), month };
	}

	/** B8: a super admin cancels an issued note while its month is open; everything it did is undone. */
	async cancel(id: string, write: CreditNoteCancel, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		const checks = await this.cancelChecks(id, principal);
		const failed = (['superAdmin', 'monthFiled', 'booksClosed', 'refundPaid', 'refundSending'] as const).filter(
			(key) => (key === 'superAdmin' ? !checks.superAdmin : checks[key]),
		);
		if (failed.length)
			await this.log(principal?.userId ?? null, 'creditNote.cancel_refused', 'creditNote', id, {
				why: failed,
			});
		if (!checks.superAdmin || !principal)
			throw new ForbiddenException(accountsRefusal('credit_note_cancel_super_admin'));
		if (checks.refundSending) throw new ConflictException(accountsRefusal('credit_note_refund_being_sent'));
		if (!checks.allowed) throw new ConflictException(accountsRefusal('credit_note_cancel_refused'));
		const actorId = principal.userId;
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const note = await this.notes.get(id, context);
			if (!note || note.status !== 'issued' || note.debitNoteId)
				throw new ConflictException(accountsRefusal('credit_note_not_cancellable'));
			// Asked again on the note as this transaction reads it: a refund started since the checks were made counts.
			refuseWhileRefundIsSent(note);
			if (wentBackINR(note) > 0) throw new ConflictException(accountsRefusal('credit_note_cancel_refused'));
			const order = await this.order(note.orderId);
			await this.takeOut(
				note,
				`${note.number} cancelled`,
				`Credit note ${note.number} cancelled: ${write.reason}`,
				order,
				actorId,
				at,
				note.date,
				context,
			);
			await this.enter(
				debitNotePosting({
					totals: note,
					restockCostINR: restockCost(note.lines),
					commercial: note.commercial,
				}),
				note,
				{
					date: note.date,
					narration: `Credit note ${note.number} cancelled: ${write.reason}`,
					source: { type: 'creditNoteCancel', id: note.id, number: note.number },
					idempotencyKey: `creditNoteCancel:${note.id}`,
					mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				},
				actorId,
				context,
			);
			const source = { type: 'creditNoteInputTaxCancel' as const, id: note.id, number: note.number };
			await this.inputTax(note.lines, note.locationId, note.date, source, true, actorId, context);
			await this.account(order, note, 'reversal', note.totalINR, actorId, at, context);
			const next = await this.saveNote(
				CreditNote.parse({
					...note,
					status: 'cancelled',
					cancellation: { at, by: actorId, reason: write.reason },
				}),
				note.version,
				context,
			);
			await this.draftsFollow(await this.invoice(note.invoiceId), context);
			await this.moneyFollows(next, actorId, now, context);
			const promo = await this.takePromoOff(note, `creditNoteCancel:${note.id}`, actorId, context, now);
			// S7: the sale stands again, so the commission this note took back is given back.
			await this.commission?.restore(next, actorId, now, context);
			await this.returnToChecked(note, actorId, now, context);
			const why = { reason: write.reason, ...promo };
			await this.log(actorId, 'creditNote.cancel', 'creditNote', id, why, context);
			return next;
		});
	}

	/** A note's return once the note is undone: Checked again with no note, so its pieces can be credited again. */
	private async returnToChecked(
		note: CreditNote,
		actorId: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		const entry = note.returnId ? await this.returns.get(note.returnId, context) : null;
		if (entry) await this.saveReturn(entry, { status: 'checked', creditNoteId: null }, actorId, now, context);
	}

	/** B7-ED5: what a paid refund is made of: its ways, its entries, its wallet share with the PayPal mark-up. */
	private refundMakeup(refund: CreditNoteRefund) {
		const parts = refund.parts ?? [];
		const inPaypal = refund.paidInPaypal;
		const paid = parts.length
			? parts.map((part) => part.how)
			: refund.method && refund.method !== 'wallet' && refund.method !== 'gift_card'
				? [refund.method]
				: [];
		// R1-17: the wallet's money was refunded in PayPal afterwards: it went out there, and only the mark-up is left in
		// the wallet.
		const ways = inPaypal ? [...paid.filter((way) => way !== 'wallet'), 'paypal'] : paid;
		// All of it to the wallet (method wallet), or the wallet's own share beside the rest.
		const toWalletINR = refund.method === 'wallet' ? (refund.amount ?? 0) : (refund.wallet?.amountINR ?? 0);
		const walletINR = (inPaypal ? 0 : toWalletINR) + (refund.markupINR ?? 0);
		const voucherIds = [
			...new Set(
				[
					refund.voucherId,
					refund.wallet?.voucherId,
					refund.giftCard?.voucherId,
					...parts.map((p) => p.voucherId),
					inPaypal?.voucherId,
				].filter((id): id is string => !!id),
			),
		];
		return { ways, walletINR: roundMoney(walletINR), voucherIds };
	}

	/**
	 * B10-PROMO: the order, all its promotional give-backs, and those of a credit note not undone: of its current refund
	 * round, or, for pieces cancelled before they left, the one the cancel gave, whatever became of the note's refund.
	 */
	private async roundPromoBacks(
		note: CreditNote,
	): Promise<{ order: Order; all: GiftCardPromoBack[]; backs: GiftCardPromoBack[] }> {
		const order = await this.order(note.orderId);
		const all = order.promoBacks ?? [];
		const backs = all.filter(
			(back) =>
				back.document?.type === 'creditNote' &&
				back.document.id === note.id &&
				(takesPiecesOffOrder(note) || back.round === refundUndos(note)) &&
				!back.undoneAt,
		);
		return { order, all, backs };
	}

	/**
	 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own
	 * date; no money entry"): a credit note's refund gives the promotional gift card share of its pieces back to their
	 * cards (pieces returned, never delivered, lost or damaged; a price agreed lower gives none), in the refund's own
	 * transaction, with the order's record of it. Pieces cancelled before they left got theirs from the cancel, in its own
	 * step (`cancelWaitingPieces`), so the refund of their note gives none; only a note made before the cancel did that
	 * has none on record, and its refund gives it, measured with the note's pieces still among what the order's lines
	 * carry, as on the day of the cancel. An order whose lines say what promotional money paid of each is never that old:
	 * where none is on record there, it paid nothing of the pieces. Nothing is posted: the note credited what the
	 * buyer paid, never the promotional money. Copied values: the draws' `refundedINR` and `promoBacks` on the order follow
	 * the lots made in this same transaction; the round keys a refund made again after an undo apart from the first. Of
	 * pieces credited before, on a note a debit note undid, what the buyer had spent by then counts towards their share.
	 */
	private async promoBack(note: CreditNote, actorId: string | null, now: Date, context: TransactionContext) {
		const { order, backs } = await this.roundPromoBacks(note);
		const leftPaise = promoLeftPaise(order.giftCardDiscounts);
		// Given back by the cancel, or with the note itself (`promoBackWithNote`), it is not given once more with a refund.
		if (!this.giftCards || leftPaise <= 0 || !notePromoBack(note) || backs.length) return;
		const goods = note.lines.filter((line) => !line.delivery);
		// A note for cancelled pieces credits what was paid for them; a goods note names its pieces.
		const offOrder = takesPiecesOffOrder(note);
		if (offOrder && linesCarryPromo(order.lines)) return;
		const notes = await this.notes.listForOrder(order.id);
		const before = promoBefore(order, notes, note.id);
		const share = () => {
			const pieces = goods.map((line) => ({ lineId: line.lineId, quantity: line.quantity }));
			if (!offOrder) return promoSharePaise(order, pieces, before, promoKept(order, note, notes));
			const valuePaise = goods.reduce((sum, line) => sum + Math.round(line.totalINR * 100), 0);
			const carryingPaise = promoCarryingPaise(order, before) + valuePaise;
			return { valuePaise, sharePaise: promoShareOf({ leftPaise, carryingPaise, valuePaise }) };
		};
		const { sharePaise, valuePaise } = share();
		if (sharePaise <= 0) return;
		const round = refundUndos(note);
		const given = await this.giftCards.givePromoBack(
			order,
			sharePaise,
			{
				key: `creditNote:${note.id}:promo~${round}`,
				reason: offOrder ? 'pieces_cancelled' : 'credit_note',
				by: actorId,
				document: { type: 'creditNote', id: note.id, number: note.number },
				round,
				valuePaise,
			},
			context,
			now,
		);
		const next: Order = {
			...order,
			giftCardDiscounts: given.draws,
			promoBacks: [...(order.promoBacks ?? []), ...given.backs],
		};
		await refuseStale(
			() => this.orders.update(next, order.revision, context, metaOf(next)),
			'Someone else changed this order first',
		);
	}

	/**
	 * B10-PROMO: the promotional share of a note no refund will follow goes back with the note itself, in the note's
	 * transaction. That is a note of ₹0, whose pieces a discount paid in full; and one for pieces credited again after a
	 * debit note undid their first note, when the money that went back with that one stands and nothing is left to refund.
	 * Pieces cancelled before they left get theirs from the cancel, which saves the order itself.
	 */
	private async promoBackWithNote(
		note: CreditNote,
		actorId: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		if (takesPiecesOffOrder(note)) return;
		const noRefundFollows =
			note.totalINR === 0 ||
			(creditedAgain(note, await this.notes.listForOrder(note.orderId)) &&
				toPaise(await this.refundableINR(note)) <= 0);
		if (noRefundFollows) await this.promoBack(note, actorId, now, context);
	}

	/**
	 * B10-PROMO with B7-ED5: the promotional balance a note gave back goes off its cards again, and those parts are marked
	 * undone on the order in the same transaction, so the next refund gives them afresh. A refund undone is refused while
	 * any of it is spent; a note undone takes what is still there (`spentStays`), and a part that was spent stays standing.
	 * Answers what was taken off the cards and what was no longer there, in rupees.
	 */
	private async takeBackPromo(
		note: CreditNote,
		input: { key: string; by: string | null; spentStays?: boolean },
		context: TransactionContext,
		now: Date,
	): Promise<{ takenINR: number; notTakenINR: number }> {
		const { order, all, backs } = await this.roundPromoBacks(note);
		if (!backs.length) return { takenINR: 0, notTakenINR: 0 };
		const { draws, taken } = await (this.giftCards as Pick<GiftCardsService, 'takeBackPromo'>).takeBackPromo(
			order,
			backs,
			input,
			context,
			now,
		);
		const off = new Map(backs.map((back, at) => [back, taken[at] as number]));
		const at = now.toISOString();
		const next: Order = {
			...order,
			giftCardDiscounts: draws,
			promoBacks: all.flatMap((back) => {
				const paise = off.get(back);
				return paise === undefined ? [back] : promoBackTaken(back, paise, at);
			}),
		};
		await refuseStale(
			() => this.orders.update(next, order.revision, context, metaOf(next)),
			'Someone else changed this order first',
		);
		// A promotion that had ended put nothing on a card, so nothing was taken off one.
		const onCards = [...off].filter(([back]) => back.lotId);
		const takenPaise = onCards.reduce((sum, [, paise]) => sum + paise, 0);
		const gavePaise = onCards.reduce((sum, [back]) => sum + toPaise(back.amountINR), 0);
		return { takenINR: takenPaise / 100, notTakenINR: (gavePaise - takenPaise) / 100 };
	}

	/** The promotional balance of a note that is undone whole, and what the edit log says of it: nothing when it gave none. */
	private async takePromoOff(
		note: CreditNote,
		key: string,
		by: string | null,
		context: TransactionContext,
		now: Date,
	): Promise<{ promoTakenBackINR?: number; promoNotTakenBackINR?: number }> {
		const input = { key: `${key}:promo`, by, spentStays: true };
		const { takenINR, notTakenINR } = await this.takeBackPromo(note, input, context, now);
		return {
			...(takenINR > 0 ? { promoTakenBackINR: takenINR } : {}),
			...(notTakenINR > 0 ? { promoNotTakenBackINR: notTakenINR } : {}),
		};
	}

	/**
	 * B7-ED5 (brief "Refunds, fees and draft entries", round 7; owner, 22 Dec 2026: "build all three as drawn, each undo
	 * and its entry's lock together"): what Reverse this refund checks for the day. "It never went out" is offered for a
	 * refund paid by hand (bank transfer, UPI, cash) that no bank statement line matched and no closed cash sheet holds,
	 * with a wallet share only while the wallet's free balance covers it. "The buyer returned the money" is offered when
	 * every part went out as money (by hand, through a gateway or card machine, or in PayPal: an accepted gateway refund
	 * can't be taken back, only money coming back recorded). A gift card share or a set-off isn't undone here. Either
	 * needs the books open for the day.
	 */
	async refundUndoChecks(
		id: string,
		on: string | undefined,
		now = new Date(),
		/** A-22: the person asking may post into a month closed for staff, so "Books for <day>" is answered for them. */
		mayPostWhenClosed = false,
	): Promise<CreditNoteRefundUndoChecks> {
		const note = await this.creditNote(id);
		return this.undoChecksFor(note, on ?? istDay(now), mayPostWhenClosed);
	}

	private async undoChecksFor(
		note: CreditNote,
		on: string,
		mayPostWhenClosed = false,
	): Promise<CreditNoteRefundUndoChecks> {
		const refund = note.refund;
		const paid = refund?.status === 'paid';
		const made = refund ? this.refundMakeup(refund) : { ways: [], walletINR: 0, voucherIds: [] };
		const [holds, booksOpen] = await Promise.all([
			this.ledger.entryHolds(made.voucherIds),
			this.ledger.dayOpenFor(on, 'creditNoteRefund', note.gstRegistrationId, mayPostWhenClosed),
		]);
		let walletShortINR = 0;
		if (made.walletINR > 0) {
			const customerId = walletOwner((await this.order(note.orderId)).buyer);
			const available =
				customerId && this.wallet
					? await this.wallet.availableToUndo(customerId, this.walletUndo(note, made.walletINR))
					: 0;
			walletShortINR = Math.max(0, roundMoney(made.walletINR - available));
		}
		// B10-PROMO: promotional balance this refund gave back counts as a gift card share: undone only while unspent. What
		// went back for pieces cancelled before they left is the cancel's, and stays with an undo of their refund.
		const promo = takesPiecesOffOrder(note)
			? []
			: (await this.roundPromoBacks(note)).backs.filter((back) => back.lotId);
		const giftCard = !!refund?.giftCard || promo.length > 0;
		// The approved rule: a gift card share only while its new lots are unspent.
		const giftCardSpent =
			(!!refund?.giftCard &&
				!(
					this.giftCards &&
					(await this.giftCards.refundLotsWhole({ type: 'creditNote', id: note.id }, refund.giftCard.lots))
				)) ||
			(promo.length > 0 &&
				!(await (this.giftCards as Pick<GiftCardsService, 'promoLotsWhole'>).promoLotsWhole(promo)));
		const setOff = refund?.method === 'set_off' || (refund?.setOffINR ?? 0) > 0;
		const debitNote = !!note.debitNoteId || note.status !== 'issued';
		const movedINR = undoableINR(note);
		const open = paid && !debitNote && !setOff && booksOpen && movedINR > 0;
		const neverLeft =
			open &&
			!giftCardSpent &&
			made.ways.every((way) => BY_HAND.has(way)) &&
			!holds.bankMatched &&
			!holds.cashSheetClosed &&
			walletShortINR === 0;
		const cameBack =
			open &&
			!giftCard &&
			made.walletINR === 0 &&
			made.ways.length > 0 &&
			made.ways.every((way) => BY_HAND.has(way) || OUTSIDE.has(way));
		return {
			on,
			paid,
			debitNote,
			bankMatched: holds.bankMatched,
			cashSheetClosed: holds.cashSheetClosed,
			ways: [...made.ways, ...(made.walletINR > 0 ? ['wallet'] : []), ...(giftCard ? ['gift_card'] : [])],
			walletShortINR,
			giftCard,
			giftCardSpent,
			setOff,
			booksOpen,
			offered: [...(neverLeft ? (['never_left'] as const) : []), ...(cameBack ? (['came_back'] as const) : [])],
			entries: holds.numbers,
			amountINR: paid ? movedINR : 0,
		};
	}

	/**
	 * B7-ED5: Reverse this refund. "It never went out": every entry the refund posted is reversed today, the wallet's
	 * share taken back (`refund_undone`), the business account credited again and the return back to Credit note issued.
	 * "The buyer returned the money": the money that came back is recorded on its day into a cash or bank ledger (Dr that
	 * ledger, Cr Customers), the refund's own entry kept. Either way the refund is due again and the next one is a new
	 * round. Every refusal the pop-up shows is made here too.
	 */
	async undoRefund(
		id: string,
		write: CreditNoteRefundUndoWrite,
		actorId: string | null,
		now = new Date(),
		/** What the signed-in person's rights change about the day (from the session, never from the id; A-22). */
		person: DatePerson | null = null,
		/** The person at the screen, for whose cash box the money came back into (R4-18). */
		principal?: AuthenticatedPrincipal,
	): Promise<CreditNote> {
		const mayPostWhenClosed = !!person?.mayPostWhenClosed;
		const note = await this.creditNote(id);
		const today = istDay(now);
		const on = write.how === 'never_left' ? today : write.on;
		if (!on) throw new BadRequestException(accountsRefusal('credit_note_refund_undo_date_needed'));
		const refund = note.refund;
		if (!refund || refund.status !== 'paid')
			throw new ConflictException(accountsRefusal('credit_note_refund_undo_not_paid'));
		const stamp =
			write.how === 'came_back'
				? await this.dates?.check('refundUndo.cameBackOn', on, {
						person,
						record: cameBackFacts(note),
						now,
						path: 'on',
					})
				: null;
		const checks = await this.undoChecksFor(note, on, mayPostWhenClosed);
		if (!checks.offered.includes(write.how)) {
			const why = checks.debitNote
				? 'debit_note'
				: checks.giftCardSpent && write.how === 'never_left'
					? 'gift_card_spent'
					: checks.setOff
						? 'set_off'
						: !checks.booksOpen
							? 'books_locked'
							: checks.bankMatched && write.how === 'never_left'
								? 'bank_matched'
								: checks.cashSheetClosed && write.how === 'never_left'
									? 'cash_sheet_closed'
									: checks.walletShortINR > 0 && write.how === 'never_left'
										? 'wallet_short'
										: write.how === 'never_left'
											? 'went_out'
											: 'not_money';
			throw new ConflictException(accountsRefusal(`credit_note_refund_undo_refused:${why}`));
		}
		let ledgerId: string | null = null;
		if (write.how === 'came_back') {
			const chart = await this.ledger.chart();
			const into = chart.ledgers.find((l) => l.id === write.ledgerId);
			if (!into || ledgerClass(into, chart.groups) === 'other')
				throw new BadRequestException(accountsRefusal('credit_note_refund_needs_cash_or_bank'));
			await refuseOthersCashBox(this.cash, chart, into.id, actorId, principal);
			ledgerId = into.id;
		}
		const made = this.refundMakeup(refund);
		const movedINR = undoableINR(note);
		const round = refundUndos(note) + 1;
		const at = now.toISOString();
		const byName = actorId ? await this.ledger.nameOf(actorId) : '';
		return this.tx.withTransaction(async (context) => {
			const posted: { id: string; number: string }[] = [];
			if (write.how === 'never_left') {
				for (const voucherId of made.voucherIds) {
					const reversal = await this.ledger.reverseForDocument(
						voucherId,
						{
							date: on,
							reason: write.reason,
							idempotencyKey: `creditNoteRefund:${note.id}:undo~${round}:${voucherId}`,
						},
						context,
						actorId,
						mayPostWhenClosed,
					);
					posted.push({ id: reversal.id, number: reversal.number });
				}
				if (made.walletINR > 0) {
					const order = await this.order(note.orderId);
					await (this.wallet as Pick<WalletService, 'move'>)
						.move(
							{
								...this.walletUndo(note, made.walletINR),
								customerId: walletOwner(order.buyer) as string,
								kind: 'refund_undone',
								note: write.reason,
								by: actorId,
							},
							now,
							context,
						)
						.catch((error: Error) => {
							// The customer spent it since the checks above.
							throw error.message === 'wallet_balance_short'
								? new ConflictException(accountsRefusal('credit_note_refund_undo_refused:wallet_short'))
								: error;
						});
				}
				// The approved rule: a gift card share comes back off its cards while its new lots are whole.
				if (refund.giftCard) {
					const pays = (await this.payments.listByOrder(note.orderId)).filter(
						(p) => !!p.giftCardDraws?.length,
					);
					const changed = await (this.giftCards as Pick<GiftCardsService, 'takeBackRefund'>).takeBackRefund(
						pays,
						refund.giftCard.lots,
						{
							orderId: note.orderId,
							orderNumber: note.orderNumber,
							document: { type: 'creditNote', id: note.id, number: note.number },
							by: actorId,
							round,
						},
						context,
						now,
					);
					for (const payment of changed) await this.payments.save(payment, context);
				}
				// B10-PROMO: the promotional balance it gave back comes back off its cards while whole, as the gift card
				// share. Pieces cancelled before they left stay cancelled, so theirs stays back.
				const key = `creditNote:${note.id}:promo_undone~${round}`;
				if (!takesPiecesOffOrder(note)) await this.takeBackPromo(note, { key, by: actorId }, context, now);
			} else {
				const voucher = await this.ledger.post(
					{
						date: on,
						narration: `Refund for credit note ${note.number} came back${write.reference ? ` · ${write.reference}` : ''}: ${write.reason}`,
						lines: [
							{
								ledger: { id: ledgerId as string },
								locationId: note.locationId,
								debitPaise: toPaise(movedINR),
							},
							{
								ledger: { role: 'debtors_control' },
								locationId: note.locationId,
								creditPaise: toPaise(movedINR),
							},
						],
						source: { type: 'creditNoteRefund', id: note.id, number: note.number },
						idempotencyKey: `creditNoteRefund:${note.id}:back~${round}`,
						mayPostWhenClosed,
						stamp,
						about: { party: note.buyer.name, reason: write.reason },
					},
					context,
					actorId,
				);
				posted.push({ id: voucher.id, number: voucher.number });
			}
			// The undone refund's claims go back to their payments, so the next refund can take them again.
			for (const claim of refund.claims ?? [])
				await this.payments.releaseRefund(claim.paymentId, claim.paise, context);
			const order = await this.order(note.orderId);
			await this.account(order, note, 'reversal', -movedINR, actorId, at, context);
			const next = await this.saveRefund(
				note,
				{
					status: 'due',
					undone: [
						...(refund.undone ?? []),
						{
							how: write.how,
							on,
							reason: write.reason,
							at,
							by: actorId,
							// Kept as on this day on purpose: an undo keeps the name of who did it.
							byName,
							method: refund.paidInPaypal ? 'paypal' : refund.method,
							reference: refund.paidInPaypal?.transactionId ?? refund.reference,
							paidAt: refund.paidAt,
							amountINR: movedINR,
							ledgerId,
							cameBackReference: write.how === 'came_back' ? write.reference : '',
							voucherIds: posted.map((v) => v.id),
							voucherNumbers: posted.map((v) => v.number),
						},
					],
				},
				[],
				context,
				// The money this refund gave back is back; what an undo never touches stays counted.
				{ before: (noteGaveBack(refund) ?? []).filter((one) => STAYS_BACK.has(one.way)) },
			);
			await this.moneyFollows(next, actorId, now, context);
			if (note.returnId) {
				const entry = await this.returns.get(note.returnId, context);
				if (entry) await this.saveReturn(entry, { status: 'credit_note' }, actorId, now, context);
			}
			await this.log(
				actorId,
				write.how === 'never_left' ? 'creditNote.refund_reversed' : 'creditNote.refund_came_back',
				'creditNote',
				id,
				{
					how: write.how,
					reason: write.reason,
					reference: refund.reference,
					vouchers: posted.map((v) => v.number),
				},
				context,
			);
			return next;
		});
	}

	/**
	 * B5, B9: a debit note undoes an issued note in the current month: the opposite posting, pieces out again. A
	 * commercial credit note is undone by a commercial debit note, which puts no GST back (QG).
	 */
	async debitNote(id: string, write: DebitNoteWrite, actorId: string | null, now = new Date()): Promise<DebitNote> {
		const at = now.toISOString();
		const date = istDay(now);
		return this.tx.withTransaction(async (context) => {
			const note = await this.notes.get(id, context);
			if (!note || note.status !== 'issued' || note.debitNoteId || !note.number)
				throw new ConflictException(accountsRefusal('credit_note_not_undoable'));
			refuseWhileRefundIsSent(note);
			const debitId = `dn_${randomUUID()}`;
			const number = await this.noteNumber('debitNote', note, debitId, now, actorId, context);
			const order = await this.order(note.orderId);
			await this.takeOut(note, number, `${number} undoes ${note.number}`, order, actorId, at, date, context);
			const voucher = await this.enter(
				debitNotePosting({
					totals: note,
					restockCostINR: restockCost(note.lines),
					commercial: note.commercial,
				}),
				note,
				{
					date,
					narration: `${note.commercial ? 'Commercial debit note' : 'Debit note'} ${number} · undoes ${note.number}`,
					source: { type: 'debitNote', id: debitId, number },
					idempotencyKey: `debitNote:${debitId}`,
				},
				actorId,
				context,
			);
			const debit = DebitNote.parse({
				id: debitId,
				number,
				date,
				gstRegistrationId: note.gstRegistrationId,
				gstin: note.gstin,
				locationId: note.locationId,
				orderId: note.orderId,
				orderNumber: note.orderNumber,
				invoiceId: note.invoiceId,
				invoiceNumber: note.invoiceNumber,
				creditNoteId: note.id,
				creditNoteNumber: note.number,
				buyer: note.buyer,
				placeOfSupply: note.placeOfSupply,
				interState: note.interState,
				reason: write.reason,
				commercial: note.commercial,
				lines: note.lines,
				taxableINR: note.taxableINR,
				cgstINR: note.cgstINR,
				sgstINR: note.sgstINR,
				igstINR: note.igstINR,
				roundOffINR: note.roundOffINR,
				totalINR: note.totalINR,
				voucherId: voucher?.id ?? null,
				createdAt: at,
				createdBy: actorId,
			});
			const source = { type: 'debitNoteInputTax' as const, id: debitId, number };
			await this.inputTax(note.lines, note.locationId, date, source, true, actorId, context);
			await this.account(order, note, 'debitNote', note.totalINR, actorId, at, context);
			await this.debits.insert(debit, context);
			const undone = CreditNote.parse({ ...note, debitNoteId: debit.id });
			await this.saveNote(undone, note.version, context);
			await this.draftsFollow(await this.invoice(note.invoiceId), context);
			await this.moneyFollows(undone, actorId, now, context);
			// The promotional gift card money given back for its pieces goes off the card again, as far as it is still there: a
			// debit note is a tax paper and is never refused for what the buyer has spent. The money refunded stands, and
			// the buyer owes it.
			const promo = await this.takePromoOff(note, `debitNote:${debit.id}`, actorId, context, now);
			// S7: a debit note undoes the credit note, so the commission that note took back is given back.
			await this.commission?.restore(note, actorId, now, context);
			await this.returnToChecked(note, actorId, now, context);
			await this.log(
				actorId,
				'debitNote.issue',
				'creditNote',
				note.id,
				{ number, debitNoteId: debit.id, reason: write.reason, ...promo },
				context,
			);
			return debit;
		});
	}

	/** One credit note as its page opens it: what its refund may give back now, or what it gave back. */
	async creditNoteView(id: string, now = new Date()): Promise<CreditNoteView> {
		const note = await this.creditNote(id);
		const open = inForce(note) && (await this.refundOpen(note));
		const settled = !open && !!note.refund && note.refund.status !== 'due';
		// QG: a draft says what it would be if it were issued now, not on the day it was written.
		const kind =
			note.status === 'draft'
				? await this.kindOn(await this.invoice(note.invoiceId), istDay(now), note.deadline)
				: null;
		return {
			...note,
			...kind,
			refundableINR: open ? await this.refundableINR(note) : 0,
			refundedINR: settled ? noteMovedINR(note) : 0,
		};
	}

	/**
	 * What a note's refund may give back now (A-58): what is left of the note once its earlier parts (a part set off
	 * against other invoices, W24) are taken away, never more than the money received above what the order is now worth.
	 * The rest of the note has lowered what the order owes. The one order money rule says how much that is.
	 */
	async refundableINR(note: CreditNote): Promise<number> {
		// F-17: a note once "kept" for a buyer with no account of ours gave nothing back, so all of it is open.
		const left = note.refund?.status === 'due' ? noteLeftINR(note) : note.totalINR;
		if (!this.orderMoney) return left;
		const { money } = await this.orderMoney.moneyOf(await this.order(note.orderId));
		// Another credit note of the order whose refund is being sent has asked for its part already.
		const elsewhere = (await this.notes.listForOrder(note.orderId))
			.filter((other) => other.id !== note.id && inForce(other))
			.flatMap((other) => other.refund?.sending?.claims ?? [])
			.reduce((paise, claim) => paise + claim.paise, 0);
		return noteRefundableINR(money, left, elsewhere / 100);
	}

	/**
	 * Asked again in the transaction that takes the money: two credit notes of one order refunded at the same moment were
	 * each offered the same rupees. Both write the order there (a refund being sent moves its revision, one that is made
	 * changes its money), so the second one reads what the first left.
	 */
	private async refuseMoreThanLeft(note: CreditNote, paise: number): Promise<void> {
		if (toPaise(await this.refundableINR(note)) < paise)
			throw new ConflictException(accountsRefusal('credit_note_refund_money_moved'));
	}

	/** Saves a note over the version that was read: one someone else changed first is refused in words, never as a fault. */
	private async saveNote(note: CreditNote, version: number, context?: TransactionContext): Promise<CreditNote> {
		try {
			return await this.notes.save(note, version, context);
		} catch (error) {
			if ((error as Error).message !== 'credit_note_changed') throw error;
			throw new ConflictException(accountsRefusal('credit_note_changed'));
		}
	}

	/**
	 * The one place that writes what a credit note's refund gave back (`refund.gaveBack`), in the transaction that moves
	 * the money. What goes back now is added, by its way, to what went back before (a part set off, a dispute's share).
	 * Every reader of a refund's money reads this field: the order money rule, a later refund, the undo, a PayPal record.
	 */
	private saveRefund(
		note: CreditNote,
		refund: Omit<z.input<typeof CreditNoteRefund>, 'gaveBack'>,
		given: readonly Given[],
		context: TransactionContext,
		{
			before = noteGaveBack(note.refund) ?? [],
			version = note.version,
		}: { before?: readonly CreditNoteGaveBack[]; version?: number } = {},
	): Promise<CreditNote> {
		const gaveBack = gaveBackWith(
			before,
			given.map(({ way, paise }) => ({ way, amountINR: fromPaise(paise) })),
		);
		return this.saveNote(CreditNote.parse({ ...note, refund: { ...refund, gaveBack } }), version, context);
	}

	/**
	 * Owner, 29 Nov: money that came through PayPal (or from the wallet) goes back to the wallet. Wallet brief Q5 A: an
	 * order paid partly that way and partly another gets each share back where it came from, in proportion: the
	 * wallet's share to the nearest paisa, all of it when nothing else paid.
	 */
	private async walletShare(note: CreditNote, keepStarted: boolean): Promise<RefundShares> {
		const live = (await this.payments.listByOrder(note.orderId)).filter(
			(p) => p.amountINR > 0 && p.state !== 'failed' && p.state !== 'void' && p.state !== 'refunded',
		);
		// W24 (accounts chat): a share an earlier set-off paid was never money in, so it is never paid out: it stays on
		// the business account.
		const setOffPays = live.filter((p) => p.method === 'setOff');
		const paidOut = live.filter((p) => p.method !== 'setOff');
		// Gift cards (7 Dec 2026): a gift card payment's share comes back to the gift card balance, never elsewhere.
		const giftPays = paidOut.filter((p) => refundsToGiftCard(p));
		const walletPays = paidOut.filter((p) => !refundsToGiftCard(p) && refundsToWallet(p));
		const otherPays = paidOut.filter((p) => !refundsToGiftCard(p) && !refundsToWallet(p));
		const sending = note.refund?.sending;
		const saved = keepStarted ? (sending?.shares ?? []) : [];
		// R1-14: what each payment has left: what it paid less what refunds have claimed of it, but for this note's own
		// claims, which this refund keeps or gives back. A refund gone on with keeps the shares it started with.
		const mine = (id: string) =>
			(sending?.claims ?? []).reduce((sum, claim) => sum + (claim.paymentId === id ? claim.paise : 0), 0);
		const asked = (list: readonly OrderPayment[]) =>
			list.map(({ id, amountINR, refundClaimedINR }) => {
				const paidPaise = toPaise(amountINR);
				return { id, paidPaise, leftPaise: paidPaise - toPaise(refundClaimedINR ?? 0) + mine(id) };
			});
		const refundablePaise = saved.length
			? saved.reduce((sum, share) => sum + share.paise, 0)
			: toPaise(await this.refundableINR(note));
		const shares = saved.length
			? new Map(saved.map((share) => [share.paymentId, share.paise]))
			: creditNoteRefundShares(
					{
						rest: asked(otherPays),
						wallet: asked(walletPays),
						giftCard: asked(giftPays),
						setOff: asked(setOffPays),
					},
					refundablePaise,
				);
		const sharesOf = (list: readonly OrderPayment[]) =>
			list.flatMap((payment): PaymentShare[] => {
				const paise = shares.get(payment.id) ?? 0;
				return paise > 0 ? [[payment, paise]] : [];
			});
		const walletShares = sharesOf(walletPays);
		const giftShares = sharesOf(giftPays);
		const keptPaise = sharePaise(sharesOf(setOffPays));
		const walletPaise = sharePaise(walletShares);
		const giftPaise = sharePaise(giftShares);
		return {
			walletPays,
			otherPays,
			giftPays,
			walletShares,
			restShares: sharesOf(otherPays),
			giftShares,
			walletPaise,
			giftPaise,
			restPaise: refundablePaise - keptPaise - walletPaise - giftPaise,
			keptPaise,
			shares: [...shares].map(([paymentId, paise]) => ({ paymentId, paise })),
		};
	}

	/**
	 * Owner, 30 Nov (CA A2.10): the PayPal share of a wallet refund gets the order's mark-up back when the return wasn't
	 * the customer's choice, or the piece they keep was faulty or wrong (`markupBackOnCreditNote`); the wallet's own share
	 * never carried one.
	 */
	private async markupBack(
		note: CreditNote,
		order: Order,
		walletShares: readonly PaymentShare[],
	): Promise<{ paise: number; percent: number; why: NonNullable<CreditNoteRefundSplit['markupWhy']> }> {
		const paypalPaise = sharePaise(walletShares.filter(([payment]) => isPaypal(payment)));
		const entry = note.returnId ? await this.returns.get(note.returnId) : null;
		// W10: the return's reason, the fault its price adjustment names, or the note's own kind (a parcel lost, a price
		// agreed lower, refused at the door).
		const reason = entry?.reason ?? note.fault ?? null;
		const why = reason ?? note.kind;
		const percent = paypalPaise ? (order.currencyRecord?.markupPercent ?? 0) : 0;
		if (!percent || !markupBackOnCreditNote(note.kind, reason)) return { paise: 0, percent, why };
		return { paise: markupOn(paypalPaise, percent), percent, why };
	}

	/** Wallet brief W10: how a credit note's refund splits between the customer's wallet and the rest, before it is made. */
	async refundSplit(id: string, now = new Date()): Promise<CreditNoteRefundSplit> {
		const note = await this.creditNote(id);
		const { walletPays, otherPays, giftPays, walletPaise, giftPaise, restPaise, ...shares } =
			await this.walletShare(note, true);
		const sumOf = (list: readonly OrderPayment[]) =>
			list.reduce((total, p) => total + Math.round(p.amountINR * 100), 0) / 100;
		const order = await this.order(note.orderId);
		const markup = walletPaise > 0 ? await this.markupBack(note, order, shares.walletShares) : null;
		return {
			walletINR: walletPaise / 100,
			restINR: restPaise / 100,
			markupINR: (markup?.paise ?? 0) / 100,
			markupPercent: markup?.percent ?? 0,
			markupWhy: markup?.why ?? null,
			// Owner, 7 Dec 2026: "Back to the … it was paid from (…)" names the payments the rest goes back to.
			paidFrom: shares.restShares.map(([p]) => ({
				method: p.method,
				gateway: p.gateway?.id ?? null,
				reference: p.gateway?.reference ?? p.reference ?? p.receiptNumber,
			})),
			walletAskable: !!walletOwner(order.buyer) && !!this.wallet,
			// Gift cards (7 Dec 2026): the gift card share, back as new lots, each with its date and why.
			giftCardINR: giftPaise / 100,
			giftCardLots: shares.giftShares.flatMap(
				([payment, share]) => this.giftCards?.refundPreview(payment, share / 100, istDay(now)) ?? [],
			),
			paidINR: { giftCard: sumOf(giftPays), wallet: sumOf(walletPays), rest: sumOf(otherPays) },
			// One row per payment the rest goes back to, each its own way (19 Dec 2026).
			rest: shares.restShares.map(([p, share]) => ({
				paymentId: p.id,
				method: p.method,
				gateway: p.gateway?.id ?? null,
				reference: p.gateway?.reference ?? p.reference ?? p.receiptNumber,
				instrumentName: p.instrumentName ?? null,
				paidINR: p.amountINR,
				backINR: share / 100,
			})),
		};
	}

	/** What takes a note's refund out of the wallet again: the same document, under the count of its undos. */
	private walletUndo(note: CreditNote, amountINR: number) {
		return {
			amountINR,
			order: { id: note.orderId, number: note.orderNumber },
			document: { type: 'creditNote' as const, id: note.id, number: note.number },
			generation: refundUndos(note) + 1,
		};
	}

	/** The payments a refund to the wallet came from, each with its share; the mark-up given back is PayPal's own. */
	private walletFrom(shares: readonly PaymentShare[], markupPaise: number): WalletEntryPart[] {
		const paypal = shares.flatMap(([payment, paidPaise]) =>
			isPaypal(payment) ? [{ id: payment.id, paidPaise }] : [],
		);
		const markups = new Map(spreadAsPaid(paypal, markupPaise).map(({ id, paise }) => [id, paise]));
		return shares
			.map(([{ id }, paise]) => ({ paymentId: id, amountINR: fromPaise(paise + (markups.get(id) ?? 0)) }))
			.filter(({ amountINR }) => amountINR > 0);
	}

	/**
	 * The gift card share of a credit note's refund (7 Dec 2026): its own voucher (Sundry debtors to Gift cards
	 * outstanding), and the money back on the cards it came from as new lots, in the refund's transaction.
	 */
	private async giftCardShare(
		note: CreditNote,
		shares: readonly PaymentShare[],
		giftPaise: number,
		actorId: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<NonNullable<CreditNoteRefund['giftCard']>> {
		const giftCards = this.giftCards as Pick<GiftCardsService, 'refundToCards'>;
		const round = refundUndos(note);
		const ledgerId = await this.ledger.ensureRoleLedger(
			'gift_cards_outstanding',
			GIFT_CARDS_OUTSTANDING_LEDGER_NAME,
			'current_liabilities',
			actorId,
		);
		const reference = `GCN-${note.number}`;
		const voucher = await this.ledger.post(
			{
				date: istDay(now),
				narration: `Refund for credit note ${note.number} · to the gift card balance`,
				lines: [
					{ ledger: { role: 'debtors_control' }, locationId: note.locationId, debitPaise: giftPaise },
					{ ledger: { id: ledgerId }, locationId: note.locationId, creditPaise: giftPaise },
				],
				source: { type: 'creditNoteRefund', id: note.id, number: note.number },
				idempotencyKey: `creditNoteRefund:${note.id}:giftCard${refundRound(note)}`,
				// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
				late: 'automatic',
			},
			context,
			actorId,
		);
		const lots: NonNullable<CreditNoteRefund['giftCard']>['lots'] = [];
		for (const [payment, share] of shares) {
			const back = await giftCards.refundToCards(
				payment,
				share / 100,
				{
					orderId: note.orderId,
					orderNumber: note.orderNumber,
					document: { type: 'creditNote', id: note.id, number: note.number },
					by: actorId,
					round,
				},
				context,
				now,
			);
			await this.payments.save(back.payment, context);
			lots.push(...back.lots);
		}
		return { amountINR: giftPaise / 100, voucherId: voucher.id, reference, lots };
	}

	/**
	 * Wallet brief W24 (approved 30 Nov): Refund now set off against the business account's unpaid tax invoices, oldest
	 * first, read again at save. Nothing is posted for the part set off (the issued note already credited Sundry
	 * debtors; each share only settles an order, as a `setOff` payment). Only what the note may give back is set off: a
	 * note on an order nobody paid has only lowered what that order owes, and is refused. All of it set off: the refund is
	 * kept. More than they owe: the rest goes back the way `rest` says, refused as `set_off_rest_needed` without one.
	 */
	private async refundBySetOff(
		note: CreditNote,
		write: Extract<CreditNoteRefundWrite, { how: 'set_off' }>,
		actorId: string | null,
		now: Date,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<CreditNote> {
		if (!this.setOff) throw new ConflictException(accountsRefusal('set_off_unavailable'));
		const setOff = this.setOff;
		const at = now.toISOString();
		const saved = await this.tx.withTransaction(async (context) => {
			// Read in this transaction, which also writes the order's money: two notes never set the same rupees off.
			const openINR = await this.refundableINR(note);
			if (openINR <= 0) throw new ConflictException(accountsRefusal('credit_note_refund_nothing_received'));
			if ((await setOff.view(note.orderId)).owedINR < openINR && !write.rest)
				throw new BadRequestException(accountsRefusal('set_off_rest_needed'));
			// Only an issued note is refunded, and an issued note always has its number.
			const nowINR = await setOff.apply(
				note.orderId,
				openINR,
				note.number as string,
				{ id: actorId, name: null },
				context,
				now,
			);
			const all = nowINR >= openINR;
			// A part set off before this one stays counted with it.
			const setOffINR = round2((note.refund?.setOffINR ?? 0) + nowINR);
			const next = await this.saveRefund(
				note,
				all
					? {
							...note.refund,
							status: 'kept',
							method: 'set_off',
							paidAt: at,
							paidBy: actorId,
							reference: note.number,
							setOffINR,
						}
					: { ...note.refund, status: 'due', setOffINR },
				[{ way: 'set_off', paise: toPaise(nowINR) }],
				context,
			);
			await this.moneyFollows(next, actorId, now, context);
			await this.log(actorId, 'creditNote.setOff', 'creditNote', note.id, { setOffINR: nowINR }, context);
			return next;
		});
		return saved.refund?.status === 'kept'
			? saved
			: this.refund(
					note.id,
					write.rest as Exclude<CreditNoteRefundWrite, { how: 'set_off' }>,
					actorId,
					now,
					principal,
				);
	}

	/**
	 * The intent of a credit note's refund (audit verdict, 23 Dec 2026: A-38, A-50, A-76): before any gateway is asked,
	 * ONE transaction takes each part's claim on its payment by the guarded update (claimed + this refund never above the
	 * amount paid) and saves on the note that this refund is being sent, with the request that started it, over the
	 * note's version. A second press, or a second copy, loses on the version and asks nothing. A refund already being
	 * sent keeps the claims it has, unless this one replaces it. Copied value: the claims on the note follow the
	 * payments' caps in this transaction.
	 */
	private async startRefund(
		note: CreditNote,
		write: CreditNoteRefundWrite,
		claims: readonly Claim[],
		/** All this refund gives back, asked again as it starts. */
		totalPaise: number,
		shares: RefundShares['shares'],
		actorId: string | null,
		now: Date,
		replaced: Replaced | null,
		/** The payments whose gateways this refund asks. */
		through: readonly OrderPayment[],
	): Promise<CreditNote> {
		if (note.refund?.sending && !replaced) return note;
		return this.tx.withTransaction(async (context) => {
			await this.letGo(replaced, claims, context);
			await this.refuseMoreThanLeft(note, totalPaise);
			const asked = await this.withAmounts(note, claims, through);
			// Nothing of the order changes until the refund is made, so its revision is moved here: a refund of another
			// note of the order at the same moment, on any API copy, is asked again with these claims in what is left.
			const order = await this.order(note.orderId);
			await refuseStale(
				() => this.orders.update(order, order.revision, context, metaOf(order)),
				'Someone else changed this order first',
			);
			for (const claim of claims)
				if (!(await this.payments.claimRefund(claim.paymentId, claim.paise, context)))
					throw new ConflictException(accountsRefusal('credit_note_refund_more_than_payment'));
			return this.saveNote(
				CreditNote.parse({
					...note,
					refund: {
						...note.refund,
						sending: {
							at: now.toISOString(),
							by: actorId,
							write,
							claims: asked,
							shares: [...shares],
						},
					},
				}),
				note.version,
				context,
			);
		});
	}

	/**
	 * In the transaction of a new refund, before its own claims are taken: the refund it replaces gives its claims back. A
	 * part a gateway has already refunded must be in the new one as it was sent (the same payment, amount and reference), or
	 * that money would go back twice: then nothing changes.
	 */
	private async letGo(
		replaced: Replaced | null,
		claims: readonly Claim[],
		context: TransactionContext,
	): Promise<void> {
		if (!replaced) return;
		const kept = new Set(claims.map(claimKey));
		if (!replaced.made.every((claim) => kept.has(claimKey(claim))))
			throw new ConflictException(accountsRefusal('credit_note_refund_gateway_refunded'));
		for (const claim of replaced.claims) await this.payments.releaseRefund(claim.paymentId, claim.paise, context);
	}

	/**
	 * A refund that was started and made nothing: its claims go back to their payments and the note is free again. Only
	 * ever asked of a note whose refund is being sent.
	 */
	private async dropSending(note: CreditNote): Promise<CreditNote> {
		const claims = claimsSent(note);
		return this.tx.withTransaction(async (context) => {
			for (const claim of claims) await this.payments.releaseRefund(claim.paymentId, claim.paise, context);
			return this.saveNote(
				CreditNote.parse({ ...note, refund: { ...note.refund, sending: null } }),
				note.version,
				context,
			);
		});
	}

	/** What a payment's gateway says of one of our refunds; "unknown" whenever it could not really be asked. */
	private async gatewaySays(payment: OrderPayment | undefined, reference: string) {
		const port = payment?.gateway && this.gateways ? gatewayNamed(this.gateways, payment.gateway.id) : null;
		if (!port || !payment?.gateway?.reference) return 'unknown' as const;
		try {
			return refundLookup(await port.fetchRefunds(payment.gateway.reference), reference);
		} catch {
			return 'unknown' as const;
		}
	}

	/**
	 * Refund now pressed while an earlier refund of this note was started and did not finish. The same request simply
	 * goes on (same claims, same references: a gateway asked twice refunds once). A different request is taken only by
	 * what the gateways say of the parts already sent: while any answer is unknown it is refused. Nothing is given back
	 * here: the earlier refund stands, its claims and "being sent" with it, until the new one has passed every check and
	 * takes its place in one transaction (`letGo`). Null when there is no refund to replace.
	 */
	private async resume(note: CreditNote, write: CreditNoteRefundWrite): Promise<Replaced | null> {
		const pending = note.refund?.sending;
		if (!pending || JSON.stringify(pending.write) === JSON.stringify(write)) return null;
		const made: Claim[] = [];
		const pays = await this.payments.listByOrder(note.orderId);
		for (const claim of pending.claims) {
			if (!claim.gatewayReference) continue;
			const said = await this.gatewaySays(
				pays.find((payment) => payment.id === claim.paymentId),
				claim.gatewayReference,
			);
			if (said === 'unknown' || said === 'undecided')
				throw new ConflictException(accountsRefusal('credit_note_refund_gateway_unanswered'));
			if (said === 'made') made.push(claim);
		}
		return { claims: pending.claims, made };
	}

	/** Takes the claims of a refund that needed no gateway, inside its own posting transaction. */
	private async claimNow(
		live: CreditNote,
		claims: readonly Claim[],
		totalPaise: number,
		context: TransactionContext,
		replaced: Replaced | null,
	): Promise<void> {
		if (live.refund?.sending && !replaced) return;
		await this.letGo(replaced, claims, context);
		await this.refuseMoreThanLeft(live, totalPaise);
		for (const claim of claims)
			if (!(await this.payments.claimRefund(claim.paymentId, claim.paise, context)))
				throw new ConflictException(accountsRefusal('credit_note_refund_more_than_payment'));
	}

	/** Shares of payments as claims. */
	private claimsOf(shares: readonly PaymentShare[]): Claim[] {
		return shares.map(([payment, paise]) => ({ paymentId: payment.id, paise, gatewayReference: null }));
	}

	/**
	 * Whether Refund now may pay this issued note out: its refund is due, or (F-17) it was "kept on the customer's
	 * account" for a buyer with no business account before that was refused, so nothing holds it and it is owed.
	 */
	private async refundOpen(note: CreditNote): Promise<boolean> {
		if (note.refund?.status === 'due') return true;
		if (note.refund?.status !== 'kept' || note.refund.method || note.refundTo !== 'customer_account') return false;
		return !(await this.order(note.orderId)).buyer?.businessId;
	}

	/**
	 * B5 Refund now: back through the order's gateway payment (our own reference, so a retry never refunds twice), or
	 * recorded as paid by hand from a cash or bank ledger. Posts the customer's credit against where the money went.
	 * `principal`: the person at the screen, for whose cash box it is (R4-18); none when the system refunds by itself.
	 */
	async refund(
		id: string,
		write: CreditNoteRefundWrite,
		actorId: string | null,
		now = new Date(),
		principal?: AuthenticatedPrincipal,
	): Promise<CreditNote> {
		const note = await this.creditNote(id);
		if (note.status !== 'issued' || note.debitNoteId || !(await this.refundOpen(note)))
			throw new ConflictException(accountsRefusal('credit_note_refund_not_due'));
		// R4-18: each ledger named, a set-off's rest included, before a gateway is asked or anything is saved.
		for (const ledgerId of ledgersNamed(write))
			await refuseOthersCashBox(this.cash, await this.ledger.chart(), ledgerId, actorId, principal);
		// A set-off never takes the place of a refund being sent; the same refund is finished first.
		if (write.how === 'set_off') refuseWhileRefundIsSent(note);
		// A refund of this note started earlier is gone on with, or gives way as this one takes its claims.
		let replaced = await this.resume(note, write);
		if (write.how === 'set_off') return this.refundBySetOff(note, write, actorId, now, principal);
		const shared = await this.walletShare(note, !replaced);
		const { walletShares, restShares, giftShares, walletPaise, giftPaise, restPaise, keptPaise } = shared;
		// A-58: nothing was received above what the order is worth, so there is nothing to give back.
		const allPaise = walletPaise + restPaise + giftPaise + keptPaise;
		if (allPaise <= 0) throw new ConflictException(accountsRefusal('credit_note_refund_nothing_received'));
		// The gift card share goes back by itself (below); the rest of this is the wallet's and the other ways'.
		const totalPaise = walletPaise + restPaise;
		if (totalPaise === 0 && giftPaise > 0)
			return this.refundToGiftCardsOnly(note, giftShares, giftPaise, keptPaise, actorId, now, replaced);
		// W24: what an earlier set-off paid stays on the business account; the note's credit there already covers it.
		const setOffINR = ((note.refund?.setOffINR ?? 0) * 100 + keptPaise) / 100;
		if (keptPaise > 0 && totalPaise === 0)
			return this.tx.withTransaction(async (context) => {
				await this.letGo(replaced, [], context);
				await this.refuseMoreThanLeft(note, keptPaise);
				const kept = await this.saveRefund(
					note,
					{
						...note.refund,
						...(replaced ? { sending: null } : {}),
						status: 'kept',
						method: 'set_off',
						paidAt: now.toISOString(),
						paidBy: actorId,
						setOffINR,
					},
					[{ way: 'account', paise: keptPaise }],
					context,
				);
				await this.moneyFollows(kept, actorId, now, context);
				return kept;
			});
		// One instruction per payment (19 Dec 2026): the rest goes back payment by payment, each its own way; with no rest,
		// the wallet's share is all there is.
		if (write.how === 'each' && restPaise > 0)
			return this.refundEach(note, write, actorId, now, replaced, { ...shared, setOffINR });
		if (write.how === 'each') return this.refund(id, { how: 'wallet', buyerAsked: null }, actorId, now, principal);
		if (restPaise === 0 && walletPaise > 0 && write.how !== 'wallet')
			throw new BadRequestException(accountsRefusal('credit_note_refund_paypal_to_wallet'));
		// Owner, 7 Dec 2026: the rupee share goes to the wallet only when the buyer asked, recorded with their words; then
		// all of the note goes there (the PayPal share always does).
		const atRequest = write.how === 'wallet' && restPaise > 0;
		if (atRequest && !rupeeShareToWallet(write.buyerAsked))
			throw new BadRequestException(accountsRefusal(WALLET_NEEDS_BUYER_REQUEST));
		const buyerAsked =
			atRequest && write.buyerAsked ? buyerAskedRecord(write.buyerAsked, actorId, now.toISOString()) : null;
		let customerId: string | null = null;
		let walletLedger: string | null = null;
		let markupPaise = 0;
		let markupLedger: string | null = null;
		// Each part that goes back to a payment's own place claims that payment: the wallet's and the gift card's shares,
		// the rupee share when it goes to the wallet at the buyer's request, and the gateway's part (below). Money paid by
		// hand from a cash or bank ledger is tied to no payment (owner, 16 Dec 2026: the only ways that may pay out more
		// than a payment's own share), so it claims none; the rule's cap above still holds it.
		const ownClaims: Claim[] = [
			...this.claimsOf(walletShares),
			...this.claimsOf(giftShares),
			...(atRequest ? this.claimsOf(restShares) : []),
		];
		let claims = ownClaims;
		let live = note;
		const walletReference = gatewayRefundReference(roundPrefix('WCN', note), note.id);
		if (walletPaise > 0 || atRequest) {
			const order = await this.order(note.orderId);
			customerId = walletOwner(order.buyer);
			if (!customerId || !this.wallet)
				throw new ConflictException(accountsRefusal('refund_wallet_needs_customer'));
			// Books set up before the wallet existed get its ledger at first use (no migration).
			walletLedger = await this.ledger.ensureRoleLedger(
				'customer_wallet',
				CUSTOMER_WALLET_LEDGER_NAME,
				'current_liabilities',
				actorId,
			);
			markupPaise = walletPaise > 0 ? (await this.markupBack(note, order, walletShares)).paise : 0;
			// CA A2.10 (a): the mark-up given back is our cost, an indirect expense (CH-COMMON v11), made at first use.
			if (markupPaise > 0)
				markupLedger = await this.ledger.ensureRoleLedger(
					'paypal_markup_refunded',
					PAYPAL_MARKUP_LEDGER_NAME,
					'indirect_expenses',
					actorId,
				);
		}
		/** The wallet's lines: the customer's credit out, the mark-up as our cost, the wallet in with both. */
		const walletLines = (debitPaise: number, locationId: string) => [
			{ ledger: { role: 'debtors_control' }, locationId, debitPaise },
			...(markupLedger ? [{ ledger: { id: markupLedger }, locationId, debitPaise: markupPaise }] : []),
			{ ledger: { id: walletLedger as string }, locationId, creditPaise: debitPaise + markupPaise },
		];
		// The rest (or, with no wallet share, the whole note): back through the gateway or paid by hand.
		let ledger: { role: string } | { id: string } = { id: walletLedger as string };
		let reference = walletReference;
		// All of it to the wallet: the PayPal share, and the rupee share when the buyer asked.
		let paidBack: Pick<CreditNoteRefund, 'paymentId' | 'currency' | 'amount'> = {
			paymentId: (walletShares[0] ?? restShares[0])?.[0].id ?? null,
			currency: 'INR',
			amount: totalPaise / 100,
		};
		if (write.how === 'gateway') {
			const paid = shared.otherPays.find((p) => p.method === 'gateway' && p.gateway?.reference);
			if (!paid?.gateway?.reference)
				throw new BadRequestException(accountsRefusal('credit_note_refund_no_gateway_payment'));
			const { port, gatewayReference } = this.gatewayFor(paid);
			// Where its money waits, known before the gateway is asked: nothing may fail between its answer and the books.
			ledger = await this.gatewayMoney(paid, actorId);
			reference = gatewayRefundReference(roundPrefix('CN', note), note.id);
			// The intent first: the claims and "being sent" are saved before the gateway hears of this refund.
			live = await this.startRefund(
				note,
				write,
				[...ownClaims, { paymentId: paid.id, paise: restPaise, gatewayReference: reference }],
				allPaise,
				shared.shares,
				actorId,
				now,
				replaced,
				[paid],
			);
			claims = claimsSent(live);
			const money = this.askedOf(claims, paid);
			// Whatever it replaced gave way as it started.
			replaced = null;
			const result = await port.refundPayment({
				gatewayReference,
				refundReference: reference,
				...money,
			});
			// "Duplicate": the gateway already holds this reference, so its own refund list says what became of it.
			const said = result.outcome === 'duplicate' ? await this.gatewaySays(paid, reference) : null;
			if (result.outcome === 'refused' || said === 'not_made' || said === 'none') {
				// No refund was made: the claims go back, and the refusal is told as before.
				await this.dropSending(live);
				throw new ConflictException(
					accountsRefusal(`credit_note_refund_refused:${result.refusalCode ?? 'gateway'}`),
				);
			}
			if (said && said !== 'made')
				throw new ConflictException(accountsRefusal('credit_note_refund_gateway_unanswered'));
			paidBack = { paymentId: paid.id, currency: money.currency, amount: money.amountMinor / 100 };
		} else if (write.how === 'by_hand') {
			const chart = await this.ledger.chart();
			const from = chart.ledgers.find((l) => l.id === write.ledgerId);
			const cashOrBank = from ? ledgerClass(from, chart.groups) !== 'other' : false;
			if (!cashOrBank) throw new BadRequestException(accountsRefusal('credit_note_refund_needs_cash_or_bank'));
			reference = write.reference;
			ledger = { id: write.ledgerId };
			paidBack = { paymentId: null, currency: null, amount: null };
		}
		// Two ways back only when the rest doesn't go to the wallet too.
		const mixed = walletPaise > 0 && restPaise > 0 && !atRequest;
		const mainPaise = mixed ? restPaise : totalPaise;
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			await this.claimNow(live, ownClaims, allPaise, context, replaced);
			const voucher = await this.ledger.post(
				{
					date: istDay(now),
					narration: `Refund for credit note ${note.number} · ${reference}`,
					lines:
						write.how === 'wallet'
							? walletLines(mainPaise, note.locationId)
							: [
									{
										ledger: { role: 'debtors_control' },
										locationId: note.locationId,
										debitPaise: mainPaise,
									},
									{ ledger, locationId: note.locationId, creditPaise: mainPaise },
								],
					source: { type: 'creditNoteRefund', id: note.id, number: note.number },
					idempotencyKey: `creditNoteRefund:${note.id}${refundRound(note)}`,
					// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
					late: 'automatic',
				},
				context,
				actorId,
			);
			// The wallet's own share, when the note went back two ways: its own voucher (wallet brief Q5 A).
			const walletVoucher = mixed
				? await this.ledger.post(
						{
							date: istDay(now),
							narration: `Refund for credit note ${note.number} · ${walletReference}`,
							lines: walletLines(walletPaise, note.locationId),
							source: { type: 'creditNoteRefund', id: note.id, number: note.number },
							idempotencyKey: `creditNoteRefund:${note.id}:wallet${refundRound(note)}`,
							// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
							late: 'automatic',
						},
						context,
						actorId,
					)
				: null;
			const giftCard =
				giftPaise > 0 ? await this.giftCardShare(note, giftShares, giftPaise, actorId, now, context) : null;
			const order = await this.order(note.orderId);
			await this.account(order, note, 'refund', (totalPaise + giftPaise) / 100, actorId, at, context);
			await this.promoBack(note, actorId, now, context);
			if (customerId && this.wallet)
				await this.wallet.move(
					{
						customerId,
						kind: 'refund',
						amountINR: ((atRequest ? totalPaise : walletPaise) + markupPaise) / 100,
						order: { id: note.orderId, number: note.orderNumber },
						document: { type: 'creditNote', id: note.id, number: note.number },
						from: this.walletFrom([...walletShares, ...(atRequest ? restShares : [])], markupPaise),
						...(markupPaise ? { note: `PayPal mark-up refunded: ₹${markupPaise / 100}` } : {}),
						by: actorId,
						generation: refundUndos(note),
					},
					now,
					context,
				);
			const way = write.how === 'by_hand' ? write.method : write.how;
			const next = await this.saveRefund(
				note,
				{
					// B7-ED5: the undos before this refund stay with it, and count its round.
					...undosOf(note),
					status: 'paid',
					paidAt: at,
					paidBy: actorId,
					method: way,
					reference,
					voucherId: voucher.id,
					...paidBack,
					wallet: walletVoucher
						? {
								amountINR: walletPaise / 100,
								paymentId: (walletShares[0] as PaymentShare)[0].id,
								voucherId: walletVoucher.id,
								reference: walletReference,
							}
						: null,
					...(markupPaise ? { markupINR: markupPaise / 100 } : {}),
					// W24: the part set off (or kept for a set-off payment's share) stays on the record.
					...(setOffINR ? { setOffINR } : {}),
					buyerAsked,
					...(giftCard ? { giftCard } : {}),
					claims,
				},
				[
					{ way, paise: mainPaise },
					{ way: 'wallet', paise: mixed ? walletPaise : 0 },
					{ way: 'gift_card', paise: giftPaise },
					{ way: 'account', paise: keptPaise },
				],
				context,
				{ version: live.version },
			);
			await this.moneyFollows(next, actorId, now, context);
			if (note.returnId) {
				const entry = await this.returns.get(note.returnId, context);
				if (entry) await this.saveReturn(entry, { status: 'refunded' }, actorId, now, context);
			}
			await this.log(actorId, 'creditNote.refund', 'creditNote', id, { how: write.how, reference }, context);
			// Owner, 7 Dec 2026: the buyer's request for the wallet is kept in the note's log, for an audit.
			if (buyerAsked)
				await this.log(
					actorId,
					'creditNote.buyer_asked',
					'creditNote',
					id,
					{ how: buyerAsked.how, words: buyerAsked.words },
					context,
				);
			return next;
		});
	}

	/**
	 * Brief "Refunds, fees and draft entries" §1 (owner, 16 Dec 2026): Refund now with one instruction per payment. The rest
	 * is shared between its payments as they paid; each share goes back its own way (a gateway refund for that share only,
	 * the card machine against its clearing, UPI from a bank, cash from a cash ledger), by hand as the fallback, or to the
	 * wallet because the buyer asked. Everything is checked before any gateway is asked; then one transaction posts a
	 * voucher per share, the wallet's own share and the gift card share as before, and marks the note paid.
	 */
	private async refundEach(
		note: CreditNote,
		write: Extract<CreditNoteRefundWrite, { how: 'each' }>,
		actorId: string | null,
		now: Date,
		replaced: Replaced | null,
		share: RefundShares & { setOffINR: number },
	): Promise<CreditNote> {
		const { walletShares, walletPaise, giftShares, giftPaise, restPaise, keptPaise, setOffINR } = share;
		const ways = new Map(write.payments.map((p) => [p.paymentId, p.way]));
		const chart = await this.ledger.chart();
		const at = now.toISOString();
		// Every share's way and gateway are checked first, and what is left on its payment as it is claimed: nothing is
		// marked as being sent or asked of a gateway until all of them can go.
		const parts = share.restShares.map(([payment, paise]) => {
			const way = ways.get(payment.id);
			if (!way) throw new BadRequestException(accountsRefusal('refund_payment_way_missing'));
			const refusal =
				refundWayRefusal(payment, way.how) ??
				(way.how === 'upi' || way.how === 'bank_transfer' || way.how === 'cash'
					? refundLedgerRefusal(way.how, this.ledgerKind(chart, way.ledgerId))
					: null);
			if (refusal) throw new BadRequestException(accountsRefusal(refusal));
			if (way.how === 'gateway') return { payment, paise, way, asked: null, ask: this.gatewayFor(payment) };
			if (way.how !== 'wallet') return { payment, paise, way, asked: null, ask: null };
			// Owner, 7 Dec 2026: a rupee share to the wallet only because the buyer asked, with their words.
			if (!rupeeShareToWallet(way.buyerAsked))
				throw new BadRequestException(accountsRefusal(WALLET_NEEDS_BUYER_REQUEST));
			return { payment, paise, way, asked: way.buyerAsked, ask: null };
		});
		const order = await this.order(note.orderId);
		const asked = parts.find((part) => part.asked)?.asked;
		const buyerAsked = asked ? buyerAskedRecord(asked, actorId, at) : null;
		let customerId: string | null = null;
		let walletLedger = '';
		let markupPaise = 0;
		let markupLedger: string | null = null;
		if (walletPaise > 0 || asked) {
			customerId = walletOwner(order.buyer);
			if (!customerId || !this.wallet)
				throw new ConflictException(accountsRefusal('refund_wallet_needs_customer'));
			walletLedger = await this.ledger.ensureRoleLedger(
				'customer_wallet',
				CUSTOMER_WALLET_LEDGER_NAME,
				'current_liabilities',
				actorId,
			);
			markupPaise = walletPaise > 0 ? (await this.markupBack(note, order, walletShares)).paise : 0;
			if (markupPaise > 0)
				markupLedger = await this.ledger.ensureRoleLedger(
					'paypal_markup_refunded',
					PAYPAL_MARKUP_LEDGER_NAME,
					'indirect_expenses',
					actorId,
				);
		}
		// The intent first: every part that goes back to its own payment's place claims that payment (a bank transfer or
		// cash is tied to none), and the note says it is being sent, before any gateway hears of it.
		const gatewayReference = (index: number) =>
			gatewayRefundReference(`${roundPrefix('CN', note)}${index ? index + 1 : ''}`, note.id);
		const taking: Claim[] = [
			...parts.flatMap(({ payment, paise, way, ask }, index) =>
				way.how === 'bank_transfer' || way.how === 'cash'
					? []
					: [
							{
								paymentId: payment.id,
								paise,
								gatewayReference: ask ? gatewayReference(index) : null,
							},
						],
			),
			...this.claimsOf(walletShares),
			...this.claimsOf(giftShares),
		];
		// Where each gateway's money waits, known before any gateway is asked: nothing may fail between its answer and the
		// books.
		const gatewayLedgers = new Map<string, LedgerRef>();
		for (const { payment, ask } of parts)
			if (ask) gatewayLedgers.set(payment.id, await this.gatewayMoney(payment, actorId));
		const allPaise = walletPaise + restPaise + giftPaise + keptPaise;
		const through = parts.flatMap(({ payment, ask }) => (ask ? [payment] : []));
		const live = await this.startRefund(
			note,
			write,
			taking,
			allPaise,
			share.shares,
			actorId,
			now,
			replaced,
			through,
		);
		const claims = claimsSent(live);
		// Each share where it goes: the gateway asked now (its own reference), the others as typed.
		const done: (Omit<CreditNoteRefundPart, 'voucherId'> & { ledger: { role: string } | { id: string } })[] = [];
		for (const [index, { payment, paise, way, ask }] of parts.entries()) {
			const own = { paymentId: payment.id, how: way.how, amountINR: paise / 100, currency: null, amount: null };
			if (ask) {
				const { port } = ask;
				const money = this.askedOf(claims, payment);
				const reference = gatewayReference(index);
				const result = await port.refundPayment({
					gatewayReference: ask.gatewayReference,
					refundReference: reference,
					...money,
				});
				// "Duplicate": the gateway already holds this reference, so its own refund list says what became of it.
				const said = result.outcome === 'duplicate' ? await this.gatewaySays(payment, reference) : null;
				// A refusal stops here. The note stays "being sent" with its claims: an earlier part's gateway may have
				// refunded already, and Refund now pressed again decides by what the gateways say (`resume`).
				if (result.outcome === 'refused' || said === 'not_made' || said === 'none')
					throw new ConflictException(
						accountsRefusal(`credit_note_refund_refused:${result.refusalCode ?? 'gateway'}`),
					);
				if (said && said !== 'made')
					throw new ConflictException(accountsRefusal('credit_note_refund_gateway_unanswered'));
				done.push({
					...own,
					currency: money.currency,
					amount: money.amountMinor / 100,
					reference,
					ledgerId: null,
					ledger: gatewayLedgers.get(payment.id) as LedgerRef,
				});
			} else if (way.how === 'card_machine') {
				const clearing = await this.machineClearing(payment, actorId);
				done.push({
					...own,
					reference: way.reference,
					ledgerId: clearing,
					ledger: clearing ? { id: clearing } : { role: 'upi_card_clearing' },
				});
			} else if (way.how === 'wallet') {
				const reference = gatewayRefundReference(`${roundPrefix('WCN', note)}${index + 1}`, note.id);
				done.push({ ...own, reference, ledgerId: null, ledger: { id: walletLedger } });
			} else
				done.push({ ...own, reference: way.reference, ledgerId: way.ledgerId, ledger: { id: way.ledgerId } });
		}
		const walletReference = gatewayRefundReference(roundPrefix('WCN', note), note.id);
		const atRequestPaise = done
			.filter((part) => part.how === 'wallet')
			.reduce((sum, p) => sum + Math.round(p.amountINR * 100), 0);
		return this.tx.withTransaction(async (context) => {
			const saved: CreditNoteRefundPart[] = [];
			for (const [index, { ledger, ...part }] of done.entries()) {
				const paise = Math.round(part.amountINR * 100);
				const voucher = await this.ledger.post(
					{
						date: istDay(now),
						narration: `Refund for credit note ${note.number} · ${part.reference}`,
						lines: [
							{ ledger: { role: 'debtors_control' }, locationId: note.locationId, debitPaise: paise },
							{ ledger, locationId: note.locationId, creditPaise: paise },
						],
						source: { type: 'creditNoteRefund', id: note.id, number: note.number },
						idempotencyKey: index
							? `creditNoteRefund:${note.id}:${part.paymentId}${refundRound(note)}`
							: `creditNoteRefund:${note.id}${refundRound(note)}`,
						// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
						late: 'automatic',
					},
					context,
					actorId,
				);
				saved.push({ ...part, voucherId: voucher.id });
			}
			// The wallet's own share (PayPal money, or the wallet's): its own voucher with any mark-up (wallet brief Q5 A).
			const walletVoucher =
				walletPaise > 0
					? await this.ledger.post(
							{
								date: istDay(now),
								narration: `Refund for credit note ${note.number} · ${walletReference}`,
								lines: [
									{
										ledger: { role: 'debtors_control' },
										locationId: note.locationId,
										debitPaise: walletPaise,
									},
									...(markupLedger
										? [
												{
													ledger: { id: markupLedger },
													locationId: note.locationId,
													debitPaise: markupPaise,
												},
											]
										: []),
									{
										ledger: { id: walletLedger },
										locationId: note.locationId,
										creditPaise: walletPaise + markupPaise,
									},
								],
								source: { type: 'creditNoteRefund', id: note.id, number: note.number },
								idempotencyKey: `creditNoteRefund:${note.id}:wallet${refundRound(note)}`,
								// No person is waiting on this posting: when its month is shut it moves to the first open day by itself.
								late: 'automatic',
							},
							context,
							actorId,
						)
					: null;
			const giftCard =
				giftPaise > 0 ? await this.giftCardShare(note, giftShares, giftPaise, actorId, now, context) : null;
			await this.account(
				order,
				note,
				'refund',
				(walletPaise + restPaise + giftPaise) / 100,
				actorId,
				at,
				context,
			);
			await this.promoBack(note, actorId, now, context);
			if (customerId)
				await (this.wallet as Pick<WalletService, 'move'>).move(
					{
						customerId,
						kind: 'refund',
						amountINR: (walletPaise + atRequestPaise + markupPaise) / 100,
						order: { id: note.orderId, number: note.orderNumber },
						document: { type: 'creditNote', id: note.id, number: note.number },
						from: this.walletFrom(
							[
								...walletShares,
								...parts.flatMap(({ payment, paise, way }): [OrderPayment, number][] =>
									way.how === 'wallet' ? [[payment, paise]] : [],
								),
							],
							markupPaise,
						),
						...(markupPaise ? { note: `PayPal mark-up refunded: ₹${markupPaise / 100}` } : {}),
						by: actorId,
						generation: refundUndos(note),
					},
					now,
					context,
				);
			const [first] = saved as [CreditNoteRefundPart, ...CreditNoteRefundPart[]];
			const next = await this.saveRefund(
				note,
				{
					// B7-ED5: the undos before this refund stay with it, and count its round.
					...undosOf(note),
					status: 'paid',
					paidAt: at,
					paidBy: actorId,
					method: first.how,
					reference: first.reference,
					voucherId: first.voucherId,
					paymentId: first.paymentId,
					currency: first.currency ?? 'INR',
					amount: first.amount ?? first.amountINR,
					wallet: walletVoucher
						? {
								amountINR: walletPaise / 100,
								paymentId: (walletShares[0] as PaymentShare)[0].id,
								voucherId: walletVoucher.id,
								reference: walletReference,
							}
						: null,
					...(markupPaise ? { markupINR: markupPaise / 100 } : {}),
					...(setOffINR ? { setOffINR } : {}),
					buyerAsked,
					...(giftCard ? { giftCard } : {}),
					parts: saved,
					claims,
				},
				[
					...saved.map((part) => ({ way: part.how, paise: toPaise(part.amountINR) })),
					{ way: 'wallet', paise: walletPaise },
					{ way: 'gift_card', paise: giftPaise },
					{ way: 'account', paise: keptPaise },
				],
				context,
				{ version: live.version },
			);
			await this.moneyFollows(next, actorId, now, context);
			if (note.returnId) {
				const entry = await this.returns.get(note.returnId, context);
				if (entry) await this.saveReturn(entry, { status: 'refunded' }, actorId, now, context);
			}
			await this.log(
				actorId,
				'creditNote.refund',
				'creditNote',
				note.id,
				{ how: 'each', reference: first.reference },
				context,
			);
			if (buyerAsked)
				await this.log(
					actorId,
					'creditNote.buyer_asked',
					'creditNote',
					note.id,
					{ how: buyerAsked.how, words: buyerAsked.words },
					context,
				);
			return next;
		});
	}

	/** The gateway one payment's share goes back through, and the payment's reference there, before anything is claimed. */
	private gatewayFor(payment: OrderPayment) {
		// Both callers let only a gateway payment with its reference through.
		const { id, reference } = payment.gateway as { id: string; reference: string };
		const port = this.gateways ? gatewayNamed(this.gateways, id) : null;
		if (!port) throw new ServiceUnavailableException(accountsRefusal('credit_note_refund_gateway_unavailable'));
		return { port, gatewayReference: reference };
	}

	/**
	 * What one payment's gateway is asked for, in the currency the payment came in (FX8): what the refund's claim says, so
	 * the same refund asked again asks for the same amount.
	 */
	private askedOf(claims: readonly Claim[], payment: OrderPayment): { amountMinor: number; currency: string } {
		const claim = claims.find((one) => one.paymentId === payment.id) as Claim;
		return { amountMinor: claimMinor(payment, claim), currency: payment.currency };
	}

	/**
	 * A refund's claims with what each gateway will be asked for (FX8): the same share of what was paid, never a fresh
	 * conversion of the note's rupees, and the last part all that the order's refund vouchers and other credit notes left
	 * (`refundPart`). Worked out in the step that takes the claims, so two parts refunded at the same moment never both
	 * count as the first. A part the earlier refund asked a gateway for stays as it was asked.
	 */
	private async withAmounts(
		note: CreditNote,
		claims: readonly Claim[],
		through: readonly OrderPayment[],
	): Promise<Claim[]> {
		const vouchers = await this.refunds.listForOrder(note.orderId);
		const others = (await this.notes.listForOrder(note.orderId)).filter((other) => other.id !== note.id);
		const before = new Map((note.refund?.sending?.claims ?? []).map((claim) => [claimKey(claim), claim]));
		return claims.map((claim) => {
			const payment = through.find(({ id }) => id === claim.paymentId);
			if (!payment) return claim;
			const asked = before.get(claimKey(claim));
			if (asked) return { ...claim, amountMinor: claimMinor(payment, asked) };
			const left = refundLeft(payment, [...vouchers, ...creditNotesTook(payment, others)]);
			const { amountMinor, fits } = refundPart(payment, claim.paise, left);
			if (!fits) throw new ConflictException(accountsRefusal('credit_note_refund_more_than_payment'));
			return { ...claim, amountMinor };
		});
	}

	/** Cash, bank or neither: the kind of ledger money paid back by hand leaves from (unknown: neither). */
	private ledgerKind(
		chart: Awaited<ReturnType<LedgerService['chart']>>,
		ledgerId: string,
	): 'cash' | 'bank' | 'other' {
		const from = chart.ledgers.find((l) => l.id === ledgerId);
		return from ? ledgerClass(from, chart.groups) : 'other';
	}

	/** Where the gateway that took a payment keeps the shop's money: its refund comes out of there (audit A-10). */
	private async gatewayMoney({ gateway }: Pick<OrderPayment, 'gateway'>, by: string | null): Promise<LedgerRef> {
		return (await this.books?.gatewayMoney(gateway?.id, by)) ?? { role: 'gateway_clearing' };
	}

	/** The clearing a card machine payment waited in: the one fixed when it was taken, else its machine's, else none. */
	private async machineClearing(payment: OrderPayment, by: string | null): Promise<string | null> {
		if (payment.ledgerId) return payment.ledgerId;
		return (await this.paymentMethods?.landingFor(payment.methodId, payment.instrumentId, by))?.id ?? null;
	}

	/** An order paid wholly by gift card: all of the note comes back to the gift card balance as new lots. */
	private async refundToGiftCardsOnly(
		note: CreditNote,
		shares: readonly PaymentShare[],
		giftPaise: number,
		/** The share an earlier set-off paid, which stays on the business buyer's account. */
		keptPaise: number,
		actorId: string | null,
		now: Date,
		replaced: Replaced | null,
	): Promise<CreditNote> {
		const at = now.toISOString();
		const claims = this.claimsOf(shares);
		return this.tx.withTransaction(async (context) => {
			await this.claimNow(note, claims, giftPaise + keptPaise, context, replaced);
			const giftCard = await this.giftCardShare(note, shares, giftPaise, actorId, now, context);
			await this.account(await this.order(note.orderId), note, 'refund', giftPaise / 100, actorId, at, context);
			await this.promoBack(note, actorId, now, context);
			const next = await this.saveRefund(
				note,
				{
					...note.refund,
					status: 'paid',
					paidAt: at,
					paidBy: actorId,
					method: 'gift_card',
					reference: giftCard.reference,
					voucherId: giftCard.voucherId,
					// Gift card money on the note means a gift card payment behind it: the first is named.
					paymentId: (shares[0] as PaymentShare)[0].id,
					currency: 'INR',
					amount: giftPaise / 100,
					wallet: null,
					buyerAsked: null,
					giftCard,
					claims,
					sending: null,
				},
				[
					{ way: 'gift_card', paise: giftPaise },
					{ way: 'account', paise: keptPaise },
				],
				context,
			);
			await this.moneyFollows(next, actorId, now, context);
			if (note.returnId) {
				const entry = await this.returns.get(note.returnId, context);
				if (entry) await this.saveReturn(entry, { status: 'refunded' }, actorId, now, context);
			}
			await this.log(actorId, 'creditNote.refund', 'creditNote', note.id, { how: 'gift_card' }, context);
			return next;
		});
	}

	/**
	 * A refund that first went to the wallet and was then made inside PayPal (W11): the note says so, in the caller's
	 * transaction, and counts the money as gone back in PayPal instead of to the wallet (audit R1-17). Saved over the
	 * note as it was read, so a refund undone at the same moment refuses it, and it refuses that undo.
	 */
	async walletPaidInPaypal(
		note: CreditNote,
		paid: NonNullable<CreditNoteRefund['paidInPaypal']>,
		context: TransactionContext,
	): Promise<CreditNote> {
		const refund = { ...(note.refund as CreditNoteRefund), paidInPaypal: paid };
		const back = noteGaveBack(note.refund);
		// A refund saved before its amount was kept says nothing of it still, and is read by the note's total.
		if (!back) return this.saveNote(CreditNote.parse({ ...note, refund }), note.version, context);
		return this.saveRefund(note, refund, [{ way: 'paypal', paise: toPaise(paid.amountINR) }], context, {
			before: back.filter((one) => one.way !== 'wallet'),
		});
	}

	/**
	 * A credit note refunded outside its own Refund now (W11: staff refunded it inside PayPal): marked paid as given,
	 * with the same follow-on steps as Refund now, the business account's refund and the return it came from read
	 * Refunded, in the caller's transaction (review B9). `given`: what really went back, and by which way. A lost
	 * dispute may take less than the note can still give back: its part is kept on the note, whose refund stays due for
	 * the rest (audit R1-15), and the last of it settles the return and the promotional share.
	 */
	async paidElsewhere(
		note: CreditNote,
		refund: CreditNoteRefund,
		given: Pick<CreditNoteGaveBack, 'way' | 'amountINR'>,
		actorId: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<CreditNote> {
		refuseWhileRefundIsSent(note);
		const order = await this.order(note.orderId);
		const givenNow: readonly Given[] = [{ way: given.way, paise: toPaise(given.amountINR) }];
		const part = given.way === 'dispute' && toPaise(await this.refundableINR(note)) > toPaise(given.amountINR);
		await this.account(order, note, 'refund', given.amountINR, actorId, now.toISOString(), context);
		if (part) {
			const due = await this.saveRefund(note, { ...note.refund, status: 'due' }, givenNow, context);
			await this.moneyFollows(due, actorId, now, context);
			return due;
		}
		await this.promoBack(note, actorId, now, context);
		const next = await this.saveRefund(
			note,
			{
				// The undos before this refund, and a part set off, stay with it.
				...undosOf(note),
				...(note.refund?.setOffINR ? { setOffINR: note.refund.setOffINR } : {}),
				...refund,
			},
			givenNow,
			context,
		);
		await this.moneyFollows(next, actorId, now, context);
		if (note.returnId) {
			const entry = await this.returns.get(note.returnId, context);
			if (entry) await this.saveReturn(entry, { status: 'refunded' }, actorId, now, context);
		}
		return next;
	}

	/**
	 * A business buyer's own account (receivable side; positive is owed to us), for an order charged to it: the credit
	 * note takes the total off, a refund, a debit note or a cancel puts it back. Every other order's note is
	 * `accountFollows`'s. Shoppers without a business account have none.
	 */
	private async account(
		order: Order,
		note: Pick<CreditNote, 'id' | 'number'>,
		kind: 'creditNote' | 'refund' | 'debitNote' | 'reversal',
		amountINR: number,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		// A note of ₹0 changes nothing the business owes.
		if (!chargedToAccount(order) || !amountINR) return;
		await this.accountRow(order, note, kind, amountINR, actorId, at, context);
	}

	/**
	 * A business's order paid like any other was never charged to its account, so its credit note takes nothing off there
	 * (review of f48efaf4e). Only what its refund leaves on the account counts: the part set off against the business's
	 * unpaid invoices, and the part kept there for as long as the note stands. The difference from the note's rows so
	 * far is written, in the transaction that saves the note, so a note whose whole total was written once is put right
	 * by its next step. A refund that does not say what it gave back writes nothing.
	 */
	private async accountFollows(
		note: CreditNote,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const order = await this.order(note.orderId);
		const businessId = order.buyer?.kind === 'business' ? order.buyer.businessId : null;
		const back = noteGaveBack(note.refund);
		if (!businessId || chargedToAccount(order) || !back) return;
		const thereINR = gaveBackINR(back, inForce(note) ? ['set_off', 'account'] : ['set_off']);
		const written = (await this.accounts.forDocument(note.id, context)).filter(
			(row) => row.documentType === 'creditNote' && row.businessId === businessId,
		);
		const paise = -toPaise(thereINR) - written.reduce((sum, row) => sum + toPaise(row.amountINR), 0);
		if (paise)
			await this.accountRow(
				order,
				note,
				paise < 0 ? 'creditNote' : 'reversal',
				paise / 100,
				actorId,
				at,
				context,
			);
	}

	/**
	 * What follows a note's saved step, in its transaction: the business's account for an order not charged to it, and
	 * the order's own money (A-58, L-06), worked out again from the one rule.
	 */
	private async moneyFollows(
		note: CreditNote,
		actorId: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		await this.accountFollows(note, actorId, now.toISOString(), context);
		await this.orderMoney?.moneyMoved(note.orderId, context, now);
	}

	private async accountRow(
		order: Order,
		note: Pick<CreditNote, 'id' | 'number'>,
		kind: 'creditNote' | 'refund' | 'debitNote' | 'reversal',
		amountINR: number,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		await this.accounts.append(
			LedgerEntry.parse({
				id: `led_${randomUUID()}`,
				businessId: order.buyer?.businessId,
				side: 'receivable',
				kind,
				amountINR,
				documentType: 'creditNote',
				documentId: note.id,
				documentNumber: note.number,
				at,
				by: actorId ?? 'system',
			}),
			context,
		);
	}

	/**
	 * D9 (s.17(5)(h)): written-off pieces take back their input tax in a voucher of its own; Cancel and debit notes
	 * post its opposite. Nothing is posted when no piece was written off.
	 */
	private async inputTax(
		lines: readonly CreditNoteLine[],
		locationId: string,
		date: string,
		source: { type: VoucherSourceType; id: string; number: string | null },
		undo: boolean,
		actorId: string | null,
		context: TransactionContext,
	): Promise<void> {
		const rows = inputTaxReversalPosting(writeOffInputTax(lines));
		if (!rows.length) return;
		await this.ledger.post(
			{
				date,
				narration: `${undo ? 'Input tax restored' : 'Input tax reversed, s.17(5)(h)'}: written-off pieces · ${source.number}`,
				lines: this.posting(undo ? oppositePosting(rows) : rows, locationId),
				source,
				idempotencyKey: `${source.type}:${source.id}`,
			},
			context,
			actorId,
		);
	}

	/** B3 "Print return note": the return and its invoice's buyer. */
	async returnNote(id: string): Promise<{ entry: OrderReturn; invoice: TaxInvoice }> {
		const entry = await this.getReturn(id);
		return { entry, invoice: await this.invoice(entry.invoiceId) };
	}

	/** Q11: every print is in the document's log. */
	async printed(entityType: 'creditNote' | 'orderReturn', id: string, actorId: string | null): Promise<void> {
		await this.log(actorId, `${entityType}.print`, entityType, id, { format: 'pdf' });
	}

	private async log(
		actor: string | null,
		action: string,
		entityType: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
		diffs: { field: string; before?: unknown; after?: unknown }[] = [],
	): Promise<void> {
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: actor,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType,
				entityId,
				severity: 'info',
				// The books' edit log is kept 8 years (owner, 2026-11-23).
				retentionTier: 'books',
				diffs,
				metadata,
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			},
			context,
		);
	}
}
