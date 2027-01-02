import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runtimeConfig } from '@core/config/runtime-config';
import { ONCE_ITEM, ONCE_STEP } from '@core/interceptors/request-flags';

import {
	GIFT_CARD_KEYS,
	GiftCardsGateway,
	injectGiftCard,
	injectGiftCardDesigns,
	injectGiftCardList,
	injectGiftCardSettings,
} from './gift-cards.gateway';

/** Gift cards (brief approved 7 Dec 2026): every admin route, and the art's own upload outside the interceptors. */

const cards = `${runtimeConfig.apiUrl}/admin/gift-cards`;
const designs = `${runtimeConfig.apiUrl}/admin/gift-card-designs`;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the gift cards gateway', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('keys its reads under gift cards', () => {
		expect(GIFT_CARD_KEYS.all).toEqual(['gift-cards']);
		expect(GIFT_CARD_KEYS.list({ filter: 'active' })).toEqual(['gift-cards', 'list', { filter: 'active' }]);
		expect(GIFT_CARD_KEYS.card('g1')).toEqual(['gift-cards', 'card', 'g1']);
		expect(GIFT_CARD_KEYS.settings).toEqual(['gift-cards', 'settings']);
		expect(GIFT_CARD_KEYS.designs).toEqual(['gift-cards', 'designs']);
	});

	it('adds a design by its file’s name where several are added', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const http = TestBed.inject(HttpTestingController);
		for (const file of [undefined, 'saha-textile-gift-card-01-durga-puja-1.png']) {
			TestBed.inject(GiftCardsGateway)
				.addDesign({ occasionId: 'o1' } as never, file)
				.subscribe();
			const { context } = http.expectOne(`${designs}/designs`).request;
			expect([context.get(ONCE_STEP), context.get(ONCE_ITEM)]).toEqual([false, file ?? null]);
		}
	});

	it('calls each route with its method and body', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(GiftCardsGateway);
		const http = TestBed.inject(HttpTestingController);
		const cases: [Observable<unknown>, string, string, unknown][] = [
			[gateway.list({ filter: 'active', page: 2 }), 'GET', `${cards}?filter=active&page=2`, null],
			[gateway.card('g/1'), 'GET', `${cards}/g%2F1`, null],
			[gateway.resend('g1'), 'POST', `${cards}/g1/resend`, {}],
			[gateway.block('g1', 'Lost card'), 'POST', `${cards}/g1/block`, { reason: 'Lost card' }],
			[gateway.refundToBuyer('g1'), 'POST', `${cards}/g1/refund-to-buyer`, {}],
			[gateway.promotional({ amountINR: 500 } as never), 'POST', `${cards}/promotional`, { amountINR: 500 }],
			[gateway.settings(), 'GET', `${cards}/settings`, null],
			[gateway.saveSettings({ sell: true } as never), 'PUT', `${cards}/settings`, { sell: true }],
			[gateway.listDesigns(), 'GET', designs, null],
			[gateway.addOccasion({ kind: 'festival' } as never), 'POST', `${designs}/occasions`, { kind: 'festival' }],
			[gateway.saveOccasion('o1', { live: true } as never), 'PUT', `${designs}/occasions/o1`, { live: true }],
			[
				gateway.orderOccasions(['b', 'a'], ['a', 'b']),
				'PUT',
				`${designs}/occasions/order`,
				{ ids: ['b', 'a'], expectedIds: ['a', 'b'] },
			],
			[gateway.addDesign({ occasionId: 'o1' } as never), 'POST', `${designs}/designs`, { occasionId: 'o1' }],
			[gateway.saveDesign('d1', { live: false } as never), 'PUT', `${designs}/designs/d1`, { live: false }],
			[
				gateway.orderDesigns(['d2', 'd1'], ['d1', 'd2']),
				'PUT',
				`${designs}/designs/order`,
				{ ids: ['d2', 'd1'], expectedIds: ['d1', 'd2'] },
			],
		];
		for (const [call, method, url, body] of cases) {
			const done = firstValueFrom(call);
			const req = http.expectOne((r) => r.urlWithParams === url && r.method === method);
			if (body !== null) expect(req.request.body).toEqual(body);
			req.flush({});
			await done;
		}
		http.verify();
	});

	it('puts a picture in storage once, at the signed address with only its signed headers', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(GiftCardsGateway);
		const http = TestBed.inject(HttpTestingController);
		const fetched = vi.fn(async () => ({ ok: true }));
		vi.stubGlobal('fetch', fetched);
		/** The address asked for; the answer names where the file goes. */
		const store = (file: File, key: string) => {
			const stored = gateway.storeArt(file, 'image/png');
			const asked = http.expectOne(`${designs}/art/upload`);
			expect([asked.request.method, asked.request.body]).toEqual(['POST', { contentType: 'image/png' }]);
			asked.flush({ url: `https://storage.test/${key}`, key, headers: { 'content-type': 'image/png' } });
			return stored;
		};
		const file = new File(['png'], 'durga.png');
		fetched.mockResolvedValueOnce({ ok: false });
		await expect(store(file, 'k1')).rejects.toThrow('gift_card_art_upload_failed');
		expect(await store(file, 'k2')).toBe('k2');
		expect(fetched).toHaveBeenLastCalledWith('https://storage.test/k2', {
			method: 'PUT',
			headers: { 'content-type': 'image/png' },
			body: file,
		});
		// Save pressed again: the same file is there already. Another file is another picture.
		expect(await gateway.storeArt(file, 'image/png')).toBe('k2');
		http.expectNone(`${designs}/art/upload`);
		expect(await store(new File(['png'], 'durga.png'), 'k3')).toBe('k3');
	});

	it('reads the list, a card, the settings and the designs through the query cache', async () => {
		TestBed.resetTestingModule();
		const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting(), provideTanStackQuery(queries)],
		});
		const http = TestBed.inject(HttpTestingController);
		const list = TestBed.runInInjectionContext(() => injectGiftCardList(() => ({ filter: 'all' })));
		const card = TestBed.runInInjectionContext(() => injectGiftCard(() => 'g1'));
		const none = TestBed.runInInjectionContext(() => injectGiftCard(() => ''));
		const settings = TestBed.runInInjectionContext(() => injectGiftCardSettings());
		const designsRead = TestBed.runInInjectionContext(() => injectGiftCardDesigns());
		TestBed.tick();
		await tick();
		http.expectOne(`${cards}?filter=all`).flush({ rows: [] });
		http.expectOne(`${cards}/g1`).flush({ card: { id: 'g1' } });
		http.expectOne(`${cards}/settings`).flush({ sell: true });
		http.expectOne(designs).flush({ occasions: [], designs: [], sold: {} });
		await tick();
		expect(list.data()).toEqual({ rows: [] });
		expect(card.data()).toEqual({ card: { id: 'g1' } });
		expect(none.data()).toBeUndefined();
		expect(settings.data()).toEqual({ sell: true });
		expect(designsRead.data()).toEqual({ occasions: [], designs: [], sold: {} });
		http.verify();
	});
});
