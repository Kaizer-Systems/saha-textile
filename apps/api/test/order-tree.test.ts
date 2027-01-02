import { describe, expect, it } from 'vitest';

import { childLines, keepsStock, parcelUnits, setLine } from '../src/orders/order-tree';

const child = (over: Record<string, unknown>) =>
	({
		role: 'piece',
		key: 'k',
		parentKey: null,
		level: null,
		productId: 'p',
		title: 'Piece',
		sku: 'SKU',
		image: null,
		variantId: null,
		variantLabel: null,
		quantity: 1,
		priceINR: 0,
		mrpINR: null,
		...over,
	}) as never;

describe('the order tree shared by the shop and staff orders (bundle builder brief E05–E09)', () => {
	it('weighs a set by its pieces and a product by itself and its free items, naming the cart line', () => {
		const units = parcelUnits([
			{
				id: 's',
				productId: 'set',
				variationId: null,
				quantity: 2,
				unitPriceINR: 44_900,
				mrpINR: 48_400,
				setHeading: 'components',
				children: [child({ productId: 'a' }), child({ productId: 'b', variantId: 'v', quantity: 2 })],
			},
			{
				id: 'p',
				productId: 'saree',
				variationId: null,
				quantity: 1,
				unitPriceINR: 5_600,
				mrpINR: null,
				children: [child({ role: 'free', productId: 'bag' })],
			},
		]);
		expect(units).toEqual([
			{ cartIndex: 0, productId: 'a', variationId: null, quantity: 2 },
			{ cartIndex: 0, productId: 'b', variationId: 'v', quantity: 4 },
			{ cartIndex: 1, productId: 'saree', variationId: null, quantity: 1 },
			{ cartIndex: 1, productId: 'bag', variationId: null, quantity: 1 },
		]);
	});

	it('weighs a line read before sets existed as itself, and cloth by the metre as one parcel unit', () => {
		const cloth = { productId: 'cloth', variationId: null, unitPriceINR: 450, mrpINR: null };
		expect(
			parcelUnits([
				{ ...cloth, id: 'old', quantity: 3 },
				{ ...cloth, id: 'cut', quantity: 3, soldBy: 'metre' },
			]),
		).toEqual([
			{ cartIndex: 0, productId: 'cloth', variationId: null, quantity: 3 },
			{ cartIndex: 1, productId: 'cloth', variationId: null, quantity: 1 },
		]);
	});

	it('holds stock for pieces and products, never for a set’s own line or made-to-order work', () => {
		expect(keepsStock({ role: 'bundle' } as never)).toBe(false);
		expect(keepsStock({ role: 'piece' } as never)).toBe(true);
		expect(keepsStock({ role: 'product', madeToOrder: true } as never)).toBe(false);
	});

	it('names the sale a set was sold in on its line and on the pieces whose money it lowered, and on no other', () => {
		const puja = (regularINR: number, saleINR: number) => ({ eventId: 'evt_puja', regularINR, saleINR });
		// Two sets of ₹3,000, each ₹2,700 in the sale; the blouse piece is two to a set. The box is bought beside them.
		const line = {
			id: 's',
			productId: 'set',
			variationId: null,
			quantity: 2,
			unitPriceINR: 2_800,
			mrpINR: 3_600,
			sale: puja(3_100, 2_800),
			setHeading: 'components' as const,
			children: [
				child({ key: 'saree', priceINR: 1_542.86, sale: puja(1_714.29, 1_542.86) }),
				child({ key: 'blouse', quantity: 2, priceINR: 1_157.14, sale: puja(1_285.71, 1_157.14) }),
				child({ role: 'extra', key: 'box', priceINR: 100 }),
				child({ role: 'free', key: 'bag', priceINR: 0 }),
			],
		};
		const same = (amount: number) => amount;
		const at = '2026-12-26T06:30:00.000Z';
		expect(setLine({ lineId: 's' } as never, line)[0]?.set).toEqual({
			heading: 'components',
			priceINR: 2_800,
			separatelyINR: 3_600,
			saleEventId: 'evt_puja',
		});
		const rows = childLines(line, { lineId: 's' } as never, same, 0, at);
		expect(rows.map((row) => [row.lineTotalINR, row.pricing])).toMatchObject([
			[3_085.72, { regularUnitINR: 1_714.29, saleUnitINR: 1_542.86, saleEventId: 'evt_puja' }],
			// Four pieces: ₹578.57 each, ₹642.86 had no sale run.
			[2_314.28, { regularUnitINR: 642.86, saleUnitINR: 578.57, saleEventId: 'evt_puja' }],
			[200, { regularUnitINR: 100, saleUnitINR: null, saleEventId: null }],
			[0, { regularUnitINR: 0, saleUnitINR: null, saleEventId: null }],
		]);
		// A set no sale lowered keeps the words it always had.
		expect(setLine({ lineId: 's' } as never, { ...line, sale: undefined })[0]?.set).toEqual({
			heading: 'components',
			priceINR: 2_800,
			separatelyINR: 3_600,
		});
	});

	it('spreads what promotional gift card money paid of a set over its pieces, and keeps none on the set or a free item', () => {
		const at = '2026-12-26T06:30:00.000Z';
		const same = (amount: number) => amount;
		const line = {
			id: 's',
			productId: 'set',
			variationId: null,
			quantity: 1,
			unitPriceINR: 3_000,
			mrpINR: null,
			setHeading: 'components' as const,
			children: [
				child({ key: 'saree', priceINR: 2_000 }),
				child({ key: 'blouse', priceINR: 1_000 }),
				child({ role: 'free', key: 'bag' }),
			],
		};
		const own = { lineId: 's', couponINR: 600, promoINR: 300 } as never;
		expect(setLine(own, line)[0]).toMatchObject({ couponINR: 0, promoINR: 0 });
		const money = (rows: ReturnType<typeof childLines>) =>
			rows.map(({ couponINR, promoINR }) => [couponINR, promoINR]);
		expect(money(childLines(line, own, same, 600, at, 300))).toEqual([
			[400, 200],
			[200, 100],
			[0, 0],
		]);
		// A product's share stays on its own line, and its free items carry none.
		const product = { ...line, setHeading: null, children: [child({ role: 'free', key: 'bag' })] };
		expect(setLine(own, product)).toEqual([own]);
		expect(money(childLines(product, own, same, 600, at, 300))).toEqual([[0, 0]]);
		// An order that used none says nothing of it.
		const plain = { lineId: 's' } as never;
		expect(setLine(plain, line)[0]).not.toHaveProperty('promoINR');
		expect(childLines(line, plain, same, 600, at)[0]).not.toHaveProperty('promoINR');
	});

	it('prices a piece of cloth per metre beside its MRP per metre: ₹200 against ₹240, not ₹20', () => {
		const line = {
			id: 's',
			productId: 'set',
			variationId: null,
			quantity: 1,
			unitPriceINR: 2_400,
			mrpINR: null,
			setHeading: 'components' as const,
			// 2 m of lining at ₹200 a metre, ₹360 in the sale.
			children: [
				child({
					key: 'lining',
					quantity: 20,
					soldBy: 'metre',
					priceINR: 360,
					mrpINR: 240,
					sale: { eventId: 'evt_puja', regularINR: 400, saleINR: 360 },
				}),
				// Dearer here than its MRP: no MRP to show.
				child({ key: 'net', quantity: 10, soldBy: 'metre', priceINR: 250, mrpINR: 240 }),
			],
		};
		const rows = childLines(line, { lineId: 's' } as never, (amount) => amount, 0, '2026-12-26T06:30:00.000Z');
		expect(rows).toMatchObject([
			{
				quantity: 20,
				unitPriceINR: 180,
				unitPricePaid: 180,
				lineTotalINR: 360,
				pricing: { regularUnitINR: 200, saleUnitINR: 180, mrpUnitINR: 240 },
			},
			{ quantity: 10, unitPriceINR: 250, lineTotalINR: 250, pricing: { mrpUnitINR: null } },
		]);
	});
});
