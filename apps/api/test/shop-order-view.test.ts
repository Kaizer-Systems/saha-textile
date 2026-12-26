import { Order } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { hashPayToken, PayLinks } from '../src/admin-orders/pay-links';
import { OrdersService } from '../src/orders/orders.service';
import { shopOrderSummary, shopOrderView } from '../src/orders/shop-order-view';

const line = (over: Record<string, unknown>) => ({
	productId: 'p',
	title: { en: 'Piece' },
	sku: 'SKU',
	quantity: 1,
	unitPriceINR: 0,
	unitPricePaid: 0,
	lineTotalINR: 0,
	lineTotalPaid: 0,
	...over,
});
const order = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	userId: 'cus_1',
	currency: 'INR',
	status: 'processing',
	createdAt: '2026-11-22T05:10:00.000Z',
	lines: [
		line({
			lineId: 's',
			productId: 'set1',
			role: 'bundle',
			title: { en: 'Peacock set' },
			imageUrl: 'set.jpg',
			set: { heading: 'components', priceINR: 44900, separatelyINR: 48400 },
		}),
		line({
			lineId: 's~a',
			role: 'piece',
			parentLineId: 's',
			unitPricePaid: 33211.16,
			lineTotalPaid: 33211.16,
			imageUrl: 'piece-a.jpg',
		}),
		line({
			lineId: 's~a>f',
			role: 'free',
			parentLineId: 's~a',
			title: { en: 'Petticoat' },
			attributes: { Variation: 'M' },
			pricing: { regularUnitINR: 0, mrpUnitINR: 799 },
		}),
		line({ lineId: 's~b', role: 'piece', parentLineId: 's', unitPricePaid: 11688.84, lineTotalPaid: 11688.84 }),
		line({
			lineId: 'p',
			title: { en: 'Lavender saree' },
			unitPricePaid: 5600,
			lineTotalPaid: 5600,
			imageUrl: 'lavender.jpg',
			addons: [{ code: 'd', label: 'Blouse design', value: 'Boat Neck' }],
		}),
	],
	subtotalINR: 50500,
	subtotalPaid: 50500,
	totalINR: 50000,
	totalPaid: 50000,
	shipping: { value: 0, currency: 'INR' },
	statusTimeline: [
		{ status: 'placed', at: '2026-11-22T05:11:00.000Z' },
		{ status: 'processing', at: '2026-11-22T06:00:00.000Z' },
	],
	addresses: {
		billing: { fullName: 'Priya Sharma', line1: '14/2 Lake Road', city: 'Kolkata', country: 'IN' },
		delivery: {
			fullName: 'Priya Sharma',
			line1: '14/2 Lake Road',
			city: 'Kolkata',
			state: 'West Bengal',
			postalCode: '700029',
			country: 'IN',
			mobile: { countryCallingCode: '91', number: '9830012345' },
		},
		billingSameAsDelivery: true,
		invoice: { source: 'billing', address: null, needed: false },
	},
	history: [
		{ at: '2026-11-22T05:10:00.000Z', by: 'staff_1', byName: 'Staff', kind: 'comment', comment: 'internal note' },
	],
});

describe('a shopper’s own orders (bundle builder brief E05–E06)', () => {
	it('counts sets, products, pieces and free items for the list', () => {
		expect(shopOrderSummary(order)).toMatchObject({
			orderNumber: 'ST-2611-482190',
			sets: 1,
			products: 1,
			pieces: 4,
			freeItems: 1,
			firstTitle: 'Peacock set',
			firstImageUrl: 'set.jpg',
			total: 50000,
			thumbs: ['set.jpg', 'lavender.jpg'],
			statusAt: '2026-11-22T06:00:00.000Z',
		});
	});

	it('counts a cut of cloth as one piece, and says its lines are in metres', () => {
		// A saree, 2.3 m of lining and 1.5 m of it free: 3 pieces, not 1 + 23 + 15.
		const cloth = Order.parse({
			...order,
			lines: [
				line({ lineId: 'p', lineTotalPaid: 1600, unitPricePaid: 1600 }),
				line({ lineId: 'c', soldBy: 'metre', quantity: 23, unitPricePaid: 160, lineTotalPaid: 368 }),
				line({ lineId: 'c>f', role: 'free', parentLineId: 'c', soldBy: 'metre', quantity: 15 }),
			],
		});
		expect(shopOrderSummary(cloth)).toMatchObject({ pieces: 3, freeItems: 1 });
		expect(shopOrderView(cloth).lines.map((row) => [row.quantity, row.unitPrice, row.soldBy])).toEqual([
			[1, 1600, undefined],
			[23, 160, 'metre'],
			[15, 0, 'metre'],
		]);
	});

	it('takes a set’s first piece’s picture when the set has none, and leaves the time empty without a step', () => {
		const bare = Order.parse({
			...order,
			lines: order.lines.map((row) => (row.lineId === 's' ? { ...row, imageUrl: null } : row)),
			statusTimeline: [],
		});
		expect(shopOrderSummary(bare)).toMatchObject({ thumbs: ['piece-a.jpg', 'lavender.jpg'], statusAt: null });
	});

	it('shows no coupon on an order in pounds that used none, though its parts come to a cent more than its total', () => {
		const balance = {
			goodsINR: 0,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 0,
			paidINR: 0,
			dueINR: 0,
			paidAheadINR: 0,
		};
		const pounds = (couponINR: number) =>
			Order.parse({
				...order,
				currency: 'GBP',
				lines: [line({ lineId: 'p', unitPricePaid: 115.85, lineTotalPaid: 115.85 })],
				shipping: { value: 21.74, currency: 'GBP' },
				totalPaid: 137.58,
				balance: { ...balance, couponINR },
			});
		expect(shopOrderView(pounds(0))).toMatchObject({ goods: 115.85, shipping: 21.74, coupon: 0, total: 137.58 });
		// With one, it is what the parts come to less the total, in the currency paid.
		expect(shopOrderView(pounds(1)).coupon).toBe(0.01);
	});

	it('shows the tree with the set priced from its pieces, the saving, a free item’s MRP, and the coupon', () => {
		const view = shopOrderView(order);
		expect(view.lines.map((row) => [row.lineId, row.role, row.unitPrice, row.mrp])).toEqual([
			['s', 'bundle', 44900, null],
			['s~a', 'piece', 33211.16, null],
			['s~a>f', 'free', 0, 799],
			['s~b', 'piece', 11688.84, null],
			['p', 'product', 5600, null],
		]);
		expect(view.lines[0]?.set).toEqual({ heading: 'components', saved: 3500 });
		expect(view.lines[2]?.details).toEqual(['M']);
		expect(view.lines[4]?.details).toEqual(['Blouse design: Boat Neck']);
		expect(view).toMatchObject({ goods: 50500, coupon: 500, shipping: 0 });
		expect(view.delivery).toEqual({
			name: 'Priya Sharma',
			address: '14/2 Lake Road, Kolkata, West Bengal, 700029',
			phone: '+91 9830012345',
		});
		expect(JSON.stringify(view)).not.toContain('internal note');
	});

	it('prices one of a set bought twice to the paisa, half up (owner money rule, 19 Dec 2026)', () => {
		const twice = Order.parse({
			...order,
			lines: [
				line({ lineId: 's', role: 'bundle', quantity: 2, title: { en: 'Peacock set' } }),
				line({ lineId: 's~a', role: 'piece', parentLineId: 's', quantity: 2, lineTotalPaid: 20_000.01 }),
			],
		});
		// Two sets for ₹20,000.01 are ₹10,000.005 each: ₹10,000.01 (the old rounding gave ₹10,000.00).
		expect(shopOrderView(twice).lines[0]?.unitPrice).toBe(10_000.01);
	});

	it('answers "not found" for someone else’s order', async () => {
		const svc = new OrdersService({} as never);
		Object.assign(svc, {
			orders: { findByOrderNumber: async (number: string) => (number === 'ST-2611-482190' ? order : null) },
		});
		await expect(svc.shopView('cus_1', 'st-2611-482190')).resolves.toMatchObject({ orderNumber: 'ST-2611-482190' });
		await expect(svc.shopView('cus_2', 'ST-2611-482190')).rejects.toMatchObject({ status: 404 });
		await expect(svc.shopView('cus_1', 'ST-2611-482190')).resolves.toMatchObject({ orderNumber: 'ST-2611-482190' });
	});

	it('shows each parcel with its own status and how many items have shipped (OD11)', async () => {
		const svc = new OrdersService({} as never);
		const parcel = {
			id: 'shp_1',
			orderId: order.id,
			number: 'ST-2611-482190/P1',
			lineIds: ['p'],
			mode: 'manual',
			provider: null,
			courierName: 'DTDC',
			trackingNumber: 'D1',
			trackingUrl: null,
			shippedOn: '2026-11-25',
			deliveredOn: '2026-11-27',
			pod: null,
			events: [],
			status: null,
			extraDeliveryINR: 0,
			createdBy: null,
			createdAt: '2026-11-25T05:00:00.000Z',
		};
		Object.assign(svc, {
			orders: { findByOrderNumber: async () => order },
			shipments: { listByOrder: async () => [parcel] },
		});
		const view = await svc.shopView('cus_1', 'ST-2611-482190');
		expect(view.parcels).toEqual([
			{
				number: 'ST-2611-482190/P1',
				status: 'delivered',
				courierName: 'DTDC',
				trackingNumber: 'D1',
				trackingUrl: null,
				shippedOn: '2026-11-25',
				deliveredOn: '2026-11-27',
				items: view.lines.find((row) => row.lineId === 'p')?.quantity,
				pieces: [{ lineId: 'p', quantity: view.lines.find((row) => row.lineId === 'p')?.quantity }],
			},
		]);
		expect(view.deliveredItems).toBe(view.shippedItems);
		expect(view.shippedItems).toBeLessThanOrEqual(view.orderItems);
		expect(shopOrderView(order)).toMatchObject({ parcels: [], shippedItems: 0 });
		// Two parcels make it a split order even once everything has shipped.
		const half = { ...parcel, id: 'shp_2', lineIds: [] as string[] };
		expect(shopOrderSummary(order, [parcel, half] as never).split).toMatchObject({ total: view.orderItems });
		expect(shopOrderSummary(order, [parcel] as never).split).toMatchObject({ shipped: 1 });
	});
});

describe('the shopper’s order page: extra delivery, what is paid and still to pay (delivery charges brief SC4, Q2)', () => {
	const parcel = (number: string, extraDeliveryINR: number) => ({
		id: `shp_${number}`,
		orderId: order.id,
		number: `ST-2611-482190/P${number}`,
		lineIds: ['p'],
		mode: 'manual',
		provider: null,
		courierName: 'DTDC',
		trackingNumber: `D${number}`,
		trackingUrl: null,
		shippedOn: '2026-11-25',
		deliveredOn: null,
		pod: null,
		events: [],
		status: 'shipped',
		extraDeliveryINR,
		createdBy: null,
		createdAt: '2026-11-25T05:00:00.000Z',
	});
	const balance = (paidINR: number, dueINR: number) => ({
		goodsINR: 50500,
		couponINR: 500,
		shippingINR: 150,
		totalINR: 50150,
		paidINR,
		dueINR,
		paidAheadINR: 0,
	});
	/** The deployment's keys and shop address, as the service reads them to build a request's link from its id. */
	const linkConfig = {
		media: { shopOrigin: 'https://sahatextile.com' },
		cookies: { csrfSecret: 'unit-test-token-key' },
		jwt: { refreshSecret: 'unit-test-refresh-key' },
	} as ConstructorParameters<typeof PayLinks>[0];
	const links = new PayLinks(linkConfig);
	/** A request whose link can be built again: its stored hash is the hash of its id's token. No link is stored. */
	const request = (over: Record<string, unknown>) => ({
		tokenHash: hashPayToken(links.token(String(over.id ?? 'prq_1'))),
		id: 'prq_1',
		orderId: order.id,
		number: 'ST-2611-482190/Q1',
		gateway: 'ccavenue',
		currency: 'INR',
		amount: 150,
		amountINR: 150,
		rateFromINR: 1,
		markupPercent: 0,
		gatewayRequestId: null,
		gatewayUrl: null,
		ourUrl: null,
		sentTo: { email: null, mobile: null },
		expiresAt: '2999-01-01T00:00:00.000Z',
		status: 'active',
		createdBy: 'staff_1',
		createdAt: '2026-11-30T10:00:00.000Z',
		...over,
	});
	const service = (saved: Order, requests: unknown[] | null) => {
		const svc = new OrdersService({} as never);
		const listByOrder = vi.fn(async () => requests);
		Object.assign(svc, {
			orders: { findByOrderNumber: async () => saved },
			shipments: { listByOrder: async () => [parcel('1', 150), parcel('2', 0)] },
			paymentRequests: requests ? { listByOrder } : null,
			payLinkConfig: linkConfig,
		});
		return { svc, listByOrder };
	};

	it('names the parcel each extra charge pays for, and what is paid and still to pay, in rupees', () => {
		const due = Order.parse({ ...order, balance: balance(50000, 150) });
		const view = shopOrderView(due, [parcel('1', 150), parcel('2', 0), parcel('3', 99.5)] as never);
		expect(view.extraDelivery).toEqual([
			{ parcel: 2, amount: 150 },
			{ parcel: 4, amount: 99.5 },
		]);
		expect(view).toMatchObject({ paid: 50000, stillToPay: 150, payRequest: null, total: 50000 });
	});

	it('turns the rupee figures into the currency paid at the order’s own rate', () => {
		const pounds = Order.parse({
			...order,
			currency: 'GBP',
			totalINR: 10600,
			totalPaid: 100,
			balance: { ...balance(10600, 150), totalINR: 10750 },
		});
		expect(shopOrderView(pounds, [parcel('1', 150)] as never)).toMatchObject({
			extraDelivery: [{ parcel: 2, amount: 1.42 }],
			paid: 100,
			stillToPay: 1.42,
		});
	});

	it('shows the open link’s own amount as still to pay when it asks for all of it, in the currency paid', () => {
		const pounds = Order.parse({
			...order,
			currency: 'GBP',
			totalINR: 10600,
			totalPaid: 100,
			balance: { ...balance(10600, 150), totalINR: 10750 },
		});
		// The link was sent on a later day, at £1 = ₹105.63: £1.42 at the order's rate, £1.42 + 0.01 at the link's.
		const link = { url: 'https://sahatextile.com/pay/abc12', amount: 1.43, currency: 'GBP' };
		const view = shopOrderView(pounds, [parcel('1', 150)] as never, { ...link, amountINR: 150 });
		expect(view).toMatchObject({ stillToPay: 1.43, payRequest: link });
		expect(view.payRequest).toEqual(link);
		// A link for part of it, or in another currency, leaves the figure at the order's own rate.
		expect(shopOrderView(pounds, [], { ...link, amount: 0.96, amountINR: 100 }).stillToPay).toBe(1.42);
		expect(shopOrderView(pounds, [], { ...link, currency: 'INR', amount: 150, amountINR: 150 }).stillToPay).toBe(
			1.42,
		);
		expect(shopOrderView(pounds, [], link).stillToPay).toBe(1.42);
	});

	it('shows nothing paid or due on an order kept before balances, and reads a ₹0 order at 1:1', () => {
		expect(shopOrderView(order)).toMatchObject({ extraDelivery: [], paid: null, stillToPay: 0, payRequest: null });
		const free = Order.parse({ ...order, totalINR: 0, totalPaid: 0, balance: { ...balance(0, 150), totalINR: 0 } });
		expect(shopOrderView(free, [parcel('1', 150)] as never).extraDelivery).toEqual([{ parcel: 2, amount: 150 }]);
	});

	it('offers the newest open request’s pay page while something is due, and none that ran out or has no link', async () => {
		const due = Order.parse({ ...order, balance: balance(50000, 150) });
		const { svc } = service(due, [
			request({ id: 'old', createdAt: '2026-11-29T10:00:00.000Z' }),
			request({ id: 'new', amount: 120 }),
			request({ id: 'paid', status: 'paid', createdAt: '2026-12-01T00:00:00.000Z' }),
			request({ id: 'gone', expiresAt: '2026-11-30T11:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z' }),
			// Its token was a random one: the link cannot be built from its id, so the page offers none for it.
			request({
				id: 'unlinked',
				tokenHash: hashPayToken('a-random-token'),
				createdAt: '2026-12-01T00:00:00.000Z',
			}),
		]);
		const view = await svc.shopView('cus_1', 'ST-2611-482190');
		expect(view.payRequest).toEqual({
			url: `https://sahatextile.com/pay/${links.token('new')}`,
			amount: 120,
			currency: 'INR',
		});
		expect(links.token('new')).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(view.extraDelivery).toEqual([{ parcel: 2, amount: 150 }]);
		// The newest asks for all ₹150 due, so it is what is still to pay.
		expect(view.stillToPay).toBe(120);
	});

	it('asks for no request when nothing is due, and offers none when there is none open or no store to ask', async () => {
		const paidUp = Order.parse({ ...order, balance: balance(50150, 0) });
		const asked = service(paidUp, [request({})]);
		expect((await asked.svc.shopView('cus_1', 'ST-2611-482190')).payRequest).toBeNull();
		expect(asked.listByOrder).not.toHaveBeenCalled();
		const due = Order.parse({ ...order, balance: balance(50000, 150) });
		expect(
			(await service(due, [request({ status: 'cancelled' })]).svc.shopView('cus_1', 'x')).payRequest,
		).toBeNull();
		expect((await service(due, null).svc.shopView('cus_1', 'x')).payRequest).toBeNull();
	});
});

describe('pieces that couldn’t be sent, the tax invoices and the round off (Order to Invoice brief, pictures 6, 10, 26)', () => {
	const AT = '2026-12-22T06:00:00.000Z';
	const out = (reason: string, quantity = 1) => ({
		quantity,
		reason,
		comment: 'Seen at the check',
		noteNumber: 'SON-1',
		at: AT,
		by: 'adm_1',
	});
	/** Three of one saree and one of another at ₹2,000 each, with these pieces left out: ₹8,000 paid. */
	const with4 = (over: Partial<Order>, first: unknown[] = [], second: unknown[] = []) => ({
		...Order.parse({
			...order,
			lines: [
				line({
					lineId: 'a',
					quantity: 3,
					unitPriceINR: 2_000,
					unitPricePaid: 2_000,
					lineTotalINR: 6_000,
					lineTotalPaid: 6_000,
					leftOut: first,
				}),
				line({
					lineId: 'b',
					quantity: 1,
					unitPriceINR: 2_000,
					unitPricePaid: 2_000,
					lineTotalINR: 2_000,
					lineTotalPaid: 2_000,
					leftOut: second,
				}),
			],
			subtotalINR: 8_000,
			subtotalPaid: 8_000,
			totalINR: 8_000,
			totalPaid: 8_000,
		}),
		...over,
	});
	const balance = (over: Record<string, number>) =>
		({
			goodsINR: 8_000,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 8_000,
			paidINR: 8_000,
			pendingINR: 0,
			refundedINR: 0,
			dueINR: 0,
			leftOutINR: 0,
			roundOffINR: 0,
			...over,
		}) as unknown as NonNullable<Order['balance']>;

	it('shows a line in two rows, what goes and what couldn’t be sent, with the reason in plain words', () => {
		const view = shopOrderView(with4({}, [out('stained'), out('wrong_item')], [out('other')]));
		expect(view.lines[0]?.trail).toEqual([
			{ part: 'going', quantity: 1, ofOrdered: 3, total: 2_000, reasons: [] },
			{ part: 'left_out', quantity: 2, ofOrdered: 3, total: 4_000, reasons: ['stained', 'unavailable'] },
		]);
		// "Other" is explained only in staff's own comment, so the buyer is told no reason.
		expect(view.lines[1]?.trail).toEqual([
			{ part: 'left_out', quantity: 1, ofOrdered: null, total: 2_000, reasons: [] },
		]);
	});

	it('says what couldn’t be sent came to and where every rupee of it went', () => {
		const moneyLeft = {
			amountINR: 500,
			since: AT,
			choice: 'hold',
			settledAt: null,
			usedOn: [{ orderId: 'ord_2', orderNumber: 'ST-2612-000009', paymentId: 'pay_9', amountINR: 1_000, at: AT }],
		} as NonNullable<Order['moneyLeft']>;
		const gave = (detail: Record<string, unknown>, kind = 'moneyLeft') => ({
			at: AT,
			by: null,
			kind,
			detail,
		});
		const history = [
			gave({ how: 'wallet', amountINR: 300 }),
			gave({ how: 'bank_transfer', amountINR: 200 }),
			gave({ how: 'different_item', amountINR: 1_000 }),
			gave({ how: 'wallet' }),
			gave({ how: 'wallet', amountINR: 1 }, 'payment'),
		] as unknown as Order['history'];
		const left = with4({ balance: balance({ leftOutINR: 2_000 }), moneyLeft, history }, [out('damaged')]);
		expect(shopOrderView(left).notSent).toEqual({
			amount: 2_000,
			held: 500,
			replacedBy: ['ST-2612-000009'],
			usedOn: [{ orderNumber: 'ST-2612-000009', amount: 1_000, at: AT }],
			givenBack: [
				{ how: 'wallet', amount: 300, at: AT },
				{ how: 'refund', amount: 200, at: AT },
			],
		});
		const nothing = { amount: 2_000, held: 0, replacedBy: [], usedOn: [], givenBack: [] };
		// Settled, or an order nothing was paid on yet: nothing is held.
		const settled = { ...moneyLeft, settledAt: AT, usedOn: undefined };
		expect(shopOrderView({ ...left, moneyLeft: settled, history: [] }).notSent).toEqual(nothing);
		expect(shopOrderView({ ...left, moneyLeft: null, history: [] }).notSent).toEqual(nothing);
		// A cancelled order gives everything back, so it says nothing of its own here.
		expect(shopOrderView({ ...left, status: 'cancelled' })).not.toHaveProperty('notSent');
	});

	it('lists the tax invoices in force, oldest first, with what they come to and how many shops they come from', () => {
		const invoice = (id: string, createdAt: string, over: Record<string, unknown> = {}) => ({
			id,
			number: `KR/26-27/${id}`,
			status: 'issued',
			createdAt,
			locationId: 'loc_1',
			totalINR: 2_000.1,
			lines: [
				{ lineId: 'a', title: 'Saree', quantity: 1 },
				{ lineId: 'a', title: 'Saree', quantity: 1 },
			],
			...over,
		});
		const view = shopOrderView(with4({}), [], null, undefined, [
			invoice('2', '2026-12-23T06:00:00.000Z', { locationId: 'loc_2', totalINR: 4_000.2 }),
			invoice('1', AT),
			invoice('3', AT, { status: 'cancelled' }),
		] as never);
		expect(view.invoices).toEqual([
			{ id: '1', number: 'KR/26-27/1', items: ['Saree'], totalINR: 2_000.1 },
			{ id: '2', number: 'KR/26-27/2', items: ['Saree'], totalINR: 4_000.2 },
		]);
		expect(view).toMatchObject({ invoiceShops: 2, invoicedINR: 6_000.3 });
		expect(shopOrderView(with4({}))).not.toHaveProperty('invoices');
	});

	it('shows the round off of a rupee order under the whole-rupee rule, and none otherwise', () => {
		const rounded = with4({ wholeRupees: true, balance: balance({ roundOffINR: -0.4 }) });
		expect(shopOrderView(rounded).roundOff).toBe(-0.4);
		expect(shopOrderView({ ...rounded, balance: undefined })).not.toHaveProperty('roundOff');
		expect(shopOrderView({ ...rounded, currency: 'GBP' })).not.toHaveProperty('roundOff');
	});
});
