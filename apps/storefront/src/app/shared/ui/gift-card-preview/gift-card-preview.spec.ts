import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { GiftCardPreview } from './gift-card-preview';

import type { GiftCardArtSize } from '@saha-textile/contracts';

const SIZES: GiftCardArtSize[] = [
	{ format: 'avif', width: 512, key: 'a', url: 'https://cdn.test/a512.avif' },
	{ format: 'webp', width: 512, key: 'w', url: 'https://cdn.test/w512.webp' },
	{ format: 'webp', width: 1024, key: 'w2', url: 'https://cdn.test/w1024.webp' },
];

const render = (inputs: Record<string, unknown>) => {
	TestBed.resetTestingModule();
	const fixture = TestBed.createComponent(GiftCardPreview);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { card: fixture.componentInstance, element: fixture.nativeElement as HTMLElement };
};

describe('the gift card as the shop draws it', () => {
	it('lays the words over the art, AVIF first, and names the card for screen readers', () => {
		const { card, element } = render({
			sizes: SIZES,
			textTone: 'dark',
			wordsSide: 'left',
			amount: '₹5,000',
			to: 'Riya',
			fromLine: 'with love from Ananya',
			occasion: 'Durga Puja',
			code: 'K9TM-4WQ2-7Q4R-2KX9',
			label: 'Durga Puja gift card, ₹5,000',
			width: 560,
		});
		expect(card.plain()).toBe(false);
		expect(card.avif()).toBe('https://cdn.test/a512.avif 512w');
		expect(card.fallback()).toBe('https://cdn.test/w1024.webp');
		expect(card.media()).toBe('560px');
		expect(element.querySelector('.gc-card')?.getAttribute('aria-label')).toBe('Durga Puja gift card, ₹5,000');
		expect(element.querySelector('.gc-card-dark-text')).not.toBeNull();
		expect(element.querySelectorAll('source')).toHaveLength(2);
		expect(element.textContent).toContain('Riya');
		expect(element.querySelector('.gc-card-code')?.textContent).toContain('K9TM');
	});

	it('draws the plain brand card without art, and a small card without occasion or code', () => {
		const { card, element } = render({ amount: '₹500', mini: true, occasion: 'Birthday', code: 'X' });
		expect(card.plain()).toBe(true);
		expect(element.querySelector('picture')).toBeNull();
		expect(element.querySelectorAll('.gc-card-border')).toHaveLength(2);
		expect(element.querySelector('.gc-card-occasion')).toBeNull();
		expect(element.querySelector('.gc-card-code')).toBeNull();
		expect(element.querySelector('.gc-card-names')).toBeNull();
		const webpOnly = render({ sizes: SIZES.slice(1), fromLine: 'with love from Ananya' });
		expect(webpOnly.element.querySelectorAll('source')).toHaveLength(1);
		expect(webpOnly.element.querySelector('.gc-card-from')).not.toBeNull();
	});
});
