import { Controller, Get, Header, NotFoundException, Param, Query, Res, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InvoiceCopy } from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { OrdersService } from '../orders/orders.service';
import { InvoicePdfService } from './invoice-pdf.service';
import { InvoicesService } from './invoices.service';
import { AtPlace } from '../locations/place.decorator';

/** An order's tax invoices and their prints (accounts brief D1; copies per Rule 48, AE5). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/orders/:id/invoices')
export class InvoicesController {
	constructor(
		private readonly invoices: InvoicesService,
		private readonly prints: InvoicePdfService,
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
	@ApiOperation({ operationId: 'orderInvoiceAccounting', summary: "A tax invoice's posted lines and checks" })
	async accounting(@Param('id') id: string, @Param('invoiceId') invoiceId: string) {
		const invoice = await this.invoices.get(invoiceId);
		if (invoice.orderId !== id) throw new NotFoundException(accountsRefusal('invoice_not_found'));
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
		if (invoice.orderId !== id) throw new NotFoundException(accountsRefusal('invoice_not_found'));
		// "all": the three copies one after another in one file (EI10).
		const copies: [InvoiceCopy, ...InvoiceCopy[]] =
			copyParam === 'all'
				? ['original', 'duplicate', 'triplicate']
				: [InvoiceCopy.catch('original').parse(copyParam)];
		// The print itself is the invoicing module's one step, shared with the buyer's own download below.
		const { pdf, filename } = await this.prints.render(invoice, copies);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `inline; filename="${filename}"`)
			.header('Cache-Control', 'no-store')
			.send(pdf);
	}
}

/**
 * The buyer's own tax invoices (Order to Invoice brief, pictures 6 and 10: "the invoice to download"). A storefront
 * session only, read by the signed-in shopper's own id: the order must be theirs and the invoice must be one of that
 * order's invoices in force, or the answer is "not found" (never "forbidden", so a guessed number or id says nothing).
 * The paper is the "original for recipient" copy, printed by the same step as the admin's.
 */
@ApiTags(API_TAGS.orders)
@Audience('storefront')
@Controller('orders/mine/:orderNumber/invoices')
export class ShopInvoicesController {
	constructor(
		private readonly orders: OrdersService,
		private readonly prints: InvoicePdfService,
	) {}

	@Get(':invoiceId/pdf')
	@ApiOperation({
		operationId: 'getMyShopOrderInvoicePdf',
		summary: 'A tax invoice of one of the signed-in shopper’s own orders, the original for recipient (PDF)',
	})
	async pdf(
		@Param('orderNumber') orderNumber: string,
		@Param('invoiceId') invoiceId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Res() reply: FastifyReply,
	) {
		if (!principal || principal.audience !== 'storefront') throw new UnauthorizedException();
		const invoice = await this.orders.ownInvoice(principal.userId, orderNumber, invoiceId);
		const { pdf } = await this.prints.render(invoice, ['original']);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `attachment; filename="${invoice.number.replace(/\//g, '-')}.pdf"`)
			.header('Cache-Control', 'private, no-store')
			.send(pdf);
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
	@ApiOperation({ operationId: 'accountsInvoiceAccounting', summary: "A tax invoice's posted lines and checks" })
	accounting(@Param('id') id: string) {
		return this.invoices.accounting(id);
	}
}
