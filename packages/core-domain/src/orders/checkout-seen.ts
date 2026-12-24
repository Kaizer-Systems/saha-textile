/**
 * "What the shopper saw": everything a shop order is made from, as one comparable text.
 *
 * The checkout page shows a bag, addresses, a currency, coupons, a delivery charge, what the wallet and the gift card
 * balance take, and a total. Pay must make the order from exactly those, so the server works this text out when it
 * prices the page and again, from the live bag, when Pay is pressed. A difference means something changed while the
 * page was open (a price, a coupon, the rate, a line added in another tab, a saved address edited): nothing is
 * charged and the page shows the new figures.
 *
 * The same text, with the buyer's business details, is what tells one order from another: two presses of Pay for the
 * same bag, addresses, currency and figures are the same order, however many tabs or servers took them.
 *
 * Rules of the text:
 * - money is whole minor units (paise, cents), never a decimal, so one amount never reads two ways;
 * - object keys are written in sorted order and absent values are left out, so the order fields were built in never
 *   matters;
 * - only what the order keeps is in it. How many pieces are left, pictures and words on the page are not: they may
 *   change without the order changing.
 */

/** One address as the order will keep it. */
export interface CheckoutSeenAddress {
	fullName: string;
	line1: string;
	line2?: string | null;
	landmark?: string | null;
	city: string;
	state?: string | null;
	subdivisionCode?: string | null;
	gstStateCode?: string | null;
	postalCode: string;
	country: string;
	mobile?: { countryCallingCode: string; number: string } | null;
	altMobile?: { countryCallingCode: string; number: string } | null;
}

/** One line of the bag as the order will keep it. Amounts in rupees are the canonical prices. */
export interface CheckoutSeenLine {
	lineId: string;
	productId: string;
	variationId: string | null;
	quantity: number;
	unitPriceINR: number;
	lineTotalINR: number;
	/** The line's price in the order's currency. */
	lineTotal: number;
	couponINR: number;
	options: readonly { code: string; value: string; priceDeltaINR: number }[];
	measurements: readonly { code: string; value: number; unit: string }[];
	/** A set's pieces and free items: what each is and how many. */
	parts: readonly { productId: string; variationId: string | null; quantity: number }[];
	madeToOrder: boolean;
	/** A gift card line: what is bought and who it goes to. */
	giftCard: {
		designId: string;
		amount: number;
		currency: string;
		delivery: string;
		recipientName: string;
		recipientContact: string;
		recipientMobile: { countryCallingCode: string; number: string } | null;
		message: string;
		fromName: string;
		sendAt: string | null;
	} | null;
}

export interface CheckoutSeenFacts {
	customerId: string;
	currency: string;
	lines: readonly CheckoutSeenLine[];
	coupons: readonly { code: string; amountINR: number; deliveryAmountINR: number }[];
	shipping: { chargeINR: number; charge: number; zone: string };
	/** The grand total, in rupees and in the order's currency. */
	totalINR: number;
	total: number;
	wallet: { takesINR: number; takes: number };
	giftCards: { takesINR: number; takes: number };
	delivery: CheckoutSeenAddress;
	billing: CheckoutSeenAddress;
	billingSameAsDelivery: boolean;
	addressInIndia: CheckoutSeenAddress | null;
	/** Which address the invoice takes (`billing`, `delivery`, `addressInIndia`, `none`). */
	invoiceSource: string;
}

/** The buyer's business details as typed at Pay; all null for a personal order. */
export interface CheckoutSeenBuyer {
	businessName: string | null;
	gstin: string | null;
	taxId: string | null;
}

/** What the shopper chooses on the checkout, as Pay sends it or as an order keeps it. */
export interface CheckoutChoices {
	currency: string;
	couponCodes: readonly string[];
	delivery: CheckoutSeenAddress;
	/** Null when it is the delivery address. */
	billing: CheckoutSeenAddress | null;
	/** Its country is always the home country. */
	addressInIndia: Omit<CheckoutSeenAddress, 'country'> | null;
	/** Whether the wallet and the gift card balance pay their share. */
	wallet: boolean;
	giftCards: boolean;
}

/** Whole minor units. The amounts handed in are already rounded to two places, so this only removes the decimal. */
const minor = (amount: number): number => Math.round(amount * 100);

const text = (value: string | null | undefined): string => (value ?? '').trim();

const phone = (value: { countryCallingCode: string; number: string } | null | undefined) =>
	value ? `+${value.countryCallingCode} ${value.number}` : '';

function addressParts(address: CheckoutSeenAddress): Record<string, string> {
	return {
		fullName: text(address.fullName),
		line1: text(address.line1),
		line2: text(address.line2),
		landmark: text(address.landmark),
		city: text(address.city),
		state: text(address.state),
		subdivisionCode: text(address.subdivisionCode),
		gstStateCode: text(address.gstStateCode),
		postalCode: text(address.postalCode),
		country: text(address.country).toUpperCase(),
		mobile: phone(address.mobile),
		altMobile: phone(address.altMobile),
	};
}

/** JSON with every object's keys in sorted order: the same facts always give the same text. */
function sortedJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(sortedJson).join(',')}]`;
	if (value !== null && typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, held]) => held !== undefined)
			// Two keys of one object are never equal.
			.sort(([a], [b]) => (a < b ? -1 : 1));
		return `{${entries.map(([key, held]) => `${JSON.stringify(key)}:${sortedJson(held)}`).join(',')}}`;
	}
	return JSON.stringify(value);
}

/**
 * The text of what the shopper saw. Lines keep the bag's own order (it is the order the page lists them in); coupons
 * are sorted by code, because the order they were typed in changes nothing.
 */
export function checkoutSeenText(facts: CheckoutSeenFacts): string {
	return sortedJson({
		customerId: facts.customerId,
		currency: facts.currency.trim().toUpperCase(),
		lines: facts.lines.map((line) => ({
			lineId: line.lineId,
			productId: line.productId,
			variationId: line.variationId,
			quantity: line.quantity,
			unitPrice: minor(line.unitPriceINR),
			lineTotalINR: minor(line.lineTotalINR),
			lineTotal: minor(line.lineTotal),
			coupon: minor(line.couponINR),
			options: line.options.map((option) => ({
				code: option.code,
				value: option.value,
				price: minor(option.priceDeltaINR),
			})),
			measurements: line.measurements.map((field) => ({
				code: field.code,
				value: field.value,
				unit: field.unit,
			})),
			parts: line.parts.map((part) => ({
				productId: part.productId,
				variationId: part.variationId,
				quantity: part.quantity,
			})),
			madeToOrder: line.madeToOrder,
			giftCard: line.giftCard
				? {
						designId: line.giftCard.designId,
						amount: minor(line.giftCard.amount),
						currency: line.giftCard.currency.toUpperCase(),
						delivery: line.giftCard.delivery,
						recipientName: text(line.giftCard.recipientName),
						recipientContact: text(line.giftCard.recipientContact),
						recipientMobile: phone(line.giftCard.recipientMobile),
						message: text(line.giftCard.message),
						fromName: text(line.giftCard.fromName),
						sendAt: line.giftCard.sendAt,
					}
				: null,
		})),
		coupons: [...facts.coupons]
			.map((coupon) => ({
				code: coupon.code.trim().toUpperCase(),
				amount: minor(coupon.amountINR),
				delivery: minor(coupon.deliveryAmountINR),
			}))
			.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
		shipping: {
			chargeINR: minor(facts.shipping.chargeINR),
			charge: minor(facts.shipping.charge),
			zone: facts.shipping.zone,
		},
		totalINR: minor(facts.totalINR),
		total: minor(facts.total),
		wallet: { takesINR: minor(facts.wallet.takesINR), takes: minor(facts.wallet.takes) },
		giftCards: { takesINR: minor(facts.giftCards.takesINR), takes: minor(facts.giftCards.takes) },
		delivery: addressParts(facts.delivery),
		billing: addressParts(facts.billing),
		billingSameAsDelivery: facts.billingSameAsDelivery,
		addressInIndia: facts.addressInIndia ? addressParts(facts.addressInIndia) : null,
		invoiceSource: facts.invoiceSource,
	});
}

/**
 * The text that tells one shop order from another: the customer, what they saw (the value the page was given, as it
 * came back with Pay) and the business details typed at Pay. The business details are no part of what was seen (they
 * change no price and the page is priced without them), but an order for a business is not the order for a person.
 */
export function checkoutOrderKeyText(customerId: string, seen: string, buyer: CheckoutSeenBuyer): string {
	return sortedJson({
		customerId,
		seen,
		buyer: {
			businessName: text(buyer.businessName),
			gstin: text(buyer.gstin).toUpperCase(),
			taxId: text(buyer.taxId),
		},
	});
}

/**
 * The shopper's own choices as one comparable text. A choice made after the page's price came (another address, a coupon,
 * a currency, a balance ticked off) is not in what they saw yet, so an order found by what they saw is theirs only when
 * its choices read the same as the request's.
 */
export function checkoutChoicesText(choices: CheckoutChoices): string {
	return sortedJson({
		currency: choices.currency.trim().toUpperCase(),
		coupons: [...new Set(choices.couponCodes.map((code) => code.trim().toUpperCase()))].sort(),
		delivery: addressParts(choices.delivery),
		billing: choices.billing ? addressParts(choices.billing) : null,
		addressInIndia: choices.addressInIndia ? addressParts({ ...choices.addressInIndia, country: '' }) : null,
		wallet: choices.wallet,
		giftCards: choices.giftCards,
	});
}
