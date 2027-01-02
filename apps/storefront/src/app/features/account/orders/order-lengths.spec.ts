import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { orderSaved } from './order-lines/order-line-groups';
import { OrderLines } from './order-lines/order-lines';
import { wherePieces } from './order-parcels';
import { notSentKey, piecesNotSent } from './order-trail';

import type { ShopOrderLine, ShopOrderView } from '@saha-textile/contracts';

/** Cloth on the shopper's own order: its lines hold tenths of a metre beside a price for one metre. */

const line = (over: Partial<ShopOrderLine>): ShopOrderLine => ({
	lineId: 'c',
	parentLineId: null,
	role: 'product',
	title: 'Lining',
	details: [],
	quantity: 23,
	soldBy: 'metre',
	unitPrice: 160,
	lineTotal: 368,
	mrp: null,
	imageUrl: null,
	set: null,
	...over,
});
const part = (over: Partial<NonNullable<ShopOrderLine['trail']>[number]>) => ({
	part: 'left_out' as const,
	quantity: 8,
	ofOrdered: 23,
	total: 128,
	reasons: ['damaged' as const],
	...over,
});
const view = (lines: ShopOrderLine[], over: Partial<ShopOrderView> = {}) =>
	({ currency: 'INR', lines, parcels: [], ...over }) as unknown as ShopOrderView;

describe('cloth on the shopper’s order', () => {
	it('is written in metres beside its price, and so is the cloth inside a set or free with it', () => {
		TestBed.configureTestingModule({
			imports: [
				OrderLines,
				TranslocoTestingModule.forRoot({
					langs: { en: { unit_m: 'm', my_order_not_sent_of_length_why: '{{count}} m of {{of}} m, {{why}}' } },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [provideRouter([])],
		});
		const fixture = TestBed.createComponent(OrderLines);
		fixture.componentRef.setInput(
			'order',
			view([
				line({}),
				line({ lineId: 'f', parentLineId: 'c', role: 'free', quantity: 20 }),
				line({ lineId: 's', soldBy: undefined, quantity: 2, title: 'Saree', unitPrice: 2_000 }),
				line({ lineId: 'cut', trail: [part({ part: 'going', quantity: 15, reasons: [] }), part({})] }),
			]),
		);
		fixture.detectChanges();
		const words = (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ') ?? '';
		// 2.3 m at ₹160 a metre is ₹368: it read "₹160 × 23".
		expect(words).toContain('× 2.3 m');
		expect(words).toContain('× 2.0 m');
		expect(words).toMatch(/2,000\S* × 2 /);
		expect(words).toContain('0.8 m of 2.3 m');
		expect(words).not.toContain('× 23');
	});

	it('names its parcel on the part that goes, never on the part that couldn’t be sent', () => {
		TestBed.configureTestingModule({
			imports: [OrderLines, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [provideRouter([])],
		});
		const fixture = TestBed.createComponent(OrderLines);
		const cut = line({ trail: [part({ part: 'going', quantity: 15, reasons: [] }), part({})] });
		fixture.componentRef.setInput('order', view([cut]));
		fixture.componentRef.setInput('where', { c: [{ key: 'my_order_where_in', params: { n: 1 } }] });
		fixture.detectChanges();
		const words = (fixture.nativeElement as HTMLElement).textContent ?? '';
		expect(words.match(/my_order_not_sent_of_length_why/g)).toHaveLength(1);
		expect(words.match(/my_order_where_in/g)).toHaveLength(1);
	});

	it('is one piece among those that couldn’t be sent, and only when the whole cut stays behind', () => {
		const saree = line({ lineId: 's', soldBy: undefined, trail: [part({ quantity: 2, ofOrdered: 3 })] });
		expect(piecesNotSent([saree, line({ trail: [part({})] }), line({})])).toBe(2);
		expect(piecesNotSent([line({ trail: [part({ quantity: 23, ofOrdered: null })] })])).toBe(1);
	});

	it('has its own words where a length is given, and the usual ones otherwise', () => {
		const some = { ofOrdered: 23, reason: null };
		expect([notSentKey(some, 'metre'), notSentKey({ ...some, reason: 'damaged' }, 'metre')]).toEqual([
			'my_order_not_sent_of_length',
			'my_order_not_sent_of_length_why',
		]);
		expect([notSentKey(some), notSentKey({ ...some, reason: 'damaged' })]).toEqual([
			'my_order_not_sent_of',
			'my_order_not_sent_of_why',
		]);
		const whole = { ofOrdered: null, reason: null };
		expect([notSentKey(whole, 'metre'), notSentKey({ ...whole, reason: 'stained' })]).toEqual([
			'my_order_not_sent',
			'my_order_not_sent_why',
		]);
	});

	it('says how much of a cut each parcel holds in metres', () => {
		const parcel = (quantity: number) => ({ pieces: [{ lineId: 'c', quantity }], status: 'shipped' });
		const split = view([line({})], { parcels: [parcel(10), parcel(8)] as never, orderItems: 23, shippedItems: 18 });
		expect(wherePieces(split)['c']).toEqual([
			{ key: 'my_order_where_in_length', params: { count: '1.0', n: 1 } },
			{ key: 'my_order_where_in_length', params: { count: '0.8', n: 2 } },
			{ key: 'my_order_where_waiting_length', params: { count: '0.5' } },
		]);
	});

	it('saves its printed price for the metres that came free, not for each tenth', () => {
		// 2 m free of ₹240 a metre: ₹480 saved, not ₹4,800.
		expect(orderSaved({ lines: [line({ role: 'free', quantity: 20, mrp: 240 })], coupon: 0 })).toBe(480);
	});
});
