import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, StockTransferModel } from '@saha-textile/adapters-db-mongo';
import { type GstRegistration, GstRegistrationWrite, type StockTransfer } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { InputTaxDocuments } from '../src/gst/input-tax-documents';
import { TransfersService } from '../src/transfers/transfers.service';
import { bootOn, canRun, gstin, owner, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { addPlace, receiveStock, sendStock } from './accuracy/moving';
import { ONE_STORE_PAN, oneStore, supplierOf } from './accuracy/one-store';

/**
 * The invoice for stock sent to another GSTIN keeps each line's rate and tax. The rate list is corrected afterwards, and
 * the paper printed again still adds up to its own totals; the sender's GSTR-1 and the receiver's input tax read the
 * same figures as the paper.
 *
 *   MONGODB_URI=… RUN_DB_IT=1 MONGODB_DB_NAME=saha_textile_transfer_invoice_test pnpm --filter @saha-textile/api exec vitest run test/transfer-invoice-as-issued-replica-set.test.ts
 */
const DATABASE = 'saha_textile_transfer_invoice_test';
const { tant, kurta } = CATALOGUE;
const SENT = new Date('2026-08-20T06:00:00.000Z');
const RECEIVED = new Date('2026-08-22T06:00:00.000Z');

const figure = (text: string | undefined) => Number((text ?? '').replace(/[^\d.]/g, ''));
const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100;

describe.skipIf(!canRun())('a transfer’s invoice after the rate list is corrected', () => {
	let app: NestFastifyApplication;
	let warehouse = '';
	let otherGstin = '';
	let sender: GstRegistration;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId: warehouse } = await oneStore(app, '2026-04-01'));
		const company = service(app, CompanyService);
		await company.saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: gstin('19', ONE_STORE_PAN, '2'),
				legalName: 'Second business',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_two',
		);
		sender = (await company.registrations()).find((one) => one.id === 'gst_one') as GstRegistration;
		otherGstin = await addPlace(app, 'Salt Lake studio', 'SLK', 'gst_two');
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
			lines: [
				{ variantId: tant.variantId, quantity: 20, unitPriceINR: 1_000 },
				{ variantId: kurta.variantId, quantity: 20, unitPriceINR: 800 },
			],
		});
	}, 180_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await shutDown(app);
	});

	/** A rate of the list as the company has it installed, put right to another; 7% is none of the list's own. */
	const listSays = (from: number, to: number) =>
		getMongoose()
			.connection.collection('accountsTemplates')
			.updateOne(
				{ code: 'RS-HSN-RATES' },
				{ $set: { 'versions.$[].content.entries.$[rule].ratePercent': to } },
				{ arrayFilters: [{ 'rule.ratePercent': from, 'rule.code': { $ne: '' } }] },
			);
	const paper = async (transfer: StockTransfer) => {
		const drawn = vi
			.spyOn(service(app, DocumentFormatsService), 'renderActive')
			.mockResolvedValue(new Uint8Array());
		await service(app, TransfersService).print(transfer.id, owner);
		const data = drawn.mock.lastCall?.[1];
		drawn.mockRestore();
		const column = (name: string) => (data?.rows ?? []).map(({ cells }) => figure(cells[name]));
		return { data, rates: column('gstRate'), taxable: sum(column('taxable')), tax: sum(column('tax')) };
	};
	const reported = async (number: string) => {
		const { portal } = await service(app, GstReturnsService).gstr1Between(
			sender,
			'2026-08-01',
			'2026-08-31',
			'2026-08',
		);
		const { b2b } = portal as {
			b2b: { inv: { inum: string; val: number; itms: { itm_det: Record<string, number> }[] }[] }[];
		};
		return b2b.flatMap(({ inv }) => inv).find(({ inum }) => inum === number);
	};
	const send = () =>
		sendStock(app, {
			from: warehouse,
			to: otherGstin,
			lines: [
				{ variantId: tant.variantId, quantity: 4 },
				{ variantId: kurta.variantId, quantity: 5 },
			],
			at: SENT,
		});

	it('prints and reports the lines it was issued with, adding up to its totals', async () => {
		const gone = await send();
		const invoice = gone.branchInvoice as NonNullable<StockTransfer['branchInvoice']>;
		// By hand: 4 × 1,000 + 5 × 800 = 8,000 at 5%, half CGST and half SGST.
		expect(invoice).toMatchObject({ taxableINR: 8_000, cgstINR: 200, sgstINR: 200, totalINR: 8_400 });
		expect(invoice.lines?.map((l) => [l.ratePercent, l.cgstINR, l.sgstINR])).toEqual([
			[5, 100, 100],
			[5, 100, 100],
		]);
		const before = { paper: await paper(gone), reported: await reported(invoice.number) };

		expect((await listSays(5, 7)).modifiedCount).toBe(1);
		try {
			const again = await paper(gone);
			expect(again).toEqual(before.paper);
			expect(again.rates).toEqual([5, 5]);
			expect([again.taxable, again.tax]).toEqual([
				invoice.taxableINR,
				invoice.cgstINR + invoice.sgstINR + invoice.igstINR,
			]);

			const inReturn = await reported(invoice.number);
			expect(inReturn).toEqual(before.reported);
			expect(inReturn?.val).toBe(invoice.totalINR);
			const items = (inReturn?.itms ?? []).map(({ itm_det }) => itm_det);
			expect(items.map((item) => item['rt'])).toEqual([5]);
			expect(sum(items.map((item) => (item['camt'] ?? 0) + (item['samt'] ?? 0)))).toBe(again.tax);

			// The receiver's side: what it may claim is the paper's tax too.
			await receiveStock(app, gone, { at: RECEIVED });
			const credit = (await service(app, InputTaxDocuments).of('gst_two', '2026-08-01', '2026-08-31')).find(
				({ bill }) => bill.billNumber === invoice.number,
			);
			expect([credit?.bill.taxable, credit?.bill.cgst, credit?.bill.sgst]).toEqual([800_000, 20_000, 20_000]);
		} finally {
			await listSays(7, 5);
		}
	}, 120_000);

	it('works out the lines of an invoice from before they were kept, as it always did', async () => {
		const gone = await send();
		const older = async () => {
			await StockTransferModel.collection.updateOne(
				{ _id: gone.id as never },
				{ $unset: { 'branchInvoice.lines': '' } },
			);
			return paper(gone);
		};
		const asIssued = await paper(gone);
		expect(await older()).toEqual(asIssued);
	}, 60_000);
});
