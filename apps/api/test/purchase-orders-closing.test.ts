import type { PurchaseOrder } from '@saha-textile/contracts';
import { StaleVersionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PurchaseOrderDocument } from '../src/purchasing/purchase-order-document';
import { PurchaseOrdersService } from '../src/purchasing/purchase-orders.service';
import { hsnRateTemplates } from './hsn-rates-memory';
import { purchasePlaces } from './purchase-places-memory';

/** The end of a purchase order (cancelled, or closed with what is short), and the prices one goes out with. */

const line = (over: Record<string, unknown> = {}) => ({
	lineId: 'pol_1',
	productId: 'p1',
	variantId: 'v1',
	sku: 'SAR-1',
	title: 'Baluchari saree',
	optionsLabel: 'maroon',
	soldBy: 'piece',
	supplierItemCode: null,
	quantity: 4,
	agreedPriceINR: 1000,
	gstRatePct: 5,
	lastCostINR: null,
	receivedQuantity: 0,
	receivedOn: [],
	backorderLineIds: [],
	...over,
});
const order = (over: Record<string, unknown> = {}) =>
	({
		id: 'po_1',
		number: 'PO/26-27/000001',
		status: 'sent',
		supplierId: 'sup_1',
		supplierName: 'Bishnupur Weavers',
		expectedBy: '2026-12-01',
		deliverTo: 'Main shop',
		deliverToLocationId: 'loc_main',
		noteToSupplier: null,
		internalNote: null,
		lines: [line()],
		orderedValueINR: 4000,
		estimatedGstINR: 200,
		sentAt: null,
		sentVia: null,
		sentBy: null,
		shopSnapshot: null,
		closedAt: null,
		closedReason: null,
		linkedEntryIds: [],
		late: false,
		createdBy: null,
		createdAt: '2026-11-20T05:00:00.000Z',
		updatedAt: '2026-11-20T05:00:00.000Z',
		updatedBy: null,
		version: 3,
		...over,
	}) as unknown as PurchaseOrder;
const supplier = {
	id: 'sup_1',
	legalName: 'Bishnupur Weavers',
	active: true,
	taxType: 'intra_state',
	kind: 'regular',
	gstin: '19AAACB1234F1Z5',
	stateCode: '19',
	stateName: 'West Bengal',
	address: { line: 'Bishnupur', city: 'Bankura', pin: '722122' },
	phone: null,
	email: null,
};

function build(
	options: { found?: PurchaseOrder; waiting?: string[]; supplier?: unknown; rates?: boolean; saveError?: Error } = {},
) {
	const save = vi.fn(async (_next: PurchaseOrder, version: number | null) => {
		if (options.saveError) throw options.saveError;
		return (version ?? 0) + 1;
	});
	const record = vi.fn(async (_entry: { action: string; text: string }) => undefined);
	const service = new PurchaseOrdersService(
		{ findById: async () => options.found ?? order(), save } as never,
		{
			lastPurchases: async () => new Map(),
			waitingOnOrder: async () => (options.waiting ?? []).map((billNumber) => ({ billNumber })),
		} as never,
		{ findById: async () => ('supplier' in options ? options.supplier : supplier) } as never,
		{ codesFor: async () => new Map() } as never,
		{
			items: async () =>
				new Map([
					[
						'v1',
						{
							variantId: 'v1',
							productId: 'p1',
							sku: 'SAR-1',
							title: { en: 'Baluchari saree' },
							optionsLabel: 'maroon',
							soldBy: 'piece',
							productType: 'simple',
							productStatus: 'published',
							hsnCode: '5007',
						},
					],
				]),
		} as never,
		{ issue: async () => 'PO/26-27/000007' } as never,
		{ brandFacts: async () => ({ shopName: 'Saha Textile', logoUrl: null }) } as never,
		{
			today: () => '2026-11-24',
			record,
			nameOf: async () => 'Rina',
			guardStale: async <T>(work: () => Promise<T>) => work(),
			inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }),
			adding: async <T>(_kind: string, work: (context: unknown) => Promise<T>) => work({ session: 'tx' }),
			savedWithLine: async (step: (context: unknown) => Promise<number>, entry: never) => {
				const version = await step({ session: 'tx' });
				await record(entry);
				return version;
			},
			shopDetails: async () => ({ legalName: 'Saha Textile', gstin: null, address: 'Barasat' }),
		} as never,
		purchasePlaces(),
		null,
		null,
		null,
		options.rates ? hsnRateTemplates : null,
	);
	return { service, save, record };
}
const refusal = (code: string) => ({ response: { message: code } });

describe('an order closed with what is short', () => {
	it('ends with what arrived, saying how many pieces never came', async () => {
		const lines = [
			line({ quantity: 4, receivedQuantity: 3 }),
			line({ lineId: 'pol_2', quantity: 5 }),
			// One more than ordered came: that makes up for no other line.
			line({ lineId: 'pol_3', quantity: 2, receivedQuantity: 3 }),
		];
		const { service, save, record } = build({ found: order({ status: 'part_received', lines }) });
		const closed = await service.closeShort('po_1', 'No more yarn', 'adm_1');
		expect(closed).toMatchObject({
			status: 'closed_short',
			closedReason: 'No more yarn',
			updatedBy: 'adm_1',
			version: 4,
		});
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ status: 'closed_short' }), 3, { session: 'tx' });
		expect(record).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'purchase.order.close_short',
				text: 'Rina closed PO/26-27/000001 with 6 short: "No more yarn"',
			}),
		);
	});

	it('waits for goods to be closed so, and for no bill still being entered', async () => {
		for (const status of ['draft', 'received', 'cancelled'])
			await expect(
				build({ found: order({ status }) }).service.closeShort('po_1', 'Short', null),
			).rejects.toMatchObject(refusal('order_short_open_only'));
		const { service, save } = build({ waiting: ['BW/7', 'BW/9'] });
		await expect(service.closeShort('po_1', 'Short', null)).rejects.toMatchObject({
			response: {
				message: 'order_has_waiting_entries',
				issues: [
					{
						message:
							'A purchase entry still waits on PO/26-27/000001 (bill BW/7, BW/9). Post it or delete it before you close the order.',
					},
				],
			},
		});
		expect(save).not.toHaveBeenCalled();
	});
});

describe('an order cancelled', () => {
	it('is cancelled before anything arrived, with who and why', async () => {
		const { service, record } = build({ found: order({ status: 'draft' }) });
		expect(await service.cancel('po_1', 'Ordered twice', 'adm_1')).toMatchObject({
			status: 'cancelled',
			closedReason: 'Ordered twice',
			version: 4,
		});
		expect(record).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'purchase.order.cancel',
				text: 'Rina cancelled PO/26-27/000001: "Ordered twice"',
			}),
		);
	});

	it('refuses once goods arrived, once closed, and while a bill waits on it; a stale save passes on', async () => {
		const cancel = (options: Parameters<typeof build>[0]) => build(options).service.cancel('po_1', 'No need', null);
		await expect(cancel({ found: order({ lines: [line({ receivedQuantity: 1 })] }) })).rejects.toMatchObject(
			refusal('order_part_received'),
		);
		await expect(cancel({ found: order({ linkedEntryIds: ['pe_1'] }) })).rejects.toMatchObject(
			refusal('order_part_received'),
		);
		await expect(cancel({ found: order({ status: 'closed_short' }) })).rejects.toMatchObject(
			refusal('order_already_closed'),
		);
		await expect(cancel({ waiting: ['BW/7'] })).rejects.toMatchObject({
			response: { issues: [{ message: expect.stringContaining('before you cancel the order') }] },
		});
		const stale = new StaleVersionError('purchase_order', 'po_1', { version: 4, updatedAt: '', updatedBy: null });
		await expect(cancel({ saveError: stale })).rejects.toBe(stale);
	});
});

describe('the prices of an order', () => {
	const write = (lines: Record<string, unknown>[]) =>
		({
			supplierId: 'sup_1',
			expectedBy: '2026-12-10',
			deliverToLocationId: 'loc_main',
			noteToSupplier: null,
			internalNote: null,
			lines: lines.map((one) => ({ variantId: 'v1', quantity: 2, ...one })),
		}) as never;

	it('estimates GST at the item’s own HSN rate of the day, and nothing for a line with no price yet', async () => {
		const { service } = build({ rates: true });
		const made = await service.create(
			write([{ agreedPriceINR: 1000 }, { agreedPriceINR: null }, { agreedPriceINR: 1000, gstRatePct: 12 }]),
			'adm_1',
		);
		expect(made.lines.map((one) => one.gstRatePct)).toEqual([5, null, 12]);
		expect(made).toMatchObject({ orderedValueINR: 4000, estimatedGstINR: 100 + 240 });
		// Without the rate rules a line keeps the rate it was given, or none.
		const plain = await build().service.create(write([{ agreedPriceINR: 1000 }]), 'adm_1');
		expect(plain.lines[0]?.gstRatePct).toBeNull();
	});

	it('refuses an order worth more than the books hold on one entry', async () => {
		const { service, save } = build();
		await expect(
			service.create(write([{ quantity: 999_999, agreedPriceINR: 99_999_999 }]), 'adm_1'),
		).rejects.toMatchObject(refusal('order_too_large'));
		expect(save).not.toHaveBeenCalled();
	});

	it('goes out only with every price agreed', async () => {
		const found = order({ status: 'draft', lines: [line(), line({ lineId: 'pol_2', agreedPriceINR: null })] });
		await expect(build({ found }).service.send('po_1', { via: 'download' } as never, null)).rejects.toMatchObject({
			response: {
				message: 'agreed_price_missing',
				issues: [{ message: 'SAR-1 has no agreed price yet. Type it, then send.' }],
			},
		});
	});

	it('keeps the supplier as first sent to them, and sends without one that is gone', async () => {
		const send = async (options: Parameters<typeof build>[0]) => {
			const { service, save } = build(options);
			await service.send('po_1', { via: 'download' } as never, 'adm_1');
			return save.mock.calls[0]?.[0].supplierOnPaper;
		};
		expect(await send({ found: order({ status: 'draft' }) })).toMatchObject({
			legalName: 'Bishnupur Weavers',
			gstin: '19AAACB1234F1Z5',
		});
		const first = { legalName: 'Bishnupur Weavers & Sons', gstin: null };
		expect(await send({ found: order({ supplierOnPaper: first }) })).toEqual(first);
		expect(await send({ found: order({ status: 'draft' }), supplier: null })).toBeUndefined();
	});

	it('takes the supplier’s new details when it was ticked to go out again, and only then', async () => {
		const first = { legalName: 'Bishnupur Weavers & Sons', gstin: null };
		const ticked = { supplierOnPaper: first, supplierName: first.legalName, sendNewDetails: true };
		const send = async (options: Parameters<typeof build>[0]) => {
			const { service, save } = build(options);
			await service.send('po_1', { via: 'download' } as never, 'adm_1');
			return save.mock.calls[0]?.[0];
		};
		expect(await send({ found: order(ticked) })).toMatchObject({
			supplierOnPaper: { legalName: 'Bishnupur Weavers', copied: 'atIssue' },
			supplierName: 'Bishnupur Weavers',
			sendNewDetails: false,
		});
		// The supplier is gone: the order keeps the ones it went out with.
		expect(await send({ found: order(ticked), supplier: null })).toMatchObject({
			supplierOnPaper: first,
			sendNewDetails: false,
		});
	});

	it('prints a price not agreed yet as open, never as nothing', () => {
		const paper = new PurchaseOrderDocument(null);
		const html = paper.html(
			order({ lines: [line({ agreedPriceINR: null }), line({ lineId: 'pol_2' })] }),
			null,
			{
				legalName: 'Saha Textile',
				tradeName: null,
				addressLines: [],
				gstin: null,
				phone: '',
				email: '',
			} as never,
			{ hasLogo: false, shopName: 'Saha Textile', themeColor: null },
		);
		const cells = [...html.matchAll(/<td>([^<]*)<\/td><td>([^<]*)<\/td><td>([^<]*)<\/td><\/tr>/g)].map((row) =>
			row.slice(1),
		);
		expect(cells.slice(-2)).toEqual([
			['4', '—', '—'],
			['4', '₹1,000', '₹4,000'],
		]);
	});
});
