import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GIFT_CARD_CODE_PLACEHOLDER, GiftCardPreview } from './gift-card-preview';

import type { GiftCardArtSize } from '@saha-textile/contracts';

/** The Brand Kit as the shop reads it: nothing yet, or a logo and a shop name. */
const brand = signal<{ logo: { url: string; srcset: string } | null; shopName: string } | undefined>(undefined);
vi.mock('@data-access/queries/brand.queries', () => ({ injectBrandQuery: () => ({ data: brand }) }));

const SIZES: GiftCardArtSize[] = [
	{ format: 'avif', width: 512, key: 'a', url: 'https://cdn.test/a512.avif' },
	{ format: 'webp', width: 512, key: 'w', url: 'https://cdn.test/w512.webp' },
	{ format: 'webp', width: 1024, key: 'w2', url: 'https://cdn.test/w1024.webp' },
];

/** The face's words in both languages, as the shop's en.json and bn.json have them. */
const WORDS = {
	en: {
		gc_face_title: 'Gift card',
		gc_card_for: 'For',
		gc_face_from: 'from {{name}}',
		gc_face_code: 'Card code',
		gc_face_valid: 'Valid till',
	},
	bn: {
		gc_face_title: 'গিফট কার্ড',
		gc_card_for: 'পাবেন',
		gc_face_from: 'দিচ্ছেন {{name}}',
		gc_face_code: 'কার্ড কোড',
		gc_face_valid: 'মেয়াদ',
	},
};

const render = (inputs: Record<string, unknown>, lang: 'en' | 'bn' = 'en') => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: WORDS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
	});
	const fixture = TestBed.createComponent(GiftCardPreview);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	const element = fixture.nativeElement as HTMLElement;
	// The dot between the names is spaced by its margin, so the words are read with the spaces around it made even.
	const text = (selector: string) =>
		element
			.querySelector(selector)
			?.textContent?.replace(/\s*·\s*/g, ' · ')
			.replace(/\s+/g, ' ')
			.trim();
	return { card: fixture.componentInstance, element, text };
};

afterEach(() => brand.set(undefined));

describe('the gift card as the shop draws it (gift card face brief, 11 Dec 2026)', () => {
	it('lays the face over the art, AVIF first, and names the card for screen readers', () => {
		const { card, element, text } = render({
			sizes: SIZES,
			textTone: 'dark',
			amount: '₹5,000',
			to: 'Riya',
			from: 'Ananya',
			validUntil: '2027-12-07',
			label: 'Durga Puja gift card, ₹5,000',
			width: 560,
		});
		expect(card.plain()).toBe(false);
		expect(card.avif()).toBe('https://cdn.test/a512.avif 512w');
		expect(card.webp()).toBe('https://cdn.test/w512.webp 512w, https://cdn.test/w1024.webp 1024w');
		expect(card.fallback()).toBe('https://cdn.test/w1024.webp');
		expect(card.media()).toBe('560px');
		expect(element.querySelector('.gc-card')?.getAttribute('aria-label')).toBe('Durga Puja gift card, ₹5,000');
		expect(element.querySelector('.gc-card')?.getAttribute('role')).toBe('img');
		expect(element.querySelector('.gc-card-dark-text')).not.toBeNull();
		expect(element.querySelector('.gc-card-right')).toBeNull();
		expect(element.querySelectorAll('source')).toHaveLength(2);
		expect(element.querySelector('img.gc-card-art')?.getAttribute('src')).toBe('https://cdn.test/w1024.webp');
		expect(text('.gc-face-title')).toBe('Gift card');
		expect(text('.gc-face-amount')).toBe('₹5,000');
		expect(text('.gc-face-names')).toBe('For Riya · from Ananya');
		// The shop never shows a real code: the placeholder, in four spaced groups, and the card's last month.
		expect(text('.gc-band-code')).toBe(GIFT_CARD_CODE_PLACEHOLDER);
		expect(GIFT_CARD_CODE_PLACEHOLDER).toBe('XXXX XXXX XXXX XXXX');
		expect(text('.gc-band small')).toBe('Card code');
		expect(card.until()).toBe('Dec 2027');
		expect(text('.gc-band-valid')).toBe('Valid till Dec 2027');
	});

	it('writes light lettering by default, on the side the design names', () => {
		const { element } = render({ sizes: SIZES, wordsSide: 'right', amount: '₹1,000' });
		expect(element.querySelector('.gc-card-dark-text')).toBeNull();
		expect(element.querySelector('.gc-card-right')).not.toBeNull();
		// A card with art never draws the plain card's dotted borders.
		expect(element.querySelectorAll('.gc-card-border')).toHaveLength(0);
	});

	it('words the names line with only the names it has', () => {
		expect(render({ to: 'Piya' }).text('.gc-face-names')).toBe('For Piya');
		expect(render({ from: 'Shinjan' }).text('.gc-face-names')).toBe('from Shinjan');
		expect(render({}).element.querySelector('.gc-face-names')).toBeNull();
		expect(render({ to: 'Piya', from: 'Shinjan' }).element.querySelector('.gc-face-dot')).not.toBeNull();
		expect(render({ to: 'Piya' }).element.querySelector('.gc-face-dot')).toBeNull();
	});

	it('leaves the month out without a last day', () => {
		const { card, element } = render({ amount: '₹500' });
		expect(card.until()).toBe('');
		expect(element.querySelector('.gc-band-valid')).toBeNull();
		expect(element.querySelector('.gc-band-code')).not.toBeNull();
	});

	it('draws the plain brand card without art, and a small card with an empty band and no names', () => {
		const { card, element, text } = render({
			amount: '₹500',
			mini: true,
			to: 'Piya',
			from: 'Shinjan',
			validUntil: '2027-12-07',
			textTone: 'dark',
		});
		expect(card.plain()).toBe(true);
		expect(card.avif()).toBe('');
		expect(card.fallback()).toBe('');
		expect(element.querySelector('picture')).toBeNull();
		expect(element.querySelectorAll('.gc-card-border')).toHaveLength(2);
		expect(element.querySelector('.gc-card-plain')).not.toBeNull();
		expect(element.querySelector('.gc-card-mini')).not.toBeNull();
		// The plain card keeps its own colours: dark lettering is only for art.
		expect(element.querySelector('.gc-card-dark-text')).toBeNull();
		expect(element.querySelector('.gc-face-names')).toBeNull();
		expect(element.querySelector('.gc-band-code')).toBeNull();
		expect(element.querySelector('.gc-band-valid')).toBeNull();
		expect(element.querySelector('.gc-band')).not.toBeNull();
		expect(text('.gc-face-amount')).toBe('₹500');
		const webpOnly = render({ sizes: SIZES.slice(1) });
		expect(webpOnly.card.avif()).toBe('');
		expect(webpOnly.element.querySelectorAll('source')).toHaveLength(1);
	});

	it('puts the Brand Kit’s logo on the label, or the shop’s name until it has one', () => {
		const before = render({ amount: '₹500' });
		expect(before.card.logo()).toBeNull();
		expect(before.card.shopName()).toBe('Saha Textile');
		expect(before.text('.gc-face-label b')).toBe('Saha Textile');
		expect(before.element.querySelector('.gc-face-label img')).toBeNull();

		brand.set({ logo: null, shopName: '' });
		expect(render({}).card.shopName()).toBe('Saha Textile');
		brand.set({ logo: null, shopName: 'Saha Textile Kolkata' });
		expect(render({}).text('.gc-face-label b')).toBe('Saha Textile Kolkata');

		brand.set({
			logo: { url: 'https://cdn.test/logo.png', srcset: 'https://cdn.test/logo.png 960w' },
			shopName: 'x',
		});
		const full = render({ amount: '₹500' });
		const logo = full.element.querySelector('.gc-face-label img');
		expect(full.card.logo()?.url).toBe('https://cdn.test/logo.png');
		expect(logo?.getAttribute('src')).toBe('https://cdn.test/logo.png');
		expect(logo?.getAttribute('srcset')).toBe('https://cdn.test/logo.png 960w');
		expect(logo?.getAttribute('sizes')).toBe('300px');
		expect(full.element.querySelector('.gc-face-label b')).toBeNull();
		const small = render({ amount: '₹500', mini: true });
		expect(small.element.querySelector('.gc-face-label img')?.getAttribute('sizes')).toBe('60px');
	});

	it('writes the face in Bengali on a বাংলা page, the month by its Bengali name', () => {
		const { card, text } = render({ to: 'Piya', from: 'Shinjan', validUntil: '2027-12-07' }, 'bn');
		expect(text('.gc-face-title')).toBe('গিফট কার্ড');
		expect(text('.gc-face-names')).toBe('পাবেন Piya · দিচ্ছেন Shinjan');
		expect(text('.gc-band small')).toBe('কার্ড কোড');
		expect(card.until()).toContain('ডিসেম্বর');
		expect(card.until()).toContain('2027');
		expect(text('.gc-band-valid')).toBe(`মেয়াদ ${card.until()}`);
	});
});
