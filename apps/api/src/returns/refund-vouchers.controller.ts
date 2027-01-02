import { Body, Controller, Get, Header, HttpCode, Param, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	CancelAndRefundWrite,
	MoneyLeftRefundWrite,
	RefundByHand,
	WaitingPiecesCancelWrite,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { refundVoucherData } from '../documents/refund-voucher-print';
import { EditLogService } from '../ledger/edit-log';
import { API_TAGS } from '../openapi-tags';
import { RefundVouchersService } from './refund-vouchers.service';
import { SetOffService } from './set-off.service';
import { AtPlace } from '../locations/place.decorator';

const actorOf = (principal?: AuthenticatedPrincipal) => ({ id: principal?.userId ?? null, name: null });

/** C1: cancel a paid order and give the money back, each payment with its refund voucher. */
@ApiTags(API_TAGS.payments)
@Audience('admin')
@Controller('admin/orders')
export class CancelAndRefundController {
	constructor(
		private readonly refunds: RefundVouchersService,
		private readonly setOff: SetOffService,
	) {}

	/**
	 * Wallet brief W24: what a refund of this order's money (a cancel, or one of its credit notes) could be set off
	 * against: the business account's unpaid tax invoices, oldest first, and whether set-off may be chosen.
	 */
	@AtPlace('order', 'see')
	@Get(':id/set-off')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('refund.action')
	@ApiOperation({ operationId: 'getOrderSetOff', summary: 'Unpaid invoices a refund of this order could settle' })
	setOffView(@Param('id') id: string) {
		return this.setOff.view(id);
	}

	@AtPlace('order', 'actEvery')
	@Post(':id/cancel-and-refund')
	@HttpCode(200)
	// Users and Roles round 2: cancelling is Order, Cancel; the money back also needs Give money back.
	@RequirePermissions('order.cancel', 'refund.action')
	@ApiOperation({ operationId: 'cancelAndRefund', summary: 'Cancel a paid order before its invoice, and refund it' })
	cancelAndRefund(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CancelAndRefundWrite)) body: CancelAndRefundWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.refunds.cancelAndRefund(id, body, actorOf(principal), new Date(), principal);
	}

	@AtPlace('order', 'act')
	@Post(':id/money-left/refund')
	@HttpCode(200)
	// Users and Roles round 2: giving back held money needs See orders and Give money back, no longer Edit orders.
	@RequirePermissions('order.index', 'refund.action')
	@ApiOperation({
		operationId: 'giveBackMoneyLeft',
		summary:
			'Give back money held for pieces a stock-out note left out, the way the buyer chose (Order to Invoice brief)',
	})
	giveBackLeft(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(MoneyLeftRefundWrite)) body: MoneyLeftRefundWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.refunds.giveBackLeft(id, body, actorOf(principal), new Date(), principal);
	}

	@AtPlace('order', 'actEvery')
	@Post(':id/cancel-waiting-pieces')
	@HttpCode(200)
	// Users and Roles round 2: cancelling waiting pieces is Order, Cancel; the money back also needs Give money back.
	@RequirePermissions('order.cancel', 'refund.action')
	@ApiOperation({
		operationId: 'cancelWaitingPieces',
		summary: 'Cancel pieces still waiting for a parcel once one has left, and give their money back (OD11 Q2)',
	})
	cancelWaitingPieces(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(WaitingPiecesCancelWrite)) body: WaitingPiecesCancelWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.refunds.cancelWaitingPieces(id, body, actorOf(principal), new Date(), principal);
	}
}

/** C2: a refund voucher, its print and log; a refund the gateway refused is tried again or paid by hand. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/refund-vouchers')
export class RefundVouchersController {
	constructor(
		private readonly refunds: RefundVouchersService,
		private readonly formats: DocumentFormatsService,
		private readonly editLog: EditLogService,
	) {}

	@AtPlace('refundVoucher', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	// ROLES-B change 3: an order's refund voucher opens with See orders too, at the person's locations.
	@RequirePermissions(['accounts.index', 'order.index'])
	@ApiOperation({ operationId: 'getRefundVoucher', summary: 'One refund voucher' })
	get(@Param('id') id: string) {
		return this.refunds.view(id);
	}

	@AtPlace('refundVoucher', 'see')
	@Get(':id/log')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['accounts.index', 'order.index'])
	@ApiOperation({ operationId: 'refundVoucherLog', summary: 'A refund voucher’s edit log' })
	async log(@Param('id') id: string) {
		await this.refunds.get(id);
		return this.editLog.entries('refundVoucher', id);
	}

	@AtPlace('refundVoucher', 'see')
	@Get(':id/pdf')
	@RequirePermissions(['accounts.index', 'order.index'])
	@ApiOperation({ operationId: 'refundVoucherPdf', summary: 'A refund voucher as a PDF' })
	async pdf(@Param('id') id: string, @Res() reply: FastifyReply, @Principal() principal?: AuthenticatedPrincipal) {
		const voucher = await this.refunds.get(id);
		// Locations brief §9b: the voucher's own location.
		const seller = await this.formats.sellerOf({
			doc: 'refundVoucher',
			id: voucher.id,
			locationId: voucher.locationId ?? null,
			issuedAt: voucher.createdAt,
			day: voucher.date,
		});
		const pdf = await this.formats.renderActive('refundVoucher', refundVoucherData(voucher, seller));
		await this.refunds.printed(id, principal?.userId ?? null);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `inline; filename="${voucher.number.replace(/\//g, '-')}.pdf"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}

	@AtPlace('refundVoucher', 'act')
	@Post(':id/retry')
	@HttpCode(200)
	@RequirePermissions('refund.action')
	@ApiOperation({
		operationId: 'retryRefundVoucher',
		summary: 'Send a refund still to send, or ask its gateway again (same reference)',
	})
	retry(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.refunds.retry(id, principal?.userId ?? null, new Date(), principal);
	}

	@AtPlace('refundVoucher', 'act')
	@Post(':id/by-hand')
	@HttpCode(200)
	@RequirePermissions('refund.action')
	@ApiOperation({
		operationId: 'refundVoucherByHand',
		summary: 'Pay a refund the gateway did not make by bank transfer instead',
	})
	byHand(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(RefundByHand)) body: RefundByHand,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.refunds.byHand(id, body, principal?.userId ?? null, new Date(), principal);
	}
}
