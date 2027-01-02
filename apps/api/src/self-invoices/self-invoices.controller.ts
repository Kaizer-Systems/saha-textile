import {
	Body,
	ConflictException,
	Controller,
	Delete,
	Get,
	Header,
	HttpCode,
	Inject,
	Param,
	Post,
	Put,
	Query,
	Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	DocumentAttachmentsWrite,
	PaymentVoucherCancel,
	PaymentVoucherListQuery,
	SelfInvoiceCancel,
	SelfInvoiceFormQuery,
	SelfInvoiceIssue,
	SelfInvoiceIssueNew,
	SelfInvoiceListQuery,
	SelfInvoicePayWrite,
	SelfInvoiceWrite,
	SupplierPaymentWrite,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DocumentFormatsService, issuedMoment } from '../documents/document-formats.service';
import { paymentVoucherData, selfInvoiceData } from '../documents/self-invoice-print';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { TdsService } from '../ledger/tds.service';
import { API_TAGS } from '../openapi-tags';
import { SelfInvoicesService } from './self-invoices.service';
import { seeList } from '../locations/location-reach.guard';
import { AtPlace, PlaceNamed, WithinReach } from '../locations/place.decorator';

const pdfName = (number: string) => `inline; filename="${number.replace(/\//g, '-')}.pdf"`;

/** Accounts › Self-invoices (accounts brief D2, D3): reverse-charge supplies, their prints, logs and payments. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/self-invoices')
export class SelfInvoicesController {
	constructor(
		private readonly selfInvoices: SelfInvoicesService,
		private readonly formats: DocumentFormatsService,
		private readonly editLog: EditLogService,
	) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'listSelfInvoices',
		summary: 'Self-invoices by the day received, with every chip counted',
	})
	list(
		@Query(new ZodValidationPipe(SelfInvoiceListQuery)) query: SelfInvoiceListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		// The self-invoices of the locations the person may see.
		return this.selfInvoices.list(query, new Date(), seeList(principal));
	}

	@PlaceNamed('act', 'query', 'locationId', { required: false })
	@WithinReach('act')
	@Get('form')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'selfInvoiceForm', summary: 'Suppliers without a GSTIN and the reverse-charge list' })
	form(
		@Query(new ZodValidationPipe(SelfInvoiceFormQuery)) query: SelfInvoiceFormQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.form(query.receivedOn, principal, query.locationId ?? null);
	}

	@PlaceNamed('act', 'body', 'locationId')
	@Post()
	@AddsOnce<SelfInvoicesController>('selfInvoice', ({ selfInvoices }, { id }) => selfInvoices.get(id))
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'createSelfInvoice', summary: 'Save a reverse-charge supply as a draft' })
	create(
		@Body(new ZodValidationPipe(SelfInvoiceWrite)) body: SelfInvoiceWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.create(body, principal);
	}

	@PlaceNamed('act', 'body', 'locationId')
	@Post('issue')
	@AddsOnce<SelfInvoicesController>('selfInvoice', ({ selfInvoices }, { id }) => selfInvoices.get(id))
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'issueNewSelfInvoice',
		summary: 'Make a self-invoice and issue it in one step (SI number and posting)',
	})
	createIssued(
		@Body(new ZodValidationPipe(SelfInvoiceIssueNew)) body: SelfInvoiceIssueNew,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.createIssued(body, principal);
	}

	@AtPlace('selfInvoice', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'getSelfInvoice', summary: 'One self-invoice' })
	get(@Param('id') id: string) {
		return this.selfInvoices.get(id);
	}

	@AtPlace('selfInvoice', 'act')
	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Put(':id')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'saveSelfInvoice', summary: 'Save a draft self-invoice' })
	save(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SelfInvoiceWrite)) body: SelfInvoiceWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.save(id, body, principal);
	}

	@AtPlace('selfInvoice', 'act')
	@Delete(':id')
	@HttpCode(204)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'deleteSelfInvoice', summary: 'Delete a draft self-invoice' })
	async remove(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		await this.selfInvoices.remove(id, principal);
	}

	@AtPlace('selfInvoice', 'act')
	@Post(':id/issue')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'issueSelfInvoice', summary: 'Issue a self-invoice (SI number and posting)' })
	issue(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SelfInvoiceIssue)) body: SelfInvoiceIssue,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.issue(id, body.version, principal, new Date(), body.sameMonthReason ?? null);
	}

	@AtPlace('selfInvoice', 'act')
	@Post(':id/pay')
	@HttpCode(200)
	@RequirePermissions('purchase.payment')
	@ApiOperation({ operationId: 'paySelfInvoice', summary: 'Pay the supplier and issue the payment voucher' })
	pay(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SelfInvoicePayWrite)) body: SelfInvoicePayWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.pay(id, body, principal);
	}

	@AtPlace('selfInvoice', 'see')
	@Get(':id/attachments')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'selfInvoiceAttachments', summary: "The self-invoice's files with links" })
	attachments(@Param('id') id: string) {
		return this.selfInvoices.attachmentLinks(id);
	}

	@AtPlace('selfInvoice', 'act')
	@Post(':id/attachments')
	@HttpCode(200)
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'selfInvoiceAttach', summary: 'Keep files with a self-invoice' })
	attach(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DocumentAttachmentsWrite)) body: DocumentAttachmentsWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.attach(id, body, principal);
	}

	@AtPlace('selfInvoice', 'act')
	@Post(':id/cancel')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'cancelSelfInvoice', summary: 'Cancel an unpaid self-invoice (super admin)' })
	cancel(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SelfInvoiceCancel)) body: SelfInvoiceCancel,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.cancel(id, body, principal);
	}

	@AtPlace('selfInvoice', 'see')
	@Get(':id/payment-vouchers')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'selfInvoicePaymentVouchers', summary: 'The payment vouchers of a self-invoice' })
	async paymentVouchers(@Param('id') id: string) {
		await this.selfInvoices.get(id);
		return this.selfInvoices.paymentVouchersFor('selfInvoice', id);
	}

	@AtPlace('selfInvoice', 'see')
	@Get(':id/log')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'selfInvoiceLog', summary: 'A self-invoice’s edit log' })
	async log(@Param('id') id: string) {
		await this.selfInvoices.get(id);
		return this.editLog.entries('selfInvoice', id);
	}

	@AtPlace('selfInvoice', 'see')
	@Get(':id/pdf')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'selfInvoicePdf', summary: 'A self-invoice as a PDF' })
	async pdf(@Param('id') id: string, @Res() reply: FastifyReply, @Principal() principal?: AuthenticatedPrincipal) {
		const invoice = await this.selfInvoices.get(id);
		// D6.4: where the supplier's own bill is the paper, there is no self-invoice to print.
		if (invoice.supplierBillNumber) throw new ConflictException(accountsRefusal('self_invoice_on_supplier_bill'));
		// Locations brief §9b: the location the bill is booked at, and its GST registration.
		const seller = await this.formats.sellerOf({
			doc: 'selfInvoice',
			id: invoice.id,
			locationId: invoice.locationId ?? null,
			registrationId: invoice.gstRegistrationId ?? null,
			issuedAt: issuedMoment(invoice),
			day: invoice.date,
		});
		const pdf = await this.formats.renderActive('selfInvoice', selfInvoiceData(invoice, seller));
		await this.selfInvoices.printed('selfInvoice', id, principal?.userId ?? null);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', pdfName(invoice.number ?? 'self-invoice-draft'))
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}
}

/** Payment vouchers (decision D5): one per payment to a supplier, with its print and log. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/payment-vouchers')
export class PaymentVouchersController {
	constructor(
		private readonly selfInvoices: SelfInvoicesService,
		private readonly formats: DocumentFormatsService,
		private readonly editLog: EditLogService,
		@Inject(TdsService) private readonly tds: Pick<TdsService, 'ofVoucher'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'ledgerName'>,
	) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'listPaymentVouchers', summary: 'Payment vouchers by date, with every chip counted' })
	list(
		@Query(new ZodValidationPipe(PaymentVoucherListQuery)) query: PaymentVoucherListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		// The payment vouchers of the locations the person may see.
		return this.selfInvoices.listPaymentVouchers(query, seeList(principal));
	}

	@AtPlace('paymentVoucher', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'getPaymentVoucher', summary: 'One payment voucher' })
	get(@Param('id') id: string) {
		return this.selfInvoices.paymentVoucher(id);
	}

	@AtPlace('paymentVoucher', 'see')
	@Get(':id/log')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'paymentVoucherLog', summary: 'A payment voucher’s edit log' })
	async log(@Param('id') id: string) {
		await this.selfInvoices.paymentVoucher(id);
		return this.editLog.entries('paymentVoucher', id);
	}

	@AtPlace('paymentVoucher', 'act')
	@Post(':id/cancel')
	@HttpCode(200)
	@RequirePermissions('purchase.payment')
	@ApiOperation({
		operationId: 'cancelPaymentVoucher',
		summary: 'Cancel a payment voucher (super admin, month open)',
	})
	cancel(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentVoucherCancel)) body: PaymentVoucherCancel,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.cancelPaymentVoucher(id, body, principal);
	}

	@AtPlace('paymentVoucher', 'see')
	@Get(':id/pdf')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'paymentVoucherPdf', summary: 'A payment voucher as a PDF' })
	async pdf(@Param('id') id: string, @Res() reply: FastifyReply, @Principal() principal?: AuthenticatedPrincipal) {
		const voucher = await this.selfInvoices.paymentVoucher(id);
		const seller = await this.formats.sellerOf({
			doc: 'paymentVoucher',
			id: voucher.id,
			locationId: voucher.locationId ?? null,
			issuedAt: voucher.createdAt,
			day: voucher.date,
		});
		const pdf = await this.formats.renderActive(
			'paymentVoucher',
			paymentVoucherData(
				voucher,
				seller,
				await this.tds.ofVoucher(voucher),
				await this.ledger.ledgerName(voucher.paidFromLedgerId),
			),
		);
		await this.selfInvoices.printed('paymentVoucher', id, principal?.userId ?? null);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', pdfName(voucher.number))
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}
}

/** D4: Record payment on a purchase entry, with its own payment voucher (decision D5). */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin/purchases/entries')
export class PurchasePaymentVouchersController {
	constructor(private readonly selfInvoices: SelfInvoicesService) {}

	@AtPlace('purchaseEntry', 'act')
	@Post(':id/pay-with-voucher')
	@AddsOnce<PurchasePaymentVouchersController>('supplierPayment', ({ selfInvoices }, { id, params, principal }) =>
		selfInvoices.paidPurchaseEntry(String(params['id']), id, principal),
	)
	@HttpCode(200)
	@RequirePermissions('purchase.payment')
	@ApiOperation({ operationId: 'payPurchaseEntryWithVoucher', summary: 'Record a payment and issue its voucher' })
	pay(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SupplierPaymentWrite)) body: SupplierPaymentWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.selfInvoices.payPurchaseEntry(id, body, principal);
	}

	@AtPlace('purchaseEntry', 'see')
	@Get(':id/payment-vouchers')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@ApiOperation({ operationId: 'purchaseEntryPaymentVouchers', summary: 'The payment vouchers of a purchase entry' })
	paymentVouchers(@Param('id') id: string) {
		return this.selfInvoices.paymentVouchersFor('purchaseEntry', id);
	}
}
