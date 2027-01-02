import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { ParcelChallan, type Order, type Shipment, type TaxInvoice } from '@saha-textile/contracts';
import {
	gstPlaceName,
	istDay,
	parcelChallanPlan,
	piecesOf,
	type TaxInvoiceRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { PaperMonths } from '../gst/paper-months';
import { TAX_INVOICE_REPOSITORY } from '../infra/tokens';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';

/**
 * Delivery challans for parcels (Order to Invoice brief, pictures 17 and 23, approved 2026-12-22). When a parcel leaves
 * carrying pieces of an issued tax invoice whose pieces go in more than one parcel, a challan travels with it: from the
 * `deliveryChallan` series of the invoice's GSTIN (the place it leaves from), in the parcel's own transaction, with
 * this parcel's share of the invoice to the paisa (core `parcelChallanPlan`). One invoice in one parcel gets none.
 */
@Injectable()
export class ParcelChallansService {
	constructor(
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'issue'>,
		@Inject(PaperMonths) private readonly months: Pick<PaperMonths, 'monthsFor'>,
	) {}

	/**
	 * The challans a parcel leaves with, one per invoice whose pieces it carries and that goes in several parcels.
	 * `invoice`: the one this parcel's dispatch issued or tied to it, which a read may not show yet. `at`: when the
	 * parcel left, which dates the challans and picks their year's series, never before each challan's own invoice.
	 */
	async issue(
		input: {
			order: Order;
			shipment: Shipment;
			earlier: readonly Shipment[];
			invoice: TaxInvoice | null;
			at: Date;
			/** Who sent the parcel, for the register of issued numbers. */
			by?: string | null;
		},
		context: TransactionContext,
	): Promise<ParcelChallan[]> {
		const listed = await this.invoices.listForOrder(input.order.id);
		const own = input.invoice;
		const invoices = [...listed, ...(own && !listed.some((invoice) => invoice.id === own.id) ? [own] : [])].filter(
			(invoice) => invoice.status === 'issued',
		);
		const earlier = input.earlier.map((parcel) => piecesOf(input.order.lines, parcel));
		const pieces = piecesOf(input.order.lines, input.shipment);
		const challans: ParcelChallan[] = [];
		for (const invoice of invoices) {
			const plan = parcelChallanPlan(invoice, earlier, pieces);
			if (!plan) continue;
			// Copy check: everything below is kept as issued on purpose. The invoice's number and date, the parcel count
			// worked out now, the courier, the address and the share are what the challan said the day the parcel left.
			const challanId = `dc_${randomUUID()}`;
			// N7 (numbering review, 23 Dec 2026): the challan's one date, which it prints and which decides the year of
			// its number. It is the day the parcel left, which the server keeps between the order's day and today
			// (OS-16), and never before the invoice whose pieces it carries (rule 55(5): the invoice is made before the
			// first parcel), so a shipped day typed earlier than the invoice cannot back-date the challan or its number.
			const left = istDay(input.at);
			const day = left < invoice.date ? invoice.date : left;
			// A parcel keyed after its month's GSTR-1 was closed: table 13 of the next one that isn't lists the challan. A
			// challan carries no tax, so its month in GSTR-3B is not asked.
			const { reportedIn } = await this.months.monthsFor(invoice.gstRegistrationId, day, context);
			challans.push(
				ParcelChallan.parse({
					id: challanId,
					number: await this.numbers.issue(
						'deliveryChallan',
						{
							date: day,
							gstRegistrationId: invoice.gstRegistrationId,
							holder: { kind: 'parcelChallan', id: challanId },
							by: input.by ?? null,
							reportedIn,
						},
						context,
					),
					date: day,
					invoiceId: invoice.id,
					invoiceNumber: invoice.number,
					invoiceDate: invoice.date,
					locationId: invoice.locationId,
					gstRegistrationId: invoice.gstRegistrationId,
					parcelNo: plan.parcelNo,
					parcelsOf: plan.parcelsOf,
					courierName: input.shipment.courierName,
					trackingNumber: input.shipment.trackingNumber,
					sentTo: this.sentTo(input.order, invoice),
					interState: invoice.interState,
					billOfSupply: invoice.billOfSupply,
					rows: plan.rows,
					taxableINR: plan.taxableINR,
					cgstINR: plan.cgstINR,
					sgstINR: plan.sgstINR,
					igstINR: plan.igstINR,
					totalINR: plan.totalINR,
				}),
			);
		}
		return challans;
	}

	/** The consignee: the buyer's delivery address, or the invoice's buyer for an order with none. */
	private sentTo(order: Order, invoice: TaxInvoice): string[] {
		const to = order.addresses?.delivery;
		if (!to)
			return [invoice.buyer.name, invoice.buyer.address, gstPlaceName(invoice.buyer.stateCode)].filter(Boolean);
		const place = to.gstStateCode
			? gstPlaceName(to.gstStateCode)
			: [to.state, to.country].filter(Boolean).join(', ');
		return [to.fullName, [to.line1, to.line2, to.city, to.postalCode].filter(Boolean).join(', '), place];
	}
}
