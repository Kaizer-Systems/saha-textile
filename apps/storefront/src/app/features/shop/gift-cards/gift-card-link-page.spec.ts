import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { AuthStore } from '@core/state/auth.store';
import { AuthService } from '@data-access/services/auth.service';

import { GiftCardLinkPage } from './gift-card-link-page';

import type { ShopGiftCardLink } from '@saha-textile/contracts';

interface Options {
	queryKey: unknown[];
	queryFn: () => Promise<unknown>;
	enabled: boolean;
}

const cardData = signal<ShopGiftCardLink | undefined>(undefined);
let lastOptions: (() => Options) | null = null;
vi.mock('@tanstack/angular-query-experimental', () => ({
	injectQuery: (options: () => Options) => {
		lastOptions = options;
		return { data: cardData, isError: () => false };
	},
}));
vi.mock('@shared/util/breadcrumb-i18n', () => ({ translatedBreadcrumb: () => signal(undefined) }));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join(',')})` : key;

const CARD: ShopGiftCardLink = {
	amountINR: 5000,
	recipientName: 'Riya',
	fromName: 'Ananya',
	message: 'Shubho Bijoya!',
	designName: 'Durga Puja',
	textTone: 'light',
	sizes: [],
	expiresOn: '2027-12-07',
	added: false,
	usable: true,
};

const render = ({
	link = 'gc_1.sig',
	add = '',
	signedIn = true,
	gatewayAdd = vi.fn(() => of({ cardId: 'gc_1', last4: '7Q4R', amountINR: 5000, expiresOn: '2027-12-07' })),
}: { link?: string | null; add?: string; signedIn?: boolean; gatewayAdd?: ReturnType<typeof vi.fn> } = {}) => {
	const params = new BehaviorSubject(convertToParamMap(link === null ? {} : { link }));
	const query = new BehaviorSubject(convertToParamMap(add ? { add } : {}));
	const authService = { redirectUrl: undefined as string | undefined };
	const authenticated = signal(signedIn);
	const linkRead = vi.fn(() => of(CARD));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			{ provide: ActivatedRoute, useValue: { paramMap: params, queryParamMap: query } },
			{ provide: GiftCardsGateway, useValue: { add: gatewayAdd, link: linkRead } },
			{ provide: AuthStore, useValue: { isAuthenticated: authenticated } },
			{ provide: AuthService, useValue: authService },
			{ provide: TranslocoService, useValue: { translate: t, selectTranslate: () => of('') } },
			{ provide: ACTIVE_LOCALE, useValue: 'en' },
		],
	});
	TestBed.overrideComponent(GiftCardLinkPage, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(GiftCardLinkPage).componentInstance;
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	return { page, gatewayAdd, linkRead, navigate, authService, authenticated };
};

afterEach(() => {
	cardData.set(undefined);
	lastOptions = null;
});

describe('the page a card’s link opens', () => {
	it('reads the card by its link, and nothing without one', async () => {
		const { page, linkRead } = render();
		expect(page.amount()).toBe('₹0');
		expect(page.until()).toBe('');
		expect(page.fromLine()).toBe('');
		const options = (lastOptions as () => Options)();
		expect(options.queryKey).toEqual(['gift-cards', 'link', 'gc_1.sig', 'en']);
		expect(options.enabled).toBe(true);
		await options.queryFn();
		expect(linkRead).toHaveBeenCalledWith('gc_1.sig', 'en');
		cardData.set(CARD);
		expect(page.amount()).toBe('₹5,000');
		expect(page.until()).toBe('7 Dec 2027');
		expect(page.fromLine()).toBe('gc_card_from(Ananya)');
		cardData.set({ ...CARD, fromName: '' });
		expect(page.fromLine()).toBe('');
		render({ link: null });
		expect((lastOptions as () => Options)().enabled).toBe(false);
	});

	it('adds the card to a signed-in account and says how much and until when', async () => {
		const { page, gatewayAdd } = render();
		cardData.set(CARD);
		await page.add();
		expect(gatewayAdd).toHaveBeenCalledWith({ link: 'gc_1.sig' });
		expect(page.done()).toBe('gc_added(₹5,000,7 Dec 2027)');
		await page.add();
		expect(gatewayAdd).toHaveBeenCalledOnce();
	});

	it('sends a guest to sign in and back with ?add=1, then adds it without a second press', async () => {
		const { page, navigate, authService, gatewayAdd } = render({ signedIn: false });
		cardData.set(CARD);
		await page.add();
		expect(authService.redirectUrl).toBe('/gift-cards/add/gc_1.sig?add=1');
		expect(navigate).toHaveBeenCalledWith(['/auth/login']);
		expect(gatewayAdd).not.toHaveBeenCalled();

		const back = render({ add: '1' });
		cardData.set(CARD);
		TestBed.tick();
		expect(back.gatewayAdd).toHaveBeenCalledOnce();
	});

	it('adds nothing by itself for a card already added, no longer usable, or a guest', () => {
		for (const [card, signedIn] of [
			[{ ...CARD, added: true }, true],
			[{ ...CARD, usable: false }, true],
			[CARD, false],
		] as const) {
			const { gatewayAdd } = render({ add: '1', signedIn });
			cardData.set(card);
			TestBed.tick();
			expect(gatewayAdd).not.toHaveBeenCalled();
		}
		cardData.set(undefined);
		const { gatewayAdd } = render({ add: '1' });
		TestBed.tick();
		expect(gatewayAdd).not.toHaveBeenCalled();
	});

	it('says a refusal in plain words, and waits while busy', async () => {
		const gatewayAdd = vi.fn(() =>
			throwError(() => ({ error: { error: { issues: [{ code: 'gift_card_already_added' }] } } })),
		);
		const { page } = render({ gatewayAdd });
		cardData.set(CARD);
		await page.add();
		expect(page.error()).toBe('gc_add_gift_card_already_added()');
		expect(page.busy()).toBe(false);
		page.busy.set(true);
		await page.add();
		expect(gatewayAdd).toHaveBeenCalledOnce();
	});
});
