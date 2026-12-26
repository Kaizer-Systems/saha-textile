import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrandGateway, NO_BRAND } from '@core/brand/brand.gateway';

import {
	GIFT_CARD_CODE_PLACEHOLDER,
	GIFT_CARD_SAMPLE_FROM,
	GIFT_CARD_SAMPLE_TO,
	GiftCardPreview,
} from './gift-card-preview';

import type { GiftCardArtSize, StorefrontBrand } from '@saha-textile/contracts';

/**
 * A gift card as it looks: the art with the face over it (gift card face brief, 11 Dec 2026: the Brand Kit's logo on
 * its label, "Gift card", the amount, For · from, the code band and Valid till), or the plain brand card.
 */

function render(inputs: Record<string, unknown> = {}, brand: StorefrontBrand | null = null) {
	TestBed.resetTestingModule();
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	if (brand) queries.setQueryData(['brand'], brand);
	const gateway = { brand: vi.fn(() => of(NO_BRAND)) };
	TestBed.configureTestingModule({
		imports: [
			GiftCardPreview,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [provideTanStackQuery(queries), { provide: BrandGateway, useValue: gateway }],
	});
	const fixture = TestBed.createComponent(GiftCardPreview);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { preview: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, gateway };
}

const size = (format: GiftCardArtSize['format'], width: number): GiftCardArtSize =>
	({
		format,
		width,
		height: Math.round(width / 1.585),
		url: `https://cdn.test/${width}.${format}`,
		key: `art/${width}.${format}`,
	}) as unknown as GiftCardArtSize;

describe('the gift card preview', () => {
	afterEach(() => vi.useRealTimers());

	it('is the plain brand card without art, with its amount in whole rupees and the card’s own code', () => {
		const { preview, el } = render({ amountINR: 5000, recipient: 'Priya', from: 'Ananya', code: '•••• 7Q4R' });
		expect(preview.plain()).toBe(true);
		expect(preview.amount()).toBe('₹5,000');
		expect(preview.fallback()).toBe('');
		expect(preview.to()).toBe('Priya');
		expect(preview.sender()).toBe('Ananya');
		expect(el.textContent).toContain('Priya');
		expect(el.textContent).toContain('•••• 7Q4R');
	});

	it('offers AVIF and WebP sizes, with the email JPEG for older browsers', () => {
		const sizes = [size('avif', 512), size('avif', 1024), size('webp', 512), size('jpeg', 1600)];
		const { preview, el } = render({ sizes, safeZones: true, textTone: 'dark' });
		expect(preview.plain()).toBe(false);
		expect(preview.srcset('avif')).toBe('https://cdn.test/512.avif 512w, https://cdn.test/1024.avif 1024w');
		expect(preview.srcset('webp')).toBe('https://cdn.test/512.webp 512w');
		expect(preview.fallback()).toBe('https://cdn.test/1600.jpeg');
		expect(el.querySelector('img.gc-card-art')?.getAttribute('src')).toBe('https://cdn.test/1600.jpeg');
		expect(el.querySelector('.gc-card-dark')).not.toBeNull();
		expect(el.textContent).toContain('gd_zone_safe');
	});

	it('falls back to the largest size without a JPEG, and shows a picture not yet saved', () => {
		expect(render({ sizes: [size('webp', 512), size('webp', 2048)] }).preview.fallback()).toBe(
			'https://cdn.test/2048.webp',
		);
		const { preview } = render({ localArt: 'blob:art' });
		expect(preview.plain()).toBe(false);
	});

	it('puts the sample names and the placeholder code on a design, never on a real card', () => {
		const design = render({ sample: true, amountINR: 2500 });
		expect(design.preview.to()).toBe(GIFT_CARD_SAMPLE_TO);
		expect(design.preview.sender()).toBe(GIFT_CARD_SAMPLE_FROM);
		expect(design.preview.shownCode()).toBe(GIFT_CARD_CODE_PLACEHOLDER);
		expect(design.el.textContent).toContain('Piya');
		expect(design.el.textContent).toContain('XXXX XXXX XXXX XXXX');
		const card = render({ amountINR: 2500 });
		expect([card.preview.to(), card.preview.sender()]).toEqual(['', '']);
		expect(card.el.querySelector('.gc-face-names')).toBeNull();
		const toOnly = render({ recipient: 'Priya' });
		expect(toOnly.el.querySelector('.gc-face-dot')).toBeNull();
		const fromOnly = render({ from: 'Ananya' });
		expect(fromOnly.el.textContent).toContain('gc_face_from');
	});

	it('shows the card’s last day, else a year from today', () => {
		expect(render({ validUntil: '2027-12-31' }).preview.until()).toBe('2027-12-31');
		// 01:30 on 1 April in India, still 31 March in UTC.
		vi.useFakeTimers({ now: new Date('2027-03-31T20:00:00.000Z'), toFake: ['Date'] });
		expect(render().preview.until()).toBe('2028-04-01');
		// A card made on 29 February ends on 28 February, as the sold card says (it once showed 1 March).
		vi.setSystemTime(new Date('2028-02-29T06:00:00.000Z'));
		expect(render().preview.until()).toBe('2029-02-28');
	});

	it('sets the words on the art’s calm side', () => {
		expect(render({ wordsSide: 'right' }).el.querySelector('.gc-card-right')).not.toBeNull();
		expect(render().el.querySelector('.gc-card-right')).toBeNull();
	});

	it('puts the Brand Kit’s logo on the label, else the shop’s name, else Saha Textile', () => {
		const logo = { url: 'https://cdn.test/logo.png', srcset: 'https://cdn.test/logo.png 960w' };
		const withLogo = render({}, { ...NO_BRAND, shopName: 'Saha Textile', logo } as StorefrontBrand);
		expect(withLogo.preview.logo()).toEqual(logo);
		expect(withLogo.el.querySelector('.gc-face-label img')?.getAttribute('src')).toBe(logo.url);
		const named = render({}, { ...NO_BRAND, shopName: 'Saha Textile Kolkata' });
		expect(named.preview.logo()).toBeNull();
		expect(named.preview.shopName()).toBe('Saha Textile Kolkata');
		const unnamed = render({}, NO_BRAND);
		expect(unnamed.preview.shopName()).toBe('Saha Textile');
		const unread = render();
		expect(unread.preview.logo()).toBeNull();
		expect(unread.preview.shopName()).toBe('Saha Textile');
		expect(unread.gateway.brand).toHaveBeenCalled();
	});
});
