import { Inject, Injectable } from '@nestjs/common';
import type { SALE_EVENT_DATE_FIELDS } from '@saha-textile/contracts';
import type { ShopEventRepository } from '@saha-textile/core-domain';

import { SHOP_EVENT_REPOSITORY } from '../infra/tokens';
import type { DateReader } from './date-records';

/**
 * A sale event's start and end. Neither is read from the saved event: the form's other box may have changed since, so
 * the calendar takes it from the form and the save from the request.
 */
@Injectable()
export class SaleEventDateRecords {
	readonly readers: Readonly<Record<(typeof SALE_EVENT_DATE_FIELDS)[number], DateReader>>;

	constructor(@Inject(SHOP_EVENT_REPOSITORY) events: Pick<ShopEventRepository, 'findById'>) {
		const reader: DateReader = {
			ask: ['event.create', 'event.edit', 'event.index'],
			enter: 'event.edit',
			place: null,
			read: async ({ record }) => (record && !(await events.findById(record)) ? null : {}),
		};
		this.readers = { 'saleEvent.startsAt': reader, 'saleEvent.endsAt': reader };
	}
}
