import type { PurchaseEntry, PurchaseEntryWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { PurchaseEntryBuilder, warningKey } from '../src/purchasing/purchase-entry-builder';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';

/**
 * Brief 26 B12: a supplier's bill line as billed (their own wording), our product's own GST rate beside the bill's,
 * a warning when the rates differ, and Post waiting for a reason on each line whose HSN or rate differs from our
 * product. On Post the supplier's wording is remembered beside their item codes.
 */

const TODAY = '2026-11-24';
const issues = (error: unknown) =>
	(error as { response?: { issues?: { code: string }[] } }).response?.issues?.map((i) => i.code) ?? [];

/** A silk saree (5% GST), a kurta under ₹2,500 (5%), a kurta above it (18%), and a piece with no HSN yet. */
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
		stepRoleProblem: async () => null,
		inTransaction: <T>(work: (context: object) => Promise<T>) => work({ session: 'tx' }),
		record: vi.fn(async () => undefined),
		nameOf: async () => 'Asha',
	};
	const builder = new PurchaseEntryBuilder(
		{ findById: async () => supplier } as never,
		{ findById: async () => null } as never,
		entries as never,
		stock as never,
		support as never,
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
		{ next: async () => 7 } as never,
		{
			findById: async (id: string) => ({ id, lifetimeUnitsReceived: 0, backInStockAt: null }),
			save: async () => undefined,
		} as never,
		builder,
		support as never,
		{ purchaseEntryPosted: async () => null } as never,
	);
	return { builder, service, store, entries, itemCodes };
}

describe('a bill line against our product (B12)', () => {
	it('carries our product’s own GST rate on each line, and warns when the bill charges another', async () => {
		const { builder } = build();
		const { entry, math } = await builder.build(
			write([
				writeLine('v_silk', { gstRatePct: 12, descriptionOnBill: 'SILK SAREE  KANJI 5.5M' }),
				writeLine('v_kurta'),
				writeLine('v_kurta_fine', { gstRatePct: 5, differReason: 'Bill raised before the price went up' }),
				writeLine('v_loose', { gstRatePct: 12 }),
			]),
			null,
			'adm_a',
		);
		// A garment's rate follows its price; no HSN, no rate to compare.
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
