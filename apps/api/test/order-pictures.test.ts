import { MediaAsset, Order } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { OrderNoticesService } from '../src/admin-orders/order-notices.service';
import { StorageNotConfiguredError } from '../src/infra/unconfigured-storage.adapter';
import { OrderPictures } from '../src/orders/order-pictures';
import { OrdersService } from '../src/orders/orders.service';

/** An order shows its lines' photos where they lie today; what is stored on it stays as it was sold. */
const CDN = 'https://cdn.example.test/';
const file = (role: string, name: string, width: number) => ({
	role,
	storageKey: name,
	width,
	height: width,
	byteSize: 10,
	format: 'image/webp' as const,
});
const photo = (id: string, files: ReturnType<typeof file>[], over: Record<string, unknown> = {}) =>
	MediaAsset.parse({
		id,
		kind: 'image',
		purpose: 'product',
		originalStorageKey: `originals/${id}.jpg`,
		originalFormat: 'image/jpeg',
		originalByteSize: 5,
		width: 3000,
		height: 4000,
		slug: id.replaceAll('_', '-'),
		visibility: 'public',
		derivatives: files,
		processing: { state: 'ready' },
		uploadedBy: { type: 'admin', id: 'adm_1' },
		...over,
	});
const line = (productId: string, over: Record<string, unknown> = {}) => ({
	lineId: `l_${productId}`,
	productId,
	title: { en: productId },
	sku: productId.toUpperCase(),
	quantity: 1,
	unitPriceINR: 1_000,
	unitPricePaid: 1_000,
	lineTotalINR: 1_000,
	lineTotalPaid: 1_000,
	...over,
});
const order = (lines: unknown[], id = 'ord_1') =>
	Order.parse({
		id,
		orderNumber: `ST-${id.toUpperCase()}`,
		userId: 'cus_1',
		currency: 'INR',
		lines,
		subtotalINR: 1_000,
		subtotalPaid: 1_000,
		totalINR: 1_000,
		totalPaid: 1_000,
		buyer: { kind: 'person', name: 'Rina Das', email: 'rina@example.test' },
		statusTimeline: [{ status: 'placed', at: '2026-12-20T00:00:00.000Z' }],
	});

function pictures(photos: MediaAsset[], getUrl = (key: string) => `${CDN}${key}`) {
	const findManyByIds = vi.fn(async (ids: readonly string[]) => photos.filter((one) => ids.includes(one.id)));
	return { findManyByIds, shown: new OrderPictures({ findManyByIds }, { getUrl }) };
}
const addresses = (shown: Order) => shown.lines.map((one) => one.imageUrl);

const SOLD = line('silk', { imageAssetId: 'med_silk', imageUrl: `${CDN}silk-old-400.webp` });

describe('the pictures of an order', () => {
	it('keeps an address that is still one of the photo’s files, whatever its size', async () => {
		const files = [file('card', 'silk-400.webp', 400), file('card', 'silk-800.webp', 800)];
		const sold = line('silk', { imageAssetId: 'med_silk', imageUrl: `${CDN}silk-800.webp` });
		expect(addresses(await pictures([photo('med_silk', files)]).shown.today(order([sold])))).toEqual([
			`${CDN}silk-800.webp`,
		]);
	});

	it('shows a replaced photo’s new picture, and leaves the order it was given as it was', async () => {
		const files = [
			file('gallery', 'silk-new-1200.webp', 1200),
			file('card', 'silk-new-800.webp', 800),
			file('card', 'silk-new-400.webp', 400),
		];
		const sold = order([SOLD]);
		const before = structuredClone(sold);
		const shown = await pictures([photo('med_silk', files)]).shown.today(sold);
		expect(shown).toEqual({
			...before,
			lines: [{ ...before.lines[0], imageUrl: `${CDN}silk-new-400.webp` }],
		});
		expect(sold).toEqual(before);
	});

	it('keeps the address of a line without a photo’s id, of a photo that is gone and of one with no card size', async () => {
		const { shown } = pictures([photo('med_wide', [file('gallery', 'wide.webp', 1200)])]);
		const lines = [
			line('typed', { imageUrl: 'https://elsewhere.example.test/a.jpg' }),
			line('gone', { imageAssetId: 'med_gone', imageUrl: `${CDN}gone.webp` }),
			line('wide', { imageAssetId: 'med_wide', imageUrl: `${CDN}wide-old.webp` }),
			line('none'),
		];
		expect(addresses(await shown.today(order(lines)))).toEqual([
			'https://elsewhere.example.test/a.jpg',
			`${CDN}gone.webp`,
			`${CDN}wide-old.webp`,
			undefined,
		]);
	});

	it('reads the photos of a whole page of orders once, and nothing for orders without one', async () => {
		const { shown, findManyByIds } = pictures([photo('med_silk', [file('card', 'silk-new.webp', 400)])]);
		const page = await shown.todayOf([order([SOLD]), order([SOLD, line('none')], 'ord_2')]);
		expect(page.map(addresses)).toEqual([[`${CDN}silk-new.webp`], [`${CDN}silk-new.webp`, undefined]]);
		expect(findManyByIds.mock.calls).toEqual([[['med_silk']]]);
		expect(addresses(await shown.today(order([line('none')])))).toEqual([undefined]);
		expect(findManyByIds).toHaveBeenCalledTimes(1);
	});

	it('shows the order with its own addresses where object storage is not set up, and hides no other fault', async () => {
		const refusing = (error: Error) =>
			pictures([photo('med_silk', [file('card', 'silk-new.webp', 400)])], () => {
				throw error;
			}).shown;
		expect(addresses(await refusing(new StorageNotConfiguredError()).today(order([SOLD])))).toEqual([
			`${CDN}silk-old-400.webp`,
		]);
		await expect(refusing(new Error('broken')).today(order([SOLD]))).rejects.toThrow('broken');
	});
});

describe('where an order is shown', () => {
	const { shown } = pictures([photo('med_silk', [file('card', 'silk-new.webp', 400)])]);

	it('the shopper’s list and order page show the photo as it is today', async () => {
		const sold = order([SOLD]);
		const orders = {
			listByUser: async () => ({ items: [sold], total: 1, page: 1, pageSize: 10 }),
			findByOrderNumber: async () => sold,
		};
		const service = new OrdersService(orders as never, null, null, null, null, null, shown);
		expect((await service.shopList('cus_1', { page: 1, pageSize: 10 })).items[0]?.firstImageUrl).toBe(
			`${CDN}silk-new.webp`,
		);
		expect((await service.shopView('cus_1', sold.orderNumber)).lines[0]?.imageUrl).toBe(`${CDN}silk-new.webp`);
	});

	it('the order’s emails carry the photo as it is when they are sent', async () => {
		const send = vi.fn(async () => ({ status: 'sent', providerMessageId: null, outboxEntryId: 'out_1' }));
		const notices = new OrderNoticesService(
			{ send, isChannelEnabled: async () => true } as never,
			{ media: { shopOrigin: 'https://shop.example.test' } } as never,
			{} as never,
			shown,
		);
		expect(await notices.deliver(order([SOLD]), 'order_confirmed', {}, 'once')).toBe('done');
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				variables: expect.objectContaining({
					items: [expect.objectContaining({ image: `${CDN}silk-new.webp` })],
				}),
			}),
		);
	});
});
