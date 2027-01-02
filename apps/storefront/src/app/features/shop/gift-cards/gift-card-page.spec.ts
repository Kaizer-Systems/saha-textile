import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ShopEvents } from '@core/events/shop-events';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';

import { GiftCardPage } from './gift-card-page';

import type { ShopGiftCardPage } from '@saha-textile/contracts';

const pageData = signal<ShopGiftCardPage | undefined>(undefined);
vi.mock('@core/gift-cards/gift-cards.gateway', async (original) => ({
	...(await original<typeof import('@core/gift-cards/gift-cards.gateway')>()),
	injectGiftCardPageQuery: (locale: () => string) => (locale(), { data: pageData }),
}));
const lists = signal<unknown>(undefined);
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));
vi.mock('@shared/util/breadcrumb-i18n', () => ({ translatedBreadcrumb: () => signal(undefined) }));

/** Transloco's translate: known words come back as "key(params)", unknown keys as themselves. */
const t = (key: string, params?: Record<string, unknown>) =>
	key.startsWith('gc_refusal_gift_card_unheard') || key === 'gc_refusal_unknown_code'
		? key
		: params && Object.keys(params).length
			? `${key}(${Object.values(params).join(',')})`
			: key;

const PAGE: ShopGiftCardPage = {
	onSale: true,
	amountsINR: [1000, 2500, 5000, 10_000],
	minINR: 500,
	maxINR: 50_000,
	validityMonths: 12,
	validUntil: '2027-12-07',
	sendUntil: '2027-03-07T18:29:59.999Z',
	sendWithinDays: 90,
	buyerRefundDays: 7,
	occasions: [
		{
			id: 'occ_puja',
			name: 'Durga Puja',
			kind: 'festival',
			inSeason: true,
			designs: [
				{ id: 'gcd_1', name: '', textTone: 'light', wordsSide: 'left', sizes: [] },
				{ id: 'gcd_2', name: 'Dhunuchi', textTone: 'dark', wordsSide: 'left', sizes: [] },
			],
		},
		{ id: 'occ_birthday', name: 'Birthday', kind: 'any_time', inSeason: false, designs: [] },
	],
} as unknown as ShopGiftCardPage;

/** The server's clock, 11:30 am in India; this computer's own is never asked. */
const clock = signal(0);
const NOW = Date.parse('2026-12-07T06:00:00Z');
clock.set(NOW);

const currency = signal<{ code: string; symbol?: string; exchange_rate?: number } | null>(null);

/** The shop's country list for the mobile's code picker; `XK` stands for a country with no lengths in the data. */
const country = (code: string, name: string, callingCode: string, mobileLengths: number[]) => ({
	code,
	name,
	callingCode,
	mobileLengths,
});
const COUNTRIES = [
	country('GB', 'United Kingdom', '44', [10]),
	country('IN', 'India', '91', [10]),
	country('XK', 'Kosovo', '383', []),
];
const LISTS = { version: 'v1', countries: COUNTRIES, notOffered: [country('SM', 'San Marino', '378', [])] };
lists.set(LISTS);

const render = (addToBag = vi.fn(() => of({})), locale = 'en') => {
	const cart = { getCartItems: vi.fn(), toggleSidebarCart: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			{ provide: GiftCardsGateway, useValue: { addToBag } },
			{ provide: SettingStore, useValue: { selectedCurrency: currency } },
			{ provide: CartFacade, useValue: cart },
			{ provide: TranslocoService, useValue: { translate: t, selectTranslate: () => of('') } },
			{ provide: ACTIVE_LOCALE, useValue: locale },
			{ provide: ShopEvents, useValue: { now: clock } },
		],
	});
	TestBed.overrideComponent(GiftCardPage, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(GiftCardPage).componentInstance;
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	return { page, cart, addToBag, navigate };
};

const fill = (page: GiftCardPage) => {
	page.recipientName.set(' Riya ');
	page.contact.set('riya.sen@example.com');
	page.mobile.set('98300 12345');
	page.fromName.set('Ananya');
	page.message.set('Shubho Bijoya!');
};

afterEach(() => {
	pageData.set(undefined);
	currency.set(null);
	lists.set(LISTS);
	clock.set(NOW);
});

describe('the gift card page (brief S1)', () => {
	it('waits for the page: no chips, no card, nothing to add', () => {
		const { page } = render();
		expect(page.chips()).toEqual([]);
		expect(page.picked()).toBe('other');
		expect(page.amountProblem()).toBeNull();
		expect(page.amountWords()).toBe('');
		expect(page.validUntil()).toBe('');
		expect(page.lastDay()).toBe('');
		expect(page.designHint()).toBe('');
		expect(page.occasion()).toBeNull();
		expect(page.occasionId()).toBeNull();
		expect(page.design()).toBeNull();
		expect(page.designId()).toBeNull();
		expect(page.priceLine()).toBe('₹ 0.00');
		expect(page.money(null)).toBe('');
		expect(page.cardLabel()).toBe('gc_card_label(gc_plain,,—,—)');
		expect(page.sampleTo).toBe('Piya');
		expect(page.choice()).toBeNull();
	});

	it('starts on the first occasion in season and its first design, with the third amount chosen', () => {
		const { page } = render();
		pageData.set(PAGE);
		expect(page.occasion()?.name).toBe('Durga Puja');
		expect(page.design()?.id).toBe('gcd_1');
		expect(page.designHint()).toBe('gc_design_hint(Durga Puja,1,2)');
		expect(page.designName(PAGE.occasions[0]!.designs[0]!, 0)).toBe('gc_design_n(1)');
		expect(page.designName(PAGE.occasions[0]!.designs[1]!, 1)).toBe('Dhunuchi');
		expect(page.chips()).toEqual([1000, 2500, 5000, 10_000]);
		expect(page.amount()).toBe(5000);
		expect(page.money(5000)).toBe('₹5,000');
		expect(page.priceLine()).toBe('₹ 5,000.00');
		expect(page.validUntil()).toBe('7 Dec 2027');
		page.designId.set('gcd_2');
		expect(page.designHint()).toBe('gc_design_hint(Durga Puja,2,2)');
		page.pickOccasion('occ_birthday');
		expect(page.design()).toBeNull();
		expect(page.problems()['design']).toBe('gc_no_designs');
	});

	it('takes any multiple of 100 under Other and says why another figure can’t be a card', () => {
		const { page } = render();
		pageData.set(PAGE);
		page.pickAmount('other');
		expect(page.amount()).toBeNull();
		expect(page.amountWords()).toBe('gc_amount_needed(₹500,₹50,000)');
		page.typeAmount('2550');
		expect(page.amountWords()).toBe('gc_amount_hundreds(₹500,₹50,000,₹2,500,₹2,600)');
		page.typeAmount('400');
		expect(page.amountWords()).toBe('gc_amount_range(₹500,₹50,000)');
		page.typeAmount(' ');
		expect(page.typed()).toBeNull();
		page.typeAmount('abc');
		expect(page.typed()).toBeNull();
		expect(page.problems()['amount']).toBe('gc_amount_needed(₹500,₹50,000)');
		page.typeAmount('2600');
		expect(page.amountProblem()).toBeNull();
		expect(page.amountWords()).toBe('');
	});

	it('works in hundreds of another currency, with its own sign and range', () => {
		currency.set({ code: 'GBP', symbol: '£', exchange_rate: 0.0094 });
		const { page } = render();
		pageData.set(PAGE);
		expect(page.chips()).toEqual([100, 200, 300, 400]);
		expect(page.money(300)).toBe('£300');
		expect(page.priceLine()).toBe('£ 300.00');
		page.pickAmount('other');
		page.typeAmount('50');
		expect(page.amountWords()).toBe('gc_amount_hundreds(£100,£400,£100,£200)');
		currency.set({ code: 'AED' });
		expect(page.symbol()).toBe('');
		expect(page.perRupee()).toBe(1);
		currency.set({ code: 'GBP', symbol: '£', exchange_rate: 0.0001 });
		expect(page.picked()).toBe('other');
	});

	it('asks for the name, their email address and mobile number, and a time to come before the card goes in the bag', () => {
		// Opened forty minutes before midnight in India, and used the next morning.
		clock.set(Date.parse('2026-12-06T23:20:00+05:30'));
		const { page } = render();
		expect(page.firstDay()).toBe('2026-12-06');
		clock.set(NOW);
		expect(page.firstDay()).toBe('2026-12-07');
		pageData.set(PAGE);
		expect(page.shownProblems()).toEqual({});
		page.tried.set(true);
		expect(page.shownProblems()).toMatchObject({
			name: 'gc_name_needed',
			contact: 'gc_contact_needed',
			mobile: 'gc_mobile_needed',
		});
		page.recipientName.set('Riya');
		// The card itself goes to their email address: a mobile number in its place is not enough.
		page.contact.set('+91 98300 00000');
		page.mobile.set('98300 12345');
		expect(page.problems()).toEqual({ contact: 'gc_contact_needed' });
		page.contact.set(' riya.sen@example.com ');
		expect(page.problems()).toEqual({});
		page.pickWhen('date');
		expect(page.day()).toBe('2026-12-08');
		page.day.set('2026-12-01');
		expect(page.problems()['when']).toBe('gc_when_past');
		page.time.set('');
		expect(page.problems()['when']).toBe('gc_when_needed');
		page.time.set('08:00');
		// Past the last day the server takes: the form says so before anything is sent.
		expect(page.lastDay()).toBe('2027-03-07');
		page.day.set('2062-12-20');
		expect(page.problems()['when']).toBe('gc_when_late(7 Mar 2027)');
		expect(page.choice()).toBeNull();
		page.day.set('2027-03-08');
		expect(page.problems()['when']).toBe('gc_when_late(7 Mar 2027)');
		page.day.set('2027-03-07');
		expect(page.problems()).toEqual({});
		page.day.set('2026-12-20');
		page.pickWhen('date');
		expect(page.day()).toBe('2026-12-20');
		expect(page.choice()).toMatchObject({
			sendAt: '2026-12-20T02:30:00.000Z',
			recipientContact: 'riya.sen@example.com',
			recipientMobile: { countryCallingCode: '91', number: '9830012345' },
		});
		page.pickWhen('now');
		expect(page.choice()?.sendAt).toBeNull();
		page.delivery.set('self');
		page.recipientName.set('');
		page.contact.set('');
		page.mobile.set('');
		expect(page.problems()).toEqual({});
		expect(page.choice()).toMatchObject({
			delivery: 'self',
			recipientContact: '',
			recipientMobile: null,
			sendAt: null,
		});
	});

	it('offers the days and times still to come by the server’s clock, and says when the chosen one has passed', () => {
		const { page } = render();
		pageData.set(PAGE);
		fill(page);
		page.pickWhen('date');
		expect([page.firstDay(), page.day(), page.firstTime()]).toEqual(['2026-12-07', '2026-12-08', '']);
		// Today: from the next quarter hour, so 8:00 am is gone.
		page.day.set('2026-12-07');
		expect(page.firstTime()).toBe('11:45');
		expect(page.problems()).toEqual({ when: 'gc_when_past' });
		expect(page.choice()).toBeNull();
		page.time.set('11:45');
		expect(page.choice()?.sendAt).toBe('2026-12-07T06:15:00.000Z');
		// The page is left open until then.
		clock.set(NOW + 15 * 60_000);
		expect(page.firstTime()).toBe('12:00');
		expect(page.problems()).toEqual({ when: 'gc_when_past' });
		// In the day's last quarter hour nothing of today is left to pick.
		clock.set(Date.parse('2026-12-07T23:50:00+05:30'));
		expect(page.firstDay()).toBe('2026-12-08');
		page.day.set('');
		page.pickWhen('date');
		expect(page.day()).toBe('2026-12-08');
	});

	it('takes their mobile with the address form’s code picker: 10 digits in India, the country’s lengths abroad', () => {
		const { page } = render();
		pageData.set(PAGE);
		// India first, +91 chosen; an Indian mobile also gets the card's SMS.
		expect(page.countryRows().map((row) => `${row.flag} +${row.callingCode}`)).toEqual([
			'🇮🇳 +91',
			'🇽🇰 +383',
			'🇬🇧 +44',
		]);
		expect(page.callingCode()).toBe('91');
		expect(page.mobileHelp()).toBe('gc_mobile_help_in');
		page.mobile.set('58300 12345');
		expect(page.problems()['mobile']).toBe('gc_mobile_india');
		page.mobile.set('98300 1234');
		expect(page.problems()['mobile']).toBe('gc_mobile_india');
		// Bengali digits and a leading 0 read as typed.
		page.mobile.set('০৯৮৩০০-১২৩৪৫');
		expect(page.problems()['mobile']).toBeUndefined();
		page.recipientName.set('Riya');
		page.contact.set('riya@example.com');
		expect(page.choice()?.recipientMobile).toEqual({ countryCallingCode: '91', number: '9830012345' });
		// Abroad: the email only, and the number must have a length its country's numbers have.
		page.mobileCountry.set('GB');
		expect(page.callingCode()).toBe('44');
		expect(page.mobileHelp()).toBe('gc_mobile_help_intl');
		page.mobile.set('07700 90012');
		expect(page.problems()['mobile']).toBe('gc_mobile_abroad');
		page.mobile.set('07700 900123');
		expect(page.choice()?.recipientMobile).toEqual({ countryCallingCode: '44', number: '7700900123' });
		// A country the data has no lengths for takes any number.
		page.mobileCountry.set('XK');
		page.mobile.set('4412');
		expect(page.problems()['mobile']).toBeUndefined();
		page.mobile.set(' - ');
		expect(page.problems()['mobile']).toBe('gc_mobile_needed');
	});

	it('keeps India’s code when the country list can’t be read, and names countries in Bengali on the Bengali page', () => {
		lists.set({ version: '', countries: [], notOffered: [] });
		const { page } = render();
		expect(page.countryRows()).toMatchObject([{ code: 'IN', callingCode: '91' }]);
		// A country taken off the list while the page is open.
		page.mobileCountry.set('GB');
		expect(page.callingCode()).toBe('91');
		page.mobileCountry.set('IN');
		expect(page.callingCode()).toBe('91');
		page.mobile.set('9830012345');
		expect(page.problems()['mobile']).toBeUndefined();
		lists.set(LISTS);
		const bengali = render(undefined, 'bn').page;
		expect(bengali.countryRows()[0]?.code).toBe('IN');
		expect(bengali.countryRows()[0]?.name).toBe(new Intl.DisplayNames(['bn'], { type: 'region' }).of('IN'));
	});

	it('names the card for screen readers and writes the from line', () => {
		const { page } = render();
		pageData.set(PAGE);
		fill(page);
		expect(page.cardLabel()).toBe('gc_card_label(Durga Puja,₹5,000, Riya ,Ananya)');
		expect(page.sampleFrom).toBe('Shinjan');
	});

	it('adds the card and opens the bag, or goes straight to checkout with Buy Now', async () => {
		const { page, cart, addToBag, navigate } = render();
		pageData.set(PAGE);
		await page.add(false);
		expect(addToBag).not.toHaveBeenCalled();
		expect(page.tried()).toBe(true);
		fill(page);
		await page.add(false);
		expect(addToBag).toHaveBeenCalledWith({
			designId: 'gcd_1',
			amount: 5000,
			currency: 'INR',
			delivery: 'send',
			recipientName: 'Riya',
			recipientContact: 'riya.sen@example.com',
			recipientMobile: { countryCallingCode: '91', number: '9830012345' },
			message: 'Shubho Bijoya!',
			fromName: 'Ananya',
			sendAt: null,
		});
		expect(cart.getCartItems).toHaveBeenCalled();
		expect(cart.toggleSidebarCart).toHaveBeenCalledWith(true);
		await page.add(true);
		expect(navigate).toHaveBeenCalledWith(['/checkout']);
		page.busy.set(true);
		addToBag.mockClear();
		await page.add(false);
		expect(addToBag).not.toHaveBeenCalled();
	});

	it('says the server’s refusal in the page’s words, with its figures, or a plain fallback', async () => {
		const refuse = (code: string, params?: unknown) =>
			throwError(() => ({ error: { error: { issues: [{ code, params }] } } }));
		const addToBag = vi.fn(() => refuse('gift_card_hundreds', { below: 2500, above: 2600 }));
		const { page } = render(addToBag as never);
		pageData.set(PAGE);
		fill(page);
		await page.add(false);
		expect(page.error()).toBe('gc_refusal_gift_card_hundreds(₹500,₹50,000,₹2,500,₹2,600)');
		expect(page.busy()).toBe(false);
		// The country of their number is on Settings, Countries we don't offer: named in the page's language.
		addToBag.mockImplementation(() => refuse('country_not_offered', { country: 'San Marino', countryCode: 'SM' }));
		await page.add(false);
		expect(page.error()).toBe('gc_refusal_country_not_offered(₹500,₹50,000,San Marino)');
		addToBag.mockImplementation(() => refuse('gift_card_unheard_of'));
		await page.add(false);
		expect(page.error()).toBe('gc_refusal_unknown');
		// No code at all reads as "unknown", whose words exist.
		addToBag.mockImplementation(() => throwError(() => new Error('offline')));
		await page.add(false);
		expect(page.error()).toBe('gc_refusal_unknown(₹500,₹50,000)');
	});
});
