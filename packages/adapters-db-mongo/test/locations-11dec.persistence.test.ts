import { randomUUID } from 'node:crypto';

import { DocumentIssuer, Location } from '@saha-textile/contracts';
import { StockMovementRefusedError, ourBlocks } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { printDocumentsAtTheirLocation } from '../src/migrations/documents-own-location';
import { moveStatementsIntoFormats } from '../src/migrations/statement-formats';
import {
	DocumentFormatModel,
	InventoryLedgerModel,
	LocationStockModel,
	ProductModel,
	ProductVariantModel,
} from '../src/models/index';
import { DocumentIssuerModel, LocationModel, LocationVersionModel } from '../src/models/locations.model';
import { StockTransferModel } from '../src/models/transfer.model';
import { MongoDetailPapers } from '../src/repositories/detail-papers.repository';
import { MongoDocumentFormatRepository } from '../src/repositories/document-format.repository';
import { MongoDocumentIssuerRepository } from '../src/repositories/document-issuer.repository';
import { MongoLocationRepository } from '../src/repositories/location.repository';
import { MongoStockMovement } from '../src/repositories/purchasing.repository';
import { MongoTransferRepository } from '../src/repositories/transfer.repository';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Parts 7 and 8 (locations brief §8, §9 and §9b, built 11 Dec 2026) against the real replica set, on this run's rows:
 * a counter's and a routed order's pieces guarded at their own location, what is on its way to a store, a statement's
 * PDF and Excel formats each active once, location versions, issued documents' kept details, and release steps 0024
 * and 0025.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/locations-11dec.persistence.test.ts
 */
const P = runPrefix('loc11');
const id = (name: string) => `${P}${name}`;

describe.skipIf(!hasMongoEnv())('locations brief parts 7 and 8 (integration, rs0)', () => {
	const movement = new MongoStockMovement();
	const transfers = new MongoTransferRepository();
	const formats = new MongoDocumentFormatRepository();
	const issuers = new MongoDocumentIssuerRepository();
	const locations = new MongoLocationRepository();
	const variants = [id('v_tracked'), id('v_loose')];
	/** The active statement formats before this run, switched back on at the end. */
	let before: string[] = [];

	const wipe = () =>
		Promise.all([
			LocationStockModel.deleteMany({ variantId: { $in: variants } }),
			InventoryLedgerModel.deleteMany({ productId: id('p') }),
			ProductVariantModel.collection.deleteMany({ _id: { $in: variants } } as never),
			ProductModel.collection.deleteMany({ _id: id('p') } as never),
			StockTransferModel.deleteMany({ _id: new RegExp(`^${P}`) }),
			DocumentFormatModel.deleteMany({ _id: new RegExp(`^${P}`) }),
			DocumentIssuerModel.deleteMany({ _id: new RegExp(`^${P}`) }),
			LocationModel.deleteMany({ _id: new RegExp(`^${P}`) }),
			LocationVersionModel.deleteMany({ locationId: new RegExp(`^${P}`) }),
		]);

	beforeAll(async () => {
		await connectMongo();
		// Release step 0024 rebuilds the formats' index as one active per document and output; a database from
		// before it still has one per document.
		await DocumentFormatModel.syncIndexes();
		await wipe();
		before = (
			await DocumentFormatModel.find({ doc: 'plByLocation', active: true }).select('_id').lean().exec()
		).map((row) => String(row._id));
		await insertRaw(ProductModel, {
			_id: id('p'),
			type: 'variable',
			sku: `${P}SKU`,
			slug: id('p'),
			status: 'live',
			title: { en: 'Maroon saree' },
		});
		for (const [variantId, tracked] of [
			[id('v_tracked'), true],
			[id('v_loose'), false],
		] as const)
			await insertRaw(ProductVariantModel, {
				_id: variantId,
				optionSelectionHash: `${variantId}_h`,
				productId: id('p'),
				sku: `${variantId}_sku`,
				status: 'live',
				priceINR: 1000,
				stock: { tracked, quantity: 0, held: 0, reserved: 0 },
			});
	}, 120_000);

	afterAll(async () => {
		// Put the statement formats that were on before back on.
		for (const formatId of before) await formats.switchOn(formatId, 'it');
		await wipe();
		await disconnectMongo();
	}, 120_000);

	const move = (variantId: string, patch: Record<string, unknown>) =>
		({
			variantId,
			productId: id('p'),
			quantityDelta: 0,
			heldDelta: 0,
			source: 'manual_adjustment',
			reasonCode: null,
			note: null,
			referenceType: null,
			referenceId: null,
			referenceNumber: null,
			actorUserId: null,
			approverUserId: null,
			at: '2026-12-11T10:00:00.000Z',
			...patch,
		}) as never;
	const share = async (variantId: string, locationId: string) =>
		LocationStockModel.findById(`${variantId}:${locationId}`)
			.lean<{ onHand: number; held: number; reserved: number }>()
			.exec();

	it('keeps a piece at a location only when that location itself holds it free (part 7, §8)', async () => {
		const tracked = id('v_tracked');
		await movement.move(move(tracked, { quantityDelta: 2, locationId: id('loc_mad') }));
		await movement.move(move(tracked, { quantityDelta: 5, locationId: id('loc_bar') }));
		// Two free at Madhyamgram: one kept there, guarded.
		await movement.move(
			move(tracked, { reservedDelta: 1, source: 'reservation', locationId: id('loc_mad'), guardLocation: true }),
		);
		expect(await share(tracked, id('loc_mad'))).toMatchObject({ onHand: 2, reserved: 1 });
		// Two more would leave Madhyamgram short, though Barasat holds five: refused, nothing moved.
		await expect(
			movement.move(
				move(tracked, {
					reservedDelta: 2,
					source: 'reservation',
					locationId: id('loc_mad'),
					guardLocation: true,
				}),
			),
		).rejects.toBeInstanceOf(StockMovementRefusedError);
		expect(await share(tracked, id('loc_mad'))).toMatchObject({ onHand: 2, reserved: 1 });
		// A location with no share at all refuses too.
		await expect(
			movement.move(
				move(tracked, {
					reservedDelta: 1,
					source: 'reservation',
					locationId: id('loc_none'),
					guardLocation: true,
				}),
			),
		).rejects.toBeInstanceOf(StockMovementRefusedError);
		// Not guarded: the location's share moves as before (the variant's own guard still counts every location).
		await movement.move(move(tracked, { reservedDelta: 1, source: 'reservation', locationId: id('loc_mad') }));
		expect(await share(tracked, id('loc_mad'))).toMatchObject({ reserved: 2 });
		// A guard without a location: the variant's own guard only.
		await movement.move(move(tracked, { reservedDelta: 1, source: 'reservation', guardLocation: true }));
		// A guarded hold (no pieces kept for orders) at a location that holds the piece.
		await movement.move(move(tracked, { quantityDelta: 3, locationId: id('loc_gar') }));
		await movement.move(move(tracked, { heldDelta: 1, locationId: id('loc_gar'), guardLocation: true }));
		expect(await share(tracked, id('loc_gar'))).toMatchObject({ onHand: 3, held: 1 });
		// An item not kept in stock has no limit there either.
		await movement.move(
			move(id('v_loose'), {
				reservedDelta: 3,
				source: 'reservation',
				locationId: id('loc_mad'),
				guardLocation: true,
			}),
		);
		expect(await share(id('v_loose'), id('loc_mad'))).toMatchObject({ reserved: 3 });
	});

	it('counts what is asked for or on its way to a store (part 7, §8)', async () => {
		const line = (variantId: string, quantity: number, packed: number | null) => ({
			lineId: randomUUID(),
			variantId,
			productId: id('p'),
			sku: 'S',
			title: 'Maroon saree',
			hsn: '5007',
			soldBy: 'piece',
			quantity,
			packed,
			arrived: null,
			damaged: null,
			note: '',
			drawn: [],
			valueINR: null,
			holdId: null,
		});
		const transfer = (name: string, status: string, to: string, lines: unknown[]) =>
			insertRaw(StockTransferModel, {
				_id: id(name),
				number: `TR/${name}`,
				status,
				fromLocationId: id('loc_bar'),
				toLocationId: to,
				lines,
			});
		await transfer('t_req', 'requested', id('loc_mad'), [line(id('v_tracked'), 2, null), line('v_other', 9, null)]);
		await transfer('t_pack', 'packing', id('loc_mad'), [line(id('v_tracked'), 1, 1)]);
		await transfer('t_road', 'in_transit', id('loc_mad'), [line(id('v_tracked'), 5, 3), line(id('v_loose'), 1, 1)]);
		await transfer('t_done', 'received', id('loc_mad'), [line(id('v_tracked'), 7, 7)]);
		await transfer('t_elsewhere', 'requested', id('loc_aga'), [line(id('v_tracked'), 4, null)]);
		expect(await transfers.onTheWayTo(id('loc_mad'), variants)).toEqual({
			[id('v_tracked')]: 6,
			[id('v_loose')]: 1,
		});
		expect(await transfers.onTheWayTo(id('loc_mad'), [])).toEqual({});
		expect(await transfers.onTheWayTo(id('loc_far'), variants)).toEqual({});
	});

	it('keeps one active format per document and output, a format saved before outputs being a PDF (§9)', async () => {
		const make = (name: string, output: 'pdf' | 'xlsx') => ({
			id: id(name),
			doc: 'plByLocation' as const,
			name,
			about: '',
			paper: 'a4' as const,
			output,
			blocks: ourBlocks('plByLocation', output),
			active: false,
			seeded: false,
			version: 1,
			updatedAt: null,
			updatedBy: null,
		});
		await formats.create(make('pdf', 'pdf'));
		await formats.create(make('xlsx', 'xlsx'));
		await insertRaw(DocumentFormatModel, {
			_id: id('legacy'),
			doc: 'plByLocation',
			name: 'legacy',
			paper: 'a4',
			blocks: ourBlocks('plByLocation'),
			active: false,
			seeded: false,
			version: 1,
		});
		expect((await formats.findById(id('legacy')))?.output).toBe('pdf');
		await formats.switchOn(id('pdf'), 'adm');
		const excel = await formats.switchOn(id('xlsx'), 'adm');
		// Switching the Excel format on leaves the PDF one on.
		expect(excel?.off?.output ?? 'xlsx').toBe('xlsx');
		expect((await formats.findActive('plByLocation', 'pdf'))?.id).toBe(id('pdf'));
		expect((await formats.findActive('plByLocation', 'xlsx'))?.id).toBe(id('xlsx'));
		// The legacy format switched on replaces the PDF one only.
		const legacy = await formats.switchOn(id('legacy'), 'adm');
		expect(legacy?.off?.id).toBe(id('pdf'));
		expect((await formats.findActive('plByLocation'))?.id).toBe(id('legacy'));
		expect((await formats.findActive('plByLocation', 'xlsx'))?.id).toBe(id('xlsx'));
		// A second active format of an output is refused by the store itself.
		await expect(formats.create({ ...make('second', 'xlsx'), active: true })).rejects.toThrow();
		expect(await formats.switchOn(id('gone'), 'adm')).toBeNull();
	});

	it('keeps each location save as a version and reads the one in force on a day (§9b)', async () => {
		const first = Location.parse({
			id: id('loc_v'),
			name: 'Agartala store',
			shortCode: `V${randomUUID().replace(/-/g, '').slice(0, 5)}`,
			stateCode: '16',
			city: 'Agartala',
			createdAt: '2026-12-01T00:00:00.000Z',
			updatedAt: '2026-12-01T00:00:00.000Z',
		});
		await locations.save(first, null);
		const moved = { ...first, city: 'Agartala (new)', updatedAt: '2026-12-10T00:00:00.000Z' };
		await locations.save(moved, first.updatedAt);
		expect(await locations.versionAt(id('loc_v'), '2026-11-30T00:00:00.000Z')).toBeNull();
		expect((await locations.versionAt(id('loc_v'), '2026-12-05T00:00:00.000Z'))?.city).toBe('Agartala');
		expect(await locations.versionAt(id('loc_v'), '2026-12-11T00:00:00.000Z')).toMatchObject({
			id: id('loc_v'),
			city: 'Agartala (new)',
		});
		// Saving the same moment twice keeps one version.
		await locations.save({ ...moved, name: 'Agartala' }, moved.updatedAt);
		expect(await LocationVersionModel.countDocuments({ locationId: id('loc_v') })).toBe(2);
	});

	const printedBy = (legalName: string) =>
		DocumentIssuer.parse({
			locationId: 'loc_aga',
			locationName: 'Agartala store',
			nameOnDocuments: 'company',
			legalName,
			tradeName: 'K.R. Marketing',
			addressLines: ['12 Road'],
			city: 'Agartala',
			pin: '799001',
			stateCode: '16',
			stateName: 'Tripura',
			gstin: '16DBYPS6736R1Z5',
			registeredName: legalName,
			phone: '',
			email: '',
			jurisdiction: 'Agartala',
			shopsEstablishmentNo: '',
			pan: null,
			signature: null,
			asOf: '2026-12-11T05:00:00.000Z',
		});

	it('keeps an issued document’s details once, never changed by a later print (§9b)', async () => {
		const issuer = printedBy('Ananya Sen');
		const key = id('taxInvoice:ti_1');
		expect(await issuers.find(key)).toEqual({ kept: null, slips: 0 });
		const issuedAt = '2026-12-11T05:00:00.000Z';
		expect(await issuers.keep(key, issuer, { at: '2026-12-11T06:00:00.000Z', issuedAt, slips: 0 })).toEqual({
			key,
			issuer,
			keptAt: '2026-12-11T06:00:00.000Z',
		});
		const later = { at: '2026-12-12T06:00:00.000Z', issuedAt, slips: 0 };
		const again = await issuers.keep(key, { ...issuer, city: 'Elsewhere' }, later);
		expect(again).toMatchObject({ issuer: { city: 'Agartala' }, keptAt: '2026-12-11T06:00:00.000Z' });
		expect((await issuers.find(key)).kept?.issuer.city).toBe('Agartala');

		// A copy from before the issue came from a draft's print: it gives way, to one copy for prints at the same moment.
		const note = id('creditNote:cn_1');
		await issuers.keep(note, issuer, { at: '2026-12-11T06:00:00.000Z', issuedAt, slips: 0 });
		const issued = '2026-12-20T06:00:00.000Z';
		const both = await Promise.all(
			['First', 'Second'].map((city, second) =>
				issuers.keep(
					note,
					{ ...issuer, city },
					{ at: `2026-12-20T07:00:0${second}.000Z`, issuedAt: issued, slips: 0 },
				),
			),
		);
		expect(both[0]).toEqual(both[1]);
		expect(['First', 'Second']).toContain(both[0]?.issuer.city);
		// An address that starts with a dollar sign is words, never a field's name.
		const odd = await issuers.keep(
			id('receipt:pay_1'),
			{ ...issuer, city: '$keptAt' },
			{ at: '2026-12-20T07:00:00.000Z', issuedAt: issued, slips: 0 },
		);
		expect(odd?.issuer.city).toBe('$keptAt');
	});

	it('keeps no copy whose details were read before a slip put the paper right', async () => {
		const key = id('taxInvoice:ti_slip');
		const issuer = printedBy('Ananya Sen');
		const when = { at: '2026-12-11T06:00:00.000Z', issuedAt: '2026-12-11T05:00:00.000Z' };
		await new MongoDetailPapers().putRight([key]);
		expect(await issuers.find(key)).toEqual({ kept: null, slips: 1 });
		expect(await issuers.keep(key, issuer, { ...when, slips: 0 })).toBeNull();
		expect(await issuers.find(key)).toEqual({ kept: null, slips: 1 });
		const right = printedBy('Ananya Sen and Sons');
		expect(await issuers.keep(key, right, { ...when, slips: 1 })).toMatchObject({ issuer: right });
		expect(await issuers.find(key)).toMatchObject({ kept: { issuer: right }, slips: 1 });
	});

	it('runs release steps 0024 and 0025: formats say PDF, seller lines, the jurisdiction tick, first versions', async () => {
		await insertRaw(DocumentFormatModel, {
			_id: id('old_invoice'),
			doc: 'taxInvoice',
			name: 'old',
			paper: 'a4',
			blocks: [
				{ id: 'brand', type: 'brand', fields: ['logo', 'seller', 'phone'] },
				{ id: 'footer', type: 'footer', fields: ['pageNumber'] },
			],
			active: false,
			seeded: false,
			version: 1,
		});
		await insertRaw(DocumentFormatModel, {
			_id: id('old_letter'),
			doc: 'revisionLetter',
			name: 'old letter',
			paper: 'a4',
			output: 'pdf',
			blocks: [{ id: 'footer', type: 'footer', fields: ['pageNumber'] }],
			active: false,
			seeded: false,
			version: 1,
		});
		await insertRaw(DocumentFormatModel, {
			_id: id('unknown'),
			doc: 'notADocument',
			name: 'x',
			output: 'pdf',
			blocks: [],
			active: false,
			version: 1,
		});
		await insertRaw(LocationModel, { _id: id('loc_old'), name: 'Old godown', stateCode: '19', active: true });
		await insertRaw(DocumentFormatModel, {
			_id: id('old_slip'),
			doc: 'packingSlip',
			name: 'old slip',
			paper: 'a4',
			blocks: [{ id: 'signature', type: 'signature', fields: ['packedBy', 'computerMade'] }],
			active: false,
			seeded: false,
			version: 1,
		});
		expect(await moveStatementsIntoFormats()).toMatch(/^marked \d+ formats as PDF; /);
		// One more saved without an output: one format marked.
		await insertRaw(DocumentFormatModel, {
			_id: id('old_slip_2'),
			doc: 'packingSlip',
			name: 'old slip 2',
			paper: 'a4',
			output: null,
			blocks: [{ id: 'signature', type: 'signature', fields: ['packedBy', 'computerMade'] }],
			active: false,
			seeded: false,
			version: 1,
		});
		expect(await moveStatementsIntoFormats()).toMatch(/^marked 1 format as PDF; /);
		expect((await DocumentFormatModel.findById(id('old_invoice')).lean().exec())?.output).toBe('pdf');
		expect(await printDocumentsAtTheirLocation()).toMatch(
			/^updated \d+ formats?; kept the first version of \d+ locations?$/,
		);
		const invoice = await DocumentFormatModel.findById(id('old_invoice')).lean().exec();
		const blocks = invoice?.blocks as Array<{ type: string; fields: string[] }>;
		expect(blocks[0]?.fields).toEqual(['logo', 'legalName', 'name', 'address', 'state', 'gstin', 'phone', 'pan']);
		expect(blocks[1]?.fields).toEqual(['jurisdiction', 'pageNumber']);
		expect(invoice?.version).toBe(2);
		// The revision letter's footer has no jurisdiction to tick; an unknown document is left alone.
		expect((await DocumentFormatModel.findById(id('old_letter')).lean().exec())?.version).toBe(1);
		expect((await DocumentFormatModel.findById(id('unknown')).lean().exec())?.version).toBe(1);
		expect(
			await LocationVersionModel.findById(`${id('loc_old')}@start`)
				.lean()
				.exec(),
		).toMatchObject({
			locationId: id('loc_old'),
			name: 'Old godown',
			from: '1970-01-01T00:00:00.000Z',
		});
		// Run again: nothing of this run's changes.
		await printDocumentsAtTheirLocation();
		expect((await DocumentFormatModel.findById(id('old_invoice')).lean().exec())?.version).toBe(2);
		expect(await LocationVersionModel.countDocuments({ locationId: id('loc_old') })).toBe(1);
	});
});
