import { Inject, Injectable, Optional } from '@nestjs/common';
import type { InvoiceCopy, TaxInvoice } from '@saha-textile/contracts';
import type { AdminOrderRepository, EDocRepository } from '@saha-textile/core-domain';
import { renderSVG } from 'uqr';

import { DocumentFormatsService } from '../documents/document-formats.service';
import { creditPaymentLine, type InvoiceEDocs, taxInvoiceData } from '../documents/tax-invoice-print';
import { ADMIN_ORDER_REPOSITORY, EDOC_REPOSITORY } from '../infra/tokens';

/**
 * A tax invoice's print (accounts brief D1; copies per Rule 48, AE5), in one place: the admin's order page and the
 * buyer's own order page (Order to Invoice brief, pictures 6 and 10: "the invoice to download") print the same paper
 * from the same saved format, so the buyer's copy can never differ from the one in the books.
 */
@Injectable()
export class InvoicePdfService {
	constructor(
		private readonly formats: DocumentFormatsService,
		@Inject(EDOC_REPOSITORY) private readonly edocs: Pick<EDocRepository, 'findActive'>,
		/** The order's salesman, for the invoice's Salesman line (a counter bill; other bills have none). */
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'findById'> | null = null,
	) {}

	/** The copies asked for, one after another in one PDF, and the file's name. */
	async render(
		invoice: TaxInvoice,
		copies: readonly [InvoiceCopy, ...InvoiceCopy[]],
	): Promise<{ pdf: Buffer; filename: string }> {
		const orderId = invoice.orderId;
		const [eInvoice, eWayBill] = await Promise.all([
			this.edocs.findActive('eInvoice', invoice.id).then((d) => d ?? this.edocs.findActive('eInvoice', orderId)),
			this.edocs.findActive('eWayBill', invoice.id).then((d) => d ?? this.edocs.findActive('eWayBill', orderId)),
		]);
		// Locations brief §9b (audit D-10): the invoice's own location and GST registration, as on the day it was issued.
		const seller = await this.formats.sellerOf({
			doc: 'taxInvoice',
			id: invoice.id,
			locationId: invoice.locationId,
			registrationId: invoice.gstRegistrationId,
			issuedAt: invoice.createdAt,
			day: invoice.date,
		});
		const band: InvoiceEDocs | null = eInvoice?.irn
			? {
					irn: eInvoice.irn,
					ackNo: eInvoice.ackNo ?? null,
					ackDate: eInvoice.ackDate ?? null,
					signedQrSvg: eInvoice.signedQr ? renderSVG(eInvoice.signedQr, { ecc: 'M', border: 1 }) : null,
					ewayBill: eWayBill?.ewbNumber ?? null,
				}
			: eWayBill?.ewbNumber
				? { irn: null, ackNo: null, ackDate: null, signedQrSvg: null, ewayBill: eWayBill.ewbNumber }
				: null;
		const [first, ...others] = copies;
		// Printed as the bill keeps it: the salesman's name of the day the bill was made (kept as issued on purpose).
		const order = await this.orders?.findById(orderId);
		const salesman = order?.salesman?.name ?? null;
		// Picture 22: an invoice on credit says "Not paid yet" with its due day when money was due as it was made, and says
		// so again at every print: a payment never rewrites it. One made before that was kept goes by what its order owes
		// now (the order's own summary, kept in step with every payment).
		const { credit } = invoice;
		const unpaid = credit?.unpaidOnIssue ?? (order?.balance?.dueINR ?? 0) > 0;
		const payment = credit && unpaid ? creditPaymentLine(credit) : null;
		const print = (copy: InvoiceCopy) => taxInvoiceData(invoice, seller, copy, band, salesman, payment);
		const pdf = await this.formats.renderActiveCopies('taxInvoice', [print(first), ...others.map(print)]);
		const copy = others.length ? 'all copies' : first;
		return { pdf: Buffer.from(pdf), filename: `${invoice.number.replace(/\//g, '-')} ${copy}.pdf` };
	}
}
