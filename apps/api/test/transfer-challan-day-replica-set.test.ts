import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { type StockTransfer, TransferClaimPaidWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { TransferClaimsService } from '../src/transfers/transfer-claims.service';
import { TransfersService } from '../src/transfers/transfers.service';
import { bootOn, canRun, gstin, owner, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { addPlace, receiveStock, sendStock } from './accuracy/moving';
import { oneStore, supplierOf } from './accuracy/one-store';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('tr_problem_');

/**
 * A stock transfer's delivery challan (Rule 55) carries the day the goods left, in India, however often it is printed:
 * on the way, after they are received a piece short, and after the carrier pays part of the claim.
 */
const DATABASE = 'saha_textile_s59_challan_test';
const { tant } = CATALOGUE;

/** 02:00 on 20 August in India: still the 19th in UTC. */
const LEFT = new Date('2026-08-19T20:30:00.000Z');
const RECEIVED = new Date('2026-08-22T06:00:00.000Z');
const CLAIM_PAID = new Date('2026-09-10T06:00:00.000Z');

describe.skipIf(!canRun())('the day on a transfer’s delivery challan', () => {
	let app: NestFastifyApplication;
	let warehouse = '';
	let shop = '';
	let bankId = '';

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId: warehouse, bankId } = await oneStore(app, '2026-04-01'));
		shop = await addPlace(app, 'Gariahat shop', 'GRH');
		await addCatalogue();
		const { id: supplierId } = await supplierOf(app, 'Phulia Weavers', {
			kind: 'regular',
			gstin: gstin('19', 'AAACP1234A'),
			pan: 'AAACP1234A',
		});
		await buy(app, {
			supplierId,
			locationId: warehouse,
			number: 'PW-1',
			date: '2026-08-10',
			lines: [{ variantId: tant.variantId, quantity: 10, unitPriceINR: 1_000 }],
		});
	}, 180_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	it('is the day it left, on the way, once received and once a claim is paid', async () => {
		// The worker that turns the paper into a PDF is not part of this: what is given to it to print is read here.
		const drawn = vi
			.spyOn(service(app, DocumentFormatsService), 'renderActive')
			.mockResolvedValue(new Uint8Array());
		const printed = async (transfer: StockTransfer) => {
			await service(app, TransfersService).print(transfer.id, owner);
			const data = drawn.mock.lastCall?.[1];
			return [data?.doc, data?.date, data?.values['date']];
		};
		const day = ['deliveryChallan', '2026-08-20', '2026-08-20'];

		const lines = [{ variantId: tant.variantId, quantity: 4 }];
		const gone = await sendStock(app, { from: warehouse, to: shop, lines, at: LEFT });
		expect(await printed(gone)).toEqual(day);

		const short = await receiveStock(app, gone, { arrived: 2, short: 'carrier_claim', at: RECEIVED });
		expect(short.updatedAt).toBe(RECEIVED.toISOString());
		expect(await printed(short)).toEqual(day);

		const paid = await service(app, TransferClaimsService).paid(
			short.id,
			TransferClaimPaidWrite.parse({
				amountINR: 800,
				receivedOn: '2026-09-10',
				ledgerId: bankId,
				reference: 'UTR 5521',
				version: short.version,
			}),
			owner,
			CLAIM_PAID,
		);
		expect(paid.updatedAt).toBe(CLAIM_PAID.toISOString());
		expect(await printed(paid)).toEqual(day);
	}, 60_000);
});
