import { Inject, Injectable } from '@nestjs/common';
import type {
	AuditLogRepository,
	MailedOrder,
	PurchaseOrderRepository,
	TransactionContext,
} from '@saha-textile/core-domain';

import { forgetOnce } from '../common/once/adding-once';
import { AUDIT_LOG_REPOSITORY, PURCHASE_ORDER_REPOSITORY } from '../infra/tokens';
import { purchasingRecord } from './purchasing-support';

/** What an order says of its sending, as it was before it was sent for the first time. */
const UNSENT = {
	status: 'draft',
	sentAt: null,
	sentVia: null,
	sentBy: null,
	shopSnapshot: null,
	supplierOnPaper: null,
} as const;

/**
 * Purchase orders whose mail can't go after all. The mailbox that gives the mail up, in whichever copy, calls this in
 * the step that writes it down.
 */
@Injectable()
export class UnsentOrders {
	constructor(
		@Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: Pick<PurchaseOrderRepository, 'findById' | 'save'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly log: Pick<AuditLogRepository, 'append'>,
	) {}

	/**
	 * The order says again what it said before its mail: one sent for the first time is a draft. One changed meanwhile
	 * stays as it is. The history says it either way.
	 */
	async takeBack({ id, version, before }: MailedOrder, context: TransactionContext): Promise<void> {
		await forgetOnce('purchaseOrderMail', context);
		const order = await this.orders.findById(id, context);
		if (!order) return;
		const updatedAt = new Date().toISOString();
		const unchanged = order.version === version;
		if (unchanged) await this.orders.save({ ...order, ...(before ?? UNSENT), updatedAt }, version, context);
		const again = unchanged && !before ? ' The order is a draft again.' : '';
		await this.log.append(
			purchasingRecord({
				actor: order.sentBy,
				action: 'purchase.order.send_refused',
				entityType: 'purchase_order',
				entityId: id,
				text: `The email with ${order.number} for ${order.supplierName} could not be sent.${again}`,
			}),
			context,
		);
	}
}
