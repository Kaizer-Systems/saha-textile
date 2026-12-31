import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	type CartGiftCard,
	type DateLimit,
	GIFT_CARD_BUYER_REFUND_DAYS,
	type GiftCardChoice,
	type GiftCardDesign,
	type GiftCardDesignWrite,
	type GiftCardOccasion,
	type GiftCardOccasionWrite,
	type GiftCardSeason,
	GiftCardSettings,
	type GiftCardSettingsWrite,
	type OrderGiftCard,
	type ShopGiftCardPage,
	isEmailContact,
} from '@saha-textile/contracts';
import {
	type GeoDataPort,
	type GiftCardDesignRepository,
	INDIAN_MOBILE,
	amountProblem,
	designLabel,
	hundredsAround,
	roundMoney,
	shopOccasions,
	soldCardExpiry,
	istDay,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { CountryOffer } from '../countries/country-offer';
import { CurrencyService } from '../currency/currency.service';
import { DateRulesService } from '../date-rules/date-rules.service';
import { GEO_DATA_PORT, GIFT_CARD_DESIGN_REPOSITORY } from '../infra/tokens';

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (amount: number): number => roundMoney(amount);

/** A name in the page's language, else English. */
const named = (name: Record<string, string>, locale: string): string => name[locale] || name['en'] || '';

/** A gift card on the bag line, priced: what the shop shows and the rupees the card will hold. */
export interface PricedGiftCard {
	view: CartGiftCard;
	amountINR: number;
	design: GiftCardDesign;
	occasion: GiftCardOccasion;
}

/**
 * The gift card product (brief "Gift cards", 7 Dec 2026; owner, the same day: occasions, then their designs): Settings ›
 * Gift cards, the occasions and the designs under each (its variations), the shop's gift card page, and the price of a
 * gift card in the bag. The canonical price is rupees: a card bought in another currency holds the rupee value of what
 * was typed at the day's rate, as every price does.
 */
@Injectable()
export class GiftCardCatalogueService {
	constructor(
		@Inject(GIFT_CARD_DESIGN_REPOSITORY) private readonly store: GiftCardDesignRepository,
		private readonly currency: CurrencyService,
		@Inject(GEO_DATA_PORT) private readonly geo: Pick<GeoDataPort, 'mobileLengths'>,
		@Inject(CountryOffer) private readonly countries: Pick<CountryOffer, 'refuseMobile'>,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check' | 'checkRange' | 'limits'>,
	) {}

	/* ------------------------------------------------------------------ settings */

	async settings(): Promise<GiftCardSettings> {
		return (await this.store.settings()) ?? GiftCardSettings.parse({});
	}

	async saveSettings(write: GiftCardSettingsWrite, by: string | null, now = new Date()): Promise<GiftCardSettings> {
		return this.store.saveSettings(
			GiftCardSettings.parse({
				...write,
				amountsINR: [...new Set(write.amountsINR)].sort((a, b) => a - b),
				updatedAt: now.toISOString(),
				updatedBy: by,
			}),
		);
	}

	/* ------------------------------------------------------------------ occasions and designs */

	listOccasions(): Promise<GiftCardOccasion[]> {
		return this.store.listOccasions();
	}

	async addOccasion(write: GiftCardOccasionWrite, now = new Date()): Promise<GiftCardOccasion> {
		await this.checkSeason(write.season, null, now);
		const at = now.toISOString();
		const position = (await this.store.listOccasions()).length;
		return this.store.insertOccasion({
			id: `gco_${randomUUID()}`,
			...write,
			position,
			createdAt: at,
			updatedAt: at,
		});
	}

	async updateOccasion(id: string, write: GiftCardOccasionWrite, now = new Date()): Promise<GiftCardOccasion> {
		const occasion = await this.occasion(id);
		await this.checkSeason(write.season, occasion.season, now);
		return this.store.saveOccasion({ ...occasion, ...write, updatedAt: now.toISOString() });
	}

	/**
	 * The two days of a season of one year, when the save changes them. One that comes back every year uses only their day
	 * and month, so any real day is right; made a season of one year, its days are new.
	 */
	private async checkSeason(next: GiftCardSeason | null, saved: GiftCardSeason | null, now: Date): Promise<void> {
		if (!next || next.everyYear) return;
		await this.dates.checkRange(
			{ from: 'occasionSeason.from', to: 'occasionSeason.to' },
			{ from: next.from, to: next.to },
			{
				person: null,
				now,
				saved: saved && !saved.everyYear ? saved : undefined,
				paths: { from: 'season.from', to: 'season.to' },
			},
		);
	}

	reorderOccasions(ids: readonly string[]): Promise<void> {
		return this.store.reorderOccasions(ids);
	}

	listDesigns(occasionId?: string): Promise<GiftCardDesign[]> {
		return this.store.list(occasionId);
	}

	async addDesign(write: GiftCardDesignWrite, now = new Date()): Promise<GiftCardDesign> {
		await this.occasion(write.occasionId);
		const at = now.toISOString();
		const position = (await this.store.list(write.occasionId)).length;
		return this.store.insert({
			id: `gcd_${randomUUID()}`,
			...write,
			position,
			art: null,
			history: [],
			createdAt: at,
			updatedAt: at,
		});
	}

	async updateDesign(id: string, write: GiftCardDesignWrite, now = new Date()): Promise<GiftCardDesign> {
		const design = await this.design(id);
		await this.occasion(write.occasionId);
		return this.store.save({ ...design, ...write, updatedAt: now.toISOString() });
	}

	reorderDesigns(ids: readonly string[]): Promise<void> {
		return this.store.reorder(ids);
	}

	async occasion(id: string): Promise<GiftCardOccasion> {
		const occasion = await this.store.getOccasion(id);
		if (!occasion)
			throw new NotFoundException(codedRefusal('gift_card_occasion_not_found', 'No such occasion', 'id'));
		return occasion;
	}

	async design(id: string): Promise<GiftCardDesign> {
		const design = await this.store.get(id);
		if (!design) throw new NotFoundException(codedRefusal('gift_card_design_not_found', 'No such design', 'id'));
		return design;
	}

	saveDesign(design: GiftCardDesign): Promise<GiftCardDesign> {
		return this.store.save(design);
	}

	/* ------------------------------------------------------------------ the shop */

	/**
	 * The gift card page: on sale or not, the amounts, the day a card bought today lasts until, the last moment one can be
	 * set to go, and the occasions in season first, each with its live designs that have their art.
	 */
	async shopPage(locale: string, now = new Date()): Promise<ShopGiftCardPage> {
		const today = istDay(now);
		const [settings, occasions, designs, sending] = await Promise.all([
			this.settings(),
			this.store.listOccasions(),
			this.store.list(),
			this.dates.limits('giftCard.sendAt', { person: null, now }),
		]);
		// A plan always has a last day (`DATE_MEANING_RULES`).
		const furthest = sending.last as DateLimit;
		const groups = shopOccasions(
			occasions,
			designs.map((design) => ({ ...design, hasArt: !!design.art })),
			today,
		);
		return {
			onSale: settings.sellOnWebsite,
			amountsINR: settings.amountsINR,
			minINR: settings.minINR,
			maxINR: settings.maxINR,
			validityMonths: settings.validityMonths,
			validUntil: soldCardExpiry(today, settings.validityMonths),
			sendUntil: furthest.on,
			sendWithinDays: furthest.ahead?.count ?? null,
			buyerRefundDays: GIFT_CARD_BUYER_REFUND_DAYS,
			occasions: groups.map(({ occasion, inSeason, designs: own }) => ({
				id: occasion.id,
				name: named(occasion.name, locale),
				kind: occasion.kind,
				inSeason,
				designs: own.map((design) => ({
					id: design.id,
					name: named(design.name, locale),
					textTone: design.textTone,
					wordsSide: design.wordsSide,
					// Only designs with their art reach the shop (`shopOccasions`).
					sizes: (design.art as NonNullable<GiftCardDesign['art']>).sizes,
				})),
			})),
		};
	}

	/**
	 * A gift card in the bag, checked and priced: sent to an email address and a mobile number, on sale, a live design
	 * with its art under a live occasion, a multiple of 100 in its currency, and the rupees it holds within the settings'
	 * range. Refused with the shop's own words' codes; `gift_card_hundreds` carries the hundreds either side.
	 */
	async price(choice: GiftCardChoice, locale: string, now = new Date()): Promise<PricedGiftCard> {
		// The card always goes by email (owner, 22–23 Dec 2026). The bag line's contract refuses a mobile number in its
		// place already; a bag line kept from 7 to 22 Dec 2026 may still hold one, and is refused here so it can't be paid
		// for and never arrive.
		if (choice.delivery === 'send' && !isEmailContact(choice.recipientContact))
			throw new BadRequestException(
				codedRefusal('gift_card_recipient_contact_needed', 'Type their email address', 'recipientContact'),
			);
		if (choice.delivery === 'send') await this.checkMobile(choice.recipientMobile);
		const settings = await this.settings();
		// "On a date": a moment still to come (India time, chosen in the shop), and no further ahead than gift cards may be
		// sent. Judged again at the checkout, so a card kept in the bag goes by the day of the order.
		if (choice.delivery === 'send' && choice.sendAt)
			await this.dates.check('giftCard.sendAt', choice.sendAt, { person: null, now, path: 'sendAt' });
		if (!settings.sellOnWebsite)
			throw new BadRequestException(
				codedRefusal('gift_card_not_on_sale', 'Gift cards are not on sale', 'giftCard'),
			);
		const design = await this.store.get(choice.designId);
		const occasion = design ? await this.store.getOccasion(design.occasionId) : null;
		if (!design || !occasion || !design.live || !occasion.live || !design.art)
			throw new BadRequestException(
				codedRefusal('gift_card_design_unavailable', 'That design is not available', 'designId'),
			);
		const amountINR = await this.rupeesOf(choice.amount, choice.currency);
		const problem = amountProblem(choice.amount, amountINR, settings);
		if (problem) {
			const [below, above] = hundredsAround(choice.amount);
			throw new BadRequestException(
				codedRefusal(problem, 'That amount is not offered', 'amount', {
					below,
					above,
					minINR: settings.minINR,
					maxINR: settings.maxINR,
				}),
			);
		}
		const occasionName = named(occasion.name, locale);
		return {
			amountINR,
			design,
			occasion,
			view: {
				designId: design.id,
				occasionId: occasion.id,
				designName: designLabel(occasionName, named(design.name, locale)),
				textTone: design.textTone,
				wordsSide: design.wordsSide,
				amount: choice.amount,
				currency: choice.currency,
				amountINR,
				delivery: choice.delivery,
				recipientName: choice.recipientName,
				recipientContact: choice.recipientContact,
				recipientMobile: choice.delivery === 'send' ? choice.recipientMobile : null,
				fromName: choice.fromName,
				message: choice.message,
				sendAt: choice.sendAt,
			},
		};
	}

	/**
	 * Owner, 23 Dec 2026 (templates brief question h): a card sent to someone needs their mobile number too. With +91 it is
	 * 10 digits starting 6–9 (the order SMS' test); another code takes the lengths its country's numbers have (the address
	 * book's data), and a code the data doesn't know is let through, as the address book does. A bag line kept from before
	 * has none, so its card is chosen again before payment.
	 */
	private async checkMobile(mobile: GiftCardChoice['recipientMobile'] | undefined): Promise<void> {
		if (!mobile)
			throw new BadRequestException(
				codedRefusal('gift_card_recipient_mobile_needed', 'Type their mobile number', 'recipientMobile'),
			);
		await this.countries.refuseMobile(`+${mobile.countryCallingCode}${mobile.number}`, 'recipientMobile');
		if (mobile.countryCallingCode === '91') {
			if (!INDIAN_MOBILE.test(mobile.number))
				throw new BadRequestException(
					codedRefusal(
						'gift_card_recipient_mobile_india',
						'Type a 10-digit Indian mobile number',
						'recipientMobile',
					),
				);
			return;
		}
		const lengths = await this.geo.mobileLengths(mobile.countryCallingCode);
		if (lengths && !lengths.includes(mobile.number.length))
			throw new BadRequestException(
				codedRefusal(
					'gift_card_recipient_mobile_abroad',
					'That number doesn’t fit its country',
					'recipientMobile',
				),
			);
	}

	/**
	 * The card an order line becomes at checkout: what the buyer chose, frozen with the design's current art version and
	 * its name in every language, the rupees it holds, and the recipient's email address and mobile number.
	 */
	async orderCard(lineId: string, choice: GiftCardChoice): Promise<OrderGiftCard> {
		// `price` refuses a card sent to anything but an email address, or without a mobile number that fits.
		const priced = await this.price(choice, 'en');
		const send = choice.delivery === 'send';
		const email = send ? choice.recipientContact.trim() : null;
		const mobile = send ? choice.recipientMobile : null;
		const languages = new Set([...Object.keys(priced.occasion.name), ...Object.keys(priced.design.name)]);
		return {
			lineId,
			designId: priced.design.id,
			occasionId: priced.occasion.id,
			designVersion: (priced.design.art as NonNullable<GiftCardDesign['art']>).version,
			designName: Object.fromEntries(
				[...languages].map((code) => [
					code,
					designLabel(named(priced.occasion.name, code), priced.design.name[code] ?? ''),
				]),
			),
			textTone: priced.design.textTone,
			wordsSide: priced.design.wordsSide,
			amountINR: priced.amountINR,
			currency: choice.currency,
			amount: choice.amount,
			delivery: choice.delivery,
			recipientName: choice.recipientName,
			recipientEmail: email,
			// E.164, as the SMS takes it. Kept as issued on purpose: what the buyer typed is frozen on the order and copied
			// onto the card when it is issued, never refreshed.
			recipientMobile: mobile ? `+${mobile.countryCallingCode}${mobile.number}` : null,
			message: choice.message,
			fromName: choice.fromName,
			sendAt: send ? choice.sendAt : null,
			cardId: null,
			issuedAt: null,
			refundedAt: null,
		};
	}

	/**
	 * The rupees a typed amount holds at today's rate (the shop's own prices' rate, with the PayPal mark-up), to the paisa,
	 * chosen so that converting it back gives exactly what was typed.
	 */
	async rupeesOf(amount: number, currency: string): Promise<number> {
		if (currency === 'INR') return amount;
		const rate = await this.currency.convert(0, currency).catch(() => {
			throw new BadRequestException(codedRefusal('currency_unknown', 'That currency is not on sale', 'currency'));
		});
		const perRupee = rate.rateFromINR * (1 + rate.markupPercent / 100);
		// Where a paisa is worth less than a cent of the other currency, the smallest rupee figure that rounds to the typed
		// amount converts back to it exactly; otherwise (a currency worth less than a rupee) the nearest paisa.
		return perRupee < 1 ? Math.ceil(((amount - 0.005) / perRupee) * 100 - 1e-9) / 100 : round2(amount / perRupee);
	}
}
