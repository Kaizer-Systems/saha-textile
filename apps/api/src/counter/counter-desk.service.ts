import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CounterHere, CounterQuote, CounterQuoteWrite, CounterScan, DocumentPaper } from '@saha-textile/contracts';
import {
	gstStateName,
	type AdminOrderRepository,
	type CashRepository,
	type LocationRepository,
	roundMoney,
	type StockReadRepository,
	istDay,
	wholeRupees,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { AdminCartService } from '../admin-orders/admin-cart.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { invoicePaymentLine } from '../documents/payment-line';
import { taxInvoiceData } from '../documents/tax-invoice-print';
import { ADMIN_ORDER_REPOSITORY, CASH_REPOSITORY, LOCATION_REPOSITORY, STOCK_READ_REPOSITORY } from '../infra/tokens';
import { InvoicesService } from '../invoicing/invoices.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';
import { CounterPaperService } from './counter-paper.service';
import { buyerAddressLimitOn, counterLines } from './counter-sales.service';
import { atLeafPrices } from './leaf-prices';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (value: number): number => roundMoney(value);

/** "Kolkata, West Bengal": what a counter bill without the buyer's address says (P1). */
export function placeOf(location: { city: string; stateCode: string }): string {
	return [location.city, gstStateName(location.stateCode)].filter(Boolean).join(', ');
}

/**
 * The counter's desk (accounts brief P1): the stores a person sells at, what a scanned SKU is, and the items priced
 * with the tax their invoice will show, before anything is sold.
 */
@Injectable()
export class CounterDeskService {
	constructor(
		private readonly cart: AdminCartService,
		private readonly invoices: InvoicesService,
		private readonly reach: LocationsService,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(CASH_REPOSITORY) private readonly cashRepo: Pick<CashRepository, 'boxes' | 'openSheet'>,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: Pick<StockReadRepository, 'bySku'>,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById'>,
		private readonly formats: DocumentFormatsService,
		/** Rule 46's address limit for the quote (RS-GST, owner lock 12 Dec 2026). */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleOn'>,
		/** A bill from a paper book: where its leaf goes, before anything is saved (picture 3). */
		@Inject(CounterPaperService) private readonly paper: Pick<CounterPaperService, 'open' | 'plan'>,
	) {}

	/** Stores in the person's reach with a day-sheet box: counter mode is offered only there. */
	async here(principal: AuthenticatedPrincipal | undefined): Promise<CounterHere> {
		const scope = await this.reach.scope(principal);
		const [all, boxes] = await Promise.all([this.locations.list(), this.cashRepo.boxes()]);
		const stores: CounterHere['stores'] = [];
		for (const location of all) {
			if (!location.active || !(scope.all || scope.ids.includes(location.id))) continue;
			const tills = boxes.filter((b) => b.active && b.kind === 'day_sheet' && b.locationId === location.id);
			if (!tills.length) continue;
			let sheetOpen = false;
			for (const box of tills) if (await this.cashRepo.openSheet(box.id)) sheetOpen = true;
			stores.push({ locationId: location.id, name: location.name, place: placeOf(location), sheetOpen });
		}
		const current = stores.some((s) => s.locationId === scope.current) ? scope.current : null;
		return { current, stores };
	}

	/** A scanned code is a SKU, exactly; a set is sold from its card, never scanned. */
	async scan(code: string): Promise<CounterScan> {
		const fact = (await this.stock.bySku([code])).get(code);
		if (!fact || fact.productType === 'bundle')
			throw new NotFoundException(accountsRefusal('counter_code_unknown'));
		const name = fact.title['en'] ?? Object.values(fact.title)[0] ?? fact.sku;
		return {
			productId: fact.productId,
			variationId: fact.productType === 'variable' ? fact.variantId : null,
			sku: fact.sku,
			title: [name, fact.optionsLabel].filter(Boolean).join(' · '),
			soldBy: fact.soldBy,
		};
	}

	/** The items as the sale will price them, with the tax its invoice will show. */
	async quote(
		write: CounterQuoteWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<CounterQuote> {
		const scope = await this.reach.scope(principal);
		if (!scope.all && !scope.ids.includes(write.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		// A leaf's bill is judged and taxed as on its own day.
		const leaf = write.paper ? await this.paper.open(write.paper, write.locationId, principal, now) : null;
		const day = leaf?.day ?? istDay(now);
		const addressLimitINR = await buyerAddressLimitOn(this.templates, day);
		if (!write.lines.length)
			return {
				lines: [],
				taxableINR: 0,
				cgstINR: 0,
				sgstINR: 0,
				totalINR: 0,
				problems: [],
				addressLimitINR,
				...(leaf ? { paper: await this.paper.plan(leaf, [], 0, now) } : {}),
			};
		// Part 7 (§8): the store's own stock only.
		const priced = await this.cart.price(
			{ buyer: null, currency: 'INR', lines: write.lines.map((l) => ({ ...l, addons: [] })) },
			now,
			write.locationId,
			!!leaf,
		);
		const today = counterLines(priced.lines, now.toISOString(), null);
		// Prices typed from a leaf count before its number and day are there too; a line without one yet shows today's.
		const typed = !!leaf || write.lines.some((line) => line.priceINR !== undefined);
		const rows = typed
			? atLeafPrices(
					today,
					priced.lines,
					priced.lines.map((line, index) => write.lines[index]?.priceINR ?? line.lineTotalINR),
				)
			: today;
		const preview = await this.invoices.counterPreview(rows, write.locationId, day);
		// The whole-rupee rule (owner, 19 Dec 2026): the bill is a whole rupee, half up; its paise show as Round off.
		const { totalINR, roundOffINR } = wholeRupees(
			round2(typed ? rows.reduce((sum, row) => sum + row.lineTotalINR, 0) : priced.subtotalINR),
		);
		return {
			lines: priced.lines,
			...preview.totals,
			totalINR,
			...(roundOffINR ? { roundOffINR } : {}),
			problems: preview.problems,
			addressLimitINR,
			...(leaf ? { paper: await this.paper.plan(leaf, rows, totalINR, now) } : {}),
		};
	}

	/**
	 * A counter sale's tax invoice, printed for the buyer (P2): on its format's paper (A4 by default), or the 80 mm
	 * roll. Behind the counter's own permission, so a cashier prints what they sold.
	 */
	async print(
		orderId: string,
		paper: DocumentPaper | null,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ bytes: Uint8Array; fileName: string }> {
		const order = await this.orders.findById(orderId);
		if (order?.channel !== 'counter') throw new NotFoundException(accountsRefusal('counter_sale_not_found'));
		const scope = await this.reach.scope(principal);
		if (!scope.all && !scope.ids.includes(order.shipsFromLocationId ?? ''))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const invoice = (await this.invoices.listForOrder(orderId)).find((i) => i.status === 'issued');
		if (!invoice) throw new NotFoundException(accountsRefusal('counter_sale_not_found'));
		// Locations brief §9b (audit D-10): the counter store's own details and GST registration.
		const seller = await this.formats.sellerOf({
			doc: 'taxInvoice',
			id: invoice.id,
			locationId: invoice.locationId,
			registrationId: invoice.gstRegistrationId,
			issuedAt: invoice.createdAt,
			day: invoice.date,
		});
		const bytes = await this.formats.renderActiveCopies(
			'taxInvoice',
			// Every counter bill prints its salesman's name, as kept on the bill (none on bills made before salesmen were kept).
			[
				taxInvoiceData(
					invoice,
					seller,
					'original',
					null,
					order.salesman?.name ?? null,
					invoicePaymentLine(invoice, order.balance?.dueINR ?? 0),
				),
			],
			paper,
		);
		return { bytes, fileName: `${invoice.number.replace(/\//g, '-')}.pdf` };
	}
}
