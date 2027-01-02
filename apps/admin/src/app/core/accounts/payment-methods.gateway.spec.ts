import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import {
	instrumentOf,
	onlyInstrument,
	PAYMENT_KIND_ICON,
	PAYMENT_METHOD_KEYS,
	PaymentMethodsGateway,
} from './payment-methods.gateway';

describe('payment methods gateway (brief 26 revision 9)', () => {
	it('reads the page and a screen’s list, and posts every change', async () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(PaymentMethodsGateway);
		const http = TestBed.inject(HttpTestingController);
		const base = '/admin/payment-methods';
		const view = firstValueFrom(gateway.view());
		http.expectOne((r) => r.url.endsWith(base) && r.method === 'GET').flush({ rows: [] });
		await view;
		const here = firstValueFrom(gateway.choices({ screen: 'counter', locationId: 'loc_b' }));
		const one = http.expectOne((r) => r.url.endsWith(`${base}/choices`));
		expect([one.request.params.get('screen'), one.request.params.get('locationId')]).toEqual(['counter', 'loc_b']);
		one.flush({ methods: [] });
		await here;
		const anywhere = firstValueFrom(gateway.choices({ screen: 'recordPayment' }));
		const two = http.expectOne((r) => r.url.endsWith(`${base}/choices`));
		expect(two.request.params.has('locationId')).toBe(false);
		two.flush({ methods: [] });
		await anywhere;
		const providers = firstValueFrom(gateway.providers('card'));
		const three = http.expectOne((r) => r.url.endsWith(`${base}/providers`));
		expect(three.request.params.get('kind')).toBe('card');
		three.flush({ providers: [] });
		await providers;
		const calls: [Promise<unknown>, string, unknown][] = [
			[firstValueFrom(gateway.add({ name: 'x' } as never, '1')), base, { name: 'x' }],
			[firstValueFrom(gateway.edit('pm 1', { version: 1 } as never)), `${base}/pm%201`, { version: 1 }],
			[
				firstValueFrom(gateway.setBank('pm_1', { bankAccountId: 'b', from: '2026-11-30', version: 0 })),
				`${base}/pm_1/bank`,
				{ bankAccountId: 'b', from: '2026-11-30', version: 0 },
			],
			[firstValueFrom(gateway.clearBank('pm_1', 2)), `${base}/pm_1/bank/clear`, { version: 2 }],
			[
				firstValueFrom(
					gateway.setFees('pm_1', { feeInvoicesFrom: 'sup_1', chargesLedgerId: null, version: 3 }),
				),
				`${base}/pm_1/fees`,
				{ feeInvoicesFrom: 'sup_1', chargesLedgerId: null, version: 3 },
			],
			[firstValueFrom(gateway.remove('pm_1')), `${base}/pm_1/remove`, {}],
		];
		for (const [done, path, body] of calls) {
			const req = http.expectOne((r) => r.url.endsWith(path) && r.method === 'POST');
			expect(req.request.body).toEqual(body);
			req.flush({ rows: [] });
			await done;
		}
		http.verify();
		expect(PAYMENT_METHOD_KEYS.choices({ screen: 'counter' })).toEqual([
			'payment-methods',
			'choices',
			{ screen: 'counter' },
		]);
		expect(PAYMENT_KIND_ICON.card).toBe('ri-bank-card-2-line');
		expect(PAYMENT_METHOD_KEYS.providers('card')).toEqual(['payment-methods', 'providers', 'card']);
	});

	it('picks the only usable instrument by itself, and shows a lone one rather than asking (F4)', () => {
		const machine = (id: string, off: unknown = null) => ({
			id,
			path: ['Pine Labs', id],
			places: [],
			bankAccount: false,
			off,
		});
		const method = (instruments: unknown[]) => ({ instruments }) as never;
		expect(instrumentOf(method([machine('m1')]), 'm9')).toBe('m9');
		expect(instrumentOf(method([machine('m1'), machine('m2', 'switchedOff')]), '')).toBe('m1');
		expect(instrumentOf(method([machine('m1'), machine('m2')]), '')).toBeNull();
		expect(onlyInstrument(method([machine('m1')]))).toBe('Pine Labs › m1');
		expect(onlyInstrument(method([machine('m1', 'switchedOff')]))).toBeNull();
		expect(onlyInstrument(method([machine('m1'), machine('m2')]))).toBeNull();
	});
});
