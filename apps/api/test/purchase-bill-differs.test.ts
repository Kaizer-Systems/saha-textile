import { RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PurchaseDifferenceQuery, type PurchaseEntry, type PurchaseEntryWrite } from '@saha-textile/contracts';
import { EITHER_RATE_NOTE } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { ZodValidationPipe } from '../src/common/zod-validation.pipe';
import { PurchaseEntriesController } from '../src/purchasing/purchase-entries.controller';
import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseEntryBuilder, warningKey } from '../src/purchasing/purchase-entry-builder';
import { PurchaseItemsService } from '../src/purchasing/purchase-items.service';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import { SupplierBills } from '../src/purchasing/supplier-bills';
import { billsInMemory } from './api-books-bill-register';
import { purchasePlaces } from './purchase-places-memory';
import { hsnRateTemplates } from './hsn-rates-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_');

/**
 * Brief 26 B12: a supplier's bill line as billed (their own wording), the GST rate our product's HSN calls for at the
 * bill's price beside the bill's own rate, a warning when the rates differ, and Post waiting for a reason on each line
 * whose HSN or rate differs from our product. On Post the supplier's wording is remembered beside their item codes.
 */

const TODAY = '2026-11-24';
const issues = (error: unknown) =>
	(error as { response?: { issues?: { code: string }[] } }).response?.issues?.map((i) => i.code) ?? [];

/**
 * A silk saree (5% GST at any price), two kurtas (5% up to ₹2,500 a piece on the bill, 18% above; what we sell them
 * for doesn't matter), and a piece with no HSN yet.
 */
const fact = (variantId: string, hsnCode: string | null, sellingPriceINR: number) => ({
	variantId,
	productId: `p_${variantId}`,
	sku: `SKU-${variantId}`,
	title: { en: `Item ${variantId}` },
	optionsLabel: '',
	galleryAssetId: null,
	soldBy: 'piece',
	sellingPriceINR,
	hsnCode,
	productStatus: 'published',
	productType: 'simple',
	tracked: true,
});
const FACTS = new Map([
	['v_silk', fact('v_silk', '5007', 4_000)],
	['v_kurta', fact('v_kurta', '6204', 1_800)],
	['v_kurta_fine', fact('v_kurta_fine', '6204', 3_200)],
	['v_loose', fact('v_loose', null, 900)],
]);
const SUPPLIER = {
	id: 'sup_bw',
	legalName: 'Bishnupur Weavers',
	active: true,
	taxType: 'intra_state',
	kind: 'regular',
	gstin: '19AAACB1234F1Z5',
	stateCode: '19',
	stateName: 'West Bengal',
	// The posted entry keeps the supplier as it stood that day (C-04).
	address: { line: '14 Weavers Lane', city: 'Bishnupur', pin: '722122' },
	phone: null,
	email: null,
	paymentTermsDays: 30,
};

type WriteLine = PurchaseEntryWrite['lines'][number];
const writeLine = (variantId: string, over: Partial<WriteLine> = {}): WriteLine =>
	({
		variantId,
		quantity: 2,
		unitPriceINR: 1_000,
		freeOnBill: false,
		hsnOnBill: null,
		gstRatePct: 5,
		supplierItemCode: null,
		purchaseOrderLineId: null,
		descriptionOnBill: null,
		differReason: null,
		...over,
	}) as WriteLine;
const write = (lines: WriteLine[]): PurchaseEntryWrite =>
	({
		supplierId: 'sup_bw',
		purchaseOrderId: null,
		billNumber: 'BW/77',
		billDate: '2026-11-20',
		goodsReceivedOn: '2026-11-22',
		locationId: 'loc_main',
		pricesIncludeGst: false,
		freightINR: 0,
		freightGstRatePct: 0,
		roundOffINR: 0,
		printedTotalINR: null,
		billAttachmentAssetId: null,
		lines,
	}) as PurchaseEntryWrite;

const SETTINGS = {
	booksClosedUpTo: null,
	priceChangeWarnPct: 10,
	marginFloorPct: 0,
	stepRules: { checkByDifferentPerson: false, postByDifferentPerson: false, paymentByDifferentPerson: false },
	numberFormats: { purchaseEntry: 'PE/{fy}/{seq6}' },
};

/** The real builder and service over in-memory stores. */
function build(supplier: Record<string, unknown> = SUPPLIER) {
	const store = new Map<string, PurchaseEntry>();
	const entries = {
		findById: async (id: string) => store.get(id) ?? null,
		lastPurchases: async () => new Map(),
		findLookalike: async () => null,
		findByBill: async () => ({ year: null, sameYear: null, otherYear: null }),
		claimRequestKey: async () => 'new',
		save: vi.fn(async (entry: PurchaseEntry, expected: number | null) => {
			store.set(entry.id, entry);
			return (expected ?? 0) + 1;
		}),
	};
	const stock = { items: async () => FACTS, variantsOfProduct: async () => [] };
	const support = {
		settings: async () => SETTINGS,
		today: () => TODAY,
		thumbnails: async () => new Map(),
		attachment: async () => null,
		buyerUnderComposition: async () => false,
		requireHomeState: async () => '19',
		stepRoleProblem: async () => null,
		inTransaction: <T>(work: (context: object) => Promise<T>) => work({ session: 'tx' }),
		record: vi.fn(async () => undefined),
		nameOf: async () => 'Asha',
	};
	const bills = new SupplierBills(entries as never);
	const builder = new PurchaseEntryBuilder(
		{ findById: async () => supplier } as never,
		{ findById: async () => null } as never,
		entries as never,
		stock as never,
		support as never,
		purchasePlaces(),
		bills,
		hsnRateTemplates,
	);
	const itemCodes = { remember: vi.fn(async (..._args: unknown[]) => undefined) };
	const service = new PurchaseEntriesService(
		entries as never,
		{} as never,
		{ save: async () => undefined } as never,
		{} as never,
		itemCodes as never,
		stock as never,
		{ move: async () => undefined } as never,
		{ createLayer: async () => undefined } as never,
		// The number allocator's answer for the entry being posted.
		{ issue: async () => 'PE/26-27/000007' } as never,
		{
			findById: async (id: string) => ({ id, lifetimeUnitsReceived: 0, backInStockAt: null }),
			addReceived: async () => undefined,
		} as never,
		builder,
		support as never,
		{ purchaseEntryPosted: async () => null } as never,
		bills,
		null,
		null,
		hsnRateTemplates,
		billsInMemory().register,
		null,
		{ findById: async () => supplier } as never,
	);
	return { builder, service, store, entries, itemCodes };
}

describe('a bill line against our product (B12)', () => {
	it('carries the rate our product’s HSN calls for at the bill’s price, and warns when the bill charges another', async () => {
		const { builder } = build();
		const { entry, math } = await builder.build(
			write([
				writeLine('v_silk', { gstRatePct: 12, descriptionOnBill: 'SILK SAREE  KANJI 5.5M' }),
				writeLine('v_kurta'),
				writeLine('v_kurta_fine', {
					gstRatePct: 5,
					unitPriceINR: 3_000,
					differReason: 'Bill raised before the price went up',
				}),
				writeLine('v_loose', { gstRatePct: 12 }),
			]),
			null,
			'adm_a',
		);
		// A garment's rate follows the bill's price for a piece (1,000: 5%; 3,000: 18%); no HSN, no rate to compare.
		expect(entry.lines.map((line) => line.productRatePct)).toEqual([5, 5, 18, null]);
		const [silk, kurta, fine] = entry.lines.map((line) => line.lineId);
		const rates = entry.warnings.filter((warning) => warning.code === 'rate_mismatch');
		expect(rates).toEqual([
			{
				code: 'rate_mismatch',
				lineId: silk,
				detail: "Supplier's bill charges 12% GST; this product carries 5%. Give the reason.",
				values: { rateOnBill: 12, productRatePct: 5 },
			},
			expect.objectContaining({ lineId: fine, values: { rateOnBill: 5, productRatePct: 18 } }),
		]);
		expect(rates.map((warning) => warning.lineId)).not.toContain(kurta);
		// The warning comes from the entry's maths.
		expect(math.warnings.filter((warning) => warning.code === 'rate_mismatch')).toHaveLength(2);
		expect(entry.lines.map((line) => [line.descriptionOnBill, line.differReason])).toEqual([
			['SILK SAREE  KANJI 5.5M', null],
			[null, null],
			[null, 'Bill raised before the price went up'],
			[null, null],
		]);
	});

	it('judges a garment by the price on the bill, not by what we sell it for', async () => {
		const { builder } = build();
		// We sell this kurta at 3,200 (18%), but it was bought at 2,000 a piece: the supplier's 5% is right.
		const cheap = await builder.build(write([writeLine('v_kurta_fine', { unitPriceINR: 2_000 })]), null, null);
		expect(cheap.entry.lines[0]?.productRatePct).toBe(5);
		expect(cheap.entry.warnings.map((warning) => warning.code)).not.toContain('rate_mismatch');
		// Prices with GST in: 2,400 with 18% is 2,033.90 a piece before GST, so 5% is due and 18% differs.
		const included = await builder.build(
			{ ...write([writeLine('v_kurta_fine', { unitPriceINR: 2_400, gstRatePct: 18 })]), pricesIncludeGst: true },
			null,
			null,
		);
		expect(included.entry.lines[0]?.productRatePct).toBe(5);
		expect(included.entry.warnings.map((warning) => warning.code)).toContain('rate_mismatch');
	});

	it('accepts either rate on a garment priced with GST in between 2,625 and 2,950, noting it for the CA (B8.11)', async () => {
		const { builder } = build();
		const band = await builder.build(
			{
				...write([
					writeLine('v_kurta_fine', { unitPriceINR: 2_700, gstRatePct: 18 }),
					writeLine('v_kurta_fine', {
						unitPriceINR: 2_700,
						gstRatePct: 5,
						differReason: 'Their own reading',
					}),
				]),
				pricesIncludeGst: true,
			},
			null,
			null,
		);
		expect(band.entry.lines.map((line) => [line.productRatePct, line.differReason])).toEqual([
			[18, EITHER_RATE_NOTE],
			[5, 'Their own reading'],
		]);
		expect(band.entry.warnings.map((warning) => warning.code)).not.toContain('rate_mismatch');
	});

	it('finds no rate to differ on a bill from a supplier outside GST', async () => {
		const { builder } = build({ ...SUPPLIER, taxType: 'none', kind: 'unregistered', gstin: null });
		const { entry } = await builder.build(write([writeLine('v_silk', { gstRatePct: 12 })]), null, null);
		expect(entry.lines[0]).toMatchObject({ gstRatePct: 0, productRatePct: 5 });
		expect(entry.warnings.map((warning) => warning.code)).not.toContain('rate_mismatch');
	});

	it('gives the line as billed and its reason back in the write that rebuilds the entry', async () => {
		const { builder } = build();
		const { entry } = await builder.build(
			write([writeLine('v_silk', { gstRatePct: 12, descriptionOnBill: 'Silk saree', differReason: 'Old rate' })]),
			null,
			null,
		);
		expect(PurchaseEntryBuilder.writeOf(entry).lines[0]).toMatchObject({
			descriptionOnBill: 'Silk saree',
			differReason: 'Old rate',
			gstRatePct: 12,
		});
	});
});

describe('posting a bill that differs from our products (B12)', () => {
	/** A checked entry: the silk line billed at 12%, the kurta under another HSN; every line counted. */
	async function checked(lines: WriteLine[]) {
		const harness = build();
		const { entry } = await harness.builder.build(write(lines), null, 'adm_a');
		const ready: PurchaseEntry = {
			...entry,
			status: 'checked',
			checkedBy: 'adm_a',
			checkedAt: '2026-11-23T06:00:00.000Z',
			lines: entry.lines.map((line) => ({ ...line, accepted: line.quantity })),
		};
		harness.store.set(ready.id, ready);
		const body = {
			acceptWarningCodes: ready.warnings.map(warningKey),
			requestKey: 'post-key-0001',
			version: ready.version,
		};
		return { ...harness, entry: ready, body };
	}
	const owner = { userId: 'adm_b', permissions: ['stock.cost'] } as never;
	const silk = (over: Partial<WriteLine> = {}) =>
		writeLine('v_silk', {
			gstRatePct: 12,
			supplierItemCode: 'BW-SILK-55',
			descriptionOnBill: 'SILK SAREE  KANJI 5.5M',
			...over,
		});
	const kurta = (over: Partial<WriteLine> = {}) => writeLine('v_kurta', { hsnOnBill: '5208', ...over });

	it('waits for a reason on each line whose HSN or rate differs, a blank one not counting', async () => {
		for (const lines of [
			[silk(), kurta()],
			[silk({ differReason: 'Old rate on the bill' }), kurta()],
			[silk({ differReason: 'Old rate on the bill' }), kurta({ differReason: '   ' })],
		]) {
			const { service, entries, entry, body } = await checked(lines);
			const refused = await service.post(entry.id, body, owner).catch((e: unknown) => e);
			expect(issues(refused)).toEqual(['differs_needs_reason']);
			expect(entries.save).not.toHaveBeenCalled();
		}
	});

	it('posts once each has a reason, and remembers the supplier’s wording beside their item code', async () => {
		const { service, entry, body, itemCodes } = await checked([
			silk({ differReason: 'Old rate on the bill' }),
			kurta({ differReason: 'Supplier codes it as cotton fabric' }),
		]);
		const posted = await service.post(entry.id, body, owner);
		expect(posted).toMatchObject({ status: 'posted', number: 'PE/26-27/000007' });
		expect(posted.lines.map((line) => line.differReason)).toEqual([
			'Old rate on the bill',
			'Supplier codes it as cotton fabric',
		]);
		// The kurta line has no wording of its own: nothing remembered for it.
		expect(itemCodes.remember.mock.calls).toEqual([
			['sup_bw', 'BW-SILK-55', 'v_silk', { session: 'tx' }],
			['sup_bw', 'name:silk saree kanji 5.5m', 'v_silk', { session: 'tx' }],
		]);
	});

	it('posts a bill matching our products without any reason', async () => {
		const { service, entry, body, itemCodes } = await checked([writeLine('v_kurta', { hsnOnBill: '6204' })]);
		expect(await service.post(entry.id, body, owner)).toMatchObject({ status: 'posted' });
		expect(itemCodes.remember).not.toHaveBeenCalled();
	});
});

describe('receiving goods against a purchase order (B12)', () => {
	it('fills the entry with no wording as billed and no reason: both are typed on the entry', async () => {
		const order = {
			id: 'po_1',
			number: 'PO/26-27/000001',
			status: 'part_received',
			supplierId: 'sup_bw',
			lines: [
				{
					lineId: 'pol_1',
					variantId: 'v_silk',
					quantity: 4,
					receivedQuantity: 1,
					agreedPriceINR: 1_000,
					gstRatePct: 5,
					supplierItemCode: 'BW-SILK-55',
				},
				{
					lineId: 'pol_2',
					variantId: 'v_kurta',
					quantity: 2,
					receivedQuantity: 2,
					agreedPriceINR: 700,
					gstRatePct: 5,
					supplierItemCode: null,
				},
			],
		};
		const orders = new PurchaseOrdersService(
			{ findById: async () => order } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ today: () => TODAY } as never,
			purchasePlaces(),
		);
		const draft = await orders.receiveDraft('po_1');
		expect(draft.lines).toEqual([
			{
				variantId: 'v_silk',
				quantity: 3,
				unitPriceINR: 1_000,
				freeOnBill: false,
				hsnOnBill: null,
				gstRatePct: 5,
				supplierItemCode: 'BW-SILK-55',
				purchaseOrderLineId: 'pol_1',
				descriptionOnBill: null,
				differReason: null,
			},
		]);
	});
});

describe('the line search finds the supplier’s item by their code or their wording (B12)', () => {
	/** Bishnupur Weavers' code for the silk saree, and the wording their bills use for it, remembered on Post. */
	const REMEMBERED = new Map([
		['sup_bw|BW-SILK-55', 'v_silk'],
		['sup_bw|name:silk saree kanji 5.5m', 'v_silk'],
	]);
	function items() {
		const itemCodes = {
			findVariant: vi.fn(
				async (supplierId: string, key: string) => REMEMBERED.get(`${supplierId}|${key}`) ?? null,
			),
			codesFor: vi.fn(async () => new Map([['v_silk', 'BW-SILK-55']])),
		};
		// The shop's own search finds the kurta by words alone, never the supplier's code or wording.
		const stock = {
			search: vi.fn(async (q: string) => (q === 'kurta' ? [FACTS.get('v_kurta')] : [])),
			items: async (ids: readonly string[]) => new Map(ids.map((id) => [id, FACTS.get(id)])),
		};
		const service = new PurchaseItemsService(
			stock as never,
			{ lastPurchases: async () => new Map() } as never,
			itemCodes as never,
			{} as never,
			{} as never,
			{} as never,
			{ thumbnails: async () => new Map() } as never,
			{} as never,
		);
		const search = (q: string, supplierId?: string) =>
			service.search({ q, limit: 20, ...(supplierId ? { supplierId } : {}) } as never);
		return { search, itemCodes };
	}

	it('finds by the supplier’s code first, without reading their wording', async () => {
		const { search, itemCodes } = items();
		const found = await search('BW-SILK-55', 'sup_bw');
		expect(found.map((option) => [option.variantId, option.supplierItemCode])).toEqual([['v_silk', 'BW-SILK-55']]);
		expect(itemCodes.findVariant.mock.calls).toEqual([['sup_bw', 'BW-SILK-55']]);
	});

	it('finds by the wording on their bills, whatever its case and spacing', async () => {
		const { search, itemCodes } = items();
		const found = await search('Silk Saree  KANJI 5.5M', 'sup_bw');
		expect(found.map((option) => option.variantId)).toEqual(['v_silk']);
		expect(itemCodes.findVariant.mock.calls).toEqual([
			['sup_bw', 'Silk Saree  KANJI 5.5M'],
			['sup_bw', 'name:silk saree kanji 5.5m'],
		]);
	});

	it('falls back to the shop’s own search when neither is remembered', async () => {
		const { search, itemCodes } = items();
		expect((await search('kurta', 'sup_bw')).map((option) => option.variantId)).toEqual(['v_kurta']);
		expect(itemCodes.findVariant).toHaveBeenCalledTimes(2);
	});

	it('reads neither code nor wording without a supplier', async () => {
		const { search, itemCodes } = items();
		expect(await search('BW-SILK-55')).toEqual([]);
		const kurta = await search('kurta');
		expect(kurta.map((option) => [option.variantId, option.supplierItemCode])).toEqual([['v_kurta', null]]);
		expect(itemCodes.findVariant).not.toHaveBeenCalled();
		expect(itemCodes.codesFor).not.toHaveBeenCalled();
	});
});

describe('the CA’s list of posted bill lines that differ from our products (B12)', () => {
	const posted = (id: string, number: string, lines: Record<string, unknown>[]) => ({
		id,
		number,
		status: 'posted',
		supplierName: 'Bishnupur Weavers',
		billNumber: `BW/${id}`,
		billDate: '2026-11-20',
		lines: lines.map((line) => ({ title: `Item ${String(line['lineId'])}`, ...line })),
	});
	/** A bill under another HSN, one at another rate, and the lines that don't differ: none of those are listed. */
	const NOVEMBER = posted('pe_1', 'PE/26-27/000007', [
		{
			lineId: 'l_hsn',
			hsnOnBill: '5208',
			productHsn: '6204',
			gstRatePct: 5,
			productRatePct: 5,
			descriptionOnBill: 'COTTON KURTA',
			differReason: 'Supplier codes it as cotton fabric',
		},
		{
			lineId: 'l_rate',
			hsnOnBill: null,
			productHsn: '5007',
			gstRatePct: 12,
			productRatePct: 5,
			descriptionOnBill: null,
			differReason: 'Old rate on the bill',
		},
		// The same HSN and rate; no GST charged; no product HSN and no rate known.
		{ lineId: 'l_same', hsnOnBill: '5007', productHsn: '5007', gstRatePct: 5, productRatePct: 5 },
		{ lineId: 'l_untaxed', hsnOnBill: null, productHsn: '5007', gstRatePct: 0, productRatePct: 5 },
		{ lineId: 'l_unknown', hsnOnBill: '6204', productHsn: null, gstRatePct: 12, productRatePct: null },
	]);
	/** B8.11: a garment billed in the band, accepted at its rate, carries the note to the list. */
	const BAND = posted('pe_3', 'PE/26-27/000011', [
		{
			lineId: 'l_band',
			hsnOnBill: null,
			productHsn: '6211',
			gstRatePct: 18,
			productRatePct: 18,
			differReason: EITHER_RATE_NOTE,
		},
	]);
	/** An entry posted before the bill's wording and our rate were kept: its line has neither. */
	const OCTOBER = posted('pe_2', 'PE/26-27/000002', [
		{ lineId: 'l_old', hsnOnBill: '5208', productHsn: '5007', gstRatePct: 5 },
	]);

	it('lists each differing line of the entries posted between the dates, with its reason', async () => {
		const postedBetween = vi.fn(async () => [OCTOBER, NOVEMBER, BAND]);
		const unused = {} as never;
		const service = new PurchaseEntriesService(
			{ postedBetween } as never,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
		);
		const rows = await service.differences({ from: '2026-10-01', to: '2026-11-30' });
		expect(postedBetween).toHaveBeenCalledWith('2026-10-01', '2026-11-30');
		expect(rows).toEqual([
			{
				entryId: 'pe_2',
				entryNumber: 'PE/26-27/000002',
				supplierName: 'Bishnupur Weavers',
				billNumber: 'BW/pe_2',
				billDate: '2026-11-20',
				lineId: 'l_old',
				title: 'Item l_old',
				descriptionOnBill: null,
				hsnOnBill: '5208',
				rateOnBill: 5,
				productHsn: '5007',
				productRatePct: null,
				differReason: null,
			},
			expect.objectContaining({
				entryId: 'pe_1',
				lineId: 'l_hsn',
				descriptionOnBill: 'COTTON KURTA',
				hsnOnBill: '5208',
				productHsn: '6204',
				rateOnBill: 5,
				productRatePct: 5,
				differReason: 'Supplier codes it as cotton fabric',
			}),
			expect.objectContaining({
				entryId: 'pe_1',
				lineId: 'l_rate',
				descriptionOnBill: null,
				hsnOnBill: null,
				rateOnBill: 12,
				productRatePct: 5,
				differReason: 'Old rate on the bill',
			}),
			expect.objectContaining({
				entryId: 'pe_3',
				lineId: 'l_band',
				rateOnBill: 18,
				differReason: EITHER_RATE_NOTE,
			}),
		]);
	});

	it('is GET admin/purchases/entries/differences for those who see purchases, from one date to another', () => {
		const entries = { differences: vi.fn(() => 'rows') };
		const controller = new PurchaseEntriesController(entries as never, purchasePlaces());
		const query = { from: '2026-10-01', to: '2026-11-30' };
		expect(controller.differences(query)).toBe('rows');
		expect(entries.differences).toHaveBeenCalledWith(query);
		const handler = PurchaseEntriesController.prototype.differences;
		expect(new Reflector().get(PERMISSIONS_KEY, handler)).toEqual(['purchase.index']);
		expect([
			Reflect.getMetadata('path', PurchaseEntriesController),
			Reflect.getMetadata('path', handler),
			Reflect.getMetadata('method', handler),
			Reflect.getMetadata('__headers__', handler),
		]).toEqual([
			'admin/purchases/entries',
			'differences',
			RequestMethod.GET,
			[{ name: 'Cache-Control', value: 'no-store' }],
		]);
		const pipe = new ZodValidationPipe(PurchaseDifferenceQuery);
		expect(pipe.transform(query)).toEqual(query);
		expect(() => pipe.transform({ from: '1 Oct', to: '2026-11-30' })).toThrow('Validation failed');
	});
});
