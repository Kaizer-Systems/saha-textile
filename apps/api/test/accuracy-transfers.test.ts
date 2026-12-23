import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	CompanyProfileWrite,
	GstRegistrationWrite,
	ImportBringIn,
	LocationWrite,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	ShopDetailsWrite,
	SupplierWrite,
	TransferPackWrite,
	TransferReceiveWrite,
	TransferRequestWrite,
	type StockTransfer,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { BooksImportService } from '../src/ledger/books-import';
import { LedgerService } from '../src/ledger/ledger.service';
import { LocationsService } from '../src/locations/locations.service';
import { OpeningStockService } from '../src/purchasing/opening-stock.service';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseLocations } from '../src/purchasing/purchase-locations';
import { warningKey } from '../src/purchasing/purchase-entry-builder';
import { ShopDetailsService } from '../src/purchasing/shop-details.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { TransfersService } from '../src/transfers/transfers.service';
import { Books, bootOn, canRun, gstin, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';

/**
 * REQUEST-37: stock moved between a company's locations, through the real API on a test database of its own, every
 * figure checked against the answer worked by hand beside it. One business (one PAN) with three GST registrations:
 * its main one in West Bengal, a second West Bengal one for another business vertical, and one in Odisha.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_accuracy_transfers_test -- npx vitest run test/accuracy-transfers.test.ts
 *
 * - Barasat warehouse → Gariahat store, one GSTIN: a delivery challan, Stock in transit, a saree lost on the way
 *   (its input tax taken back) and one arriving damaged (held).
 * - Barasat → Salt Lake studio, two GSTINs in West Bengal: a branch invoice with CGST and SGST.
 * - Barasat → Bhubaneswar store, Odisha: a branch invoice with IGST, which needs its e-way bill.
 * - Barasat → a Cuttack pop-up in Odisha with no registration there: refused.
 */
const PAN = 'AAAPT4321K';
const WB = gstin('19', PAN, '1');
const WB2 = gstin('19', PAN, '2');
const OD = gstin('21', PAN, '1');

describe.skipIf(!canRun())('stock transfers within a State and between States: the books (REQUEST-37)', () => {
	let app: NestFastifyApplication;
	let books: Books;
	const ids = { barasat: '', gariahat: '', saltLake: '', bhubaneswar: '', cuttack: '' };

	beforeAll(async () => {
		app = await bootOn('saha_textile_accuracy_transfers_test');
		books = new Books(app);
	}, 120_000);
	afterAll(() => shutDown(app));

	const transfers = () => service(app, TransfersService);
	/** Ask for a transfer and approve it at the sender: the pieces are kept for it. */
	async function approved(
		from: string,
		to: string,
		lines: { variantId: string; quantity: number }[],
		at: Date,
	): Promise<StockTransfer> {
		const asked = await transfers().request(
			TransferRequestWrite.parse({ fromLocationId: from, toLocationId: to, lines }),
			owner,
			at,
		);
		return transfers().decide(asked.id, { approve: true, reason: '', version: asked.version }, owner, at);
	}
	/** Ask, approve, pack every piece and dispatch. */
	async function send(
		from: string,
		to: string,
		lines: { variantId: string; quantity: number }[],
		at: Date,
	): Promise<StockTransfer> {
		return dispatch(await approved(from, to, lines, at), at);
	}
	/** The stock-out checklist ticked, sealed and dispatched. */
	function dispatch(transfer: StockTransfer, at: Date, ewayBillNumber = ''): Promise<StockTransfer> {
		return transfers().pack(
			transfer.id,
			TransferPackWrite.parse({
				lines: transfer.lines.map((line) => ({ lineId: line.lineId, packed: line.quantity })),
				sealNumber: `SEAL-${transfer.number.slice(-3)}`,
				boxes: 1,
				vehicle: 'WB 26 C 4411',
				ewayBillNumber,
				// EW6B: the portal's dates, made an hour before it leaves and valid for the day after.
				...(ewayBillNumber
					? {
							ewayBillMadeAt: new Date(at.getTime() - 3_600_000).toISOString(),
							ewayBillValidUntil: new Date(at.getTime() + 86_400_000).toISOString(),
						}
					: {}),
				version: transfer.version,
				dispatch: true,
			}),
			owner,
			at,
		);
	}

	it('sets up one business with three GST registrations, five locations and its books', async () => {
		const company = service(app, CompanyService);
		await company.saveProfile(
			CompanyProfileWrite.parse({
				kind: 'proprietorship',
				legalName: 'Test Textiles',
				tradeName: 'Test Textiles',
				pan: PAN,
				booksStartOn: '2026-04-01',
				proprietor: { name: 'Test Proprietor', pan: PAN, openingCapitalINR: 250_000 },
			}),
			OWNER_ID,
			true,
			null,
		);
		const registration = (gstinValue: string, id: string) =>
			company.saveRegistration(
				null,
				GstRegistrationWrite.parse({
					gstin: gstinValue,
					legalName: 'Test Textiles',
					tradeName: 'Test Textiles',
					terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
				}),
				true,
				() => id,
			);
		await registration(WB, 'gst_wb');
		await registration(WB2, 'gst_wb2');
		await registration(OD, 'gst_od');
		await company.saveFeatures({ locations: true, stores: true, tax_invoices: true }, OWNER_ID, true, null);
		const locations = service(app, LocationsService);
		const add = async (over: Record<string, unknown>) =>
			(
				await locations.create(
					LocationWrite.parse({ warehouse: false, store: true, shipsOnline: false, ...over }),
					OWNER_ID,
				)
			).id;
		// The warehouse first: it is where opening stock lands.
		ids.barasat = await add({
			name: 'Barasat warehouse',
			shortCode: 'BRS',
			warehouse: true,
			store: false,
			shipsOnline: true,
			address: '12 Jessore Road',
			pin: '700124',
			city: 'Barasat',
			stateCode: '19',
			gstRegistrationId: 'gst_wb',
		});
		ids.gariahat = await add({
			name: 'Gariahat store',
			shortCode: 'GRH',
			address: '1 Gariahat Road',
			pin: '700019',
			city: 'Kolkata',
			stateCode: '19',
			gstRegistrationId: 'gst_wb',
		});
		ids.saltLake = await add({
			name: 'Salt Lake studio',
			shortCode: 'SLK',
			address: 'Sector V',
			pin: '700091',
			city: 'Kolkata',
			stateCode: '19',
			gstRegistrationId: 'gst_wb2',
		});
		ids.bhubaneswar = await add({
			name: 'Bhubaneswar store',
			shortCode: 'BBS',
			address: 'Janpath',
			pin: '751001',
			city: 'Bhubaneswar',
			stateCode: '21',
			gstRegistrationId: 'gst_od',
		});
		ids.cuttack = await add({
			name: 'Cuttack pop-up',
			shortCode: 'CTC',
			address: 'Buxi Bazaar',
			pin: '753001',
			city: 'Cuttack',
			stateCode: '21',
			gstRegistrationId: null,
		});
		// Settings › Shop details: its GSTIN is the State purchase tax is worked out from, never assumed (MC-05);
		// saved after the locations, so no first location is made from it.
		await service(app, ShopDetailsService).update(
			ShopDetailsWrite.parse({
				legalName: 'Test Textiles',
				gstin: WB,
				address: '12 Jessore Road',
				city: 'Barasat',
				pin: '700124',
			}),
			OWNER_ID,
			{ canEdit: true },
		);
		await service(app, LedgerService).setUpBooks(OWNER_ID);
		await books.load();
		expect(books.ledgerNamed('Stock in transit')).toBeTruthy();
	});

	it('brings in the opening stock at Barasat and buys more there with input tax', async () => {
		// Hand-worked: capital 2,50,000 = stock 2,50,000 (100 tant at 1,000, 10 Banarasi at 9,000, 30 kurtas at 2,000).
		await service(app, BooksImportService).bringIn(
			ImportBringIn.parse({
				source: 'template_csv',
				startOn: '2026-04-01',
				fileName: 'opening.csv',
				text: [
					'Ledger,Group,Debit,Credit',
					'Capital,Capital Account,,250000',
					'Stock in hand,Stock-in-Hand,250000,',
				].join('\n'),
				locationId: ids.barasat,
			}),
			owner,
		);
		await addCatalogue();
		await service(app, OpeningStockService).post(
			[
				{
					row: 1,
					sku: CATALOGUE.tant.sku,
					quantity: 100,
					unitCostINR: 1_000,
					receivedOn: '2026-04-01',
					note: '',
				},
				{
					row: 2,
					sku: CATALOGUE.banarasi.sku,
					quantity: 10,
					unitCostINR: 9_000,
					receivedOn: '2026-04-01',
					note: '',
				},
				{
					row: 3,
					sku: CATALOGUE.kurta.sku,
					quantity: 30,
					unitCostINR: 2_000,
					receivedOn: '2026-04-01',
					note: '',
				},
			],
			`opening-${key()}`,
			OWNER_ID,
		);
		const weavers = await service(app, SuppliersService).create(
			SupplierWrite.parse({
				legalName: 'Shantipur Weavers',
				shortName: 'SPW',
				kind: 'regular',
				gstin: gstin('19', 'AAAFS1234B'),
				stateCode: '19',
				address: { line: 'Shantipur', city: 'Nadia', pin: '741404' },
				paymentTermsDays: 30,
			}),
			OWNER_ID,
		);
		const entries = service(app, PurchaseEntriesService);
		// Hand-worked: 20 tant at 1,000 + 10 kurtas at 2,400 = 44,000; 5% inside West Bengal: CGST 1,100 + SGST 1,100.
		let entry = await entries.create(
			PurchaseEntryWrite.parse({
				supplierId: weavers.id,
				billNumber: 'SPW/26-27/0101',
				billDate: '2026-10-20',
				goodsReceivedOn: '2026-10-20',
				// §1 (7 Dec 2026): received where the stock was counted before, the default stock location.
				locationId: await service(app, PurchaseLocations).defaultId(),
				printedTotalINR: 46_200,
				lines: [
					{ variantId: CATALOGUE.tant.variantId, quantity: 20, unitPriceINR: 1_000, gstRatePct: 5 },
					{ variantId: CATALOGUE.kurta.variantId, quantity: 10, unitPriceINR: 2_400, gstRatePct: 5 },
				],
			}),
			owner,
		);
		entry = await entries.checkGoods(
			entry.id,
			PurchaseGoodsCheck.parse({
				lines: entry.lines.map((row) => ({
					lineId: row.lineId,
					accepted: row.quantity,
					damaged: 0,
					missing: 0,
				})),
			}),
			owner,
		);
		const preview = await entries.postPreview(entry.id, owner);
		entry = await entries.post(
			entry.id,
			{ acceptWarningCodes: preview.warnings.map(warningKey), requestKey: `post-${key()}` },
			owner,
		);
		expect(entry.status).toBe('posted');
		const trial = await books.trial('2026-10-31');
		expect([trial['Capital'], trial['Stock in hand'], trial['Input CGST'], trial['Input SGST']]).toEqual([
			rs(-250_000),
			rs(294_000),
			rs(1_100),
			rs(1_100),
		]);
	});

	it('moves stock to Gariahat under the same GSTIN on a challan; a saree lost on the way gives back its input tax', async () => {
		const at = new Date('2026-11-05T05:00:00Z');
		// Revision 6, C1: Barasat sends it without being asked; sending keeps the pieces and opens the checklist.
		const started = await transfers().send(
			TransferRequestWrite.parse({
				fromLocationId: ids.barasat,
				toLocationId: ids.gariahat,
				lines: [
					{ variantId: CATALOGUE.tant.variantId, quantity: 10 },
					{ variantId: CATALOGUE.banarasi.variantId, quantity: 2 },
				],
			}),
			owner,
			at,
		);
		expect([started.status, started.startedBy]).toEqual(['packing', 'sender']);
		// Hand-worked: 10 tant at 1,000 (the oldest layers) + 2 Banarasi at 9,000 = 28,000 at cost; under the 50,000
		// e-way bill limit.
		const sent = await dispatch(started, at);
		expect([sent.status, sent.crossGstin, sent.branchInvoice, sent.valueINR]).toEqual([
			'in_transit',
			false,
			null,
			28_000,
		]);
		expect(sent.challanNumber).toBeTruthy();
		let trial = await books.trial('2026-11-05');
		expect([trial['Stock in hand'], trial['Stock in transit']]).toEqual([rs(266_000), rs(28_000)]);
		const [tant, banarasi] = sent.lines;
		const got = await transfers().receive(
			sent.id,
			TransferReceiveWrite.parse({
				lines: [
					{ lineId: tant?.lineId, arrived: 9, damaged: 0 },
					{ lineId: banarasi?.lineId, arrived: 2, damaged: 1, note: 'Pallu torn' },
				],
				short: 'transit_loss',
				version: sent.version,
			}),
			owner,
			new Date('2026-11-06T05:00:00Z'),
		);
		expect([got.status, got.short]).toEqual(['received_short', 'transit_loss']);
		// What the transfer's page reads back from the database: sent by the sender, the loss and its input tax.
		const page = await transfers().view(sent.id, owner);
		expect([page.startedBy, page.shortValueINR, page.lostInputTax]).toEqual([
			'sender',
			1_000,
			{ cgstINR: 25, sgstINR: 25 },
		]);
		trial = await books.trial('2026-11-06');
		// Hand-worked: 27,000 arrived into stock (9 tant + 2 Banarasi, one held damaged); the lost tant's 1,000 a transit
		// loss; its 5% input tax (50) taken back as CGST 25 + SGST 25 (s.17(5)(h)).
		expect(trial['Stock in hand']).toBe(rs(293_000));
		expect(trial['Stock in transit']).toBeUndefined();
		expect([
			trial['Transit loss'],
			trial['Stock lost, damaged and written off'],
			trial['Input CGST'],
			trial['Input SGST'],
		]).toEqual([rs(1_000), rs(50), rs(1_075), rs(1_075)]);
	});

	it('bills Salt Lake, another GSTIN in West Bengal, with CGST and SGST', async () => {
		const sent = await send(
			ids.barasat,
			ids.saltLake,
			[{ variantId: CATALOGUE.kurta.variantId, quantity: 5 }],
			new Date('2026-11-10T05:00:00Z'),
		);
		// Hand-worked: 5 kurtas at 2,000 (the opening layer) = 10,000; 2,000 a piece is 5%: CGST 250 + SGST 250.
		expect(sent.branchInvoice).toMatchObject({
			fromGstin: WB,
			toGstin: WB2,
			taxableINR: 10_000,
			igstINR: 0,
			cgstINR: 250,
			sgstINR: 250,
			totalINR: 10_500,
			ratePercent: 5,
		});
		await transfers().receive(
			sent.id,
			TransferReceiveWrite.parse({
				lines: sent.lines.map((line) => ({ lineId: line.lineId, arrived: line.quantity, damaged: 0 })),
				version: sent.version,
			}),
			owner,
			new Date('2026-11-11T05:00:00Z'),
		);
		const trial = await books.trial('2026-11-11');
		// Hand-worked: the sale at cost and its cost cancel out; output 250 + 250 at Barasat, input 250 + 250 at Salt
		// Lake (CGST 1,075 + 250); the branch accounts net to nil across the company.
		expect([
			trial['Branch transfer sales'],
			trial['Cost of goods sold'],
			trial['Output CGST'],
			trial['Output SGST'],
			trial['Input CGST'],
			trial['Input SGST'],
			trial['Branch account'],
		]).toEqual([rs(-10_000), rs(10_000), rs(-250), rs(-250), rs(1_325), rs(1_325), undefined]);
	});

	it('bills Bhubaneswar in Odisha with IGST, wanting the e-way bill; refuses the unregistered Cuttack pop-up', async () => {
		const at = new Date('2026-11-15T05:00:00Z');
		const kept = await approved(
			ids.barasat,
			ids.bhubaneswar,
			[{ variantId: CATALOGUE.tant.variantId, quantity: 60 }],
			at,
		);
		// Hand-worked: 60 tant at 1,000 = 60,000, above the 50,000 limit: no e-way bill, no dispatch.
		expect(await refusal(dispatch(kept, at))).toBe('transfer_cannot_dispatch:eway_bill_missing');
		const sent = await dispatch(kept, at, '341012345678');
		// 5% IGST on 60,000 = 3,000; the invoice 63,000.
		expect(sent.branchInvoice).toMatchObject({
			fromGstin: WB,
			toGstin: OD,
			taxableINR: 60_000,
			igstINR: 3_000,
			cgstINR: 0,
			sgstINR: 0,
			totalINR: 63_000,
			ratePercent: 5,
		});
		await transfers().receive(
			sent.id,
			TransferReceiveWrite.parse({
				lines: sent.lines.map((line) => ({ lineId: line.lineId, arrived: line.quantity, damaged: 0 })),
				version: sent.version,
			}),
			owner,
			new Date('2026-11-17T05:00:00Z'),
		);
		expect(
			await refusal(
				transfers().request(
					TransferRequestWrite.parse({
						fromLocationId: ids.barasat,
						toLocationId: ids.cuttack,
						lines: [{ variantId: CATALOGUE.tant.variantId, quantity: 1 }],
					}),
					owner,
				),
			),
		).toBe('transfer_receiver_unregistered');
		// Hand-worked, the whole company on 30 November:
		// stock 2,50,000 + 44,000 - 1,000 lost = 2,93,000; sales at cost 10,000 + 60,000 = 70,000 against their cost;
		// input CGST and SGST 1,100 - 25 + 250 = 1,325 each; input IGST 3,000; output CGST and SGST 250, IGST 3,000.
		const trial = await books.trial('2026-11-30');
		expect(trial).toEqual({
			Capital: rs(-250_000),
			'Stock in hand': rs(293_000),
			'Input CGST': rs(1_325),
			'Input SGST': rs(1_325),
			'Input IGST': rs(3_000),
			'Output CGST': rs(-250),
			'Output SGST': rs(-250),
			'Output IGST': rs(-3_000),
			'Branch transfer sales': rs(-70_000),
			'Cost of goods sold': rs(70_000),
			'Transit loss': rs(1_000),
			'Stock lost, damaged and written off': rs(50),
			// The October bill, not yet paid.
			Suppliers: rs(-46_200),
		});
	});

	it('leaves the pieces where they went, and reports both branch invoices in Barasat’s GSTR-1 as B2B', async () => {
		const view = await transfers().stockByLocation(
			{ search: '', chip: 'all', page: 1, pageSize: 25 },
			owner,
			new Date('2026-11-30T05:00:00Z'),
		);
		const at = (sku: string, locationId: string) =>
			view.items.find((item) => item.sku === sku)?.byLocation[locationId]?.onHand ?? 0;
		// Hand-worked: tant 120 - 10 - 60 = 50 at Barasat, 9 at Gariahat, 60 at Bhubaneswar; Banarasi 8 and 2 (one of
		// them held damaged); kurtas 40 - 5 = 35 at Barasat, 5 at Salt Lake.
		expect([
			at(CATALOGUE.tant.sku, ids.barasat),
			at(CATALOGUE.tant.sku, ids.gariahat),
			at(CATALOGUE.tant.sku, ids.bhubaneswar),
			at(CATALOGUE.banarasi.sku, ids.barasat),
			at(CATALOGUE.banarasi.sku, ids.gariahat),
			at(CATALOGUE.kurta.sku, ids.barasat),
			at(CATALOGUE.kurta.sku, ids.saltLake),
		]).toEqual([50, 9, 60, 8, 2, 35, 5]);
		const gstr1 = await service(app, GstReturnsService).prepare(
			{
				gstRegistrationId: 'gst_wb',
				returnType: 'GSTR-1',
				month: '2026-11',
				adjustments: [],
				pmt06Method: 'self_assessment',
			},
			owner,
			new Date('2026-12-05T05:00:00Z'),
		);
		// Table 4A: two invoices, 70,000 taxable, tax 250 + 250 + 3,000 = 3,500.
		expect(gstr1.summary.find((row) => row.table === '4A')).toMatchObject({
			records: 2,
			taxable: 70_000,
			tax: 3_500,
		});
		const b2b = (gstr1.portal as { b2b: { ctin: string; inv: { pos: string }[] }[] }).b2b;
		expect(b2b.map((row) => [row.ctin, row.inv[0]?.pos])).toEqual([
			[WB2, '19'],
			[OD, '21'],
		]);
		expect(gstr1.problems).toEqual([]);
	});
});
