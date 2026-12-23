import { Controller, Get, Header, Inject, NotFoundException, Optional, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InvoiceCopy } from '@saha-textile/contracts';
import type { AdminOrderRepository, EDocRepository } from '@saha-textile/core-domain';
import type { FastifyReply } from 'fastify';
import { renderSVG } from 'uqr';

import { Audience, RequirePermissions } from '../auth/session.guard';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { type InvoiceEDocs, taxInvoiceData } from '../documents/tax-invoice-print';
import { ADMIN_ORDER_REPOSITORY, EDOC_REPOSITORY } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { InvoicesService } from './invoices.service';
import { AtPlace } from '../locations/place.decorator';

/** An order's tax invoices and their prints (accounts brief D1; copies per Rule 48, AE5). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/orders/:id/invoices')
export class InvoicesController {
	constructor(
		private readonly invoices: InvoicesService,
		private readonly formats: DocumentFormatsService,
		@Inject(EDOC_REPOSITORY) private readonly edocs: Pick<EDocRepository, 'findActive'>,
		/** The order's salesman, for the invoice's Salesman line (a counter bill; other bills have none). */
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'findById'> | null = null,
	) {}

	@AtPlace('order', 'see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({ operationId: 'orderInvoices', summary: 'The tax invoices issued for an order' })
	list(@Param('id') id: string) {
		return this.invoices.listForOrderPage(id);
	}

	@AtPlace('order', 'see')
	@Get(':invoiceId/accounting')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'orderInvoiceAccounting', summary: "A tax invoice's posted lines and checks (Q5)" })
	async accounting(@Param('id') id: string, @Param('invoiceId') invoiceId: string) {
		const invoice = await this.invoices.get(invoiceId);
		if (invoice.orderId !== id) throw new NotFoundException('invoice_not_found');
		return this.invoices.accounting(invoiceId);
	}

	@AtPlace('order', 'see')
	@Get(':invoiceId/pdf')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'orderInvoicePdf',
		summary:
			'One copy of a tax invoice: original for recipient, duplicate for transporter or triplicate for supplier (PDF)',
	})
	async pdf(
		@Param('id') id: string,
		@Param('invoiceId') invoiceId: string,
		@Query('copy') copyParam: string | undefined,
		@Res() reply: FastifyReply,
	) {
		const invoice = await this.invoices.get(invoiceId);
		if (invoice.orderId !== id) throw new NotFoundException('invoice_not_found');
		// "all": the three copies one after another in one file (EI10).
		const copies: [InvoiceCopy, ...InvoiceCopy[]] =
			copyParam === 'all'
				? ['original', 'duplicate', 'triplicate']
				: [InvoiceCopy.catch('original').parse(copyParam)];
		const [eInvoice, eWayBill] = await Promise.all([
			this.edocs.findActive('eInvoice', invoice.id).then((d) => d ?? this.edocs.findActive('eInvoice', id)),
			this.edocs.findActive('eWayBill', invoice.id).then((d) => d ?? this.edocs.findActive('eWayBill', id)),
		]);
		// Locations brief §9b (audit D-10): the invoice's own location and GST registration, as on the day it was issued.
		const seller = await this.formats.sellerOf({
			doc: 'taxInvoice',
			id: invoice.id,
			locationId: invoice.locationId,
			registrationId: invoice.gstRegistrationId,
			issuedAt: invoice.createdAt,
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
		const salesman = (await this.orders?.findById(id))?.salesman?.name ?? null;
		const print = (copy: InvoiceCopy) => taxInvoiceData(invoice, seller, copy, band, salesman);
		const pdf = await this.formats.renderActiveCopies('taxInvoice', [print(first), ...others.map(print)]);
		const copy = others.length ? 'all copies' : first;
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `inline; filename="${invoice.number.replace(/\//g, '-')} ${copy}.pdf"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}
}

/** A tax invoice as a document of the books (Q5): its page under Accounts shows its details, posting and checks. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/invoices')
export class AccountsInvoicesController {
	constructor(private readonly invoices: InvoicesService) {}

	@AtPlace('taxInvoice', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'accountsInvoice', summary: 'One tax invoice' })
	get(@Param('id') id: string) {
		return this.invoices.get(id);
	}

	@AtPlace('taxInvoice', 'see')
	@Get(':id/accounting')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'accountsInvoiceAccounting', summary: "A tax invoice's posted lines and checks (Q5)" })
	accounting(@Param('id') id: string) {
		return this.invoices.accounting(id);
	}
}
