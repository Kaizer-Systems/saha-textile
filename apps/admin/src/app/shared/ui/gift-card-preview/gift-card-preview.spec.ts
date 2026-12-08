import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { GiftCardPreview } from './gift-card-preview';

import type { GiftCardArtSize } from '@saha-textile/contracts';

/** A gift card as it looks: the art with the words over it, or the plain brand card. */

function render(inputs: Record<string, unknown> = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			GiftCardPreview,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(GiftCardPreview);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { preview: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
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
	it('is the plain brand card without art, with its amount in whole rupees', () => {
		const { preview, el } = render({ amountINR: 5000, recipient: 'Priya', from: 'Ananya', code: '•••• 7Q4R' });
		expect(preview.plain()).toBe(true);
		expect(preview.amount()).toBe('₹5,000');
		expect(preview.fallback()).toBe('');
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
		expect(el.querySelector('img')?.getAttribute('src')).toBe('https://cdn.test/1600.jpeg');
		expect(el.textContent).toContain('gd_zone_safe');
	});

	it('falls back to the largest size without a JPEG, and shows a picture not yet saved', () => {
		expect(render({ sizes: [size('webp', 512), size('webp', 2048)] }).preview.fallback()).toBe(
			'https://cdn.test/2048.webp',
		);
		const { preview } = render({ localArt: 'blob:art' });
		expect(preview.plain()).toBe(false);
	});
});
