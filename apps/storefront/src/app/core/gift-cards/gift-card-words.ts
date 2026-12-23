import { codeAsTyped, daysApart, formatCode, hundredsAround, indianDay } from '@saha-textile/core-domain/gift-cards';

import { refusalCode } from '@core/auth/refusal-code';
import { intlLocale } from '@core/i18n/locale';

import type {
	CartGiftCard,
	CheckoutGiftCardDraw,
	GiftCardArtSize,
	GiftCardEntry,
	ShopGiftCardLot,
	ShopOrderView,
} from '@saha-textile/contracts';

/**
 * The gift card's words and figures on the shop (brief "Gift cards", approved 7 Dec 2026): money as the pictures write it,
 * the amounts offered in the shop's currency, the hundreds rule, the send moment in India time, and the day chips.
 */

/** "₹5,000", "$100": a whole amount with its sign, Indian grouping for rupees. */
export function wholeMoney(amount: number, currency = 'INR', symbol = '₹'): string {
	const grouping = currency === 'INR' ? 'en-IN' : 'en-GB';
	return `${symbol}${Math.round(amount).toLocaleString(grouping)}`;
}

/** "₹3,200.00": rupees with paise, as the checkout's gift card step and the statement write them. */
export function rupees2(amount: number): string {
	return `₹${Math.abs(amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "+ ₹1,200.00" in, "− ₹3,000.00" out (a true minus sign). */
export function signedRupees2(amount: number): string {
	return `${amount < 0 ? '−' : '+'} ${rupees2(amount)}`;
}

/**
 * The chips: the settings' rupee amounts on a rupee shop; in another currency, the first four whole hundreds of it whose
 * rupee value lies between the settings' from and to (owner, 7 Dec 2026: hundreds in every currency).
 */
export function amountChips(
	page: { amountsINR: readonly number[]; minINR: number; maxINR: number },
	currency: string,
	perRupee: number,
): number[] {
	if (currency === 'INR') return [...page.amountsINR];
	const first = Math.max(100, Math.ceil((page.minINR * perRupee) / 100) * 100);
	const last = Math.floor((page.maxINR * perRupee) / 100) * 100;
	const chips: number[] = [];
	for (let amount = first; amount <= last && chips.length < 4; amount += 100) chips.push(amount);
	return chips;
}

/** Why a typed amount can't be a card, as the page says it, with its figures; null when it can. */
export function amountProblemOf(
	amount: number | null,
	currency: string,
	perRupee: number,
	page: { minINR: number; maxINR: number },
): { key: string; params: Record<string, string> } | null {
	if (amount === null || !Number.isFinite(amount) || amount <= 0) return { key: 'gc_amount_needed', params: {} };
	if (!Number.isInteger(amount) || amount % 100 !== 0) {
		const [below, above] = hundredsAround(amount);
		return { key: 'gc_amount_hundreds', params: { below: String(below), above: String(above) } };
	}
	const inr = currency === 'INR' ? amount : amount / perRupee;
	if (inr < page.minINR || inr > page.maxINR) return { key: 'gc_amount_range', params: {} };
	return null;
}

/** The moment a card goes, from the day and time typed (India time); null when either is missing. */
export function sendAtOf(day: string, time: string): string | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time)) return null;
	return new Date(`${day}T${time}:00+05:30`).toISOString();
}

/** A day as the chips write it: "10 Jan", or with its year "10 Jan 2027", in the page's language. */
export function shortDay(day: string, locale: string, withYear = false): string {
	return new Intl.DateTimeFormat(locale === 'en' ? 'en-IN' : intlLocale(locale), {
		day: 'numeric',
		month: locale === 'bn' ? 'long' : 'short',
		...(withYear ? { year: 'numeric' } : {}),
		timeZone: 'UTC',
	}).format(new Date(`${day}T00:00:00Z`));
}

/** "Dec 2027": a card's last month, as its code band writes it, in the page's language. */
export function monthYear(day: string, locale: string): string {
	return new Intl.DateTimeFormat(locale === 'en' ? 'en-IN' : intlLocale(locale), {
		month: locale === 'bn' ? 'long' : 'short',
		year: 'numeric',
		timeZone: 'UTC',
	}).format(new Date(`${day.slice(0, 10)}T00:00:00Z`));
}

/** "10 Jan, 8:00 am": a send moment in India time, for the bag line. */
export function sendMoment(at: string, locale: string): string {
	return new Intl.DateTimeFormat(locale === 'en' ? 'en-IN' : intlLocale(locale), {
		day: 'numeric',
		month: locale === 'bn' ? 'long' : 'short',
		timeZone: 'Asia/Kolkata',
	}).format(new Date(at));
}

/** Whole days from today (India) to a lot's last day. */
export function daysLeft(day: string, now: Date = new Date()): number {
	return daysApart(indianDay(now), day);
}

/** Today in India, for the date box's earliest day. */
export const todayInIndia = (now: Date = new Date()): string => indianDay(now);

/** The art's best size of a format for a width, else the next larger, else the largest. */
export function artUrl(sizes: readonly GiftCardArtSize[], format: GiftCardArtSize['format'], width: number): string {
	const own = sizes.filter((size) => size.format === format).sort((a, b) => a.width - b.width);
	return (own.find((size) => size.width >= width) ?? own[own.length - 1])?.url ?? '';
}

/** The srcset of one format: "url 256w, url 512w, …". */
export function artSrcset(sizes: readonly GiftCardArtSize[], format: GiftCardArtSize['format']): string {
	return sizes
		.filter((size) => size.format === format)
		.sort((a, b) => a.width - b.width)
		.map((size) => `${size.url} ${size.width}w`)
		.join(', ');
}

/** Which bag line a card reads: sent on a date, sent once paid for, or given by the buyer. */
export function bagLineKey(card: Pick<CartGiftCard, 'delivery' | 'sendAt'>): string {
	if (card.delivery === 'self') return 'gc_bag_line_self';
	return card.sendAt ? 'gc_bag_line_date' : 'gc_bag_line_now';
}

/** The bag line's words: "Gift card · ₹5,000 for Riya, sends 21 Oct" and "Durga Puja design". */
export function bagLineParams(
	card: Pick<CartGiftCard, 'amount' | 'currency' | 'recipientName' | 'sendAt' | 'designName'>,
	symbol: string,
	locale: string,
) {
	return {
		amount: wholeMoney(card.amount, card.currency, card.currency === 'INR' ? '₹' : symbol),
		name: card.recipientName,
		when: card.sendAt ? sendMoment(card.sendAt, locale) : '',
		design: card.designName,
	};
}

/** The figures a refusal carries (`issues[0].params`), e.g. the hundreds either side or when adding opens again. */
export function refusalParams(error: unknown): Record<string, string | number> {
	const body = (error as { error?: { error?: { issues?: { params?: unknown }[] } } } | null)?.error?.error;
	const params = body?.issues?.find((issue) => typeof issue.params === 'object' && issue.params !== null)?.params;
	return (params as Record<string, string | number> | undefined) ?? {};
}

/**
 * The code box as it is typed: capitals, grouped in fours with dashes (core `codeAsTyped`), except while deleting,
 * where the dash a full group adds would put back what was just removed.
 */
export function typedCode(value: string, deleting: boolean): string {
	return deleting ? formatCode(value.toUpperCase().replace(/[^A-Z0-9]/g, '')) : codeAsTyped(value);
}

/** "10:45 am": a moment's time in India, for "Try again after 10:45 am". */
export function clockTime(at: string, locale: string): string {
	return new Intl.DateTimeFormat(locale === 'en' ? 'en-IN' : intlLocale(locale), {
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'Asia/Kolkata',
	}).format(new Date(at));
}

/** A day chip's look and words: amber "expires", green "usable until", grey once a lot can no longer pay. */
export interface DayChip {
	tone: '' | 'ok' | 'gone';
	key: string;
	params: Record<string, string | number>;
}

/** The chip on a lot in My gift cards: "expires 10 Jan 2027", "usable until 5 Apr 2027", "used up", "expired", "stopped". */
export function lotChip(lot: Pick<ShopGiftCardLot, 'kind' | 'state' | 'expiresOn'>, locale: string): DayChip {
	const day = shortDay(lot.expiresOn, locale, true);
	if (lot.state === 'used_up') return { tone: 'gone', key: 'gc_chip_used_up', params: {} };
	if (lot.state === 'expired') return { tone: 'gone', key: 'gc_chip_expired', params: { day } };
	if (lot.state === 'blocked') return { tone: 'gone', key: 'gc_chip_stopped', params: {} };
	if (lot.kind === 'refund') return { tone: 'ok', key: 'gc_chip_usable_until', params: { day } };
	return { tone: '', key: 'gc_chip_expires', params: { day } };
}

/** The chip on a card the checkout draws from: "expires 10 Jan, in 34 days", or a refund's "usable until 5 Apr". */
export function drawChip(draw: Pick<CheckoutGiftCardDraw, 'kind' | 'expiresOn'>, locale: string, now?: Date): DayChip {
	const day = shortDay(draw.expiresOn, locale);
	if (draw.kind === 'refund') return { tone: 'ok', key: 'gc_chip_usable_until', params: { day } };
	return { tone: '', key: 'gc_chip_expires_in', params: { day, days: daysLeft(draw.expiresOn, now) } };
}

/** A statement row's amount: an added card's balance comes in; every other row as it moved (the server's rule). */
export const statementAmount = (entry: Pick<GiftCardEntry, 'kind' | 'amountINR' | 'cardBalanceINR'>): number =>
	entry.kind === 'added' ? entry.cardBalanceINR : entry.amountINR;

/** Translates a key with its figures (Transloco's translate, passed in so these helpers stay plain functions). */
export type Translate = (key: string, params?: Record<string, string | number>) => string;

/** A refused code in plain words ("That code doesn't work…"); adding paused says until when. */
export function addRefusalWords(translate: Translate, error: unknown, locale: string): string {
	const code = refusalCode(error, 'unknown');
	const params = refusalParams(error);
	const until = typeof params['until'] === 'string' ? clockTime(params['until'], locale) : '';
	const key = `gc_add_${code}`;
	const words = translate(key, { until });
	return words === key ? translate('gc_add_unknown') : words;
}

/** "£", "$", "₹": a currency's sign, for amounts written whole. */
export function currencySign(currency: string): string {
	return new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: 0 })
		.format(0)
		.replace(/[\d\s.,]/g, '');
}

/**
 * An order's gift cards in words (brief "Gift cards", the order page): what the balance paid ("Gift card balance
 * ₹3,000 · cards ending 7Q4R"), what refunds gave back and until when, and the cards bought on it.
 */
export function orderGiftWords(
	order: Pick<ShopOrderView, 'currency' | 'giftCards' | 'giftCardPaid' | 'giftCardBack'>,
	locale: string,
) {
	return {
		paid: (order.giftCardPaid ?? []).map((row) => ({
			amount: wholeMoney(row.amountINR),
			cards: row.last4s.join(', '),
		})),
		back: (order.giftCardBack ?? []).map((row) => ({
			amount: wholeMoney(row.amountINR),
			day: shortDay(row.until, locale, true),
		})),
		bought: (order.giftCards ?? []).map((card) => ({
			key: bagLineKey(card),
			params: bagLineParams({ ...card, currency: order.currency }, currencySign(order.currency), locale),
			refunded: card.refunded,
		})),
	};
}
