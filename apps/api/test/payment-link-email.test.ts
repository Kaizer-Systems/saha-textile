import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Order, Shipment } from '@saha-textile/contracts';
import { foreignAmountFromINR, orderBalance } from '@saha-textile/core-domain';
import { beforeAll, describe, expect, it } from 'vitest';

import { type PaymentLinkRows, paymentLinkRows } from '../src/admin-orders/payment-link-email';
import { shopOrderView } from '../src/orders/shop-order-view';

/**
 * The payment link email's money rows (templates brief j3, approved 24 Dec 2026): what the server sends, read in the
 * template it is registered with (version 1.1), row by row as the customer sees them.
 */

interface EmailTemplates {
	TEMPLATES: { name: string }[];
	render: (template: { name: string }) => string;
	renderSample: (source: string, values: Record<string, unknown>) => string;
}
// Plain JavaScript with no types of its own, so it is loaded by its address rather than imported by name.
const TEMPLATES_FILE = pathToFileURL(resolve(__dirname, '../../../packages/email-templates/src/index.mjs')).href;
let templates: EmailTemplates;
let source = '';
beforeAll(async () => {
	templates = (await import(TEMPLATES_FILE)) as EmailTemplates;
	const link = templates.TEMPLATES.find((template) => template.name === 'order_payment_link');
	source = templates.render(link as { name: string });
});

/** The rows of the email's totals table, as the customer reads them, then the button. */
function rowsOf(rows: PaymentLinkRows, total: string): string[] {
	const html = templates.renderSample(source, {
		...rows,
		items: [],
		total,
		pay_url: 'https://sahatextile.com/pay/x',
	});
	const from = html.slice(html.indexOf('>Subtotal<') - 1);
	const table = from.slice(0, from.indexOf('</table>'));
	const words = (text: string) => text.replace(/<[^>]+>/g, '').trim();
	return [
		...table.split('</tr>').flatMap((row) => {
			const cells = `<td ${row}`.split('</td>').slice(0, 2).map(words);
			return cells.length === 2 && cells[0] ? [cells.map((cell) => cell.replace(/^.*>/, '')).join(' ')] : [];
		}),
		words(html.slice(html.indexOf('class="st-btn"') - 1).split('</a>')[0] as string).replace(/^.*>/, ''),
	];
}

const SAREES = [6_800, 8_900, 7_250];
const RATE = 0.00908;
const MARKUP = 6;
/** Rupees in pounds the way the checkout and a link price them: the rate, the 6% PayPal markup, to the penny. */
const pounds = (inr: number, rate = RATE): number => foreignAmountFromINR(inr, rate, MARKUP);

interface Made {
	currency?: 'INR' | 'GBP';
	shippingINR?: number;
	couponINR?: number;
	paidINR?: number;
}

/** An order for three sarees (₹22,950), as the checkouts place it. */
function made({ currency = 'INR', shippingINR = 100, couponINR = 0, paidINR = 0 }: Made = {}): Order {
	const paid = (inr: number) => (currency === 'INR' ? inr : pounds(inr));
	const goodsINR = SAREES.reduce((sum, price) => sum + price, 0);
	const totalINR = goodsINR - couponINR + shippingINR;
	return Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-810894',
		currency,
		lines: SAREES.map((price, index) => ({
			lineId: `l${index}`,
			productId: `p${index}`,
			title: { en: `Saree ${index}` },
			sku: `SAR-${index}`,
			quantity: 1,
			unitPriceINR: price,
			unitPricePaid: paid(price),
			lineTotalINR: price,
			lineTotalPaid: paid(price),
		})),
		subtotalINR: goodsINR,
		subtotalPaid: paid(goodsINR),
		shipping: { value: paid(shippingINR), currency },
		totalINR,
		totalPaid: paid(totalINR),
		wholeRupees: true,
		balance: orderBalance({
			lineTotalsINR: SAREES,
			couponINR,
			shippingINR,
			payments: paidINR ? [{ amountINR: paidINR, state: 'received' }] : [],
			wholeRupees: true,
		}),
	});
}

/** The order with its balance moved on, as `settle` saves it after a change. */
const moved = (order: Order, balance: Partial<NonNullable<Order['balance']>>): Order => ({
	...order,
	balance: { ...(order.balance as NonNullable<Order['balance']>), ...balance },
});

const inRupees = (amountINR: number) => ({ amount: amountINR, amountINR, currency: 'INR' });
const inPounds = (amountINR: number, rate = RATE) => ({ amount: pounds(amountINR, rate), amountINR, currency: 'GBP' });

const parcel = (extraDeliveryINR: number): Shipment =>
	Shipment.parse({
		id: `shp_${extraDeliveryINR}`,
		orderId: 'ord_1',
		number: 'ST-2612-810894/P1',
		lineIds: ['l0'],
		mode: 'manual',
		courierName: 'DTDC',
		trackingNumber: 'D1',
		shippedOn: '2026-12-20',
		status: 'shipped',
		extraDeliveryINR,
		createdBy: 'adm_1',
		createdAt: '2026-12-20T05:00:00.000Z',
	});

const NONE = {
	discount: '',
	extra_delivery: '',
	order_total: '',
	paid: '',
	left_later: '',
	is_part: false,
};

describe('a full payment reads as before', () => {
	it('in rupees: subtotal, shipping, and the total to pay', () => {
		const rows = paymentLinkRows(made(), inRupees(23_050), []);
		expect(rows).toEqual({ ...NONE, subtotal: '₹22,950', shipping: '₹100', to_pay: '₹23,050' });
		expect(rowsOf(rows, '₹23,050')).toEqual([
			'Subtotal ₹22,950',
			'Shipping ₹100',
			'Total to pay ₹23,050',
			'Pay ₹23,050',
		]);
	});

	it('in pounds, for an order bought in pounds', () => {
		const rows = paymentLinkRows(made({ currency: 'GBP', shippingINR: 2_400 }), inPounds(25_350), []);
		expect(rows).toEqual({ ...NONE, subtotal: '£220.89', shipping: '£23.10', to_pay: '£243.99' });
		expect(rowsOf(rows, '£243.99')).toEqual([
			'Subtotal £220.89',
			'Shipping £23.10',
			'Total to pay £243.99',
			'Pay £243.99',
		]);
	});

	it('an order in rupees with a link in pounds, which waits for the owner’s answer (brief j2)', () => {
		// Part paid, with a coupon and a split's extra delivery: still none of the new rows, and no "You pay £…".
		const order = moved(made({ shippingINR: 2_400, couponINR: 500, paidINR: 5_000 }), { dueINR: 20_000 });
		const rows = paymentLinkRows(order, inPounds(20_000), [parcel(150)]);
		expect(rows).toEqual({ ...NONE, subtotal: '₹22,950', shipping: '₹2,400', to_pay: '' });
		expect(rows).not.toHaveProperty('other_currency');
		expect(rowsOf(rows, '£192.50')).toEqual([
			'Subtotal ₹22,950',
			'Shipping ₹2,400',
			'Total to pay £192.50',
			'Pay £192.50',
		]);
	});
});

describe('a part payment adds up to what the link asks', () => {
	it('after ₹5,000 was paid, with ₹10,000 asked of the ₹18,050 due (the approved picture)', () => {
		const rows = paymentLinkRows(made({ paidINR: 5_000 }), inRupees(10_000), []);
		expect(rowsOf(rows, '₹10,000')).toEqual([
			'Subtotal ₹22,950',
			'Shipping ₹100',
			'Order total ₹23,050',
			'Already paid −₹5,000',
			'Left to pay later ₹8,050',
			'To pay now ₹10,000',
			'Pay ₹10,000',
		]);
		expect(23_050 - 5_000 - 8_050).toBe(10_000);
	});

	it('the rest, after money was paid: nothing is left for later', () => {
		const rows = paymentLinkRows(made({ paidINR: 5_000 }), inRupees(18_050), []);
		expect(rowsOf(rows, '₹18,050').slice(2)).toEqual([
			'Order total ₹23,050',
			'Already paid −₹5,000',
			'To pay now ₹18,050',
			'Pay ₹18,050',
		]);
	});

	it('staff asking for less than is due, with nothing paid yet', () => {
		const rows = paymentLinkRows(made(), inRupees(8_000), []);
		expect(rowsOf(rows, '₹8,000').slice(2)).toEqual([
			'Order total ₹23,050',
			'Left to pay later ₹15,050',
			'To pay now ₹8,000',
			'Pay ₹8,000',
		]);
	});

	it('in pounds, at the order’s own rate, as the shop’s order page reads what is paid and still to pay', () => {
		const order = made({ currency: 'GBP', shippingINR: 2_400, paidINR: 5_000 });
		const rows = paymentLinkRows(order, inPounds(10_000), []);
		expect(rowsOf(rows, '£96.25').slice(2)).toEqual([
			'Order total £243.99',
			'Already paid −£48.12',
			'Left to pay later £99.62',
			'To pay now £96.25',
			'Pay £96.25',
		]);
		expect(rows.paid).toBe(`−£${shopOrderView(order).paid}`);
		// Once this link is paid, the shop's order page says the same is still to pay.
		const after = moved(order, { paidINR: 15_000, dueINR: 10_350 });
		expect(rows.left_later).toBe(`£${shopOrderView(after).stillToPay}`);
	});
});

describe('the discount row', () => {
	it('shows a coupon in rupees as the order keeps it, in a full payment too', () => {
		const rows = paymentLinkRows(made({ couponINR: 500 }), inRupees(22_550), []);
		expect(rowsOf(rows, '₹22,550')).toEqual([
			'Subtotal ₹22,950',
			'Discount −₹500',
			'Shipping ₹100',
			'Total to pay ₹22,550',
			'Pay ₹22,550',
		]);
	});

	it('shows it in pounds as the shop’s order page works it out: goods and shipping less the total', () => {
		const order = made({ currency: 'GBP', shippingINR: 2_400, couponINR: 500 });
		const rows = paymentLinkRows(order, inPounds(24_850), []);
		expect(rowsOf(rows, '£239.18')).toEqual([
			'Subtotal £220.89',
			'Discount −£4.81',
			'Shipping £23.10',
			'Total to pay £239.18',
			'Pay £239.18',
		]);
		expect(rows.discount).toBe(`−£${shopOrderView(order).coupon}`);
	});
});

describe('a split order’s extra delivery', () => {
	it('is its own row and part of the order total', () => {
		const order = moved(made({ paidINR: 23_050 }), { shippingINR: 250, totalINR: 23_200, dueINR: 150 });
		const rows = paymentLinkRows(order, inRupees(150), [parcel(150), parcel(0)]);
		expect(rowsOf(rows, '₹150')).toEqual([
			'Subtotal ₹22,950',
			'Shipping ₹100',
			'Extra delivery ₹150',
			'Order total ₹23,200',
			'Already paid −₹23,050',
			'To pay now ₹150',
			'Pay ₹150',
		]);
	});

	it('adds up every parcel’s charge, at the order’s own rate in pounds', () => {
		const paidUp = made({ currency: 'GBP', shippingINR: 2_400, paidINR: 25_350 });
		const order = moved(paidUp, { shippingINR: 2_651, totalINR: 25_601, dueINR: 251 });
		const parcels = [parcel(150), parcel(101)];
		const rows = paymentLinkRows(order, inPounds(251), parcels);
		expect(rowsOf(rows, '£2.42').slice(2)).toEqual([
			'Extra delivery £2.41',
			'Order total £246.40',
			'Already paid −£243.99',
			'To pay now £2.42',
			'Pay £2.42',
		]);
		// The order total is the shop's order page's own: the order's total and each charge as that page shows it.
		const shop = shopOrderView(order, parcels);
		expect(shop.total + shop.extraDelivery.reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(246.4, 5);
	});
});

describe('a link priced on a later day', () => {
	it('shows the order’s own total above a full payment whose amount moved with the rate', () => {
		const order = made({ currency: 'GBP', shippingINR: 2_400 });
		const rows = paymentLinkRows(order, inPounds(25_350, 0.0091), []);
		expect(rowsOf(rows, '£244.53')).toEqual([
			'Subtotal £220.89',
			'Shipping £23.10',
			'Order total £243.99',
			'Total to pay £244.53',
			'Pay £244.53',
		]);
	});
});

describe('an order that changed after it was placed', () => {
	it('reads an open order’s goods and total as they stand, not as it was opened', () => {
		// Opened with one saree for ₹6,800 and paid for; two more were added, then it closed with ₹100 shipping.
		const order: Order = {
			...made({ paidINR: 6_800 }),
			subtotalINR: 6_800,
			subtotalPaid: 6_800,
			totalINR: 6_800,
			totalPaid: 6_800,
		};
		expect(rowsOf(paymentLinkRows(order, inRupees(16_250), []), '₹16,250')).toEqual([
			'Subtotal ₹22,950',
			'Shipping ₹100',
			'Order total ₹23,050',
			'Already paid −₹6,800',
			'To pay now ₹16,250',
			'Pay ₹16,250',
		]);
	});

	it('reads a coupon in pounds from what the order keeps, once pieces were cancelled', () => {
		const placed = made({ currency: 'GBP', shippingINR: 2_400, couponINR: 500, paidINR: 5_000 });
		// The third saree is cancelled with its ₹150 share of the coupon: ₹15,700 − ₹350 + ₹2,400 = ₹17,750.
		const order = moved(
			{ ...placed, lines: placed.lines.slice(0, 2) },
			{ goodsINR: 15_700, couponINR: 350, totalINR: 17_750, dueINR: 12_750 },
		);
		expect(rowsOf(paymentLinkRows(order, inPounds(12_750), []), '£122.71')).toEqual([
			'Subtotal £151.11',
			'Discount −£3.37',
			'Shipping £23.10',
			'Order total £170.84',
			'Already paid −£48.12',
			'To pay now £122.71',
			'Pay £122.71',
		]);
	});

	it('counts as paid only what still stands on this order: not a refund, nor money used on another order', () => {
		const order = moved(made({ paidINR: 9_000 }), { refundedINR: 1_000, usedElsewhereINR: 2_000, dueINR: 17_050 });
		expect(rowsOf(paymentLinkRows(order, inRupees(17_050), []), '₹17,050').slice(2)).toEqual([
			'Order total ₹23,050',
			'Already paid −₹6,000',
			'To pay now ₹17,050',
			'Pay ₹17,050',
		]);
	});

	it('takes the order at what it comes to now when pieces couldn’t be sent', () => {
		const order = moved(made({ paidINR: 5_000 }), { leftOutINR: 7_250, dueINR: 10_800 });
		expect(rowsOf(paymentLinkRows(order, inRupees(10_800), []), '₹10,800').slice(2)).toEqual([
			'Order total ₹15,800',
			'Already paid −₹5,000',
			'To pay now ₹10,800',
			'Pay ₹10,800',
		]);
	});

	it('reads as before for a link that asks for more than is due now, or an order that keeps no balance', () => {
		const before = { ...NONE, subtotal: '₹22,950', shipping: '₹100', to_pay: '' };
		// ₹5,000 was recorded after the link for all of it was made.
		expect(paymentLinkRows(made({ paidINR: 5_000 }), inRupees(23_050), [])).toEqual(before);
		const { balance: _balance, shipping: _shipping, ...older } = made();
		expect(paymentLinkRows(older as Order, inRupees(23_050), [])).toEqual({ ...before, shipping: '₹0' });
	});
});
