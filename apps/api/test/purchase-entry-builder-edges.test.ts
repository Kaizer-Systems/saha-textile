import { describe, expect, it, vi } from 'vitest';

import { PurchaseEntryBuilder, warningKey } from '../src/purchasing/purchase-entry-builder';
import type { PurchaseLocations } from '../src/purchasing/purchase-locations';
import { AGARTALA, MAIN, TRIPURA, purchasePlaces } from './purchase-places-memory';
import { hsnRateTemplates } from './hsn-rates-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

const TODAY = '2026-11-24';

const fact = (over: Record<string, unknown> = {}) => ({
	variantId: 'v1',
	productId: 'p1',
	sku: 'SAR-1',
	title: { en: 'Baluchari saree' },
	optionsLabel: 'maroon',
	galleryAssetId: null,
	soldBy: 'piece',
	sellingPriceINR: 2000,
	hsnCode: '5007',
	productStatus: 'published',
	productType: 'simple',
	tracked: true,
	...over,
});

const supplier = (over: Record<string, unknown> = {}) => ({
	id: 'sup_1',
	legalName: 'Bishnupur Weavers',
	active: true,
	taxType: 'intra_state',
	kind: 'regular',
	gstin: '19AAACB1234F1Z5',
	stateCode: '19',
	paymentTermsDays: 30,
	...over,
});

const orderLine = (over: Record<string, unknown> = {}) => ({
	lineId: 'pol_1',
	variantId: 'v1',
	quantity: 4,
	receivedQuantity: 1,
	...over,
});

const order = (over: Record<string, unknown> = {}) => ({
	id: 'po_1',
	number: 'PO/26-27/000001',
	supplierId: 'sup_1',
	supplierName: 'Bishnupur Weavers',
	status: 'sent',
	lines: [orderLine()],
	...over,
});

const write = (over: Record<string, unknown> = {}) => ({
	supplierId: 'sup_1',
	purchaseOrderId: null,
	billNumber: 'BW/1',
	billDate: '2026-11-20',
	goodsReceivedOn: '2026-11-22',
	locationId: 'loc_main',
	pricesIncludeGst: false,
	freightINR: 0,
	freightGstRatePct: 0,
	roundOffINR: 0,
	printedTotalINR: null,
	billAttachmentAssetId: null,
	lines: [
		{
			variantId: 'v1',
			quantity: 2,
			unitPriceINR: 1000,
			freeOnBill: false,
			hsnOnBill: null,
			gstRatePct: 5,
			supplierItemCode: null,
			purchaseOrderLineId: null,
		},
	],
	...over,
});

interface Parts {
	supplier?: unknown;
	order?: unknown;
	facts?: Map<string, unknown>;
	last?: Map<string, unknown>;
	lookalike?: unknown;
	settings?: Record<string, unknown>;
	places?: PurchaseLocations;
	/** MC-03: the supplier's same bill number in another financial year. */
	otherYear?: unknown;
	/** The shop GSTIN's State, or the refusal while none is saved (audit MC-05). */
	requireHomeState?: () => Promise<string>;
}

function build(parts: Parts = {}) {
	const entries = {
		lastPurchases: vi.fn(async () => parts.last ?? new Map()),
		findLookalike: vi.fn(async () => parts.lookalike ?? null),
	};
	const bills = { seen: vi.fn(async () => ({ year: null, sameYear: null, otherYear: parts.otherYear ?? null })) };
	const builder = new PurchaseEntryBuilder(
		{ findById: async () => ('supplier' in parts ? parts.supplier : supplier()) } as never,
		{ findById: async () => ('order' in parts ? parts.order : order()) } as never,
		entries as never,
		{ items: async () => parts.facts ?? new Map([['v1', fact()]]) } as never,
		{
			settings: async () => ({
				booksClosedUpTo: null,
				priceChangeWarnPct: 10,
				marginFloorPct: 0,
				...parts.settings,
			}),
			today: () => TODAY,
			thumbnails: async () => new Map([['img_1', 'https://cdn.test/img_1.webp']]),
			attachment: async () => null,
			buyerUnderComposition: async () => false,
			requireHomeState: parts.requireHomeState ?? (async () => '19'),
		} as never,
		parts.places ?? purchasePlaces(),
		bills as never,
		hsnRateTemplates,
	);
	return { builder, entries, bills };
}

describe('a bill the books could not hold on one entry (B-06)', () => {
	it('is refused at Save, naming the most they hold', async () => {
		const [line] = write().lines;
		await expect(
			build().builder.build(
				write({ lines: [{ ...line, quantity: 1_000_000, unitPriceINR: 99_999_999 }] }) as never,
				null,
				null,
			),
		).rejects.toMatchObject({
			response: { issues: [{ path: ['bill_too_large', 'lines'], params: { limitINR: expect.any(Number) } }] },
		});
	});
});

describe('purchase entry builder: Received at (brief §1, 7 Dec 2026)', () => {
	const places = (over: Parameters<typeof purchasePlaces>[0] = {}) =>
		purchasePlaces({ locations: [MAIN, AGARTALA], ...over });

	it('takes the order’s Deliver to when none is chosen, and refuses an entry with neither', async () => {
		const { builder } = build({ order: order({ deliverToLocationId: 'loc_aga' }), places: places() });
		const { entry } = await builder.build(
			write({ purchaseOrderId: 'po_1', locationId: null }) as never,
			null,
			null,
		);
		expect(entry.locationId).toBe('loc_aga');
		await expect(build().builder.build(write({ locationId: null }) as never, null, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'received_at_required', path: ['received_at_required', 'locationId'] }] },
		});
		// An order made before §1 names no location either.
		await expect(
			build({ order: order() }).builder.build(
				write({ purchaseOrderId: 'po_1', locationId: null }) as never,
				null,
				null,
			),
		).rejects.toMatchObject({ response: { message: 'received_at_required' } });
	});

	it('refuses a location that holds no stock, and one outside the person’s reach', async () => {
		const office = { ...MAIN, id: 'loc_office', warehouse: false, office: true };
		await expect(
			build({ places: places({ locations: [MAIN, office] }) }).builder.build(
				write({ locationId: 'loc_office' }) as never,
				null,
				null,
			),
		).rejects.toMatchObject({ response: { message: 'location_unknown' } });
		const manager = { userId: 'adm_mad', permissions: [] } as never;
		await expect(
			build({ places: places({ scope: { all: false, ids: ['loc_main'] } }) }).builder.build(
				write({ locationId: 'loc_aga' }) as never,
				null,
				null,
				manager,
			),
		).rejects.toMatchObject({ response: { message: 'location_out_of_scope' } });
	});

	it('works the GST out on the receiving location’s own registration: Agartala is in Tripura', async () => {
		// A West Bengal supplier: CGST and SGST into Barasat, IGST into Agartala.
		const home = await build({ places: places() }).builder.build(write() as never, null, null);
		expect([home.entry.taxType, home.entry.totals.igstINR, home.entry.totals.cgstINR]).toEqual([
			'intra_state',
			0,
			50,
		]);
		const tripura = await build({ places: places() }).builder.build(
			write({ locationId: 'loc_aga' }) as never,
			null,
			null,
		);
		expect([tripura.entry.taxType, tripura.entry.totals.igstINR, tripura.entry.totals.cgstINR]).toEqual([
			'inter_state',
			100,
			0,
		]);
		// A registration that has gone missing leaves the supplier's own tax type.
		const gone = await build({ places: places({ registrations: [] }) }).builder.build(
			write({ locationId: 'loc_aga' }) as never,
			null,
			null,
		);
		expect(gone.entry.taxType).toBe('intra_state');
	});

	it('waits for the shop GSTIN where the company’s State decides, never where the location has its own (MC-05)', async () => {
		const refusal = Object.assign(new Error('shop_gstin_needed'), { response: { message: 'shop_gstin_needed' } });
		const noGstin = { places: places(), requireHomeState: vi.fn(async () => Promise.reject(refusal)) };
		await expect(build(noGstin).builder.build(write() as never, null, null)).rejects.toBe(refusal);
		// Agartala's own registration decides its tax, so nothing waits for the shop GSTIN there.
		const tripura = build(noGstin);
		const { entry } = await tripura.builder.build(write({ locationId: 'loc_aga' }) as never, null, null);
		expect(entry.taxType).toBe('inter_state');
		expect(noGstin.requireHomeState).toHaveBeenCalledTimes(1);
	});

	it('notes the supplier’s same bill number from another financial year for whoever posts (MC-03)', async () => {
		const earlier = { id: 'pe_0', billNumber: 'BW 1', number: 'PE/25-26/000014' };
		const noted = build({ otherYear: { bill: earlier, year: { label: '2025-26' } } });
		const { entry } = await noted.builder.build(write({ billNumber: 'BW/1' }) as never, null, null);
		expect(noted.bills.seen).toHaveBeenCalledWith({
			id: null,
			supplierId: 'sup_1',
			billNumber: 'BW/1',
			billDate: '2026-11-20',
		});
		const note = entry.warnings.find((warning) => warning.code === 'bill_seen_other_year');
		expect(note).toEqual({
			code: 'bill_seen_other_year',
			lineId: null,
			detail: 'Bishnupur Weavers bill BW 1 was also entered in 2025-26 as PE/25-26/000014. Suppliers may number their bills from 1 again each financial year: check this is a new bill.',
			values: { entryId: 'pe_0', billNumber: 'BW 1', number: 'PE/25-26/000014', financialYear: '2025-26' },
		});
		expect(warningKey(note as never)).toBe('bill_seen_other_year:');
		// A draft there, and the entry's own id left out when it is edited.
		const draft = build({ otherYear: { bill: { ...earlier, number: null }, year: { label: '2025-26' } } });
		const edited = await draft.builder.build(write() as never, { id: 'pe_9', lines: [] } as never, null);
		expect(draft.bills.seen).toHaveBeenCalledWith(expect.objectContaining({ id: 'pe_9' }));
		expect(edited.entry.warnings.find((w) => w.code === 'bill_seen_other_year')?.detail).toContain(
			'in 2025-26 as a draft.',
		);
		const none = await build().builder.build(write() as never, null, null);
		expect(none.entry.warnings.some((w) => w.code === 'bill_seen_other_year')).toBe(false);
	});

	it('takes no input credit when the receiving GSTIN is under composition, whichever GSTIN that is', async () => {
		const composition = { ...TRIPURA, terms: [{ kind: 'composition', from: '2017-07-01' }] } as typeof TRIPURA;
		const aga = await build({ places: places({ registrations: [composition] }) }).builder.build(
			write({ locationId: 'loc_aga' }) as never,
			null,
			null,
		);
		expect(aga.entry.itcClaimable).toBe(false);
		const main = await build({ places: places({ companyComposition: true }) }).builder.build(
			write() as never,
			null,
			null,
		);
		expect(main.entry.itcClaimable).toBe(false);
		const missing = await build({ places: places({ registrations: [] }) }).builder.build(
			write({ locationId: 'loc_aga' }) as never,
			null,
			null,
		);
		expect(missing.entry.itcClaimable).toBe(true);
	});

	it('writes an entry back with its Received at, and none for one made before', () => {
		expect(PurchaseEntryBuilder.writeOf({ ...minimalEntry(), locationId: 'loc_aga' }).locationId).toBe('loc_aga');
		expect(
			PurchaseEntryBuilder.writeOf({ ...minimalEntry(), locationId: undefined } as never).locationId,
		).toBeNull();
	});
});

/** An entry with only what `writeOf` reads. */
const minimalEntry = () =>
	({
		supplierId: 'sup_1',
		purchaseOrderId: null,
		billNumber: 'BW/1',
		billDate: '2026-11-20',
		goodsReceivedOn: '2026-11-22',
		pricesIncludeGst: false,
		freightINR: 0,
		freightGstRatePct: 0,
		roundOffINR: 0,
		totals: { printedTotalINR: null },
		billAttachment: null,
		lines: [],
		version: 1,
	}) as never as Parameters<typeof PurchaseEntryBuilder.writeOf>[0];

describe('purchase entry builder: refusals', () => {
	it('refuses a missing or inactive supplier, closed books and goods received tomorrow', async () => {
		await expect(build({ supplier: null }).builder.build(write() as never, null, null)).rejects.toThrow(
			'Supplier not found',
		);
		await expect(
			build({ supplier: supplier({ active: false }) }).builder.build(write() as never, null, null),
		).rejects.toMatchObject({ response: { message: 'supplier_inactive' } });
		await expect(
			build({ settings: { booksClosedUpTo: '2026-11-21' } }).builder.build(write() as never, null, null),
		).rejects.toMatchObject({
			response: { message: 'books_closed', issues: [{ path: ['books_closed', 'billDate'] }] },
		});
		await expect(
			build().builder.build(write({ goodsReceivedOn: '2026-11-25' }) as never, null, null),
		).rejects.toMatchObject({ response: { message: 'received_in_future' } });
	});

	it('keeps an existing bill of a supplier made inactive since', async () => {
		const { builder } = build({ supplier: supplier({ active: false }) });
		const built = await builder.build(
			write() as never,
			{ id: 'pe_1', supplierId: 'sup_1', lines: [] } as never,
			null,
		);
		expect(built.entry.id).toBe('pe_1');
	});

	it('refuses a missing order, another supplier’s order and one not waiting for goods', async () => {
		await expect(
			build({ order: null }).builder.build(write({ purchaseOrderId: 'po_9' }) as never, null, null),
		).rejects.toThrow('Purchase order not found');
		await expect(
			build({ order: order({ supplierId: 'sup_2' }) }).builder.build(
				write({ purchaseOrderId: 'po_1' }) as never,
				null,
				null,
			),
		).rejects.toMatchObject({ response: { message: 'order_other_supplier' } });
		await expect(
			build({ order: order({ status: 'received' }) }).builder.build(
				write({ purchaseOrderId: 'po_1' }) as never,
				null,
				null,
			),
		).rejects.toMatchObject({ response: { message: 'order_not_open' } });
	});

	it('lets an entry keep its link to an order that has since closed, and takes a part-received order', async () => {
		const closed = build({ order: order({ status: 'received' }) });
		const kept = await closed.builder.build(
			write({ purchaseOrderId: 'po_1' }) as never,
			{ id: 'pe_1', supplierId: 'sup_1', purchaseOrderId: 'po_1', lines: [] } as never,
			null,
		);
		expect(kept.entry.purchaseOrderNumber).toBe('PO/26-27/000001');
		const part = build({ order: order({ status: 'part_received' }) });
		expect((await part.builder.build(write({ purchaseOrderId: 'po_1' }) as never, null, null)).order?.id).toBe(
			'po_1',
		);
	});

	it('refuses items that are gone, bundles, discontinued and untracked items', async () => {
		const refusal = async (facts: Map<string, unknown>) =>
			build({ facts })
				.builder.build(write() as never, null, null)
				.catch((error: { response: unknown }) => error.response);
		expect(await refusal(new Map())).toMatchObject({ message: 'line_item_gone' });
		expect(await refusal(new Map([['v1', fact({ productType: 'bundle' })]]))).toMatchObject({
			issues: [{ message: 'SAR-1 is a bundle: bundles have no stock of their own; enter their contents.' }],
		});
		expect(await refusal(new Map([['v1', fact({ productStatus: 'discontinued' })]]))).toMatchObject({
			issues: [{ message: 'SAR-1 is discontinued and cannot take stock.' }],
		});
		expect(await refusal(new Map([['v1', fact({ tracked: false })]]))).toMatchObject({ message: 'untracked_item' });
	});

	it('refuses a line naming an order line that is not there or is for another item', async () => {
		const line = (purchaseOrderLineId: string, lineId?: string) => ({
			...write().lines[0],
			purchaseOrderLineId,
			...(lineId ? { lineId } : {}),
		});
		await expect(
			build().builder.build(
				write({ purchaseOrderId: 'po_1', lines: [line('pol_9', 'pel_1')] }) as never,
				null,
				null,
			),
		).rejects.toMatchObject({ response: { issues: [{ path: ['order_line_mismatch', '0'] }] } });
		await expect(
			build({ order: order({ lines: [orderLine({ variantId: 'v2' })] }) }).builder.build(
				write({ purchaseOrderId: 'po_1', lines: [line('pol_1')] }) as never,
				null,
				null,
			),
		).rejects.toMatchObject({ response: { issues: [{ path: ['order_line_mismatch', '0'] }] } });
	});
});

describe('purchase entry builder: a whole entry', () => {
	it('matches lines to the order by item, warns of extra and unordered pieces, and keeps a standing check', async () => {
		const { builder } = build({
			facts: new Map([
				['v1', fact({ galleryAssetId: 'img_1' })],
				['v2', fact({ variantId: 'v2', sku: 'SAR-2', title: {}, galleryAssetId: 'img_gone' })],
			]),
			last: new Map([['v1', { unitPriceExGstINR: 800 }]]),
			lookalike: { id: 'pe_7', billNumber: 'BW/0', number: 'PE/26-27/000007' },
		});
		const base = write().lines[0];
		const built = await builder.build(
			write({
				purchaseOrderId: 'po_1',
				lines: [
					{ ...base, lineId: 'pel_1', quantity: 2 },
					{ ...base, purchaseOrderLineId: 'pol_1', quantity: 2 },
					{ ...base, variantId: 'v2', quantity: 1 },
				],
			}) as never,
			{
				id: 'pe_1',
				supplierId: 'sup_1',
				purchaseOrderId: 'po_1',
				status: 'draft',
				createdBy: 'adm_9',
				checkedBy: 'adm_8',
				checkedAt: '2026-11-23T05:00:00.000Z',
				createdAt: '2026-11-23T04:00:00.000Z',
				version: 4,
				lines: [
					{
						lineId: 'pel_1',
						variantId: 'v1',
						quantity: 2,
						accepted: 2,
						damaged: 0,
						missing: 0,
						damageReason: null,
						damageNote: null,
						damagePhotoAssetIds: [],
					},
				],
			} as never,
			'adm_1',
		);
		const [kept, matched, unordered] = built.entry.lines;
		expect(kept).toMatchObject({
			lineId: 'pel_1',
			purchaseOrderLineId: 'pol_1',
			accepted: 2,
			imageUrl: 'https://cdn.test/img_1.webp',
		});
		expect(matched).toMatchObject({ purchaseOrderLineId: 'pol_1', accepted: null, notOrdered: false });
		expect(matched?.lineId).not.toBe('pel_1');
		expect(unordered).toMatchObject({
			title: 'SAR-2',
			imageUrl: null,
			notOrdered: true,
			purchaseOrderLineId: null,
		});
		const codes = built.entry.warnings.map((warning) => warning.code);
		expect(codes).toEqual(expect.arrayContaining(['not_ordered', 'price_jump', 'lookalike_bill']));
		expect(built.entry.warnings.find((warning) => warning.code === 'lookalike_bill')?.detail).toBe(
			'Bishnupur Weavers has another bill of the same total on the same day: BW/0 (PE/26-27/000007).',
		);
		expect(
			built.entry.warnings.filter((warning) => warning.detail === '1 more than the order still expects.'),
		).toHaveLength(1);
		expect(built.entry).toMatchObject({ createdBy: 'adm_9', checkedBy: 'adm_8', version: 4, status: 'draft' });
	});

	it('warns of a lookalike bill without its number, but not of the same bill again; dates out of order warn too', async () => {
		const unnumbered = build({ lookalike: { id: 'pe_7', billNumber: 'BW/0', number: null } });
		const built = await unnumbered.builder.build(
			write({ billDate: '2026-11-25', goodsReceivedOn: '2026-08-01' }) as never,
			null,
			'adm_1',
		);
		expect(built.entry.warnings.map((warning) => warning.code)).toEqual([
			'bill_in_future',
			'date_order',
			'lookalike_bill',
		]);
		expect(built.entry.warnings[2]?.detail).toBe(
			'Bishnupur Weavers has another bill of the same total on the same day: BW/0.',
		);
		const same = build({ lookalike: { id: 'pe_7', billNumber: 'BW/1', number: null } });
		expect((await same.builder.build(write() as never, null, null)).entry.warnings).toEqual([]);
	});

	it('charges no GST for a supplier without GST, and a new entry starts as a draft at version 1', async () => {
		const { builder } = build({ supplier: supplier({ taxType: 'none', kind: 'composition' }), order: null });
		const built = await builder.build(write({ freightINR: 100, freightGstRatePct: 18 }) as never, null, 'adm_1');
		expect(built.entry.lines[0]?.gstRatePct).toBe(0);
		expect(built.entry).toMatchObject({
			freightGstRatePct: 0,
			itcClaimable: false,
			status: 'draft',
			version: 1,
			createdBy: 'adm_1',
			purchaseOrderId: null,
		});
		expect(built.entry.id).toMatch(/^pe_/);
	});
});

describe('purchase entry builder: the write an entry stands for', () => {
	it('keys a warning by its code and line', () => {
		expect(warningKey({ code: 'price_jump', lineId: 'pel_1' })).toBe('price_jump:pel_1');
		expect(warningKey({ code: 'lookalike_bill', lineId: null })).toBe('lookalike_bill:');
	});

	it('carries the bill copy’s id, or none, and every line', () => {
		const entry = {
			supplierId: 'sup_1',
			purchaseOrderId: null,
			billNumber: 'BW/1',
			billDate: '2026-11-20',
			goodsReceivedOn: '2026-11-22',
			pricesIncludeGst: false,
			freightINR: 0,
			freightGstRatePct: 0,
			roundOffINR: 0,
			totals: { printedTotalINR: null },
			billAttachment: { assetId: 'bill_1' },
			lines: [
				{
					lineId: 'pel_1',
					variantId: 'v1',
					quantity: 2,
					unitPriceINR: 1000,
					freeOnBill: false,
					hsnOnBill: null,
					gstRatePct: 5,
					supplierItemCode: null,
					purchaseOrderLineId: null,
					accepted: 2,
				},
			],
			version: 2,
		};
		expect(PurchaseEntryBuilder.writeOf(entry as never)).toMatchObject({
			billAttachmentAssetId: 'bill_1',
			lines: [{ lineId: 'pel_1', variantId: 'v1', quantity: 2, purchaseOrderLineId: null }],
		});
		expect(
			PurchaseEntryBuilder.writeOf({ ...entry, billAttachment: null } as never).billAttachmentAssetId,
		).toBeNull();
	});
});
