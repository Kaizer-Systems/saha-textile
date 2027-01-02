import { Body, Controller, Get, Header, HttpCode, NotFoundException, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	ChargebackRecoveryWrite,
	ChargebackWriteOffApprove,
	ChargebackWriteOffWrite,
	DisputeHoldReleaseWrite,
	DisputeLostPreviewQuery,
	PaymentDisputeCloseWrite,
	PaymentDisputeConfirmWrite,
	PaymentDisputeDiscardWrite,
	PaymentDisputeOpenWrite,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { orderReceiptData } from '../documents/record-prints';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { PaymentDisputesService } from './payment-disputes.service';
import { seeList } from '../locations/location-reach.guard';
import { AtPlace, NotPlaceBound, WithinReach } from '../locations/place.decorator';

/** Payment disputes and chargebacks (30 Nov 2026): recorded and closed by whoever may post to the books. */
@ApiTags(API_TAGS.payments)
@Audience('admin')
@Controller('admin')
export class PaymentDisputesController {
	constructor(
		private readonly disputes: PaymentDisputesService,
		private readonly formats: DocumentFormatsService,
	) {}

	@AtPlace('order', 'see')
	@Get('orders/:id/disputes')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({ operationId: 'listOrderDisputes', summary: 'An order’s payment disputes and chargebacks' })
	list(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.disputes.orderView(id, principal);
	}

	@NotPlaceBound(
		'what a buyer owes the company after lost disputes: a buyer’s balance is with the company, not a location',
	)
	@Get('customers/:id/owed')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('customer.index')
	@ApiOperation({ operationId: 'getCustomerOwed', summary: 'What a customer still owes after lost payment disputes' })
	customerOwed(@Param('id') id: string) {
		return this.disputes.owedBy(id);
	}

	@NotPlaceBound(
		'what a business owes the company after lost disputes: its balance is with the company, not a location',
	)
	@Get('businesses/:id/owed')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('business.index')
	@ApiOperation({ operationId: 'getBusinessOwed', summary: 'What a business account still owes after lost disputes' })
	businessOwed(@Param('id') id: string) {
		return this.disputes.owedBy(id);
	}

	@WithinReach('see')
	@Get('disputes/open')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'listOpenDisputes', summary: 'Drafts and open payment disputes, oldest first' })
	async open(@Principal() principal?: AuthenticatedPrincipal) {
		// The disputes of the locations the person may see (each dispute is kept at its order's location).
		const see = seeList(principal);
		const open = await this.disputes.listOpen();
		return see ? open.filter((dispute) => see.includes(dispute.locationId)) : open;
	}

	@AtPlace('order', 'act')
	@Post('orders/:id/disputes')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'openOrderDispute', summary: 'Record a dispute or chargeback the gateway opened' })
	record(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentDisputeOpenWrite)) body: PaymentDisputeOpenWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.disputes.open(id, body, principal?.userId ?? null);
	}

	@AtPlace('paymentDispute', 'see')
	@Get('disputes/:id/lost-preview')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'previewLostDispute',
		summary: 'What recording a lost dispute would settle, before it is saved',
	})
	lostPreview(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(DisputeLostPreviewQuery)) query: DisputeLostPreviewQuery,
	) {
		return this.disputes.lostPreview(id, query.creditNoteId ?? null);
	}

	@AtPlace('paymentDispute', 'act')
	@Post('disputes/:id/confirm')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'confirmDispute', summary: 'Confirm a draft dispute with the gateway’s figures' })
	confirm(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentDisputeConfirmWrite)) body: PaymentDisputeConfirmWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.disputes.confirm(id, body, principal?.userId ?? null);
	}

	@AtPlace('paymentDispute', 'act')
	@Post('disputes/:id/discard')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'discardDispute',
		summary: 'Discard a draft dispute, with why: the order and the wallet money it held are let go',
	})
	discard(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentDisputeDiscardWrite)) body: PaymentDisputeDiscardWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.disputes.discard(id, body, principal?.userId ?? null);
	}

	@AtPlace('paymentDispute', 'act')
	@Post('disputes/:id/close')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'closeDispute', summary: 'Record how a dispute ended: won or lost' })
	close(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentDisputeCloseWrite)) body: PaymentDisputeCloseWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.disputes.close(id, body, principal?.userId ?? null);
	}

	@AtPlace('paymentDispute', 'act')
	@Post('disputes/:id/let-go')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'letGoDisputeHold',
		summary: 'Let an order go on although a dispute holds it, with why',
	})
	letGo(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DisputeHoldReleaseWrite)) body: DisputeHoldReleaseWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.disputes.letGo(id, body, principal?.userId ?? null);
	}

	@AtPlace('paymentDispute', 'act')
	@Post('disputes/:id/recoveries')
	@AddsOnce<PaymentDisputesController>('disputeRecovery', ({ disputes }, { id }) => disputes.get(id))
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'recoverDispute', summary: 'Record money a customer paid back after a lost dispute' })
	recover(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ChargebackRecoveryWrite)) body: ChargebackRecoveryWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.disputes.recover(id, body, principal?.userId ?? null, new Date(), principal);
	}

	@AtPlace('paymentDispute', 'see')
	@Get('disputes/:id/recoveries/:index/receipt')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'disputeRecoveryReceipt',
		summary: 'The receipt of a payment back after a lost dispute (PDF)',
	})
	async receipt(@Param('id') id: string, @Param('index') index: string, @Res() reply: FastifyReply) {
		const at = Number(index);
		if (!Number.isInteger(at) || at < 0) throw new NotFoundException(accountsRefusal('receipt_not_issued'));
		const { order, payment } = await this.disputes.recoveryReceipt(id, at);
		// Locations brief §9b: the order's ship-from location.
		const seller = await this.formats.sellerOf({
			doc: 'receipt',
			id: `${id}:${at}`,
			locationId: order.shipsFromLocationId ?? null,
			issuedAt: payment.recordedAt,
		});
		// A recovery's number is held by its dispute in the register, which says the paper (a money receipt) and its day.
		const issued = await this.formats.issuedReceipt(payment.receiptNumber, id);
		const homeCountry = await this.formats.homeCountry();
		const pdf = await this.formats.renderActive(
			'receipt',
			orderReceiptData(order, payment, seller, homeCountry, issued),
		);
		void reply
			.header('Content-Type', 'application/pdf')
			.header(
				'Content-Disposition',
				`inline; filename="${String(payment.receiptNumber).replace(/\//g, '-')} receipt.pdf"`,
			)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}

	@AtPlace('paymentDispute', 'act')
	@Post('disputes/:id/write-off')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'writeOffDispute', summary: 'Ask to write off what a customer still owes' })
	writeOff(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ChargebackWriteOffWrite)) body: ChargebackWriteOffWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.disputes.writeOff(id, body, principal);
	}

	@AtPlace('paymentDispute', 'act')
	@Post('disputes/:id/write-off/approve')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'approveDisputeWriteOff', summary: 'Approve a write-off (super admin)' })
	approve(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ChargebackWriteOffApprove)) body: ChargebackWriteOffApprove,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.disputes.approveWriteOff(id, body, principal);
	}
}
