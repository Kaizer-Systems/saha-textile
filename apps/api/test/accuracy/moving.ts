import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	LocationWrite,
	type StockTransfer,
	TransferPackWrite,
	TransferReceiveWrite,
	TransferRequestWrite,
} from '@saha-textile/contracts';

import { LocationsService } from '../../src/locations/locations.service';
import { TransfersService } from '../../src/transfers/transfers.service';
import { OWNER_ID, owner, service } from './boot';

/** A location in Kolkata that holds stock, under a registration of the company's. */
export async function addPlace(
	app: NestFastifyApplication,
	name: string,
	shortCode: string,
	gstRegistrationId = 'gst_one',
): Promise<string> {
	const location = await service(app, LocationsService).create(
		LocationWrite.parse({
			name,
			shortCode,
			warehouse: true,
			store: true,
			shipsOnline: false,
			address: '1 Gariahat Road',
			pin: '700019',
			city: 'Kolkata',
			stateCode: '19',
			gstRegistrationId,
		}),
		OWNER_ID,
	);
	return location.id;
}

/**
 * Sends pieces from one location to another, as staff do: asked for, packed, sealed and dispatched; `ewayBill` for goods
 * worth enough to need one.
 */
export async function sendStock(
	app: NestFastifyApplication,
	move: {
		from: string;
		to: string;
		lines: { variantId: string; quantity: number }[];
		at?: Date;
		ewayBill?: boolean;
	},
): Promise<StockTransfer> {
	const transfers = service(app, TransfersService);
	const at = move.at ?? new Date();
	const asked = await transfers.send(
		TransferRequestWrite.parse({ fromLocationId: move.from, toLocationId: move.to, lines: move.lines }),
		owner,
		at,
	);
	return transfers.pack(
		asked.id,
		TransferPackWrite.parse({
			lines: asked.lines.map((line) => ({ lineId: line.lineId, packed: line.quantity })),
			vehicle: 'WB 26 C 4411',
			boxes: 1,
			sealNumber: 'SEAL-1',
			...(move.ewayBill
				? {
						ewayBillNumber: '191234567890',
						ewayBillMadeAt: at.toISOString(),
						ewayBillValidUntil: new Date(at.getTime() + 24 * 3_600_000).toISOString(),
					}
				: {}),
			version: asked.version,
			dispatch: true,
		}),
		owner,
		at,
	);
}

/** Counts a transfer in where it was sent: everything unless said, `short` naming what becomes of the rest. */
export async function receiveStock(
	app: NestFastifyApplication,
	gone: StockTransfer,
	count: { arrived?: number; damaged?: number; short?: 'carrier_claim' | 'transit_loss'; at?: Date } = {},
): Promise<StockTransfer> {
	return service(app, TransfersService).receive(
		gone.id,
		TransferReceiveWrite.parse({
			lines: gone.lines.map((line) => ({
				lineId: line.lineId,
				arrived: count.arrived ?? line.quantity,
				damaged: count.damaged ?? 0,
			})),
			...(count.short ? { short: count.short } : {}),
			version: gone.version,
		}),
		owner,
		count.at ?? new Date(),
	);
}
