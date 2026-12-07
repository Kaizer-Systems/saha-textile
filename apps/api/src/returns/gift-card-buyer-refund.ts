import { Controller, HttpCode, Inject, Injectable, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { GiftCard, RefundVoucher } from '@saha-textile/contracts';
import type { TransactionManagerPort } from '@saha-textile/core-domain';

import { AdminOrdersService } from '../admin-orders/admin-orders.service';
import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience, RequirePermissions } from '../auth/session.guard';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import { TRANSACTION_MANAGER } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { RefundVouchersService } from './refund-vouchers.service';

/**
 * Gift cards decision 3 (a), stated on the gift card page before paying: a buyer may have their money back on a card
 * they bought within 7 days, only while nobody has added it. The way back is checked first; then the card is refunded
 * (its lot emptied, its sale undone in the books, the order no longer counting it) and the money goes back through the
 * order's own payments, each with its RF voucher; the order's money is worked out again.
 */
@Injectable()
export class GiftCardBuyerRefundService {
	constructor(
		private readonly giftCards: GiftCardsService,
		private readonly vouchers: RefundVouchersService,
		private readonly orders: AdminOrdersService,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
	) {}

	async refund(
		cardId: string,
		actor: { id: string | null; name: string | null },
		now = new Date(),
	): Promise<{ card: GiftCard; vouchers: RefundVoucher[] }> {
		const card = await this.giftCards.card(cardId);
		const plan = await this.vouchers.giftCardRefundPlan(card.orderId ?? '', card.amountINR);
		const at = now.toISOString();
		const refunded = await this.tx.withTransaction((context) =>
			this.giftCards.undoSale(cardId, actor, context, now),
		);
		const vouchers = await this.vouchers.giftCardRefund(
			{ ...plan, order: await this.orders.get(plan.order.id) },
			actor,
			now,
		);
		// The order no longer counts the card and its money went back: its balance is worked out again.
		await this.tx.withTransaction(async (context) => {
			const order = await this.orders.get(plan.order.id);
			await this.orders.settle(order, order.revision, actor, at, context, {
				kind: 'payment',
				detail: { giftCardRefunded: card.last4, amountINR: card.amountINR },
			});
		});
		return { card: refunded, vouchers };
	}
}

/** Customers › Gift cards › a card: Refund to buyer (within 7 days, not yet added). */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@Controller('admin/gift-cards')
export class GiftCardBuyerRefundController {
	constructor(private readonly refunds: GiftCardBuyerRefundService) {}

	@Post(':id/refund-to-buyer')
	@HttpCode(200)
	@RequirePermissions('customer.update')
	@ApiOperation({
		operationId: 'refundGiftCardToBuyer',
		summary: 'Give a bought card’s money back to its buyer (within 7 days, nobody having added it)',
	})
	refund(
		@Param('id') id: string,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<{ card: GiftCard; vouchers: RefundVoucher[] }> {
		return this.refunds.refund(id, { id: principal?.userId ?? null, name: null });
	}
}
