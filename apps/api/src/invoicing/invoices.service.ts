import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type GstRegistration,
	type InvoiceCheck,
	mainCategoryId,
	type Order,
	type OrderLine,
	type OrderTaxInvoice,
	type Product,
	TaxInvoice,
	type TaxInvoiceAccounting,
} from '@saha-textile/contracts';
import {
	invoiceBuyerName,
	invoicedPieces,
	buildInvoiceLines,
	type BusinessRepository,
	type CategoryRepository,
	type CompanyRepository,
	countryAbroad,
	decideInvoiceAddress,
	defaultStockLocation,
	exportDetails,
	exportOn,
	gstStateCodeOf,
	gstStateName,
	hsnSoldUnder,
	type InvoiceLineInput,
	invoiceDueOn,
	isExport,
	invoicePosting,
	istDay,
	termsOn,
	type LocationRepository,
	OUTSIDE_INDIA_STATE,
	type ProductRepository,
	type ProductVariantRepository,
	type ShippingRuleRepository,
	type ShopDetailsRepository,
	type TaxInvoiceRepository,
	type TransactionContext,
	type TransactionManagerPort,
	rolesOf,
	runningInvoiceTotals,
	undecidedLines,
} from '@saha-textile/core-domain';

import {
	BUSINESS_REPOSITORY,
	CATEGORY_REPOSITORY,
	COMPANY_REPOSITORY,
	LOCATION_REPOSITORY,
	PRODUCT_REPOSITORY,
	PRODUCT_VARIANT_REPOSITORY,
	SHIPPING_RULE_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { DEFAULT_SHIPPING_SETTINGS } from '../shipping/shipping-admin.service';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { hsnRates } from '../gst/gst-law-entries';
import { GstLocations } from '../gst/gst-locations';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { AccountHoldService, onAccountBusiness } from './account-hold.service';

export interface DispatchInput {
	order: Order;
	shipmentId: string;
	/** The lines in this parcel. */
	lineIds: readonly string[];
	actorId: string | null;
	at: string;
	/** Q1 (developer, 30 Nov): a split's extra delivery charge, billed with the parcel sent separately. */
	extraDeliveryINR?: number;
	/**
	 * OS-05: the lines this parcel sells and invoices as it leaves (the older way, for lines never listed on a stock-out
	 * note). Left out: every line of the parcel not on an invoice yet, as before stock-out notes.
	 */
	sellNow?: readonly string[];
}

/**
 * Part of a line, for an invoice of only its good pieces: its quantity, and its money shared by quantity to the paisa.
 * The whole line comes back as it is.
 */
export function partOf<T extends Pick<OrderLine, 'quantity' | 'lineTotalINR' | 'lineTotalPaid' | 'couponINR'>>(
	line: T,
	quantity: number,
): T {
	if (quantity >= line.quantity) return line;
	const share = (value: number) => Math.round((value * 100 * quantity) / line.quantity) / 100;
	// What these pieces come to after their coupon share is the line less the share of the pieces that stay behind, to
	// the paisa as the order money rule takes left-out pieces off (`orderMoney`): the invoice then bills exactly what the
	// order still asks for the line.
	const paise = (value: number) => Math.round(value * 100);
	const whole = paise(line.lineTotalINR) - paise(line.couponINR);
	const behind = Math.round((whole * (line.quantity - quantity)) / line.quantity);
	const couponINR = share(line.couponINR);
	return {
		...line,
		quantity,
		lineTotalINR: (whole - behind + paise(couponINR)) / 100,
		lineTotalPaid: share(line.lineTotalPaid),
		couponINR,
	};
}

/**
 * Tax invoices issued when goods leave (accounts brief D1, D3; owner-approved 2026-11-23). With Settings ›
 * Features › Tax invoices at dispatch on, Shipped issues the parcel's invoice in its own transaction: numbered per
 * GSTIN, HSN and GST on every line at today's rates (marked "rates wait for the CA"), and posted to the books.
 * Since the Order to Invoice brief (approved 2026-12-22) a place's stock-out note makes its invoice before dispatch
 * (`issueFromNote`), and Shipped ties the parcel to it.
 */
@Injectable()
export class InvoicesService {
	/** Audit V-02 (review P2): which registration a location's sales fall under, by the books' one rule. */
	private readonly gst: GstLocations;

	constructor(
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: TaxInvoiceRepository,
		@Inject(COMPANY_REPOSITORY) private readonly company: CompanyRepository,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: Pick<ShopDetailsRepository, 'get'>,
		@Inject(PRODUCT_REPOSITORY) private readonly products: Pick<ProductRepository, 'findById'>,
		private readonly numbers: DocumentNumbersService,
		private readonly ledger: LedgerService,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly books: BooksPostingService,
		/** Owner lock 12 Dec 2026: each line's GST rate is RS-HSN-RATES' on the day of supply. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		/** The "orders sent abroad" path (owner, 2026-11-19), which decides the address the invoice is made out to. */
		@Optional()
		@Inject(SHIPPING_RULE_REPOSITORY)
		private readonly shippingRules: Pick<ShippingRuleRepository, 'getSettings'> | null = null,
		/** OS-09: an invoice of an order on account charges the business's account and lets go of the order's hold. */
		@Optional()
		@Inject(AccountHoldService)
		private readonly accountHold: Pick<AccountHoldService, 'invoiced'> | null = null,
		/** Picture 18: the credit days of the business an order on account is for, as they are when its invoice is made. */
		@Optional()
		@Inject(BUSINESS_REPOSITORY)
		private readonly businesses: Pick<BusinessRepository, 'findById'> | null = null,
		/** A variant's own HSN and the main category's, for a line sold under one of them; last. Not optional where wired. */
		@Inject(PRODUCT_VARIANT_REPOSITORY)
		private readonly variants: Pick<ProductVariantRepository, 'findById'> | null = null,
		@Inject(CATEGORY_REPOSITORY)
		private readonly categories: Pick<CategoryRepository, 'findById'> | null = null,
	) {
		this.gst = new GstLocations(locations, shop, company);
	}

	/**
	 * Audit V-02 (review P2): the registration a sale at a location is billed under, by the rule the GST returns read
	 * (`GstLocations.registrationOf`: its own link, else the home registration, whose GSTIN is on Shop details, for a
	 * location in the home registration's State). A location in another State with no registration of its own falls
	 * under none by that rule; until the owner decides V-02 (refuse business there, or require a link on every location)
	 * its sale is still billed under the home registration as before, so nothing new is refused. Null with neither.
	 */
	private async registrationAt(locationId: string): Promise<GstRegistration | null> {
		const id = (await this.gst.registrationOf(locationId)) ?? (await this.gst.home())?.id ?? null;
		return id ? this.company.getRegistration(id) : null;
	}

	/** The number a place's next tax invoice would get, without taking it (the "Make the tax invoice" pop-up). */
	async nextNumber(locationId: string): Promise<string | null> {
		const registration = await this.registrationAt(locationId);
		return registration
			? this.numbers.preview('taxInvoice', { date: new Date(), gstRegistrationId: registration.id })
			: null;
	}

	/**
	 * The address the invoice is made out to and its GST State, by the same rule as checkout and the order page
	 * (decideInvoiceAddress). A buyer without a GST number whose own parcel goes to another State is billed at the
	 * delivery address. Else, under export off: the billing address in India, else the delivery address in India, else the
	 * Indian address staff added or the one given at checkout; none of those refuses the invoice. Place of supply 96 is
	 * only for standard export, for goods going abroad (decision 7); goods staying at home under it are billed as any
	 * sale. An order saved before addresses were kept takes the seller's State.
	 */
	private async billTo(order: Order): Promise<{
		address: Partial<Record<'fullName' | 'line1' | 'city' | 'postalCode', string>>;
		stateCode: string | null;
		/** Decision 7: goods going abroad while export is on; their invoice goes out as an export. */
		exporting?: true;
	}> {
		const addresses = order.addresses;
		if (!addresses?.delivery) return { address: {}, stateCode: null };
		// "Same as delivery" orders saved before billing was kept on its own.
		const billing = addresses.billing ?? addresses.delivery;
		const settings =
			(this.shippingRules ? await this.shippingRules.getSettings() : null) ?? DEFAULT_SHIPPING_SETTINGS;
		// An address saved before the country was kept is in the home country.
		const withCountry = <T extends { country?: string; countryCode?: string | null }>(a: T) => ({
			...a,
			country: countryAbroad(a, settings.homeCountry) ?? settings.homeCountry,
		});
		const exporting = isExport(
			settings.abroadPolicy,
			settings.homeCountry,
			withCountry(addresses.delivery).country,
		);
		const decision = decideInvoiceAddress({
			policy: exportOn(settings.abroadPolicy) && !exporting ? 'indiaOnly' : settings.abroadPolicy,
			homeCountry: settings.homeCountry,
			buyerGstin: order.buyer?.gstin ?? null,
			billing: withCountry(billing) as never,
			delivery: withCountry(addresses.delivery) as never,
			givenAtCheckout: (addresses.addressInIndia as never) ?? null,
			addedByStaff: addresses.invoice?.source === 'staff' ? (addresses.invoice.address as never) : null,
		});
		if (decision.status === 'needed')
			throw new BadRequestException(accountsRefusal('invoice_problem:invoice_address_needed'));
		if (decision.status === 'notAllowed') {
			if (decision.reason === 'deliveryAbroadRefused')
				throw new BadRequestException(accountsRefusal('invoice_problem:delivery_abroad'));
			// Only standard export with the goods going abroad comes here (goods at home were decided as India only).
			return { address: addresses.delivery, stateCode: OUTSIDE_INDIA_STATE, exporting: true };
		}
		const address = decision.address as typeof decision.address & { gstStateCode?: string };
		return { address, stateCode: address.gstStateCode ?? gstStateCodeOf(address.state) };
	}

	async enabled(): Promise<boolean> {
		return (await this.company.getFeatures())?.on.tax_invoices === true;
	}

	listForOrder(orderId: string): Promise<TaxInvoice[]> {
		return this.invoices.listForOrder(orderId);
	}

	/**
	 * Picture 17: the order page's invoices, each with the name of the place it went from. The name is read from the
	 * place now, never stored on the invoice; a place no longer listed leaves it empty.
	 */
	async listForOrderPage(orderId: string): Promise<OrderTaxInvoice[]> {
		const [invoices, locations] = await Promise.all([this.invoices.listForOrder(orderId), this.locations.list()]);
		const names = new Map(locations.map((location) => [location.id, location.name]));
		return invoices.map((invoice) => ({ ...invoice, locationName: names.get(invoice.locationId) ?? '' }));
	}

	async get(id: string): Promise<TaxInvoice> {
		const invoice = await this.invoices.get(id);
		if (!invoice) throw new NotFoundException('invoice_not_found');
		return invoice;
	}

	/** Q5, the Accounting tab: the invoice's posted lines by name, and the checks it passed when issued. */
	async accounting(id: string): Promise<TaxInvoiceAccounting> {
		const invoice = await this.get(id);
		const [voucher, chart, allLocations, earlier] = await Promise.all([
			invoice.voucherId ? this.ledger.voucher(invoice.voucherId).catch(() => null) : null,
			this.ledger.chart(),
			this.locations.list(),
			this.previousInSeries(invoice),
		]);
		const ledgerOf = (ledgerId: string) => chart.ledgers.find((l) => l.id === ledgerId);
		const lines = (voucher?.lines ?? []).map((line) => ({
			ledgerId: line.ledgerId,
			ledgerName: ledgerOf(line.ledgerId)?.name ?? line.ledgerId,
			locationName: allLocations.find((l) => l.id === line.locationId)?.name ?? line.locationId,
			debitPaise: line.debitPaise,
			creditPaise: line.creditPaise,
		}));
		const costPaise = (voucher?.lines ?? [])
			.filter((line) => {
				const ledger = ledgerOf(line.ledgerId);
				return !!ledger && rolesOf(ledger).includes('cost_of_goods_sold');
			})
			.reduce((sum, line) => sum + line.debitPaise, 0);
		const state = (code: string) => (code === OUTSIDE_INDIA_STATE ? 'Outside India' : (gstStateName(code) ?? code));
		const checks: InvoiceCheck[] = [
			{ key: 'period_open', ok: !!voucher, params: { month: invoice.date.slice(0, 7) } },
			{ key: 'number_in_series', ok: earlier !== false, params: earlier ? { previous: earlier } : {} },
			{
				key: 'place_of_supply',
				ok: true,
				params: {
					from: state(invoice.seller.stateCode),
					to: state(invoice.placeOfSupply),
					tax: invoice.interState ? 'IGST' : 'CGST + SGST',
				},
			},
			{ key: 'stock_at_cost', ok: costPaise > 0, params: { cost: (costPaise / 100).toFixed(2) } },
			{ key: 'rates', ok: !invoice.ratesPendingCa, params: {} },
			{ key: 'cancel', ok: false, params: { shipped: invoice.shipmentId ? 'yes' : 'no' } },
		];
		return {
			voucherId: voucher?.id ?? null,
			voucherNumber: voucher?.number ?? null,
			lines,
			totalPaise: voucher?.totalPaise ?? 0,
			checks,
		};
	}

	/**
	 * The number before this one in its GSTIN's series: its text when it exists, '' for the first of a series (or the
	 * first after an opening number), false when it is missing (a gap). Read from the register of issued numbers
	 * (numbering review, 23 Dec 2026): the tax invoice series also numbers invoices for stock sent to another GSTIN of
	 * ours, kept on their transfers, which the tax invoices alone would show as gaps.
	 */
	private previousInSeries(invoice: TaxInvoice): Promise<string | false> {
		return this.numbers.previousInSeries('taxInvoice', invoice.number);
	}

	/**
	 * The parcel's invoice, in the Shipped transaction; null while the switch is off. A repeat returns the first.
	 * An invoice already made for the parcel's pieces (a stock-out note's, or one issued before dispatch for an e-way
	 * bill) is tied to the parcel instead of a second one. OS-05: only the lines the caller names in `sellNow` (lines
	 * never listed on a stock-out note: the older way) are invoiced here; a line is never invoiced twice.
	 */
	async issueAtDispatch(input: DispatchInput, context: TransactionContext): Promise<TaxInvoice | null> {
		if (!(await this.enabled())) return null;
		const existing = await this.invoices.findByShipment(input.shipmentId, context);
		if (existing) return existing;
		const issued = (await this.invoices.listForOrder(input.order.id)).filter((i) => i.status === 'issued');
		// A stock-out note's invoice waits for its own place's parcel (Order to Invoice brief): the one holding its lines.
		// Only an invoice that bills this parcel's own pieces: on an order from two places, the other place's invoice
		// waits for its own parcel.
		const pending =
			issued.find((i) => !i.shipmentId && i.lines.some((l) => input.lineIds.includes(l.lineId))) ?? null;
		if (pending) await this.invoices.linkShipment(pending.id, input.shipmentId, context);
		const invoiced = new Set(issued.flatMap((i) => i.lines.map((l) => l.lineId)));
		const lineIds = input.lineIds.filter(
			(lineId) => !invoiced.has(lineId) && (!input.sellNow || input.sellNow.includes(lineId)),
		);
		if (!lineIds.length) return pending;
		return this.issue(
			input.order,
			lineIds,
			pending ? null : input.shipmentId,
			input.actorId,
			input.at,
			context,
			input.extraDeliveryINR ?? 0,
		);
	}

	/**
	 * Generate e-way bill or e-invoice on a packed order (EI5B): the goods are about to leave, and the portal needs
	 * the tax invoice's number, so the invoice is issued now and Shipped ties it to the parcel. Null while the
	 * switch is off or the order isn't packed yet; an invoice already waiting is returned as it is.
	 */
	async issueBeforeDispatch(order: Order, actorId: string | null, at = new Date().toISOString()) {
		if (!(await this.enabled()) || order.status !== 'packed') return null;
		const issued = (await this.invoices.listForOrder(order.id)).filter((i) => i.status === 'issued');
		const waiting = issued.find((i) => !i.shipmentId);
		if (waiting) return waiting;
		const invoiced = new Set(issued.flatMap((i) => i.lines.map((l) => l.lineId)));
		const lineIds = order.lines.flatMap((line) =>
			line.lineId && line.role !== 'bundle' && !invoiced.has(line.lineId) ? [line.lineId] : [],
		);
		if (!lineIds.length) return null;
		return this.tx.withTransaction((context) => this.issue(order, lineIds, null, actorId, at, context));
	}

	/**
	 * A place's stock-out note becomes its tax invoice (Order to Invoice brief, picture 2, approved 2026-12-22): that
	 * place's lines at their checked quantities (good pieces only), from that place's GSTIN, dated the day it is made,
	 * before the parcel leaves. Refused while the tax invoices switch is off.
	 */
	async issueFromNote(
		order: Order,
		place: { locationId: string; quantities: ReadonlyMap<string, number> },
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<TaxInvoice> {
		if (!(await this.enabled())) throw new BadRequestException(accountsRefusal('tax_invoices_off'));
		return this.issue(order, [...place.quantities.keys()], null, actorId, at, context, 0, place);
	}

	/**
	 * A counter sale (accounts brief P2): the goods leave at once, so every line is invoiced now, in the sale's own
	 * transaction. Refused while the tax invoices switch is off: a counter sale can't go without its invoice.
	 */
	async issueAtCounter(
		order: Order,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<TaxInvoice> {
		if (!(await this.enabled())) throw new BadRequestException(accountsRefusal('tax_invoices_off'));
		const lineIds = order.lines.flatMap((line) => (line.lineId && line.role !== 'bundle' ? [line.lineId] : []));
		return this.issue(order, lineIds, null, actorId, at, context);
	}

	/**
	 * What a counter sale's invoice will say before it is made (P1): its lines and tax, sold in the store's State, and
	 * the lines it can't take yet, by SKU. A store whose GSTIN is under composition issues a bill of supply: no tax.
	 */
	async counterPreview(
		lines: readonly OrderLine[],
		locationId: string | null = null,
		day = istDay(new Date()),
	): Promise<{
		totals: { taxableINR: number; cgstINR: number; sgstINR: number };
		problems: { sku: string; problem: string }[];
	}> {
		const inputs = await this.inputsOf(lines.flatMap((line) => (line.role === 'bundle' ? [] : [line])));
		const built = buildInvoiceLines(inputs, {
			interState: false,
			shippingINR: 0,
			composition: await this.underComposition(locationId, day),
			on: day,
			rates: await hsnRates(this.templates),
		});
		const skuOf = new Map(inputs.map((input) => [input.lineId, input.sku]));
		return {
			totals: {
				taxableINR: built.totals.taxableINR,
				cgstINR: built.totals.cgstINR,
				sgstINR: built.totals.sgstINR,
			},
			problems: built.problems.map((p) => ({ sku: skuOf.get(p.lineId) as string, problem: p.problem })),
		};
	}

	/**
	 * Whether the GSTIN a location's sales fall under is under composition on a day (G2), the one its invoice will be
	 * made under (`registrationAt`); false without a location or a GSTIN.
	 */
	private async underComposition(locationId: string | null, day: string): Promise<boolean> {
		if (!locationId) return false;
		const registration = await this.registrationAt(locationId);
		return !!registration && termsOn(registration, day)?.kind === 'composition';
	}

	/**
	 * An invoice's line inputs. The HSN is the line's own copy when it has one, else the one the piece is sold under now
	 * (`hsnSoldUnder`: its variant's, its product's, its main category's), so a code put right after the sale is the one
	 * the invoice prints. The product is read whatever its status: a piece taken off sale after it sold is still invoiced.
	 * The reads run one after the other, because an invoice is made inside a transaction.
	 */
	private async inputsOf(lines: readonly OrderLine[]): Promise<InvoiceLineInput[]> {
		const inputs: InvoiceLineInput[] = [];
		for (const line of lines) {
			// The product says whether it is sold by the metre (its quantities kept in tenths) and gives the HSN a line lacks.
			const product = await this.products.findById(line.productId, 'admin').catch(() => null);
			const hsn = line.tax?.hsn || (await this.hsnNow(line, product));
			inputs.push({
				lineId: line.lineId as string,
				sku: line.sku,
				title: line.title['en'] ?? Object.values(line.title)[0] ?? line.sku,
				hsn,
				quantity: line.quantity,
				unit: product?.soldBy === 'metre' ? 'MTR' : 'PCS',
				// What the buyer paid for the line: its price less its coupon share (promotional gift card money included),
				// in whole paise. The order keeps both; the invoice reads them as they are when it is issued.
				lineTotalINR: (Math.round(line.lineTotalINR * 100) - Math.round((line.couponINR ?? 0) * 100)) / 100,
			});
		}
		return inputs;
	}

	/** The HSN a line's piece is sold under now. The category is read only when neither the variant nor the product has one. */
	private async hsnNow(line: OrderLine, product: Product | null): Promise<string | null> {
		const variant = line.variationId ? await this.variants?.findById(line.variationId, 'admin') : null;
		const own = hsnSoldUnder(variant?.taxProfile?.hsnCode, product?.hsnCode, null);
		const main = own ? null : mainCategoryId(product?.categoryIds ?? []);
		return own ?? ((main && (await this.categories?.findById(main))?.hsnCode) || null);
	}

	/** The order's invoice waiting for its parcel or, failing that, its latest one (e-documents cite it). */
	async currentFor(orderId: string): Promise<TaxInvoice | null> {
		const issued = (await this.invoices.listForOrder(orderId)).filter((i) => i.status === 'issued');
		return issued.find((i) => !i.shipmentId) ?? issued.at(-1) ?? null;
	}

	/**
	 * Order to Invoice brief, picture 18 ("Credit days count from the invoice date"): the invoice of an order on account
	 * keeps the business's credit days of today and the day its money is due. Null for every other order.
	 */
	private async creditOf(order: Order, date: string): Promise<NonNullable<TaxInvoice['credit']> | null> {
		const businessId = onAccountBusiness(order);
		if (!businessId || !this.businesses) return null;
		const days = (await this.businesses.findById(businessId))?.roles.customer?.creditDays ?? 0;
		return { days, dueOn: invoiceDueOn(date, days) };
	}

	private async issue(
		order: Order,
		lineIds: readonly string[],
		shipmentId: string | null,
		actorId: string | null,
		at: string,
		context: TransactionContext,
		extraDeliveryINR = 0,
		place: { locationId?: string; quantities?: ReadonlyMap<string, number> } = {},
	): Promise<TaxInvoice> {
		const shipped = order.lines.flatMap((line) =>
			line.lineId && lineIds.includes(line.lineId) && line.role !== 'bundle'
				? [partOf({ ...line, lineId: line.lineId }, place.quantities?.get(line.lineId) ?? line.quantity)]
				: [],
		);
		// One read after the other: the invoices are read inside the caller's transaction, whose session takes one
		// operation at a time.
		const allLocations = await this.locations.list();
		const earlier = (await this.invoices.listForOrder(order.id)).filter((i) => i.status === 'issued');
		const shop = await this.shop.get();
		// OS-05: a line is invoiced once. Read inside this transaction; the unique key on issued invoices (order, line)
		// refuses the insert below when a second copy got there first.
		const before = invoicedPieces(earlier);
		const twice = shipped.find((line) => before.has(line.lineId));
		if (twice) throw new ConflictException(accountsRefusal(`invoice_problem:line_already_invoiced:${twice.sku}`));
		const locationId = place.locationId ?? order.shipsFromLocationId ?? defaultStockLocation(allLocations);
		const location = allLocations.find((l) => l.id === locationId);
		if (!location) throw new BadRequestException(accountsRefusal('invoice_problem:no_location'));
		const registration = await this.registrationAt(location.id);
		if (!registration) throw new BadRequestException(accountsRefusal('invoice_problem:no_gst_registration'));
		const sellerState = registration.stateCode;
		const billTo = await this.billTo(order);
		const placeOfSupply = billTo.stateCode ?? sellerState;
		const interState = placeOfSupply !== sellerState;
		const date = istDay(at);
		// Decision 7: goods going abroad while export is on go out under the GSTIN's LUT in force, without IGST, or
		// paying IGST without one; nothing changes while export is off.
		const exported = billTo.exporting
			? exportDetails({
					lut: registration.lut,
					day: date,
					currency: order.currency,
					currencyRecord: order.currencyRecord,
				})
			: null;
		// G2: under composition the GSTIN issues bills of supply, and only inside its State.
		const composition = termsOn(registration, date)?.kind === 'composition';
		if (composition && interState)
			throw new BadRequestException(accountsRefusal('invoice_problem:composition_inter_state'));
		const inputs = await this.inputsOf(shipped);
		// The delivery charge goes on the order's first invoice; a split's extra charge on the parcel sent separately
		// (Q1, 30 Nov), taxed with it at its goods' rate until the CA answers D20.1.
		const shippingINR = (earlier.length ? 0 : (order.shipping?.chargeINR ?? 0)) + extraDeliveryINR;
		const built = buildInvoiceLines(inputs, {
			interState,
			shippingINR,
			composition,
			on: date,
			rates: await hsnRates(this.templates),
			...(exported?.basis === 'lut' ? { zeroRated: true } : {}),
		});
		const problem = built.problems[0];
		if (problem) {
			const sku = inputs.find((l) => l.lineId === problem.lineId)?.sku;
			throw new BadRequestException(accountsRefusal(`invoice_problem:${problem.problem}${sku ? `:${sku}` : ''}`));
		}
		// The whole-rupee rule (owner, 19 Dec 2026): the order's invoices are rounded as a running total, so they come to
		// what the order asks however many places it leaves from, each Round off under ₹1. An order from before the rule
		// has each invoice round its own total. `earlier` is read inside the transaction that issues this one. A
		// stock-out note, a parcel leaving and a counter sale save the order over its revision in it, so of two invoices
		// of one order made at the same moment one is made again after the other; an invoice made ahead for an e-way bill
		// takes every line still left, so a second one is refused by the key of its lines.
		const totals = order.wholeRupees ? runningInvoiceTotals(built.totals, earlier) : built.totals;
		const credit = await this.creditOf(order, date);
		const id = `ti_${randomUUID()}`;
		const number = await this.numbers.issue(
			'taxInvoice',
			{
				date: new Date(at),
				gstRegistrationId: registration.id,
				holder: { kind: 'taxInvoice', id },
				by: actorId,
			},
			context,
		);
		const costINR = shipped.reduce((sum, line) => sum + (line.unitCostINR ?? 0) * line.quantity, 0);
		const voucher = await this.ledger.post(
			{
				date,
				narration: `Tax invoice ${number} · order ${order.orderNumber}`,
				lines: invoicePosting({
					totals,
					advanceINR: await this.books.advanceHeldINR(order.id),
					costINR,
				}).map((row) => ({ ledger: { role: row.role }, locationId: location.id, ...row })),
				source: { type: 'taxInvoice', id, number },
				idempotencyKey: `taxInvoice:${id}`,
			},
			context,
			actorId,
		);
		const invoice = TaxInvoice.parse({
			id,
			number,
			date,
			gstRegistrationId: registration.id,
			gstin: registration.gstin,
			locationId: location.id,
			orderId: order.id,
			orderNumber: order.orderNumber,
			shipmentId,
			seller: {
				name:
					shop?.tradeName ||
					shop?.legalName ||
					registration.tradeName ||
					registration.legalName ||
					registration.gstin,
				gstin: registration.gstin,
				address: [location.address, location.city, location.pin].filter(Boolean).join(', '),
				stateCode: sellerState,
			},
			buyer: {
				name: order.buyer ? invoiceBuyerName(order.buyer) : (billTo.address.fullName ?? 'Customer'),
				gstin: order.buyer?.gstin ?? null,
				taxId: order.buyer?.taxId ?? null,
				address: [billTo.address.line1, billTo.address.city, billTo.address.postalCode]
					.filter(Boolean)
					.join(', '),
				stateCode: placeOfSupply,
			},
			placeOfSupply,
			interState,
			lines: built.lines,
			...totals,
			extraDeliveryINR,
			ratesPendingCa: true,
			billOfSupply: composition,
			...(exported ? { export: exported } : {}),
			// Copied values, kept as issued on purpose: the credit days and the due day of the day the invoice is made.
			...(credit ? { credit } : {}),
			voucherId: voucher.id,
			createdBy: actorId,
			createdAt: at,
		});
		await this.invoices.insert(invoice, context).catch((error: Error) => {
			if (error.message === 'tax_invoice_line_taken')
				throw new ConflictException(accountsRefusal('invoice_problem:line_already_invoiced'));
			throw error;
		});
		// OS-09: an order on account is charged from this invoice; its hold is let go of by as much, and wholly once
		// every piece of the order is on an invoice or left out.
		const allDecided = undecidedLines(order, invoicedPieces([...earlier, invoice])).length === 0;
		await this.accountHold?.invoiced(order, invoice, allDecided, actorId, at, context);
		return invoice;
	}
}
