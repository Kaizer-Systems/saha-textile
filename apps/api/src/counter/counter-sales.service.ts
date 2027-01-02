import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	Optional,
} from '@nestjs/common';
import {
	type AdminCartLine,
	type CounterSale,
	type CounterSaleWrite,
	type Customer,
	type Order,
	type OrderAddress,
	type OrderLine,
	type OrderPayment,
	type InvoicePaid,
	type TaxInvoice,
} from '@saha-textile/contracts';
import {
	cashBuyerOf,
	firstMomentOf,
	GST_LAW_SET,
	istDay,
	orderBalance,
	rolesOf,
	type AdminOrderRepository,
	type AuditLogRepository,
	type CashRepository,
	type CustomerRepository,
	type LocationRepository,
	type OrderPaymentRepository,
	type PhoneReadingPort,
	roundMoney,
	type TransactionContext,
	type TransactionManagerPort,
	wholeRupees,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { adminLineConfig } from '../admin-orders/admin-line-snapshot';
import { AdminCartService } from '../admin-orders/admin-cart.service';
import { historyEntry, metaOf } from '../admin-orders/admin-orders.service';
import { OrderStock } from '../admin-orders/order-stock';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CashReceiptLimit } from '../cash/cash-receipt-limit';
import { CashService } from '../cash/cash.service';
import { CommissionEntriesService } from '../commission/commission-entries.service';
import { paidByOf } from '../commission/commission-sale';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CASH_REPOSITORY,
	CUSTOMER_REPOSITORY,
	LOCATION_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PHONE_NUMBERS_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { stamped } from '../date-rules/date-stamp';
import { paperPayment } from '../documents/payment-line';
import { InvoicesService } from '../invoicing/invoices.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService, isOrderNumberClash } from '../orders-setup/document-numbers.service';
import { auditOrdersChange } from '../orders-setup/orders-audit';
import { PaymentMethodsService, type ResolvedPick } from '../payment-methods/payment-methods.service';
import { childLines, setLine, type TreeLine } from '../orders/order-tree';
import { ReturnableAtSale } from '../orders/returnable-at-sale';
import { saleOnLine } from '../orders/sale-on-line';
import { CounterPaperService, type SaleLeaf } from './counter-paper.service';
import { buyerPhoneOf, counterSaleKey, isSameSale } from './counter-repeat';
import { atLeafPrices } from './leaf-prices';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);

/**
 * CGST rule 46: a bill carries the buyer's address when the buyer has a GSTIN, or when its value is at or above the
 * limit for an unregistered buyer (rule 46(e) proviso). The limit is RS-GST data read by the bill's day
 * (`CounterSalesService.buyerAddressLimit`; owner lock 12 Dec 2026); null: no limit in force, so only a GSTIN needs it.
 */
/** Rule 46(e) proviso's limit from RS-GST `b2c_buyer_address_limit` in force on a bill's day, or null with none. */
export async function buyerAddressLimitOn(
	templates: Pick<AccountsTemplatesService, 'ruleOn'>,
	day: string,
): Promise<number | null> {
	const hit = await templates.ruleOn(GST_LAW_SET, 'b2c_buyer_address_limit', day, { testedOn: 'invoice_date' });
	return hit?.entry.limitINR ?? null;
}

export function buyerAddressNeeded(
	gstin: string | null | undefined,
	totalINR: number,
	limitINR: number | null,
): boolean {
	return !!gstin || (limitINR !== null && totalINR >= limitINR);
}

/** A priced cart line as the order tree reads it (as Create order does). */
function treeLine(line: AdminCartLine): TreeLine {
	return {
		id: line.lineId,
		productId: line.productId,
		variationId: line.variationId,
		quantity: line.quantity,
		soldBy: line.soldBy,
		unitPriceINR: line.unitPriceINR,
		sale: line.sale,
		mrpINR: line.mrpINR,
		setHeading: line.setHeading,
		children: line.children,
	};
}

/** The order lines of a priced counter cart, in ₹ (a counter sells in rupees only), held so they can be sold now. */
export function counterLines(lines: readonly AdminCartLine[], at: string, actorId: string | null): OrderLine[] {
	return lines.flatMap((line) => {
		const own = {
			lineId: line.lineId,
			productId: line.productId,
			variationId: line.variationId,
			title: { en: line.title },
			sku: line.sku,
			quantity: line.quantity,
			...adminLineConfig(line),
			imageAssetId: line.imageAssetId ?? null,
			imageUrl: line.imageUrl,
			unitPriceINR: line.unitPriceINR,
			unitPricePaid: line.unitPriceINR,
			lineTotalINR: line.lineTotalINR,
			lineTotalPaid: line.lineTotalINR,
			pricing: {
				...saleOnLine(line.sale, line.unitPriceINR),
				mrpUnitINR: line.mrpINR !== null && line.mrpINR > line.unitPriceINR ? line.mrpINR : null,
				zoneRule: null,
				discounted: false,
				addOnsZonePriced: line.addOnsZonePriced,
			},
			couponINR: 0,
			categoryIds: [],
			held: false,
			addedAt: at,
			addedBy: actorId,
			role: 'product',
			parentLineId: null,
			set: null,
		} as OrderLine;
		const tree = treeLine(line);
		const children = childLines(tree, own, (amount: number) => amount, 0, at).map((row) => ({
			...row,
			addedBy: actorId,
		}));
		return [...setLine(own, tree), ...children];
	});
}

/** The address on a counter bill: the buyer's as typed, else the store's city and State (P1). */
export function counterAddress(
	name: string,
	typed: string,
	store: { address: string; city: string; stateCode: string; pin: string },
): OrderAddress {
	return {
		fullName: name || 'Counter sale',
		line1: typed || store.city || store.address || 'Counter',
		city: store.city || 'Counter',
		gstStateCode: store.stateCode,
		postalCode: store.pin,
		country: 'IN',
		savedAddressId: null,
	} as OrderAddress;
}

/** Revision 9 (F3): a counter payment's method pick, where it lands, and the methods it came from. */
interface CounterPick {
	pick: ResolvedPick;
	ledgerId: string | null;
	methods: Pick<PaymentMethodsService, 'markUsed'>;
}

/** A sale from a paper book: its leaf, the day the screen said the books take it, and the leaf's own rules. */
interface OnPaper {
	paper: CounterPaperService;
	booksOn: string;
	leaf: SaleLeaf;
}

/**
 * Counter mode (accounts brief P1, P2): a store sells over the counter. The sale is priced as Create order prices,
 * handed over at once (status delivered), its stock leaves the store at once, its tax invoice is issued now, and each
 * payment lands where it was taken: cash in the store's day-sheet box (its sheet must be open), UPI and card in the
 * clearing ledger. All of it in one transaction; the cash line arrives on the sheet by itself.
 */
/** How many order numbers a counter sale tries when each is already given. */
const ORDER_NUMBER_TRIES = 5;

@Injectable()
export class CounterSalesService {
	constructor(
		private readonly cart: AdminCartService,
		private readonly stock: OrderStock,
		private readonly invoices: InvoicesService,
		private readonly books: BooksPostingService,
		private readonly ledger: LedgerService,
		private readonly numbers: DocumentNumbersService,
		private readonly templates: AccountsTemplatesService,
		private readonly cash: CashService,
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'create' | 'findById' | 'findByIdempotencyKey'>,
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'save' | 'listByOrder'>,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: Pick<CustomerRepository, 'findByPhone' | 'findById'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(CASH_REPOSITORY) private readonly cashRepo: Pick<CashRepository, 'boxes' | 'openSheet'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(PHONE_NUMBERS_PORT) private readonly phones: PhoneReadingPort,
		/** Brief 26 revision 9 (F3): the counter's methods and machines from Settings › Payment methods. */
		@Optional()
		@Inject(PaymentMethodsService)
		private readonly paymentMethods: Pick<
			PaymentMethodsService,
			'resolve' | 'landingFor' | 'markUsed'
		> | null = null,
		/**
		 * Salesman and commission brief (owner, 23 Dec 2026): every counter bill names one of the shop's own staff, and
		 * earns them commission while Sales commission is on for the business and the shop. Never optional where the app
		 * wires it; a service built without it refuses to sell.
		 */
		@Inject(CommissionEntriesService)
		private readonly commission: Pick<
			CommissionEntriesService,
			'salesmanAt' | 'withCategories' | 'ready' | 'decide' | 'earn'
		> | null = null,
		/**
		 * A-65: the buyer's cash of the day, at every place, against the income-tax limit. The app always wires it (a
		 * missing provider stops the start); a service built by hand judges this bill's own cash alone.
		 */
		@Inject(CashReceiptLimit)
		private readonly cashReceipts: Pick<CashReceiptLimit, 'refuseOver'> | null = null,
		/** Whether each line can be returned, as on the day of the sale. Always wired: a missing provider stops the start. */
		@Inject(ReturnableAtSale)
		private readonly returnable: Pick<ReturnableAtSale, 'onLines'> | null = null,
		/**
		 * A sale entered from a paper book (date rules, version 2, pictures 3 and 4). Always wired; a service built by hand
		 * without it refuses a leaf.
		 */
		@Inject(CounterPaperService) private readonly paper: CounterPaperService | null = null,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
	) {}

	/**
	 * F3: each payment's method row and machine or QR code, checked for this store, and the clearing of the level that
	 * holds its bank. Null for a payment sent without a method (the fixed rows): it lands as before.
	 */
	/**
	 * Rule 46(e) proviso: the bill value from which an unregistered buyer's address is needed, from RS-GST
	 * `b2c_buyer_address_limit` in force on the bill's day (the day the law tests it on); null with none in force.
	 */
	buyerAddressLimit(day: string): Promise<number | null> {
		return buyerAddressLimitOn(this.templates, day);
	}

	private async picks(write: CounterSaleWrite, by: string | null): Promise<(CounterPick | null)[]> {
		const methods = this.paymentMethods;
		const out: (CounterPick | null)[] = [];
		for (const pay of write.payments) {
			if (!methods || !pay.methodId) {
				out.push(null);
				continue;
			}
			const pick = await methods.resolve('counter', write.locationId, pay.method, pay.methodId, pay.instrumentId);
			const landing =
				pay.method === 'cash' ? null : await methods.landingFor(pick.methodId, pick.instrumentId, by);
			out.push({ pick, ledgerId: landing?.id ?? null, methods });
		}
		return out;
	}

	/** A counter bill as its sale answered: the order, its tax invoice and its payments. */
	private answerOf(
		order: Order,
		invoice: Pick<TaxInvoice, 'id' | 'number'>,
		payments: readonly OrderPayment[],
		at: Pick<CounterSaleWrite, 'cashHandedINR' | 'print'>,
	): CounterSale {
		const cashINR = round2(payments.filter((p) => p.method === 'cash').reduce((sum, p) => sum + p.amountINR, 0));
		return {
			orderId: order.id,
			orderNumber: order.orderNumber,
			invoiceId: invoice.id,
			invoiceNumber: invoice.number,
			totalINR: order.totalINR,
			changeINR: cashINR > 0 ? Math.max(0, round2(at.cashHandedINR - cashINR)) : 0,
			receiptNumbers: payments.flatMap((p) => (p.receiptNumber ? [p.receiptNumber] : [])),
			print: at.print,
		};
	}

	/** The bill an exchange already made, read again for a repeat of the exchange. */
	async saleOf(orderId: string): Promise<CounterSale> {
		const order = (await this.orders.findById(orderId)) as Order;
		const [invoice] = await this.invoices.listForOrder(orderId);
		// The credit note's own cash paid the bill, so nothing was handed over and there is no change.
		return this.answerOf(order, invoice as TaxInvoice, await this.payments.listByOrder(orderId), {
			cashHandedINR: 0,
			print: 'roll80',
		});
	}

	/**
	 * The bill already made under this write's key, as its first press answered; null when there is none. A bill made
	 * with other items, payments or buyer is refused, naming it: the screen changed after an answer that never came.
	 */
	private async madeBefore(write: CounterSaleWrite): Promise<CounterSale | null> {
		const order = await this.orders.findByIdempotencyKey(counterSaleKey(write.requestKey));
		if (!order) return null;
		// One after the other: a counter sale inside an exchange runs in the exchange's transaction.
		const payments = await this.payments.listByOrder(order.id);
		const invoice = (await this.invoices.listForOrder(order.id))[0] as TaxInvoice;
		if (!isSameSale(write, order, payments, this.phones))
			throw new ConflictException(
				accountsRefusal('counter_sale_already_made', { number: order.orderNumber, invoice: invoice.number }),
			);
		return this.answerOf(order, invoice, payments, write);
	}

	/**
	 * Sells, invoices and takes payment, once for each bill: the key the counter made for the bill is the order's own
	 * (`ONCE_PER`: one order per key), so a second press is answered with the first one's bill before anything is
	 * priced. A press that lost to another at the same moment, for whatever reason (the key, the last piece in the
	 * shop), finds the bill that was made and answers with it.
	 */
	async sell(
		write: CounterSaleWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
		/** The credit note of an exchange this sale is the "going out" half of (P3, P4). */
		exchangeOf: string | null = null,
		/** The part of an exchange's cash that is its credit note's money: it goes round the till, and nobody hands it over. */
		fromCreditINR = 0,
		/** The buyer of an exchange's first bill, whose account the new bill keeps. */
		firstBuyer: Order['buyer'] | null = null,
		/** The exchange's own step: the piece that just came back in it is free to go out again. */
		context?: TransactionContext,
	): Promise<CounterSale> {
		const access = await this.cash.access(principal);
		if (!access.all && !access.locationIds.includes(write.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const made = await this.madeBefore(write);
		if (made) return made;
		try {
			const onPaper = write.paper ? await this.onPaper(write.paper, write.locationId, principal, now) : null;
			return await this.make(write, access.userId, now, exchangeOf, fromCreditINR, firstBuyer, onPaper, context);
		} catch (error) {
			// An exchange's bill is undone with the exchange, which answers its own repeat.
			const first = exchangeOf ? null : await this.madeBefore(write);
			if (first) return first;
			throw error;
		}
	}

	/** The leaf a bill is entered from, once it may be. */
	private async onPaper(
		paper: NonNullable<CounterSaleWrite['paper']>,
		locationId: string,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<OnPaper> {
		if (!this.paper) throw refuse('paper_book_not_found');
		return {
			paper: this.paper,
			booksOn: paper.booksOn,
			leaf: await this.paper.open(paper, locationId, principal, now),
		};
	}

	private async make(
		write: CounterSaleWrite,
		actorId: string | null,
		now: Date,
		exchangeOf: string | null,
		fromCreditINR: number,
		firstBuyer: Order['buyer'] | null,
		/** The leaf the sale was written on: every rule of the bill is then its day's, never today's. */
		onPaper: OnPaper | null,
		exchange: TransactionContext | undefined,
	): Promise<CounterSale> {
		const leaf = onPaper?.leaf ?? null;
		const today = istDay(now);
		const day = leaf?.day ?? today;
		const store = (await this.locations.list()).find((l) => l.id === write.locationId);
		if (!store?.active) throw refuse('location_unknown');
		// Sold by (S4, the owner's note on R3-2): required on every counter sale, commission on or off, and only one of
		// this shop's own staff on the payroll today.
		if (!this.commission) throw refuse('counter_salesman_needed');
		const commission = this.commission;
		const salesman = await commission.salesmanAt(write.salesmanEmployeeId, write.locationId, day);
		// Part 7 (locations brief §8, approved 7 Dec 2026): a counter sells only what this store holds.
		const priced = await this.cart.price(
			{ buyer: null, currency: 'INR', lines: write.lines.map((l) => ({ ...l, addons: [] })) },
			now,
			write.locationId,
			!!leaf,
			exchange,
		);
		// A leaf's pieces left the shop on its day: what stock says today stops nothing, and what is missing comes in first.
		for (const { problem, sku } of priced.lines)
			if (problem && problem !== 'limited' && !(leaf && problem === 'out_of_stock'))
				throw refuse(`counter_line_problem:${problem}:${sku}`);
		const at = now.toISOString();
		const cartRows = counterLines(priced.lines, at, actorId);
		// The contract gives every line of a leaf its own price.
		const rows = leaf
			? atLeafPrices(
					cartRows,
					priced.lines,
					write.lines.map((line) => line.priceINR as number),
				)
			: cartRows;
		// The whole-rupee rule (owner, 19 Dec 2026): what the counter takes is a whole rupee, half up; the paise are
		// the tax invoice's own Round off, posted to Rounding off with it.
		const goodsINR = round2(leaf ? rows.reduce((sum, row) => sum + row.lineTotalINR, 0) : priced.subtotalINR);
		const { totalINR } = wholeRupees(goodsINR);
		if (Math.abs(totalINR - write.expectedTotalINR) > 0.005)
			throw new ConflictException(accountsRefusal('counter_price_changed'));
		const paidINR = round2(write.payments.reduce((sum, p) => sum + p.amountINR, 0));
		if (Math.abs(paidINR - totalINR) > 0.005) throw refuse('counter_payments_dont_add_up');
		await onPaper?.paper.refuseBusiness(onPaper.leaf, write.buyer.gstin);
		const addressLimit = await this.buyerAddressLimit(day);
		// The refusal carries the limit in force (rule data), so the screen's words never spell a figure of their own;
		// none is sent when no limit is in force and only the GSTIN asks for the address.
		if (buyerAddressNeeded(write.buyer.gstin, totalINR, addressLimit) && !write.buyer.address)
			throw new BadRequestException(
				accountsRefusal(
					'counter_address_needed',
					addressLimit === null ? undefined : { limitINR: addressLimit },
				),
			);
		const phone = buyerPhoneOf(this.phones, write.buyer.phone);
		// A phone typed at the till is a number or it is refused. One that was not typed here stops no sale and is kept as
		// it stands: a business's, from its own record, and an exchange's, from the first bill.
		if (phone.mobileAsTyped && !write.buyer.gstin && !exchangeOf)
			throw new BadRequestException(accountsRefusal('counter_phone_unreadable', { phone: write.buyer.phone }));
		const cashINR = round2(
			write.payments.filter((p) => p.method === 'cash').reduce((sum, p) => sum + p.amountINR, 0),
		);
		/** A-65: cash the buyer hands over now, which is what the income-tax limit is about. */
		const receivedINR = Math.max(0, round2(cashINR - fromCreditINR));
		const cashLimit = await this.templates.limitOn('cash_receipt_one_person', day);
		if (cashLimit !== null && receivedINR >= cashLimit)
			throw new BadRequestException(accountsRefusal('cash_receipt_over_limit', { limitINR: cashLimit }));
		// What a leaf's buyer handed over, and the change, stayed on that day.
		if (!leaf && cashINR > 0 && write.cashHandedINR < cashINR) throw refuse('cash_handed_short');
		// A leaf of today is paid into today's open sheet, as any bill is; an earlier one's cash is its own day's.
		const tillOf = () =>
			onPaper && day < today ? onPaper.paper.till(write.locationId, day) : this.openTill(write.locationId);
		const tillLedger = cashINR > 0 ? await tillOf() : null;
		const picks = await this.picks(write, actorId);
		const chart = await this.ledger.chart();
		const clearing = chart.ledgers.find((l) => l.active && rolesOf(l).includes('upi_card_clearing'))?.id ?? null;
		// The shared UPI and card clearing is needed only by a payment whose method row holds no clearing of its own.
		if (write.payments.some((p, i) => p.method !== 'cash' && !picks[i]?.ledgerId) && !clearing)
			throw refuse('voucher_problem:role_not_mapped:upi_card_clearing');
		const customer = await this.accountOf(write.buyer.phone, firstBuyer);
		const sold = await commission.withCategories(rows);
		const lines = (await this.returnable?.onLines(sold)) ?? sold;
		// The commission ledgers are made at first use, before the sale's transaction.
		const commissionLedgers = await commission.ready(actorId);
		const address = counterAddress(write.buyer.name, write.buyer.address, store);
		const soldPieces = onPaper ? await onPaper.paper.piecesOf(lines) : [];
		const moneyBooksOn = onPaper ? await onPaper.paper.moneyBooksOn(onPaper.leaf, now) : null;
		// A sale entered on a later day keeps the day it was made, as an order keyed later does.
		const orderedOn = day === today ? null : day;
		const createdAt = orderedOn ? firstMomentOf(orderedOn) : at;
		const base: Omit<Order, 'id' | 'orderNumber'> = {
			userId: customer?.id ?? null,
			currency: 'INR',
			lines,
			subtotalINR: goodsINR,
			subtotalPaid: goodsINR,
			shipping: {
				value: 0,
				currency: 'INR',
				chargeINR: 0,
				zone: 'domestic',
				deliveryCountry: 'IN',
				trace: ['counter'],
				ruleSets: [],
				pending: false,
				pieces: [],
			},
			promotionsApplied: [],
			totalINR,
			totalPaid: totalINR,
			status: 'delivered',
			statusTimeline: [{ status: 'delivered', at: createdAt }],
			channel: 'counter',
			createdBy: actorId,
			buyer: {
				kind: 'person',
				customerId: customer?.id ?? null,
				businessId: null,
				name: write.buyer.name || customer?.displayName || 'Counter sale',
				businessName: null,
				email: customer?.email ?? null,
				...phone,
				gstin: write.buyer.gstin || null,
				taxId: null,
			},
			addresses: {
				billing: address,
				delivery: address,
				billingSameAsDelivery: true,
				addressInIndia: null,
				invoice: { source: 'none', address: null, needed: false, addedBy: null, confirmedHow: null, at: null },
			},
			currencyRecord: {
				code: 'INR',
				rateFromINR: 1,
				inrPerUnit: 1,
				source: 'home',
				rateSetAt: null,
				markupPercent: 0,
				pricedAt: at,
			},
			zone: null,
			coupons: [],
			// The payments themselves are saved below, in the same step: they come to the total, or the sale was refused above.
			balance: orderBalance({
				lineTotalsINR: lines.map((line) => line.lineTotalINR),
				couponINR: 0,
				shippingINR: 0,
				payments: write.payments.map(({ amountINR }) => ({ amountINR, state: 'received' })),
				wholeRupees: true,
			}),
			wholeRupees: true,
			paymentStatus: 'paid',
			placedWith: 'manual',
			openedAt: null,
			closedAt: null,
			eInvoice: null,
			eWayBill: null,
			packTicks: [],
			parcelState: null,
			history: [
				historyEntry({ id: actorId, name: null }, at, 'created', {
					comment: null,
					detail: {
						...(exchangeOf ? { counter: 'exchange', creditNoteId: exchangeOf } : { counter: 'sold' }),
						...(leaf ? { paperBookId: leaf.book.id, paperLeaf: leaf.leaf } : {}),
					},
				}),
			],
			revision: 0,
			...(orderedOn ? { orderedOn } : {}),
			createdAt,
			updatedAt: at,
			shipsFromLocationId: write.locationId,
		};
		// The payments saved below come to the total, or the sale was refused above, so the bill is paid in full.
		const paidAtCounter: InvoicePaid = {
			payments: write.payments.map(({ method, amountINR, reference }, i) =>
				paperPayment({
					method,
					amountINR,
					currency: 'INR',
					amount: amountINR,
					reference: reference || null,
					methodName: picks[i]?.pick.methodName,
				}),
			),
			dueINR: 0,
		};
		const sell = async (context: TransactionContext) => {
			// A-65: this bill's cash beside the same buyer's other cash today, added up in the sale's own transaction.
			await this.cashReceipts?.refuseOver({ day, buyer: cashBuyerOf(base), cashINR: receivedINR }, context);
			const orderNumber = await this.numbers.orderNumber(context, now, day);
			// Whether commission is worked out for this bill is read inside the transaction, never before it.
			const decision = await commission.decide(salesman, write.locationId, context);
			let order: Order = {
				...base,
				id: `ord_${randomUUID()}`,
				orderNumber,
				// Copied values, kept as issued on purpose: the bill keeps its salesman's name and employee code of the sale
				// day, and whether commission was on, so a later rename, transfer or switch never changes a bill.
				salesman: {
					employeeId: salesman.id,
					name: salesman.name,
					code: salesman.code,
					commissionOn: decision.on,
				},
			};
			// Read in the sale's own transaction: what is missing now is what comes in, and the day is judged with it.
			const books = onPaper ? await onPaper.paper.booksFor(onPaper.leaf, soldPieces, now, context) : null;
			if (onPaper && books) {
				onPaper.paper.agreed(books, onPaper.booksOn);
				await onPaper.paper.bringIn(onPaper.leaf, books, onPaper.booksOn, actorId, context, now);
			}
			// §8: the pieces are taken at the store, and only while the store itself holds them free. A leaf's pieces are
			// gone already: a store that shows too few is short, and says so on the Worklist.
			await this.stock.reserve(order, order.lines, actorId, context, at, { guardLocation: !onPaper });
			order = { ...order, lines: order.lines.map((line) => ({ ...line, held: line.role !== 'bundle' })) };
			// The pieces leave at once, costed from the oldest layers; the invoice posts that cost (found by the full
			// accounts run: without it the counter sale booked no cost of goods and left the stock in the books).
			const costs = await this.stock.sell(order, order.lines, actorId, context, at, onPaper?.booksOn);
			order = {
				...order,
				lines: order.lines.map((line) => ({
					...line,
					held: false,
					unitCostINR: (line.lineId ? costs.get(line.lineId) : undefined) ?? line.unitCostINR ?? null,
				})),
			};
			const saved = await this.orders.create(order, counterSaleKey(write.requestKey), context, metaOf(order));
			const invoice = await this.invoices.issueAtCounter(
				saved,
				actorId,
				at,
				context,
				onPaper && books
					? await onPaper.paper.invoiceOf(onPaper.leaf, books, onPaper.booksOn, context, now)
					: null,
				async () => paidAtCounter,
			);
			if (onPaper && books)
				await onPaper.paper.entered(
					onPaper.leaf,
					books,
					{ orderId: saved.id, orderNumber, invoiceId: invoice.id, reportedIn: invoice.reportedIn },
					actorId,
					at,
					context,
				);
			// Who keyed it and when, beside the day it was made: the row is this moment's own.
			if (leaf?.stamp && this.audit)
				await auditOrdersChange(
					this.audit,
					actorId,
					'order.ordered_on',
					'order',
					saved.id,
					stamped({ orderNumber }, leaf.stamp),
					context,
				);
			// S6: commission is earned on the bill, in the sale's own transaction (nothing while it is off).
			await commission.earn(
				{
					order: saved,
					invoice,
					salesman,
					decision,
					paidBy: paidByOf(write.payments.map((pay) => pay.method)),
					at,
					by: actorId,
					ledgers: commissionLedgers,
				},
				context,
			);
			const taken: OrderPayment[] = [];
			for (const [i, pay] of write.payments.entries()) {
				const picked = picks[i];
				const paymentId = `pay_${randomUUID()}`;
				// N4: money taken at the counter as its bill is made is received against that bill, so a money receipt
				// (core `MONEY_PAPERS`), not the GST receipt voucher an advance takes.
				// A leaf is the receipt its customer has: no paper is made out again, so no number is taken.
				const receiptNumber = onPaper
					? null
					: await this.numbers.issue(
							{ money: 'counterSale' },
							{
								date: now,
								locationId: write.locationId,
								holder: { kind: 'payment', id: paymentId },
								by: actorId,
							},
							context,
						);
				const payment = {
					id: paymentId,
					orderId: saved.id,
					method: pay.method,
					state: 'received',
					amountINR: pay.amountINR,
					currency: 'INR',
					amount: pay.amountINR,
					reference: pay.reference || null,
					gateway: null,
					paypal: null,
					collector: null,
					collectedBy: null,
					receivedOn: day,
					receiptNumber,
					ledgerId: pay.method === 'cash' ? tillLedger : (picked?.ledgerId ?? clearing),
					note: null,
					proofMediaId: null,
					...(picked
						? {
								methodId: picked.pick.methodId,
								instrumentId: picked.pick.instrumentId,
								methodName: picked.pick.methodName,
								instrumentName: picked.pick.instrumentName,
							}
						: {}),
					// Revision 11: a counter payment is taken at the counter's store (K7 groups the day-end by it).
					placeLocationId: write.locationId,
					placeName: store.name,
					recordedBy: actorId,
					recordedAt: at,
				} as OrderPayment;
				await this.payments.save(payment, context);
				taken.push(payment);
				if (picked)
					await this.paymentMethods?.markUsed([picked.pick.methodId, picked.pick.instrumentId], context);
				await this.books.paymentReceived(payment, saved, context, actorId, {
					keepCustomerPayment: false,
					// A leaf's money is what Accounts › Keyed late lists of it, once for each way it was paid: its entry says the
					// day and how late it was keyed.
					...(leaf
						? {
								bookOn: moneyBooksOn,
								mayPostWhenClosed: leaf.mayPostWhenClosed,
								stamp: leaf.stamp,
								party: saved.buyer?.name,
							}
						: {}),
				});
			}
			return this.answerOf(saved, invoice, taken, write);
		};
		// B-24: an order number that is already given does not stop the sale. The whole sale was undone with its
		// transaction, so the number is skipped and the sale made again with the next one (an order number is not a
		// GST series, so it may skip); every paper of the sale is numbered in the try that is kept.
		for (let attempt = 1; ; attempt += 1) {
			try {
				return await this.tx.withTransaction(sell);
			} catch (error) {
				if (!isOrderNumberClash(error) || attempt === ORDER_NUMBER_TRIES)
					throw onPaper ? await onPaper.paper.refusal(error, onPaper.leaf) : error;
				await this.numbers.skipOrderNumber(now, day);
			}
		}
	}

	/**
	 * The account a bill is linked to: the one that has the phone typed at the counter, found as at sign-in by the number
	 * read from it, or, for an exchange, the first bill's own, while it is still there.
	 */
	private async accountOf(phone: string, firstBuyer: Order['buyer'] | null): Promise<Customer | null> {
		if (!firstBuyer) return phone ? this.customers.findByPhone(this.phones.numberOf(phone) ?? phone, phone) : null;
		const account = firstBuyer.customerId ? await this.customers.findById(firstBuyer.customerId) : null;
		return account?.status === 'deleted' ? null : account;
	}

	/** The store's day-sheet box with its sheet open: where counter cash lands. */
	async openTill(locationId: string): Promise<string> {
		const boxes = (await this.cashRepo.boxes()).filter(
			(b) => b.active && b.locationId === locationId && b.kind === 'day_sheet',
		);
		for (const box of boxes) if (await this.cashRepo.openSheet(box.id)) return box.ledgerId;
		throw new ConflictException(accountsRefusal('cash_sheet_not_open'));
	}
}
