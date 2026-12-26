import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, ProductModel, StockTransferModel } from '@saha-textile/adapters-db-mongo';
import { GstRegistrationWrite, type StockTransfer } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { bootOn, type Books, canRun, gstin, refusal, rs, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { addPlace, receiveStock, sendStock } from './accuracy/moving';
import { ONE_STORE_PAN, oneStore, supplierOf } from './accuracy/one-store';

/**
 * A saree with an empty HSN box takes its category's code wherever it is moved: to another GSTIN, short on arrival, and
 * when it was already on its way with no code kept. Bought at ₹1,000 with 5% GST.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s35_hsn_test pnpm --filter @saha-textile/api exec vitest run --fsModuleCache=false test/transfer-hsn-from-category-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s35_hsn_test';
const { tant } = CATALOGUE;

describe.skipIf(!canRun())('a piece that takes its HSN from its category is moved like any other', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let warehouse = '';
	let shop = '';
	let otherGstin = '';
	const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ books, storeId: warehouse } = await oneStore(app, '2026-04-01'));
		await service(app, CompanyService).saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: gstin('19', ONE_STORE_PAN, '2'),
				legalName: 'Second business',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_two',
		);
		shop = await addPlace(app, 'Gariahat shop', 'GRH');
		otherGstin = await addPlace(app, 'Salt Lake studio', 'SLK', 'gst_two');
		await addCatalogue();
		await ProductModel.collection.updateOne({ _id: tant.productId as never }, { $set: { hsnCode: null } });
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
			lines: [{ variantId: tant.variantId, quantity: 30, unitPriceINR: 1_000 }],
		});
	}, 180_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	const send = (to: string) =>
		sendStock(app, { from: warehouse, to, lines: [{ variantId: tant.variantId, quantity: 4 }] });
	/** As a transfer that left before its code was read again at Dispatch keeps it. */
	const withNoCode = async (gone: StockTransfer) => {
		await StockTransferModel.collection.updateOne({ _id: gone.id as never }, { $set: { 'lines.0.hsn': null } });
		return gone;
	};
	const inputTax = async () => {
		const trial = await books.trial(today());
		return (trial['Input CGST'] ?? 0) + (trial['Input SGST'] ?? 0);
	};

	it('goes to another GSTIN on a branch invoice under the category’s code, and is received short there', async () => {
		const gone = await send(otherGstin);
		expect(gone.lines[0]?.hsn).toBe(tant.hsn);
		expect(gone.branchInvoice).toMatchObject({ taxableINR: 4_000, cgstINR: 100, sgstINR: 100 });
		const there = await receiveStock(app, gone, { arrived: 3, short: 'transit_loss' });
		expect(there).toMatchObject({ status: 'received_short', shortValueINR: 1_000 });
	}, 60_000);

	it('is received short within one GSTIN, taking back the input tax of the lost piece', async () => {
		const gone = await send(shop);
		const before = await inputTax();
		const here = await receiveStock(app, gone, { arrived: 3, short: 'transit_loss' });
		expect(here.lostInputTax).toEqual({ cgstINR: 25, sgstINR: 25 });
		expect(before - (await inputTax())).toBe(rs(50));
	}, 60_000);

	it.each([
		['within one GSTIN', () => shop, { cgstINR: 25, sgstINR: 25 }],
		['to another GSTIN', () => otherGstin, { cgstINR: 0, sgstINR: 0 }],
	])(
		'already on its way with no code kept, is received short %s',
		async (_where, to, lostInputTax) => {
			const gone = await withNoCode(await send(to()));
			const here = await receiveStock(app, gone, { arrived: 3, short: 'transit_loss' });
			expect(here.status).toBe('received_short');
			expect(here.lostInputTax ?? { cgstINR: 0, sgstINR: 0 }).toEqual(lostInputTax);
			// The line stays as its paper printed it.
			expect(here.lines[0]?.hsn).toBeNull();
		},
		60_000,
	);

	it('waits only until a code is typed when none is found anywhere', async () => {
		const gone = await withNoCode(await send(shop));
		const categories = getMongoose().connection.collection('categories');
		await categories.updateOne({ slug: 'acc-sarees' }, { $set: { hsnCode: null } });
		expect(await refusal(receiveStock(app, gone, { arrived: 3, short: 'transit_loss' }))).toBe(
			`transfer_hsn_missing:${tant.sku}`,
		);
		await categories.updateOne({ slug: 'acc-sarees' }, { $set: { hsnCode: tant.hsn } });
		expect((await receiveStock(app, gone, { arrived: 3, short: 'transit_loss' })).status).toBe('received_short');
	}, 60_000);
});
