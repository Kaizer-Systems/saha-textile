import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { OrderMoneyUsed } from './order-money-used';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/** "Money left over" (Order to Invoice brief, picture 5): where held money of this order went. */

const words = {
	mu_title: 'Money left over',
	mu_used_lead: '{{amount}} was used on',
	mu_used_rest: 'on {{day}}. {{name}} chose {{items}} ({{total}}).',
	mu_used_rest_plain: 'on {{day}} ({{total}}).',
	mu_used_more: '{{amount}} more was paid by {{via}}.',
	mu_used_more_plain: '{{amount}} more was paid.',
	ord_via_upi: 'UPI',
};
const use = (patch: Record<string, unknown> = {}) => ({
	orderId: 'ord_2',
	orderNumber: 'ST-2612-000002',
	at: '2026-12-22T06:30:00.000Z',
	amountINR: 2100,
	items: ['Baluchari Silk Saree'],
	totalINR: 5400,
	morePaidINR: 3300,
	morePaid: [{ state: 'received', method: 'upi', gateway: null }],
	...patch,
});

function card(moneyUsed: unknown, order: Record<string, unknown> = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderMoneyUsed,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [provideRouter([])],
	});
	const fixture = TestBed.createComponent(OrderMoneyUsed);
	fixture.componentRef.setInput('detail', {
		order: { buyer: { name: 'Ananya Sen' }, ...order },
		moneyUsed,
	} as unknown as AdminOrderDetail);
	fixture.detectChanges();
	const host = fixture.nativeElement as HTMLElement;
	return { fixture, host, text: () => (host.textContent ?? '').replace(/\s+/g, ' ').trim() };
}

describe('Money left over', () => {
	it('says how much went to which order, and links it', () => {
		const { host, text } = card([use()]);
		expect(text()).toBe(
			'Money left over ₹2,100 was used on ST-2612-000002 on 22 Dec 2026. Ananya Sen chose Baluchari Silk Saree (₹5,400). ₹3,300 more was paid by UPI.',
		);
		expect(host.querySelector('a')?.getAttribute('href')).toBe('/order/details/ord_2');
	});

	it('names an order the reader may not see without a link, and says nothing it was not told', () => {
		const { host, text } = card([use({ outOfReach: true, items: [], morePaidINR: 0, morePaid: [] })], {
			buyer: null,
			addresses: { delivery: { fullName: 'Ananya Sen' } },
		});
		expect(host.querySelector('a')).toBeNull();
		expect(text()).toBe('Money left over ₹2,100 was used on ST-2612-000002 on 22 Dec 2026 (₹5,400).');
	});

	it('says more was paid without a way when none is known', () => {
		expect(card([use({ morePaid: [] })], { buyer: null, addresses: null }).text()).toContain(
			'₹3,300 more was paid.',
		);
	});

	it('shows nothing until held money has been used', () => {
		for (const none of [undefined, []]) expect(card(none).host.querySelector('#money_used')).toBeNull();
	});
});
