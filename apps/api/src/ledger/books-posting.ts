import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type {
	AdjustmentOutcome,
	BusinessReceiptWrite,
	DateStamp,
	InventoryReasonCode,
	JournalVoucher,
	MoneyLanding,
	Order,
	OrderPayment,
	PaymentGatewayId,
	PurchaseEntry,
	PurchaseReturn,
	SupplierPayment,
} from '@saha-textile/contracts';
import { PaymentRoutingSettings } from '@saha-textile/contracts';
import {
	tdsDeductedPosting,
	GATEWAY_CLEARING,
	advanceMoved,
	advanceMoves,
	bankLanding,
	bankMoved,
	billTotals,
	debtLeftByTakeBack,
	defaultStockLocation,
	foreignReceiptPosting,
	giftCardLapsePosting,
	giftCardSalePosting,
	giftCardSaleUndonePosting,
	inputTaxReversalPosting,
	keptOutWriteOffPosting,
	firstOpenGstMonth,
	istDay,
	countGainKey,
	lapsedCreditKey,
	owedAgainKey,
	purchaseEntryPosting,
	purchaseReturnPosting,
	receiptLanding,
	receiptPosting,
	resolveRole,
	registrationOfLocation,
	remittanceFigures,
	reversesInputTax,
	soldCostPosting,
	stockAdjustmentPosting,
	supplierPaymentFrom,
	supplierRefundPosting,
	takenBackDebts,
	toPaise,
	upiLanding,
	type AdvanceMove,
	type LedgerRef,
	type LocationRepository,
	type MoneyLandingRepository,
	type MoneyRow,
	type OrderPaymentRepository,
	type PaymentDisputeRepository,
	type ReceiptWay,
	type DebitNoteRepository,
	type GiftCardRepository,
	type AdminOrderRepository,
	type RefundVoucherRepository,
	type SiteSettingsRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
	monthEnd,
} from '@saha-textile/core-domain';

import {
	ADMIN_ORDER_REPOSITORY,
	LOCATION_REPOSITORY,
	MONEY_LANDING_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	DEBIT_NOTE_REPOSITORY,
	GIFT_CARD_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { RETURN_PAPER_TITLES, returnPaperOf } from '../documents/purchase-prints';
import { GstLocations } from '../gst/gst-locations';
import { accountsRefusal } from './accounts-refusal';
import { LedgerService, type PostingRequest } from './ledger.service';
import { billPaymentLines } from './paid-before-bill';
import { PaymentMethodsService } from '../payment-methods/payment-methods.service';

interface Posting {
	date: string;
	narration: string;
	source: PostingRequest['source'];
	key: string;
	/**
	 * No person is waiting on this posting (a gateway notice, the unpaid sweep, a lapse): when its month is shut for
	 * its part of the books it moves by itself to the first open day (the late-document rule), never refused.
	 */
	automatic?: boolean;
	/** A-22: the signed-in person posting may post into a month closed for staff. */
	mayPostWhenClosed?: boolean;
	/** The first open day the person accepted for a document whose own month is shut. */
	bookOn?: string | null;
	/** A-27: a year-end adjustment allowed into a month locked for ordinary entries (the caller checked who and when). */
	yearEndAdjustment?: boolean;
	/** The day a person typed and how late, with who it is with: for Accounts › Keyed late, on the voucher's own line. */
	stamp?: DateStamp | null;
	party?: string | null;
}

type ReceiptOrder = Pick<Order, 'id' | 'orderNumber' | 'shipsFromLocationId'>;

/** What entries leave on a ledger together, in paise: a credit above nothing, a debit below. */
const balancePaise = (moves: readonly AdvanceMove[]): number => moves.reduce((sum, move) => sum + move.paise, 0);

/** Payments whose money came in: a refunded one still did, and its refund voucher posts the way back. */
export const CAME_IN: ReadonlySet<OrderPayment['state']> = new Set(['received', 'refunded', 'partRefunded']);

/** The entries a return's write-off posts, one key each: its cost, and the input tax taken back. */
export const keptOutWriteOffKeys = (returnId: string, writeOffId: string): [string, string] => {
	const key = `purchaseReturn:${returnId}:written_off:${writeOffId}`;
	return [key, `${key}:itc`];
};

/** The key of a business receipt's own entry, and of the two a bounce leaves beside it, whoever books them. */
export const businessReceiptKey = (receiptId: string): string => `businessReceipt:${receiptId}`;
export const bouncedTdsKey = (receiptId: string): string => `${businessReceiptKey(receiptId)}:bounced:tds`;
/** A bounced receipt's money: its entry turned round, or booked alone when the opening balances hold the receipt. */
export const bouncedMoneyKey = (receiptId: string): string => `${businessReceiptKey(receiptId)}:bounced`;
export const bounceChargeKey = (receiptId: string): string => `${businessReceiptKey(receiptId)}:bounced:charge`;

/** The business receipt an entry is of. */
interface ReceiptRef {
	id: string;
	number: string | null;
}

/** The day an entry a bounce leaves is dated, and how it is let into its month. */
type BounceDay = Pick<PostingRequest, 'date' | 'late' | 'mayPostWhenClosed'> & {
	/** Where the receipt's own entry stood; left out, where the receipt would have been posted. */
	locationId?: string;
};

/**
 * Receipts and purchases in the books, inline (Postings and Convert brief P1–P3, approved 24 Nov). Each step that saves
 * a payment, a purchase entry or a purchase return calls one of these inside its own transaction, so the document and
 * its voucher are saved together or not at all. A posting that can't be made refuses the step with the reason as a
 * code the admin puts in words; only a payment the customer already made through the gateway is kept unposted and
 * left for "Post them" (AP-D2). Every voucher has its own key, so a repeated step never posts twice.
 */
@Injectable()
export class BooksPostingService {
	private readonly logger = new Logger(BooksPostingService.name);

	constructor(
		private readonly ledger: LedgerService,
		@Inject(MONEY_LANDING_REPOSITORY) private readonly landing: Pick<MoneyLandingRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: Pick<OrderPaymentRepository, 'listByOrder'>,
		@Inject(REFUND_VOUCHER_REPOSITORY) private readonly refunds: Pick<RefundVoucherRepository, 'listForOrder'>,
		/** The books take postings once they are set up (Settings › Company); before that, Post them catches up. */
		private readonly templates: AccountsTemplatesService,
		/** Brief 26 revision 8: each gateway's bank, from Settings › Payment method; last, as it is optional. */
		@Optional()
		@Inject(SITE_SETTINGS_REPOSITORY)
		private readonly site: Pick<SiteSettingsRepository, 'get'> | null = null,
		/** The order's payment disputes: a lost one can settle from the advance (30 Nov); last, as it is optional. */
		@Optional()
		@Inject(PAYMENT_DISPUTE_REPOSITORY)
		private readonly disputes: Pick<PaymentDisputeRepository, 'listForOrder'> | null = null,
		/** The order's debit notes: an extra charge on an earlier invoice uses the advance like an invoice (30 Nov). */
		@Optional()
		@Inject(DEBIT_NOTE_REPOSITORY)
		private readonly debitNotes: Pick<DebitNoteRepository, 'listForOrder'> | null = null,
		/** Brief 26 revision 9 (F7): where a payment taken by a Settings › Payment methods row lands. */
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<PaymentMethodsService, 'landingFor'> | null = null,
		/** Brief "Gift cards" (7 Dec 2026): a card sold on an order takes its money out of the order's advance. */
		@Optional()
		@Inject(GIFT_CARD_REPOSITORY)
		private readonly giftCards: Pick<GiftCardRepository, 'cardsForOrder'> | null = null,
		/** Order to Invoice brief, picture 4: the held money an order passed on to a new order of the buyer. */
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'findById'> | null = null,
		/**
		 * NB-16: which GST registration a place falls under (the one rule the returns use). Without it (a unit test
		 * built by hand) there is no home registration, and a place falls under its own link only.
		 */
		@Optional()
		@Inject(GstLocations)
		private readonly gstPlaces: Pick<GstLocations, 'home'> | null = null,
	) {}

	/**
	 * Brief 26 revision 8 (owner, 30 Nov 2026): a gateway's money waits in its own clearing once the gateway has a bank
	 * to pay into, the ledger made the first time it is needed. Null for a gateway set up before that, whose money still
	 * lands where Where money lands puts gateway money.
	 */
	async gatewayClearing(gateway: PaymentGatewayId, by: string | null): Promise<LedgerRef | null> {
		const routing = PaymentRoutingSettings.parse((await this.site?.get('payments.routing')) ?? {});
		if (!routing.paysInto[gateway].length) return null;
		const { role, name } = GATEWAY_CLEARING[gateway];
		// Revision 9 (F7): in Money on its way to the bank once the books have it; else in Current assets, as before.
		try {
			return { id: await this.ledger.ensureRoleLedger(role, name, 'money_on_its_way', by) };
		} catch {
			return { id: await this.ledger.ensureRoleLedger(role, name, 'current_assets', by) };
		}
	}

	/**
	 * Where a gateway's money waits, for what it takes back out (a refund it makes): its own clearing, else where Where
	 * money lands puts gateway money, as its payments land (audit A-10). A payment that names no gateway: there too.
	 */
	async gatewayMoney(gateway: PaymentGatewayId | undefined, by: string | null): Promise<LedgerRef> {
		const own = gateway ? await this.gatewayClearing(gateway, by) : null;
		return own ?? (receiptLanding('gateway', await this.landing.get()) as LedgerRef);
	}

	/** A rule reading "Where money lands"; a missing bank account refuses the step in words. */
	private async lands<T>(pick: (landing: MoneyLanding) => T): Promise<T> {
		const landing = await this.landing.get();
		try {
			return pick(landing);
		} catch (error) {
			throw new BadRequestException(accountsRefusal((error as Error).message));
		}
	}

	/** Purchases and supplier money sit with the stock location (the online warehouse). */
	private async stockLocation(): Promise<string> {
		const id = defaultStockLocation(await this.locations.list());
		if (!id) throw new BadRequestException(accountsRefusal('books_need_a_location'));
		return id;
	}

	/**
	 * A document's own location (brief "Locations, refunds and money from abroad" §1, 2026-12-07: a purchase entry's
	 * Received at, a return's Sent from, a stock adjustment's place); one made before that sits with the stock location.
	 */
	private async placeOf(locationId: string | null | undefined): Promise<string> {
		return locationId ?? (await this.stockLocation());
	}

	private post(
		rows: readonly MoneyRow[],
		at: Posting,
		locationId: string,
		context: TransactionContext,
		by: string | null,
	) {
		return this.ledger.post(
			{
				date: at.date,
				narration: at.narration,
				source: at.source,
				idempotencyKey: at.key,
				lines: rows.map((row) => ({ ...row, locationId })),
				...(at.yearEndAdjustment ? { yearEndAdjustment: true } : {}),
				...(at.automatic ? { late: 'automatic' as const } : at.bookOn ? { late: { bookOn: at.bookOn } } : {}),
				...(at.mayPostWhenClosed ? { mayPostWhenClosed: true } : {}),
				...(at.stamp ? { stamp: at.stamp, about: { party: at.party } } : {}),
			},
			context,
			by,
		);
	}

	/**
	 * A-27 (second-pass review): the day an input tax reversal found from `fromDay` to `toDay` is dated: the first GST
	 * month from `fromDay`'s whose return for the location's GSTIN is not filed and whose purchases are open; that month's
	 * last day, `fromDay` itself in its own month, or `toDay` in its month. Never a filed month.
	 */
	async inputTaxDay(fromDay: string, toDay: string, locationId: string | null): Promise<string> {
		const place = await this.placeOf(locationId);
		// NB-16: the registration the place falls under by the one rule, not the place's own link.
		const location = (await this.locations.list()).find((l) => l.id === place);
		const home = (await this.gstPlaces?.home()) ?? null;
		const registration = location ? registrationOfLocation(location, home) : null;
		const month = firstOpenGstMonth(
			fromDay.slice(0, 7),
			toDay.slice(0, 7),
			await this.ledger.closedForInputTax(registration),
		);
		if (!month || month === toDay.slice(0, 7)) return toDay;
		return month === fromDay.slice(0, 7) ? fromDay : monthEnd(month);
	}

	/** Whether documents post to the books now (they do once the books are set up, Settings › Company). */
	willPost(): Promise<boolean> {
		return this.templates.booksSetUp();
	}

	/**
	 * Accounts brief D5: a posted stock adjustment in one journal voucher (posting rules, "Stock lost, damaged and written
	 * off"): its value between stock loss and stock in hand, and for a write-off for a loss reason its input tax taken
	 * back (s.17(5)(h), D9). Returns the voucher's number and the tax reversed; nothing before the books are set up.
	 */
	async stockAdjusted(
		adjustment: {
			id: string;
			number: string;
			action: 'remove' | 'add';
			outcome: AdjustmentOutcome | null | undefined;
			reasonCode: InventoryReasonCode | null;
			valueINR: number;
			/** The input tax on the pieces, at the rates they came in at (audit R-04). */
			inputTaxINR: number;
			at: string;
			/** Where the stock changed (§1); left out, the stock location. */
			locationId?: string | null;
			/** The person waiting on it may post into a month closed for staff (`mayPostWhenClosed`). */
			mayPostWhenClosed?: boolean;
		},
		context: TransactionContext,
		by: string | null,
		/**
		 * A-27: a count's differences booked to the closing year: the stock voucher a year-end adjustment, and the input
		 * tax taken back as a voucher of its own on `inputTaxOn` (the first open GST month, never a filed one), naming
		 * the count (`inputTaxNote`).
		 */
		yearEnd?: { yearEndAdjustment: boolean; inputTaxOn: string; inputTaxNote: string },
	): Promise<{ journalNumber: string | null; itcINR: number | null }> {
		if (!(await this.templates.booksSetUp())) return { journalNumber: null, itcINR: null };
		const itcINR = reversesInputTax(adjustment.action, adjustment.outcome, adjustment.reasonCode)
			? adjustment.inputTaxINR
			: null;
		const asRows = (rows: readonly { role: string; debitPaise?: number; creditPaise?: number }[]) =>
			rows.map(({ role, ...amounts }) => ({ ledger: { role }, ...amounts }));
		const stockRows = asRows(stockAdjustmentPosting(adjustment.action, adjustment.valueINR));
		const taxRows = asRows(inputTaxReversalPosting(itcINR ?? 0));
		const rows = yearEnd ? stockRows : [...stockRows, ...taxRows];
		const place = await this.placeOf(adjustment.locationId);
		let journalNumber: string | null = null;
		if (rows.length)
			journalNumber = (
				await this.post(
					rows,
					{
						date: istDay(new Date(adjustment.at)),
						narration: `Stock adjustment ${adjustment.number}${itcINR && !yearEnd ? '; input tax reversed, s.17(5)(h)' : ''}`,
						source: { type: 'stockAdjustment', id: adjustment.id, number: adjustment.number },
						key: `stockAdjustment:${adjustment.id}`,
						yearEndAdjustment: yearEnd?.yearEndAdjustment,
						mayPostWhenClosed: adjustment.mayPostWhenClosed,
					},
					place,
					context,
					by,
				)
			).number;
		if (yearEnd && taxRows.length) {
			// The purchases part: a GST return filed for the month refuses it, so it is never booked into one.
			const voucher = await this.post(
				taxRows,
				{
					date: yearEnd.inputTaxOn,
					narration: `Input tax reversed on stock short at ${yearEnd.inputTaxNote} (adjustment ${adjustment.number}), s.17(5)(h)`,
					source: { type: 'purchaseItcReversal', id: adjustment.id, number: adjustment.number },
					key: `stockAdjustment:${adjustment.id}:itc`,
				},
				place,
				context,
				by,
			);
			journalNumber ??= voucher.number;
		}
		return { journalNumber, itcINR };
	}

	/** E3 Reverse: the adjustment's voucher reversed on the day (nothing when it never posted). */
	async stockAdjustmentReversed(
		adjustment: { id: string; number: string; reversalId: string; reversalNumber: string; at: string },
		context: TransactionContext,
		by: string | null,
	) {
		const voucher = await this.reverse(
			`stockAdjustment:${adjustment.id}`,
			{
				date: istDay(new Date(adjustment.at)),
				narration: `Stock adjustment ${adjustment.number} reversed by ${adjustment.reversalNumber}`,
				key: `stockAdjustment:${adjustment.id}:reversed`,
			},
			context,
			by,
		);
		return voucher?.number ?? null;
	}

	/**
	 * The opposite of what a document posted, once; nothing when it never posted (saved before the books took it).
	 * C5-1: through the ledger's linked reversal (`reverseByKey`), so the reversing voucher names the one it undoes,
	 * the original is marked reversed, and neither this undo nor any other can turn the same voucher round twice.
	 */
	private reverse(
		originalKey: string,
		at: Pick<Posting, 'date' | 'narration' | 'key'>,
		context: TransactionContext,
		by: string | null,
	) {
		return this.ledger.reverseByKey(
			originalKey,
			{ date: at.date, reason: at.narration, idempotencyKey: at.key },
			context,
			by,
		);
	}

	/* ---------------------------------------------------------------- purchases */

	/**
	 * Purchases › Post: stock and input tax against the supplier (input tax that can't be claimed goes into stock), on
	 * the day the goods were received: a bill entered weeks later still belongs to the month the stock came in.
	 */
	async purchaseEntryPosted(
		entry: PurchaseEntry,
		context: TransactionContext,
		by: string | null,
		/**
		 * The late-document rule: whether the person posting may post into a month closed for staff, and the first open
		 * day they accepted when the goods-received month is shut (the entry and its stock keep their true dates).
		 */
		how: { mayPostWhenClosed?: boolean; bookOn?: string | null; stamp?: DateStamp | null } = {},
	) {
		if (!(await this.templates.booksSetUp())) return null;
		return this.post(
			purchaseEntryPosting(billTotals(entry.totals, entry.itcClaimable)),
			{
				date: entry.goodsReceivedOn,
				narration: `Purchase entry ${entry.number} · ${entry.supplierName}, bill ${entry.billNumber}`,
				source: { type: 'purchaseEntry', id: entry.id, number: entry.number },
				key: `purchaseEntry:${entry.id}`,
				mayPostWhenClosed: !!how.mayPostWhenClosed,
				bookOn: how.bookOn ?? null,
				stamp: how.stamp ?? null,
				party: entry.supplierName,
			},
			await this.placeOf(entry.locationId),
			context,
			by,
		);
	}

	/**
	 * A posted entry voided: its posting reversed, dated the day it is voided. Its credit already written off as
	 * time-barred (s.16(4)) went out once by that journal, and goes out again with the entry: the write-off is reversed
	 * too.
	 */
	async purchaseEntryVoided(entry: PurchaseEntry, context: TransactionContext, by: string | null) {
		if (!(await this.templates.booksSetUp())) return null;
		const at = {
			date: istDay(entry.voidedAt ?? new Date()),
			narration: `Purchase entry ${entry.number} voided`,
		};
		const writeOff = lapsedCreditKey('purchase', entry.id);
		await this.reverse(writeOff, { ...at, key: `${writeOff}:void` }, context, by);
		return this.reverse(`purchaseEntry:${entry.id}`, { ...at, key: `purchaseEntry:${entry.id}:void` }, context, by);
	}

	/**
	 * A bill whose goods a stock count had already, as pieces found over (developer, 26 Dec 2026): the gain the count
	 * booked on them is turned back on the count's own day, and what those already sold cost more or less by the bill
	 * goes to the cost of goods sold today. One entry of each for all the count's items on the bill. The late-document
	 * rule moves the first off a shut month by itself (the poster has accepted the bill's own day already), unless the
	 * count was booked to a closing year still open and the poster may post there. An item whose count never reached the
	 * books, or stands reversed there, has nothing to turn back.
	 */
	async countGainTurnedBack(
		bill: { id: string; number: string },
		count: { id: string; number: string; on: string; yearEnd: boolean; locationId: string | null },
		items: readonly { variantId: string; gainINR: number; costINR: number }[],
		today: string,
		context: TransactionContext,
		by: string | null,
		mayPostWhenClosed: boolean,
	): Promise<void> {
		if (!(await this.templates.booksSetUp())) return;
		let gainINR = 0;
		let costINR = 0;
		for (const item of items) {
			const booked = await this.ledger.voucherByKey(`stockAdjustment:${count.id}:${item.variantId}`, context);
			// Found at no known cost, a count books no gain: only the sold pieces' cost is put right.
			if (item.gainINR && (!booked || booked.reversedById)) continue;
			gainINR += item.gainINR;
			costINR += item.costINR;
		}
		const place = await this.placeOf(count.locationId);
		const source = { type: 'purchaseEntry', id: bill.id, number: bill.number } as const;
		const key = countGainKey(bill.id, count.id);
		const entries = [
			{
				rows: stockAdjustmentPosting('remove', gainINR),
				at: {
					date: count.on,
					narration: `Goods of ${bill.number} were in stock count ${count.number} already: its gain on them turned back`,
					source,
					key,
					...(count.yearEnd && mayPostWhenClosed ? { yearEndAdjustment: true } : { automatic: true }),
				},
			},
			{
				rows: soldCostPosting(costINR),
				at: {
					date: today,
					narration: `Pieces of ${bill.number} sold since stock count ${count.number}, at the bill's cost`,
					source,
					key: `${key}:cost`,
					automatic: true,
				},
			},
		];
		for (const { rows, at } of entries)
			if (rows.length)
				await this.post(
					rows.map(({ role, ...amounts }) => ({ ledger: { role }, ...amounts })),
					{ ...at, mayPostWhenClosed },
					place,
					context,
					by,
				);
	}

	/** The bill voided: what it turned back of a count's gain stands again, dated the day it is voided. */
	async countGainRestored(
		bill: { id: string; number: string | null; voidedOn: string },
		countId: string,
		context: TransactionContext,
		by: string | null,
	): Promise<void> {
		if (!(await this.templates.booksSetUp())) return;
		const gain = countGainKey(bill.id, countId);
		for (const key of [gain, `${gain}:cost`])
			await this.reverse(
				key,
				{ date: bill.voidedOn, narration: `Purchase entry ${bill.number} voided`, key: `${key}:void` },
				context,
				by,
			);
	}

	/**
	 * The bank a supplier's money leaves from or arrives in: the one named, else the only one the books have. Refused for
	 * a ledger that is no bank of the company, and when there are several and none is named. Null before the books are set
	 * up, and while they have no bank and none is named (the posting then says what is missing).
	 */
	async supplierBank(named: string | null | undefined): Promise<string | null> {
		if (!(await this.templates.booksSetUp())) return null;
		const bank = bankMoved(await this.ledger.chart(), named);
		if ('id' in bank) return bank.id;
		if (!named && bank.problem === 'payment_needs_a_bank_ledger') return null;
		throw new BadRequestException(accountsRefusal(bank.problem));
	}

	/**
	 * A supplier paid: their account against the bank or cash the payment names, or what "Where money lands" sets. Paid
	 * before the goods came, it is an advance until then (`billPaymentLines`).
	 */
	async supplierPaid(
		payment: SupplierPayment,
		entry: Pick<PurchaseEntry, 'id' | 'number' | 'supplierName' | 'goodsReceivedOn'>,
		context: TransactionContext,
		by: string | null,
		/**
		 * The late-document rule: whether the person paying may post into a month closed for staff, and the first open
		 * day they accepted when the month the money left in is shut (the payment keeps its own day).
		 */
		how: { mayPostWhenClosed?: boolean; bookOn?: string | null; stamp?: DateStamp | null } = {},
	) {
		if (!(await this.templates.booksSetUp())) return null;
		const from = payment.paidFromLedgerId
			? { id: payment.paidFromLedgerId }
			: await this.lands((landing) => supplierPaymentFrom(payment.mode, landing));
		return this.ledger.post(
			{
				date: payment.paidOn,
				narration: `Payment to ${entry.supplierName} for ${entry.number}`,
				source: { type: 'supplierPayment', id: payment.id, number: entry.number },
				idempotencyKey: `supplierPayment:${payment.id}`,
				...(await billPaymentLines(
					this.ledger,
					{
						key: `purchaseEntry:${entry.id}`,
						day: entry.goodsReceivedOn,
						called: `${entry.number} · ${entry.supplierName}`,
					},
					{ ...payment, from },
					await this.stockLocation(),
					context,
					by,
				)),
				...(how.mayPostWhenClosed ? { mayPostWhenClosed: true } : {}),
				...(how.bookOn ? { late: { bookOn: how.bookOn } } : {}),
				...(how.stamp ? { stamp: how.stamp, about: { party: entry.supplierName } } : {}),
			},
			context,
			by,
		);
	}

	/** A supplier payment reversed (or its voucher cancelled): its posting reversed on that day. */
	async supplierPaymentReversed(payment: SupplierPayment, context: TransactionContext, by: string | null) {
		if (!(await this.templates.booksSetUp())) return null;
		return this.reverse(
			`supplierPayment:${payment.id}`,
			{
				date: istDay(payment.reversedAt ?? new Date()),
				narration: `Payment of ${payment.paidOn} reversed`,
				key: `supplierPayment:${payment.id}:reversed`,
			},
			context,
			by,
		);
	}

	/**
	 * A purchase return sent: the supplier owes its total back, against stock and input tax. The entry's words name the
	 * paper the return was sent on: its Purchase return note, or the Debit note of a return sent before the PR series.
	 */
	async purchaseReturnSent(
		doc: PurchaseReturn,
		itcClaimable: boolean,
		context: TransactionContext,
		by: string | null,
	) {
		if (!(await this.templates.booksSetUp())) return null;
		return this.post(
			purchaseReturnPosting(
				billTotals(
					{
						taxableINR: doc.taxableINR,
						cgstINR: doc.cgstINR,
						sgstINR: doc.sgstINR,
						igstINR: doc.igstINR,
						totalINR: doc.totalINR,
					},
					itcClaimable,
				),
			),
			{
				date: istDay(doc.sentAt ?? new Date()),
				narration: `${RETURN_PAPER_TITLES[returnPaperOf(doc)]} ${doc.number} · ${doc.supplierName}`,
				source: { type: 'purchaseReturn', id: doc.id, number: doc.number },
				key: `purchaseReturn:${doc.id}`,
			},
			await this.placeOf(doc.locationId),
			context,
			by,
		);
	}

	/**
	 * What a goods check kept out and the supplier will not take back, written off. Its cost and the input tax taken back
	 * are entries of their own: GSTR-3B lists the tax as reversed by its source. The numbers of the entries made.
	 */
	async keptOutWrittenOff(
		doc: Omit<PurchaseReturn, 'writeOff'> & {
			writeOff: Pick<NonNullable<PurchaseReturn['writeOff']>, 'id' | 'on'>;
		},
		itcClaimable: boolean,
		context: TransactionContext,
		by: string | null,
		mayPostWhenClosed = false,
	): Promise<string[]> {
		if (!(await this.templates.booksSetUp())) return [];
		const { stock, tax } = keptOutWriteOffPosting(doc, itcClaimable, doc.reason);
		const [stockKey, taxKey] = keptOutWriteOffKeys(doc.id, doc.writeOff.id);
		const place = await this.placeOf(doc.locationId);
		const from = `${doc.purchaseEntryNumber ?? 'the bill'} · ${doc.supplierName}`;
		const numbers: string[] = [];
		for (const { rows, type, key, narration } of [
			{
				rows: stock,
				type: 'purchaseReturn' as const,
				key: stockKey,
				narration: `Not taken back by the supplier, written off: ${from}`,
			},
			{
				rows: tax,
				type: 'purchaseItcReversal' as const,
				key: taxKey,
				narration: `Input tax reversed on goods the supplier did not take back: ${from}, s.17(5)(h)`,
			},
		]) {
			if (!rows.length) continue;
			const voucher = await this.post(
				rows,
				{
					date: doc.writeOff.on,
					narration,
					// No number: the voucher's page then says "written off", not that the return was sent.
					source: { type, id: doc.id, number: null },
					key,
					mayPostWhenClosed,
				},
				place,
				context,
				by,
			);
			numbers.push(voucher.number);
		}
		return numbers;
	}

	/**
	 * A settlement of a debit note. Only a refund moves money (into the bank it names, else the one set); a credit note or
	 * a later bill only clears what the debit note already took off the supplier, and a write-off waits for the bank chunk (B1).
	 */
	async purchaseReturnSettled(
		doc: Pick<PurchaseReturn, 'id' | 'number' | 'supplierName'> & Partial<Pick<PurchaseReturn, 'locationId'>>,
		settlement: PurchaseReturn['settlements'][number],
		context: TransactionContext,
		by: string | null,
		stamp: DateStamp | null = null,
	) {
		if (!(await this.templates.booksSetUp())) return null;
		if (settlement.how !== 'refund') return null;
		const landed = settlement.receivedInLedgerId
			? { id: settlement.receivedInLedgerId }
			: await this.lands(bankLanding);
		return this.post(
			supplierRefundPosting(settlement.amountINR, landed),
			{
				date: settlement.date,
				narration: `Refund from ${doc.supplierName} on debit note ${doc.number}`,
				source: { type: 'purchaseReturn', id: doc.id, number: doc.number },
				key: `purchaseReturn:${doc.id}:refund:${settlement.id}`,
				stamp,
				party: doc.supplierName,
			},
			await this.placeOf(doc.locationId),
			context,
			by,
		);
	}

	/* ---------------------------------------------------------------- receipts */

	/** An order that has a tax invoice is in the customer's debt; before that, money is their advance. */
	private async invoiced(orderId: string): Promise<boolean> {
		return (await this.invoices.listForOrder(orderId)).some((invoice) => invoice.status === 'issued');
	}

	/**
	 * A payment received on an order: where it landed against the customer's advance, or their debt once invoiced. On
	 * account and set off post nothing. A payment the customer made through the gateway is kept even when the books
	 * can't take it; it stays unposted for "Post them" (AP-D2).
	 */
	async paymentReceived(
		payment: OrderPayment,
		order: ReceiptOrder,
		context: TransactionContext,
		by: string | null,
		/**
		 * "Post them" wants every failure back, to list it. A payment a person typed in also says who is waiting on
		 * it: their right to post into a month closed for staff, the first open day they accepted (`bookOn`), and how late
		 * they keyed its day (`stamp`).
		 */
		options: {
			keepCustomerPayment: boolean;
			mayPostWhenClosed?: boolean;
			bookOn?: string | null;
			/** The day typed and how late, with who paid, for the list of late entries. */
			stamp?: DateStamp | null;
			party?: string | null;
		} = {
			keepCustomerPayment: true,
		},
	) {
		if (!(await this.templates.booksSetUp())) return null;
		if (!CAME_IN.has(payment.state)) return null;
		const work = async () => {
			// A counter payment knows where it landed (its cash box, the UPI and card clearing).
			// A gateway's own clearing once it has a bank (revision 8); a payment method row's bank or clearing
			// (revision 9); else Where money lands.
			const own = payment.gateway
				? await this.gatewayClearing(payment.gateway.id, by)
				: ((await this.paymentMethods?.landingFor(payment.methodId, payment.instrumentId, by)) ?? null);
			const landed = payment.ledgerId
				? { id: payment.ledgerId }
				: (own ?? (await this.lands((landing) => receiptLanding(payment.method, landing))));
			if (!landed) return null;
			const locationId = order.shipsFromLocationId ?? (await this.stockLocation());
			const toAdvanceINR = await this.forAdvanceINR(order.id, payment.amountINR);
			// Money from abroad (decision 7): the bank takes what was credited, the charges and their GST, and the gap to
			// the invoice's rupee value is Exchange gain or loss.
			return this.post(
				payment.abroad
					? foreignReceiptPosting({
							figures: remittanceFigures(payment.abroad),
							countsForINR: payment.amountINR,
							toAdvanceINR,
							landed,
						})
					: receiptPosting(payment.amountINR, landed, toAdvanceINR),
				{
					date: payment.receivedOn ?? istDay(payment.recordedAt),
					narration: `Payment received on order ${order.orderNumber}`,
					source: {
						type: 'orderPayment',
						id: payment.id,
						number: payment.receiptNumber ?? order.orderNumber,
					},
					key: `receipt:${payment.id}`,
					// The customer's own payment through the gateway: never refused for a shut month.
					automatic: payment.method === 'gateway',
					mayPostWhenClosed: !!options.mayPostWhenClosed,
					bookOn: options.bookOn ?? null,
					stamp: options.stamp ?? null,
					party: options.party,
				},
				locationId,
				context,
				by,
			);
		};
		// Money through the gateway is the customer's, already paid (checkout or a payment link): kept, never refused.
		if (payment.method !== 'gateway' || !options.keepCustomerPayment) return work();
		return work().catch((error: unknown) => {
			this.logger.warn(`Payment ${payment.id} kept unposted for staff: ${(error as Error).message}`);
			return null;
		});
	}

	/**
	 * Brief "Gift cards" (7 Dec 2026): a card sold on an order. Its money moves from the order's customer advance (where
	 * the receipt put it) to Gift cards outstanding, with no GST: a voucher is not a supply until it is used. Nothing before
	 * the books are set up.
	 */
	async giftCardSold(
		card: { id: string; last4: string; amountINR: number; orderNumber: string },
		locationId: string | null,
		outstanding: LedgerRef,
		context: TransactionContext,
	) {
		if (!(await this.templates.booksSetUp())) return null;
		return this.post(
			giftCardSalePosting(card.amountINR, outstanding),
			{
				date: istDay(new Date()),
				narration: `Gift card ••••${card.last4} sold on order ${card.orderNumber}`,
				source: { type: 'giftCard', id: card.id, number: card.last4 },
				key: `giftCardSale:${card.id}`,
				// Sold as the order's payment lands (a gateway notice): no person to offer a day to.
				automatic: true,
			},
			await this.placeOf(locationId),
			context,
			null,
		);
	}

	/** A sold card given back to its buyer within 7 days: the sale undone, the money back to the order's advance. */
	async giftCardSaleUndone(
		card: { id: string; last4: string; amountINR: number; orderNumber: string },
		locationId: string | null,
		outstanding: LedgerRef,
		context: TransactionContext,
	) {
		if (!(await this.templates.booksSetUp())) return null;
		return this.post(
			giftCardSaleUndonePosting(card.amountINR, outstanding),
			{
				date: istDay(new Date()),
				narration: `Gift card ••••${card.last4} refunded to its buyer, order ${card.orderNumber}`,
				source: { type: 'giftCard', id: card.id, number: card.last4 },
				key: `giftCardSale:${card.id}:undone`,
			},
			await this.placeOf(locationId),
			context,
			null,
		);
	}

	/**
	 * The unused lots whose last day was `day`: Gift cards outstanding to Gift cards lapsed, one journal for each step
	 * that empties lots of that day. The first has the day as its key. More can lapse for a day that has one (money an
	 * unpaid order gave back after the day, more lots than one round takes) and gets a journal of its own, numbered after
	 * the day's others as this step reads them: of two servers that take the same number the key lets one through, and
	 * the other's step runs again. The lots are emptied in this step, so a journal from an earlier one is never the answer.
	 */
	async giftCardsLapsed(day: string, paise: number, outstanding: LedgerRef, context: TransactionContext) {
		if (!(await this.templates.booksSetUp())) return null;
		const source = { type: 'giftCardLapse' as const, id: day, number: day };
		const earlier = (await this.ledger.vouchersOfSource(source.type, day, context)).length;
		const key = earlier ? `giftCardLapse:${day}:${earlier + 1}` : `giftCardLapse:${day}`;
		if (await this.ledger.voucherByKey(key, context)) throw new Error(`gift_card_lapse_key_taken:${key}`);
		const lapsed = {
			id: await this.ledger.ensureRoleLedger('gift_cards_lapsed', 'Gift cards lapsed', 'indirect_incomes', null),
		};
		return this.post(
			giftCardLapsePosting(paise, outstanding, lapsed),
			{
				date: day,
				narration: `Gift cards lapsed on ${day}`,
				source,
				key,
				// The timed job's posting: a lapse day in a shut month is booked on the first open day.
				automatic: true,
			},
			await this.stockLocation(),
			context,
			null,
		);
	}

	/** A received payment voided or failed afterwards: its posting reversed on that day. */
	async paymentUndone(payment: OrderPayment, day: string, context: TransactionContext, by: string | null) {
		if (!(await this.templates.booksSetUp())) return null;
		return this.reverse(
			`receipt:${payment.id}`,
			{
				date: day,
				narration: `Payment received on ${payment.receivedOn ?? istDay(payment.recordedAt)} undone`,
				key: `receipt:${payment.id}:void`,
			},
			context,
			by,
		);
	}

	/** A business's receipt on its customer account: where it landed against what the business owes. */
	async businessReceipt(
		receipt: { id: string; number: string | null; businessName: string },
		input: Pick<BusinessReceiptWrite, 'method' | 'amountINR' | 'receivedOn' | 'methodId' | 'instrumentId'> &
			Partial<Pick<BusinessReceiptWrite, 'tdsDeducted'>>,
		context: TransactionContext,
		by: string | null,
		/**
		 * A-21, A-22: the person's right to post into a month closed for staff, the first open day they accepted, and how
		 * late they keyed its day.
		 */
		how: { mayPostWhenClosed?: boolean; bookOn?: string | null; stamp?: DateStamp | null } = {},
	) {
		if (!(await this.templates.booksSetUp())) return null;
		// Revision 10, H7: TDS the customer deducted settles their orders too; it waits in TDS receivable.
		const tds = input.tdsDeducted
			? tdsDeductedPosting(
					input.tdsDeducted.amountINR,
					await this.ledger.ensureRoleLedger('tds_receivable', 'TDS receivable', 'loans_and_advances', by),
				)
			: [];
		return this.post(
			[...receiptPosting(input.amountINR, await this.receiptLands(input, by), 0), ...tds],
			{
				date: input.receivedOn,
				narration: `Receipt ${receipt.number} · ${receipt.businessName}`,
				source: { type: 'businessReceipt', id: receipt.id, number: receipt.number },
				key: businessReceiptKey(receipt.id),
				mayPostWhenClosed: !!how.mayPostWhenClosed,
				bookOn: how.bookOn ?? null,
				stamp: how.stamp ?? null,
				party: receipt.businessName,
			},
			await this.stockLocation(),
			context,
			by,
		);
	}

	/**
	 * Whether the books take an entry of this day: they are set up, and the day is not from before they start (its
	 * figures are in the opening balances). What they don't take is left for "Post them", which says why.
	 */
	async takesDay(day: string): Promise<boolean> {
		return (await this.templates.booksSetUp()) && !(await this.ledger.beforeBooks(day));
	}

	/** An entry a bounced business receipt leaves on the customer, at the receipt's own place. */
	private async leftByBounce(
		receipt: ReceiptRef,
		entry: { key: string; narration: string; rows: readonly MoneyRow[] },
		{ locationId, ...at }: BounceDay,
		context: TransactionContext,
		by: string | null,
	) {
		const place = locationId ?? (await this.stockLocation());
		return this.ledger.post(
			{
				kind: 'journal',
				narration: entry.narration,
				source: { type: 'businessReceipt', id: receipt.id, number: receipt.number },
				idempotencyKey: entry.key,
				lines: entry.rows.map((row) => ({ ...row, locationId: place })),
				...at,
			},
			context,
			by,
		);
	}

	/**
	 * The TDS a customer deducted from a receipt whose cheque bounced: it stands, so TDS receivable takes it against
	 * them. Booked with the bounce, or by "Post them" when the books took neither the receipt nor its bounce.
	 */
	async bouncedTds(
		receipt: ReceiptRef,
		tdsINR: number,
		at: BounceDay,
		context: TransactionContext,
		by: string | null,
	) {
		return this.leftByBounce(
			receipt,
			{
				key: bouncedTdsKey(receipt.id),
				narration: `TDS deducted on receipt ${receipt.number}, kept after the cheque bounced`,
				rows: tdsDeductedPosting(
					tdsINR,
					await this.ledger.ensureRoleLedger('tds_receivable', 'TDS receivable', 'loans_and_advances', by),
				),
			},
			at,
			context,
			by,
		);
	}

	/**
	 * Where a business receipt's money lands: cash, the bank or clearing of the Payment methods row it was marked against
	 * (revision 9, F7), else Where money lands (refused when no bank is set there).
	 */
	private async receiptLands(
		way: Pick<BusinessReceiptWrite, 'method' | 'methodId' | 'instrumentId'>,
		by: string | null,
	): Promise<LedgerRef> {
		if (way.method === 'cash') return { role: 'cash' };
		const own = await this.paymentMethods?.landingFor(way.methodId, way.instrumentId, by);
		return (
			own ?? (await this.lands((landing) => (way.method === 'upi' ? upiLanding(landing) : bankLanding(landing))))
		);
	}

	/**
	 * A cheque received before the books start and returned since. The opening balances hold it as money in the bank, and
	 * the customer as having paid; the return takes it out of both: Customers against the bank it had landed in.
	 */
	async bouncedOpening(
		receipt: ReceiptRef,
		money: { amountINR: number; returnedOn: string; way: ReceiptWay | null },
		at: BounceDay,
		context: TransactionContext,
		by: string | null,
	) {
		if (!money.way) throw new BadRequestException(accountsRefusal('receipt_method_unknown'));
		const amount = toPaise(money.amountINR);
		return this.leftByBounce(
			receipt,
			{
				key: bouncedMoneyKey(receipt.id),
				narration: `Cheque returned on ${money.returnedOn}, receipt ${receipt.number}: it was in the opening balances`,
				rows: [
					{ ledger: { role: 'debtors_control' }, debitPaise: amount },
					{ ledger: await this.receiptLands(money.way, by), creditPaise: amount },
				],
			},
			at,
			context,
			by,
		);
	}

	/** The bank's charge for a returned cheque, passed on to the customer: Customers against the ledger picked for it. */
	bounceCharge(
		receipt: ReceiptRef,
		charge: { amountINR: number; ledgerId: string; returnedOn: string },
		at: BounceDay,
		context: TransactionContext,
		by: string | null,
	) {
		return this.leftByBounce(
			receipt,
			{
				key: bounceChargeKey(receipt.id),
				narration: `Bank's charge for the cheque returned on ${charge.returnedOn}, receipt ${receipt.number}, to recover`,
				rows: [
					{ ledger: { role: 'debtors_control' }, debitPaise: toPaise(charge.amountINR) },
					{ ledger: { id: charge.ledgerId }, creditPaise: toPaise(charge.amountINR) },
				],
			},
			at,
			context,
			by,
		);
	}

	/**
	 * How much of a payment on an order is the customer's advance; the rest is what they owe, on Customers. Before the
	 * order's tax invoice it is all advance, but for what a payment taken back left owed on the order (`owedAgain`: a
	 * gift card sold with it, or its money passed on to another order). After the invoice it is only what the invoice
	 * took from the advance with no receipt behind it.
	 */
	private async forAdvanceINR(orderId: string, amountINR: number): Promise<number> {
		if (await this.invoiced(orderId)) return this.advanceOwedINR(orderId);
		if (!(await this.payments.listByOrder(orderId)).some(({ state }) => state === 'void')) return amountINR;
		const owedPaise = -balancePaise(await this.movesOf(orderId, 'debtors_control'));
		return Math.max(0, toPaise(amountINR) - Math.max(0, owedPaise)) / 100;
	}

	/** The one ledger playing a role, as an order's money reads it; none (or several) means nothing can be held there. */
	private async moneyLedger(role: 'customer_advances' | 'debtors_control'): Promise<string | null> {
		const chart = await this.ledger.chart();
		try {
			return resolveRole(chart.ledgers, role).id;
		} catch {
			return null;
		}
	}

	/**
	 * An order's standing entries on Customer advances or on Customers. An entry counts while it stands: a receipt voided,
	 * bounced or entered wrongly is reversed, and leaves nothing (core `advanceMoves`).
	 */
	private async movesOf(orderId: string, role: 'customer_advances' | 'debtors_control'): Promise<AdvanceMove[]> {
		const ledgerId = await this.moneyLedger(role);
		if (!ledgerId) return [];
		// One read after the other: this runs inside a posting's transaction, and these reads join its session, which
		// takes one operation at a time (MC-04).
		const ids = (rows: readonly { id: string }[] | undefined) => (rows ?? []).map((row) => row.id);
		return advanceMoves(
			{
				orderId,
				payments: await this.payments.listByOrder(orderId),
				usedOnPaymentIds: ((await this.orders?.findById(orderId))?.moneyLeft?.usedOn ?? []).map(
					(use) => use.paymentId,
				),
				invoiceIds: ids(await this.invoices.listForOrder(orderId)),
				refundIds: ids(await this.refunds.listForOrder(orderId)),
				disputeIds: ids(await this.disputes?.listForOrder(orderId)),
				debitNoteIds: ids(await this.debitNotes?.listForOrder(orderId)),
				giftCardIds: ids(await this.giftCards?.cardsForOrder(orderId)),
			},
			{
				byKey: (key) => this.ledger.voucherByKey(key),
				ofPayment: (paymentId) => this.ledger.vouchersOfSource('orderPayment', paymentId),
			},
			ledgerId,
		);
	}

	/**
	 * An order's Customer advance in the books, in paise: its receipts' credits less what its invoices and refund
	 * vouchers took. Below zero when an invoice took an advance whose receipt was never posted (saved before the books).
	 */
	private async advanceBalancePaise(orderId: string): Promise<number> {
		return balancePaise(await this.movesOf(orderId, 'customer_advances'));
	}

	/** What an order's customer still has as an advance: a tax invoice uses this much of it; the rest is debt. */
	async advanceHeldINR(orderId: string): Promise<number> {
		return Math.max(0, await this.advanceBalancePaise(orderId)) / 100;
	}

	/** What an order's invoices took from the advance with no receipt behind it: a late receipt fills this first. */
	private async advanceOwedINR(orderId: string): Promise<number> {
		return Math.max(0, -(await this.advanceBalancePaise(orderId))) / 100;
	}

	/**
	 * What each payment taken back on an order left on Customer advances that the customer owes, with nothing posted for
	 * it yet, and the day it was taken back on. Empty for an order whose take-backs are right, which is every one made
	 * since `owedAgain` is posted with them: "Post them" reads it for the older ones.
	 */
	async leftOnAdvances(orderId: string): Promise<{ payment: OrderPayment; on: string }[]> {
		const payments = (await this.payments.listByOrder(orderId)).filter(({ state }) => state === 'void');
		if (!payments.length) return [];
		const taken: { payment: OrderPayment; putInPaise: number; reversedOn: string | null }[] = [];
		for (const payment of payments) taken.push({ payment, ...(await this.takenBack(payment)) });
		return takenBackDebts(await this.movesOf(orderId, 'customer_advances'), taken).map(
			({ from: { payment, reversedOn } }) => ({
				payment,
				on: reversedOn ?? payment.voided?.on ?? istDay(new Date(payment.recordedAt)),
			}),
		);
	}

	/**
	 * What a payment taken back had put into its order's advance, and the day its entry was reversed on. One the books
	 * never took (saved before them) had put in all of it, as its order's invoice counted it.
	 */
	private async takenBack(payment: OrderPayment): Promise<{ putInPaise: number; reversedOn: string | null }> {
		const advances = await this.moneyLedger('customer_advances');
		const entry = await this.ledger.voucherByKey(`receipt:${payment.id}`);
		if (!entry || !advances) return { putInPaise: toPaise(payment.amountINR), reversedOn: null };
		const reversal = (await this.ledger.vouchersOfSource('orderPayment', payment.id)).find(
			(voucher) => voucher.reversalOfId === entry.id,
		);
		return {
			putInPaise: Math.max(0, advanceMoved(entry, 'net', advances)),
			reversedOn: reversal?.date ?? null,
		};
	}

	/**
	 * A payment taken back (a cheque bounced, a payment entered wrongly) whose money was already used: the order's advance
	 * is below nothing, and that is no advance. The customer owes the invoice again, so what is short moves to Customers in
	 * the caller's transaction, at the places that used it and from the day it is owed (core `debtLeftByTakeBack`). It
	 * stands for good: the next payment on the order is put against Customers.
	 *
	 * Right with a double press and two copies: each entry has its own key, and the payment is taken back once. Copied
	 * values: the narration names the order and its invoices as they are that day, kept as issued on purpose.
	 */
	async owedAgain(
		payment: Pick<OrderPayment, 'id' | 'orderId' | 'amountINR' | 'receiptNumber'> & Partial<OrderPayment>,
		orderNumber: string,
		on: string,
		context: TransactionContext,
		by: string | null,
		mayPostWhenClosed = false,
	): Promise<JournalVoucher[]> {
		if (!(await this.templates.booksSetUp())) return [];
		const { putInPaise } = await this.takenBack(payment as OrderPayment);
		const owed = debtLeftByTakeBack(await this.movesOf(payment.orderId, 'customer_advances'), on, putInPaise);
		const invoices = (await this.invoices.listForOrder(payment.orderId))
			.filter((invoice) => invoice.status === 'issued')
			.map((invoice) => invoice.number);
		const posted: JournalVoucher[] = [];
		for (const [nth, { date, places }] of owed.entries())
			posted.push(
				await this.ledger.post(
					{
						date,
						narration: `Owed again on order ${orderNumber}${invoices.length ? `, tax invoice ${invoices.join(', ')}` : ''}: a payment on it was taken back`,
						source: {
							type: 'orderPayment',
							id: payment.id,
							number: payment.receiptNumber ?? orderNumber,
						},
						idempotencyKey: owedAgainKey(payment.id, nth + 1),
						lines: places.flatMap(({ locationId, paise }) => [
							{ ledger: { role: 'debtors_control' }, locationId, debitPaise: paise },
							{ ledger: { role: 'customer_advances' }, locationId, creditPaise: paise },
						]),
						// The person accepted the day the payment is taken back on; a later day it is owed from (its
						// invoice's own) whose month is shut moves to the first open day by itself.
						late: 'automatic',
						...(mayPostWhenClosed ? { mayPostWhenClosed: true } : {}),
					},
					context,
					by,
				),
			);
		return posted;
	}
}
