import { Inject, Injectable } from '@nestjs/common';
import type { StockTransfer, TRANSFER_DATE_FIELDS } from '@saha-textile/contracts';
import type { DateRecordFacts, TransferRepository } from '@saha-textile/core-domain';

import { TRANSFER_REPOSITORY } from '../infra/tokens';
import type { DateReader } from './date-records';

/** The carrier pays for lost pieces on or after the day they were found missing. */
export const carrierClaimFacts = (transfer: Pick<StockTransfer, 'timeline'>): DateRecordFacts => ({
	follows: [{ event: 'missing', on: transfer.timeline.find(({ status }) => status === 'received_short')?.at }],
});

/** The days of stock moved between locations. */
@Injectable()
export class TransferDateRecords {
	readonly readers: Readonly<Record<(typeof TRANSFER_DATE_FIELDS)[number], DateReader>>;

	constructor(@Inject(TRANSFER_REPOSITORY) transfers: Pick<TransferRepository, 'get'>) {
		/** The portal's two times of a transfer's e-way bill: the order of the two is the form's, sent together. */
		const eWayBill: DateReader = {
			ask: ['transfer.manage'],
			enter: 'transfer.manage',
			place: 'transfer',
			read: async ({ record }) => (record && (await transfers.get(record)) ? {} : null),
		};
		this.readers = {
			// A request being made: nothing but today and the planning horizon limits it.
			'transfer.neededBy': {
				ask: ['transfer.create', 'transfer.manage'],
				enter: 'transfer.create',
				place: null,
				read: async () => ({}),
			},
			'transfer.ewayBillMadeAt': eWayBill,
			'transfer.ewayBillValidUntil': eWayBill,
			'transfer.claimReceivedOn': {
				ask: ['accounts.post'],
				enter: 'accounts.post',
				place: 'transfer',
				read: async ({ record }) => {
					const transfer = record ? await transfers.get(record) : null;
					return transfer && carrierClaimFacts(transfer);
				},
			},
		};
	}
}
