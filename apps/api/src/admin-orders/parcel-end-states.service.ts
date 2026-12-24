import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AdminOrderDetail, Order, ParcelBackOnWayWrite, Shipment } from '@saha-textile/contracts';
import {
	istDay,
	orderMovedByParcels,
	parcelBackOnWay,
	parcelBackOnWayProblem,
	parcelEndedAs,
	parcelOnTheWay,
	parcelStateOf,
	shipmentStatusOf,
	type AdminOrderRepository,
	type CreditNoteRepository,
	type OrderReturnRepository,
	type ParcelEndState,
	type ShipmentRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import {
	ADMIN_ORDER_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	ORDER_RETURN_REPOSITORY,
	SHIPMENT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { refuseStale } from '../orders-setup/orders-audit';
import { AdminOrdersService, historyEntry, metaOf, type Actor } from './admin-orders.service';
import { parcelMoved, refuseIfMoved } from './order-moved';

/**
 * How a parcel ends without reaching the buyer, and how a wrong end is put right.
 *
 * A parcel that came back undelivered is `returned`; one the courier lost, or damaged on the way, is `lost`. The mark
 * is made in the same transaction as the parcel's draft credit note (`ReturnsService`), by a save that lands only
 * while the parcel is still on its way, so two presses or two API copies end a parcel once. The order's own status is
 * then worked out from all its parcels by the one rule (`orderMovedByParcels`): Delivered when another parcel
 * reached the buyer, Not delivered when none did, unchanged while something is still to come.
 *
 * A parcel marked delivered, come back or lost by mistake goes back to "on the way" with a reason; what it was marked
 * as stays on the parcel, and the order's status is worked out again the same way.
 */
@Injectable()
export class ParcelEndStatesService {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(SHIPMENT_REPOSITORY)
		private readonly shipments: Pick<ShipmentRepository, 'listByOrder' | 'saveIfStatus'>,
		@Inject(CREDIT_NOTE_REPOSITORY) private readonly notes: Pick<CreditNoteRepository, 'listForOrder'>,
		@Inject(ORDER_RETURN_REPOSITORY) private readonly returns: Pick<OrderReturnRepository, 'listForOrder'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AdminOrdersService) private readonly admin: Pick<AdminOrdersService, 'detail'>,
	) {}

	private async order(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(codedRefusal('order_missing', 'That order does not exist', 'id'));
		return order;
	}

	private parcel(shipments: readonly Shipment[], shipmentId: string): Shipment {
		const shipment = shipments.find((row) => row.id === shipmentId);
		if (!shipment)
			throw new NotFoundException(codedRefusal('parcel_missing', 'No such parcel on this order', 'shipmentId'));
		return shipment;
	}

	/**
	 * The order after one of its parcels changed: the parcel line in its History, what the list's parcel filters read,
	 * and its status as the parcels now make it (closed when they end it, open again when one is back on its way).
	 * Saved over the revision read in this transaction.
	 */
	private async saveOrder(
		order: Order,
		after: readonly Shipment[],
		entry: ReturnType<typeof historyEntry>,
		actor: Actor,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const reached = orderMovedByParcels(order, after, at);
		const next: Order = {
			...order,
			...reached,
			// A copy of the parcels' progress for the list's filters: written here, in the parcel's own transaction.
			parcelState: parcelStateOf(order.lines, after),
			history: [
				...order.history,
				entry,
				...(reached ? [historyEntry(actor, at, 'status', { from: order.status, to: reached.status })] : []),
			],
		};
		await refuseStale(
			() => this.orders.update(next, order.revision, context, metaOf(next)),
			'Someone else changed this order first',
		);
	}

	/**
	 * Marks a parcel come back or lost, inside the caller's transaction (the one that drafts its credit note). True
	 * when this call ended it; false when it had ended that way already (a second press, a second API copy run again
	 * by the database), and then nothing is written. Refused for a parcel that was delivered or ended the other way.
	 */
	async end(
		orderId: string,
		shipmentId: string,
		to: ParcelEndState,
		why: { note: string | null },
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<boolean> {
		const shipments = await this.shipments.listByOrder(orderId);
		const shipment = this.parcel(shipments, shipmentId);
		const was = shipmentStatusOf(shipment);
		if (was === to) return false;
		if (!parcelOnTheWay(was)) throw parcelMoved(was);
		const at = now.toISOString();
		const ended = parcelEndedAs(shipment, to, { day: istDay(now), at, note: why.note });
		// The save lands only while the parcel is still where it was read: the claim that makes two requests one end.
		if (!(await this.shipments.saveIfStatus(ended, was, context))) throw parcelMoved(to);
		const order = await this.order(orderId);
		await this.saveOrder(
			order,
			shipments.map((row) => (row.id === shipmentId ? ended : row)),
			historyEntry(actor, at, 'shipment', {
				comment: why.note,
				detail: { parcel: shipment.number, to, source: 'staff' },
			}),
			actor,
			at,
			context,
		);
		return true;
	}

	/**
	 * A parcel marked delivered, come back or lost by mistake is set back to "on the way". Refused while a credit note
	 * made for the parcel, or a return of its pieces, still stands: that is undone first, so no money or stock is left
	 * resting on a parcel that is travelling again.
	 */
	async backOnWay(
		orderId: string,
		shipmentId: string,
		write: ParcelBackOnWayWrite,
		actor: Actor,
		now = new Date(),
	): Promise<AdminOrderDetail> {
		const at = now.toISOString();
		await this.tx.withTransaction(async (context) => {
			const order = await this.order(orderId);
			const shipments = await this.shipments.listByOrder(orderId);
			const shipment = this.parcel(shipments, shipmentId);
			const was = shipmentStatusOf(shipment);
			// A pop-up left open after the parcel changed asks nothing of it as it is now.
			refuseIfMoved(was, write.from, parcelMoved);
			const back = parcelBackOnWay(shipment, { at, by: actor.id, reason: write.reason });
			if (!back)
				throw new ConflictException(
					codedRefusal('parcel_on_its_way', 'That parcel is on its way already', 'shipmentId'),
				);
			if (order.revision !== write.revision)
				throw new ConflictException(
					codedRefusal('stale_revision', 'Someone else changed this order first', 'revision'),
				);
			const notes = await this.notes.listForOrder(orderId);
			const returns = await this.returns.listForOrder(orderId);
			const problem = parcelBackOnWayProblem(shipment, {
				notes: notes.filter((note) => note.status !== 'cancelled'),
				returns: returns.filter((entry) => entry.status !== 'cancelled'),
			});
			if (problem)
				throw new ConflictException(
					codedRefusal(problem, 'Undo what was made for this parcel first', 'shipmentId'),
				);
			if (!(await this.shipments.saveIfStatus(back, was, context))) throw parcelMoved(was);
			await this.saveOrder(
				order,
				shipments.map((row) => (row.id === shipmentId ? back : row)),
				historyEntry(actor, at, 'shipment', {
					comment: write.reason,
					detail: { parcel: shipment.number, to: 'shipped', source: 'staff', backOnWay: true, was },
				}),
				actor,
				at,
				context,
			);
		});
		return this.admin.detail(orderId, now);
	}
}
