import { Inject, Injectable } from '@nestjs/common';
import type { ORDER_DATE_FIELDS, Order, Shipment } from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type DateRecordFacts,
	parcelOnTheWay,
	type ShipmentRepository,
	shipmentStatusOf,
} from '@saha-textile/core-domain';

import { ADMIN_ORDER_REPOSITORY, SHIPMENT_REPOSITORY } from '../infra/tokens';
import type { DateReader } from './date-records';

/** A parcel leaves on or after the day its order was made (OS-16). */
export const shippedOnFacts = (order: Pick<Order, 'createdAt'>): DateRecordFacts => ({
	follows: [{ event: 'order', on: order.createdAt }],
});

/** A parcel is delivered on or after the day it left; several marked at once, after the last of them left. */
export const deliveredOnFacts = (
	order: Pick<Order, 'createdAt'>,
	parcels: readonly Pick<Shipment, 'shippedOn'>[],
): DateRecordFacts => ({
	follows: [
		...parcels.map(({ shippedOn }) => ({ event: 'shipped' as const, on: shippedOn })),
		{ event: 'order', on: order.createdAt },
	],
});

@Injectable()
export class OrderDateRecords {
	readonly readers: Readonly<Record<(typeof ORDER_DATE_FIELDS)[number], DateReader>>;

	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(SHIPMENT_REPOSITORY) shipments: Pick<ShipmentRepository, 'listByOrder'>,
	) {
		const order = async (id: string | undefined) => (id ? orders.findById(id) : null);
		const step = { ask: ['order.update', 'order.ship'], enter: 'order.ship', place: 'order' } as const;
		this.readers = {
			'order.orderedOn': {
				ask: ['order.create', 'order.update'],
				enter: 'order.create',
				place: 'order',
				// It follows nothing: a new order has no record yet, and any order there is will do.
				read: async ({ record }) => (record && !(await order(record)) ? null : {}),
			},
			// A plan of the order's own: it follows nothing, so any order there is will do.
			'order.shipOnOrAfter': {
				ask: ['order.edit'],
				enter: 'order.edit',
				place: 'order',
				read: async ({ record }) => (await order(record)) && {},
			},
			'order.shippedOn': {
				...step,
				read: async ({ record }) => {
					const saved = await order(record);
					return saved && shippedOnFacts(saved);
				},
			},
			'order.deliveredOn': {
				...step,
				// The parcel named, or every parcel still on its way (Delivered, for the order as a whole).
				read: async ({ record, row }) => {
					const saved = await order(record);
					if (!saved) return null;
					const parcels = await shipments.listByOrder(saved.id);
					return deliveredOnFacts(
						saved,
						parcels.filter((parcel) =>
							row ? parcel.id === row : parcelOnTheWay(shipmentStatusOf(parcel)),
						),
					);
				},
			},
		};
	}
}
