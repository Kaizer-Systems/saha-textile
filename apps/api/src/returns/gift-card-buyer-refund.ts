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
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Gift cards decision 3 (a), stated on the gift card page before paying: a buyer may have their money back on a card
 * they bought within 7 days, only while nobody has added it. The way back is checked first. Then ONE transaction undoes
 * the card (its lot emptied, its sale out of the books, the order no longer counting it), saves the refund vouchers
 * "to send" under the card's own event key with the payments' caps, and works the order's money out again; a second
 * press or a second copy finds the card already refunded, or the key taken, and changes nothing (A-76, RR-02). The
 * vouchers are then sent one by one through the order's own payments.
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
		const { refunded, made } = await this.tx.withTransaction(async (context) => {
			const refunded = await this.giftCards.undoSale(cardId, actor, context, now);
			// The order as the undo left it (the card's line marked), read in this transaction.
			const order = await this.orders.get(plan.order.id);
			const made = await this.vouchers.giftCardIntents(order, cardId, card.amountINR, actor, now, context);
			// The order no longer counts the card and its money is on its way back: its money is worked out again.
			await this.orders.settle(order, order.revision, actor, at, context, {
				kind: 'payment',
				detail: { giftCardRefunded: card.last4, amountINR: card.amountINR },
			});
			return { refunded, made };
		});
		return { card: refunded, vouchers: await this.vouchers.sendGiftCardRefund(made, actor, now) };
	}
}

/** Customers › Gift cards › a card: Refund to buyer (within 7 days, not yet added). */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@Controller('admin/gift-cards')
export class GiftCardBuyerRefundController {
	constructor(private readonly refunds: GiftCardBuyerRefundService) {}

	@NotPlaceBound('a gift card belongs to its buyer and is sold by the company, not by a location')
	@Post(':id/refund-to-buyer')
	@HttpCode(200)
	// Users and Roles round 2: a gift card's money back to its buyer is Give money back, not Edit customers.
	@RequirePermissions('refund.action')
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
