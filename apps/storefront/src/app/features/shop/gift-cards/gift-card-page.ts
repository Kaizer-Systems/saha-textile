import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { addDays, todayInIndia } from '@saha-textile/core-domain/days';
import { firstValueFrom } from 'rxjs';

import { refusalCode } from '@core/auth/refusal-code';
import { ShopEvents } from '@core/events/shop-events';
import { injectCountryList } from '@core/geo/geo.gateway';
import {
	amountChips,
	amountProblemOf,
	refusalParams,
	sendAtOf,
	shortDay,
	wholeMoney,
} from '@core/gift-cards/gift-card-words';
import { GiftCardsGateway, injectGiftCardPageQuery } from '@core/gift-cards/gift-cards.gateway';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';
import { ICurrency } from '@data-access/interfaces/currency.interface';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';
import { DayBox } from '@shared/ui/day-box/day-box';
import { GiftCardPreview } from '@shared/ui/gift-card-preview/gift-card-preview';
import { nextQuarter } from '@shared/ui/time-box/quarter-hours';
import { TimeBox } from '@shared/ui/time-box/time-box';
import { translatedBreadcrumb } from '@shared/util/breadcrumb-i18n';
import { type CountryRow, countryRows, refusedCountry } from '@shared/util/country-rows';
import { toLatinDigits } from '@shared/validators/english-letters';

import type {
	GiftCardChoice,
	ShopGiftCardDesign,
	ShopGiftCardOccasion,
	ShopGiftCardPage,
} from '@saha-textile/contracts';

/** The message on the card: up to 200 characters. */
export const MESSAGE_MAX = 200;

/** Indian mobile numbers: 10 digits starting 6–9 (the server's rule, `INDIAN_MOBILE` in core's address rules). */
const INDIAN_MOBILE = /^[6-9]\d{9}$/;

/** A typed number as digits: Bengali digits read as English ones, spaces and dashes gone, a leading 0 dropped. */
const digitsOf = (text: string): string => toLatinDigits(text).replace(/\D/g, '').replace(/^0+/, '');

/**
 * Shop › Gift cards (brief S1, approved 7 Dec 2026; occasions then designs, the same day): the live card, the occasion
 * and one of its designs, the amount (chips or any multiple of 100), who it is for and when it goes, the rules in plain
 * words before paying, and Add to Cart / Buy Now. The server checks the amount, design and moment again when it is added.
 */
@Component({
	selector: 'app-gift-card-page',
	templateUrl: './gift-card-page.html',
	styleUrls: ['./gift-card-page.scss'],
	imports: [Breadcrumb, DayBox, GiftCardPreview, TimeBox, TranslocoModule],
})
export class GiftCardPage {
	private readonly gateway = inject(GiftCardsGateway);
	private readonly settings = inject(SettingStore);
	private readonly cart = inject(CartFacade);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	/** The server's clock: a wrong one on this device offers no wrong day. */
	private readonly clock = inject(ShopEvents);
	readonly locale = inject(ACTIVE_LOCALE);

	readonly breadcrumb = translatedBreadcrumb('gift_cards', { description: 'gc_meta_description', ownHeading: true });
	readonly query = injectGiftCardPageQuery(() => this.locale);
	readonly page = computed(() => this.query.data() ?? null);
	readonly messageMax = MESSAGE_MAX;

	/* The shop's currency: amounts are typed in hundreds of it; the card holds their rupee value. */
	readonly currency = computed(() => this.settings.selectedCurrency()?.code ?? 'INR');
	readonly symbol = computed(() =>
		// Another currency than the rupee is always a chosen one.
		this.currency() === 'INR' ? '₹' : ((this.settings.selectedCurrency() as ICurrency).symbol ?? ''),
	);
	readonly perRupee = computed(() => this.settings.selectedCurrency()?.exchange_rate ?? 1);

	/* Occasion first, then one of its designs (in season first: the server's order). */
	readonly occasions = computed<ShopGiftCardOccasion[]>(() => this.page()?.occasions ?? []);
	readonly occasionId = linkedSignal(() => this.occasions()[0]?.id ?? null);
	readonly occasion = computed(() => this.occasions().find((o) => o.id === this.occasionId()) ?? null);
	readonly designs = computed<ShopGiftCardDesign[]>(() => this.occasion()?.designs ?? []);
	readonly designId = linkedSignal(() => this.designs()[0]?.id ?? null);
	readonly design = computed(() => this.designs().find((d) => d.id === this.designId()) ?? null);
	readonly designIndex = computed(() => this.designs().findIndex((d) => d.id === this.designId()));

	/* The amount: a chip, or Other with any multiple of 100. */
	readonly chips = computed(() => {
		const page = this.page();
		return page ? amountChips(page, this.currency(), this.perRupee()) : [];
	});
	readonly picked = linkedSignal<number[], number | 'other'>({
		source: this.chips,
		computation: (chips) => chips[Math.min(2, chips.length - 1)] ?? 'other',
	});
	readonly typed = signal<number | null>(null);
	readonly amount = computed(() => {
		const picked = this.picked();
		return picked === 'other' ? this.typed() : picked;
	});
	readonly amountProblem = computed(() => {
		const page = this.page();
		if (!page) return null;
		return amountProblemOf(this.amount(), this.currency(), this.perRupee(), page);
	});

	/* Who it is for, and when it goes. */
	readonly delivery = signal<'send' | 'self'>('send');
	readonly recipientName = signal('');
	readonly contact = signal('');
	/*
	 * Their mobile number (owner, 23 Dec 2026, templates brief question h): the address form's country code picker, India
	 * first, +91 chosen. The mobile gets the card's SMS in any country (owner, 24 Dec 2026), beside the email.
	 */
	private readonly countries = injectCountryList();
	readonly mobileCountry = signal('IN');
	/** The countries we offer; India's line until the list has come. */
	readonly countryRows = computed(() =>
		countryRows(this.countries().countries, this.locale === 'bn' ? 'bn' : 'en', { code: 'IN', callingCode: '91' }),
	);
	readonly mobile = signal('');
	/** The picked country's row. */
	private readonly mobileRow = computed(() => this.countryRows().find((row) => row.code === this.mobileCountry()));
	readonly callingCode = computed(() => this.mobileRow()?.callingCode ?? '91');
	/** Under the field: the SMS they get too, with India's ten digits named for +91. */
	readonly mobileHelp = computed(() => (this.callingCode() === '91' ? 'gc_mobile_help_in' : 'gc_mobile_help_intl'));
	readonly message = signal('');
	readonly fromName = signal('');
	readonly when = signal<'now' | 'date'>('now');
	readonly day = signal('');
	readonly time = signal('08:00');
	/** The first moment a card can still be set to go: the next quarter hour, India's time, also past midnight on an open page. */
	private readonly soonest = computed(() => nextQuarter(this.clock.now()));
	readonly firstDay = computed(() => this.soonest().day);
	/** On that first day the times begin at that moment; on any later one the whole day is open. */
	readonly firstTime = computed(() => (this.day() === this.firstDay() ? this.soonest().time : ''));
	/** The last day a card can be set to go, as the server's own rule has it. */
	readonly lastDay = computed(() => {
		const until = this.page()?.sendUntil;
		return until ? todayInIndia(new Date(until)) : '';
	});

	readonly busy = signal(false);
	/** Set once the shopper tried to add, so the fields say what they still need. */
	readonly tried = signal(false);
	readonly error = signal<string | null>(null);

	/** "₹5,000": an amount as the chips and the card write it. */
	money(amount: number | null): string {
		return amount === null ? '' : wholeMoney(amount, this.currency(), this.symbol());
	}

	/** "₹ 5,000.00": the price line, as the product page writes a price. */
	readonly priceLine = computed(() => {
		const amount = this.amount() ?? 0;
		return `${this.symbol()} ${amount.toLocaleString(this.currency() === 'INR' ? 'en-IN' : 'en-GB', {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		})}`;
	});

	/** "Valid for 12 months: until 7 Dec 2027" (the day a card bought today lasts until). */
	readonly validUntil = computed(() => {
		const page = this.page();
		return page ? shortDay(page.validUntil, this.locale, true) : '';
	});

	/** The designs' line: "Durga Puja · 2 of 4". */
	readonly designHint = computed(() => {
		const occasion = this.occasion();
		if (!occasion) return '';
		return this.transloco.translate('gc_design_hint', {
			occasion: occasion.name,
			n: this.designIndex() + 1,
			count: this.designs().length,
		});
	});

	/** A design's own name, else "Design 2". */
	designName(design: ShopGiftCardDesign, index: number): string {
		return design.name || this.transloco.translate('gc_design_n', { n: index + 1 });
	}

	/** What a screen reader hears for the card, and hears again when it changes. */
	readonly cardLabel = computed(() =>
		this.transloco.translate('gc_card_label', {
			occasion: this.occasion()?.name ?? this.transloco.translate('gc_plain'),
			amount: this.money(this.amount()),
			to: this.recipientName() || '—',
			from: this.fromName() || '—',
		}),
	);

	/** The card shows these until the buyer types (gift card face brief, owner 11 Dec 2026). */
	readonly sampleTo = 'Piya';
	readonly sampleFrom = 'Shinjan';

	/** The amount's problem in words, its figures written as money: "try ₹2,500 or ₹2,600", "from ₹500 to ₹50,000". */
	readonly amountWords = computed(() => {
		const problem = this.amountProblem();
		if (!problem) return '';
		// A problem is only found once the page has loaded.
		return this.transloco.translate(problem.key, this.moneyParams(problem.params, this.page() as ShopGiftCardPage));
	});

	private moneyParams(
		params: Record<string, string | number>,
		page: { minINR: number; maxINR: number },
	): Record<string, string> {
		const rate = this.perRupee();
		const ownMin = this.currency() === 'INR' ? page.minINR : Math.ceil((page.minINR * rate) / 100) * 100;
		const ownMax = this.currency() === 'INR' ? page.maxINR : Math.floor((page.maxINR * rate) / 100) * 100;
		const out: Record<string, string> = { min: this.money(ownMin), max: this.money(ownMax) };
		for (const name of ['below', 'above'] as const)
			if (params[name] !== undefined) out[name] = this.money(Number(params[name]));
		return out;
	}

	/** Why the card can't go into the bag yet, field by field (empty when it can). */
	readonly problems = computed(() => {
		const out: Record<string, string> = {};
		if (this.amountProblem()) out['amount'] = this.amountWords();
		if (this.delivery() === 'send') {
			if (!this.recipientName().trim()) out['name'] = this.transloco.translate('gc_name_needed');
			// The card itself always goes to their email address, never to a mobile number in its place.
			if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.contact().trim()))
				out['contact'] = this.transloco.translate('gc_contact_needed');
			const mobileProblem = this.mobileProblem();
			if (mobileProblem) out['mobile'] = this.transloco.translate(mobileProblem);
			if (this.when() === 'date') {
				const last = this.lastDay();
				if (!sendAtOf(this.day(), this.time())) out['when'] = this.transloco.translate('gc_when_needed');
				else if (this.day() < this.firstDay() || this.time() < this.firstTime())
					out['when'] = this.transloco.translate('gc_when_past');
				else if (last && this.day() > last)
					out['when'] = this.transloco.translate('gc_when_late', {
						last: shortDay(last, this.locale, true),
					});
			}
		}
		if (!this.design()) out['design'] = this.transloco.translate('gc_no_designs');
		return out;
	});
	readonly shownProblems = computed(() => (this.tried() ? this.problems() : {}));

	/**
	 * What is wrong with their mobile number, as a words key: none typed; with +91, not 10 digits starting 6–9; abroad, a
	 * length the country's numbers don't have (the address form's country data). The server checks it again.
	 */
	private mobileProblem(): string | null {
		const number = digitsOf(this.mobile());
		if (!number) return 'gc_mobile_needed';
		if (this.callingCode() === '91') return INDIAN_MOBILE.test(number) ? null : 'gc_mobile_india';
		// A code other than +91 is only ever picked from a row of the list.
		const lengths = (this.mobileRow() as CountryRow).mobileLengths;
		return lengths.length && !lengths.includes(number.length) ? 'gc_mobile_abroad' : null;
	}

	/** The choice as the bag takes it; null while something is missing. */
	readonly choice = computed<GiftCardChoice | null>(() => {
		const design = this.design();
		const amount = this.amount();
		if (!design || amount === null || Object.keys(this.problems()).length) return null;
		const send = this.delivery() === 'send';
		return {
			designId: design.id,
			amount,
			currency: this.currency(),
			delivery: this.delivery(),
			recipientName: this.recipientName().trim(),
			recipientContact: send ? this.contact().trim() : '',
			recipientMobile: send ? { countryCallingCode: this.callingCode(), number: digitsOf(this.mobile()) } : null,
			message: this.message().trim(),
			fromName: this.fromName().trim(),
			sendAt: send && this.when() === 'date' ? sendAtOf(this.day(), this.time()) : null,
		};
	});

	pickOccasion(id: string): void {
		this.occasionId.set(id);
	}

	pickAmount(value: number | 'other'): void {
		this.picked.set(value);
	}

	/** Other: whatever is typed; the box steps by 100. */
	typeAmount(value: string): void {
		const number = Number(value);
		this.typed.set(value.trim() === '' || !Number.isFinite(number) ? null : number);
	}

	/** Fills the date box with tomorrow the first time "On a date" is chosen, so it opens on a day to come. */
	pickWhen(when: 'now' | 'date'): void {
		this.when.set(when);
		if (when === 'date' && !this.day()) this.day.set(addDays(todayInIndia(new Date(this.clock.now())), 1));
	}

	/** Add to Cart (stays here, the bag opens) or Buy Now (straight to checkout). */
	async add(buyNow: boolean): Promise<void> {
		this.tried.set(true);
		const choice = this.choice();
		if (!choice || this.busy()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			await firstValueFrom(this.gateway.addToBag(choice));
			this.cart.getCartItems();
			if (buyNow) await this.router.navigate(['/checkout']);
			else this.cart.toggleSidebarCart(true);
		} catch (error) {
			const code = refusalCode(error, 'unknown');
			const key = `gc_refusal_${code}`;
			// The buttons show only once the page has loaded.
			const page = this.page() as ShopGiftCardPage;
			const words = this.transloco.translate(key, {
				...this.moneyParams(refusalParams(error), page),
				...refusedCountry(error, this.locale),
			});
			this.error.set(words === key ? this.transloco.translate('gc_refusal_unknown') : words);
		} finally {
			this.busy.set(false);
		}
	}
}
