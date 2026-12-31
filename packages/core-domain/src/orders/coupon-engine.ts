import type {
	AppliedCoupon,
	AppliedCouponLine,
	CouponFields,
	CouponLineReason,
	CouponRefusal,
} from '@saha-textile/contracts';

import { endMoment } from '../days/days';
import { roundMoney } from '../pricing/money';
import { coversCategory } from './category-scope';

/**
 * The coupon engine (`DEC-PROMO-STACK`, OD4 option A with the stacking switch; brief cp02–cp07,
 * shop12–shop13). Pure: the server hands it priced lines and the buyer's facts.
 *
 * Pricing order on the server: base price → the lowest sale price (automatic offers never stack) →
 * coupons → delivery. Coupons:
 * - one per order, unless every applied coupon combines;
 * - order of use: % off, then ₹ off, then free delivery; each on what is left, never below ₹0;
 * - pieces already on sale are left out unless the coupon includes them;
 * - pieces and their stitching only, never delivery (free delivery is its own kind);
 * - a coupon for categories covers the products filed directly in them, and those in a category under them only while
 *   its sub-categories are included;
 * - zone-priced lines take a coupon only when its "Usable on zone prices" switch is on (owner, 2026-11-20;
 *   off by default).
 */

/** To the paisa, half away from zero (owner's money rule, 19 Dec 2026). */
const round2 = (amount: number): number => roundMoney(amount);

export interface CouponLine {
	lineId: string;
	productId: string;
	/** Each of the product's categories with its parents, the category itself first. */
	categoryPaths: ReadonlyArray<readonly string[]>;
	/** The product's tags when the order is priced. */
	tagIds: readonly string[];
	/** Line total in rupees after the sale price, before coupons (pieces and stitching). */
	amountINR: number;
	onSale: boolean;
	/** Priced by a business zone (not RETAIL). */
	zonePriced: boolean;
	/** A set (bundle) line: its coupon share is spread over its pieces. */
	isSet?: boolean;
}

export interface CouponContext {
	channel: 'shop' | 'admin';
	now: string;
	buyer:
		| {
				kind: 'person';
				customerId: string | null;
				isFirstOrder: boolean;
				/**
				 * The customer's own offer switches, read live from the consent record when the code is applied and again
				 * at Pay (consent brief, approved 23 Dec 2026). Absent only in the builder's "Try it", which has no
				 * customer and so skips the "only for customers who get our offers" check.
				 */
				offers?: { email: boolean; sms: boolean };
		  }
		| { kind: 'business'; businessId: string };
	/** Uses so far, from the coupon's records. */
	usesByThisBuyer: number;
	usesInAll: number;
	deliveryINR: number;
}

export interface CouponDefinition extends Omit<CouponFields, 'newsletterWelcome' | 'onlyForOffersBy'> {
	id: string;
	enabled: boolean;
	/** Absent on a coupon saved before 23 Dec 2026: not the welcome coupon. */
	newsletterWelcome?: boolean;
	/** Absent on a coupon saved before 23 Dec 2026: no limit. */
	onlyForOffersBy?: CouponFields['onlyForOffersBy'];
}

/**
 * "Only for customers who get our offers by" (the owner's idea, 23 Dec 2026): with a tick, the buyer must be a person
 * whose switch for a ticked channel is on; both ticked, either one is enough (a code sent by email and by SMS reached
 * people on either list). A business has no switches. The builder's "Try it" (no customer) skips the check.
 */
function offersRefusal(coupon: CouponDefinition, ctx: CouponContext): CouponRefusal | null {
	const limit = coupon.onlyForOffersBy;
	if (!limit || (!limit.email && !limit.sms)) return null;
	if (ctx.buyer.kind !== 'person') return 'needsOffers';
	const offers = ctx.buyer.offers;
	if (!offers) return null;
	return (limit.email && offers.email) || (limit.sms && offers.sms) ? null : 'needsOffers';
}

/**
 * The welcome coupon on offer now (consent brief, approved 23 Dec 2026): "Offered" means all four: the coupon has the
 * welcome mark, it is switched on, `now` is inside its dates, and it is not used up. One check serves the confirmation
 * email (its coupon line) and the confirmed page (its coupon card).
 */
export function welcomeCouponOnOffer(coupon: (CouponDefinition & { usedCount?: number }) | null, now: string): boolean {
	if (!coupon?.newsletterWelcome || !coupon.enabled) return false;
	if (coupon.validFrom && now < coupon.validFrom) return false;
	if (coupon.validUntil && new Date(now) >= endMoment(coupon.validUntil)) return false;
	return coupon.totalUses === null || (coupon.usedCount ?? 0) < coupon.totalUses;
}

/** Whether a coupon can be used at all on this order, before any line is looked at. */
export function couponRefusal(coupon: CouponDefinition, ctx: CouponContext): CouponRefusal | null {
	if (!coupon.enabled) return 'off';
	if (coupon.validFrom && ctx.now < coupon.validFrom) return 'notStarted';
	if (coupon.validUntil && new Date(ctx.now) >= endMoment(coupon.validUntil)) return 'expired';
	if (!coupon.channels[ctx.channel]) return 'wrongChannel';
	const audience = coupon.audience;
	if (audience.kind === 'firstOrder') {
		if (ctx.buyer.kind !== 'person' || !ctx.buyer.isFirstOrder) return 'firstOrderOnly';
	} else if (audience.kind === 'customers') {
		if (
			ctx.buyer.kind !== 'person' ||
			!ctx.buyer.customerId ||
			!audience.customerIds.includes(ctx.buyer.customerId)
		) {
			return 'notForThisBuyer';
		}
	} else if (audience.kind === 'businesses') {
		if (ctx.buyer.kind !== 'business' || !audience.businessIds.includes(ctx.buyer.businessId))
			return 'notForThisBuyer';
	}
	// After the coupon's other "who" rules and before its use limits (the brief's order of refusals).
	const offers = offersRefusal(coupon, ctx);
	if (offers) return offers;
	if (coupon.usesPerCustomer !== null && ctx.usesByThisBuyer >= coupon.usesPerCustomer) return 'usedUpForCustomer';
	if (coupon.totalUses !== null && ctx.usesInAll >= coupon.totalUses) return 'usedUp';
	return null;
}

/** Why one line does or doesn't take a coupon (excluded, not in scope, on sale, zone line). */
export function couponLineReason(coupon: CouponDefinition, line: CouponLine): CouponLineReason {
	if (coupon.excludedProductIds.includes(line.productId)) return 'excluded';
	// The sets switch wins over the scope: off leaves every set out, whatever category it sits in.
	if (line.isSet && coupon.includeSets === false) return 'setLeftOut';
	const scope = coupon.scope;
	if (scope.kind === 'products' && !scope.productIds.includes(line.productId)) return 'notInScope';
	if (scope.kind === 'categories' && !coversCategory(scope, line.categoryPaths)) return 'notInScope';
	if (scope.kind === 'tags' && !line.tagIds.some((id) => scope.tagIds.includes(id))) return 'notInScope';
	if (line.onSale && !coupon.includeSaleItems) return 'onSale';
	if (line.zonePriced && !coupon.usableOnZonePrices) return 'zoneLineNotAllowed';
	return 'applied';
}

const KIND_ORDER: Readonly<Record<CouponFields['kind'], number>> = { percentOff: 0, amountOff: 1, freeDelivery: 2 };

export interface CouponRun {
	applied: AppliedCoupon[];
	refused: Array<{ code: string; refusal: CouponRefusal }>;
	/** What is left on each line after every coupon, in rupees. */
	remainingByLine: Record<string, number>;
	deliveryLeftINR: number;
}

/**
 * Applies coupons in the OD4 order. `contexts` holds each coupon's own use counts. A coupon that
 * doesn't combine is refused when another coupon is already on the order (the first typed wins),
 * and a combining coupon is refused next to one that doesn't.
 */
export function applyCoupons(
	coupons: readonly CouponDefinition[],
	lines: readonly CouponLine[],
	contexts: ReadonlyMap<string, CouponContext>,
): CouponRun {
	const remaining = new Map(lines.map((line) => [line.lineId, line.amountINR]));
	// Every line is in `remaining` from here on.
	const leftOn = (lineId: string): number => remaining.get(lineId) as number;
	const refused: CouponRun['refused'] = [];
	const accepted: CouponDefinition[] = [];
	for (const coupon of coupons) {
		const ctx = contexts.get(coupon.id);
		if (!ctx) {
			refused.push({ code: coupon.code, refusal: 'unknown' });
			continue;
		}
		if (accepted.some((other) => other.id === coupon.id)) {
			refused.push({ code: coupon.code, refusal: 'alreadyApplied' });
			continue;
		}
		const refusal = couponRefusal(coupon, ctx);
		if (refusal) {
			refused.push({ code: coupon.code, refusal });
			continue;
		}
		if (accepted.length > 0 && (!coupon.combines || accepted.some((other) => !other.combines))) {
			refused.push({ code: coupon.code, refusal: 'doesNotCombine' });
			continue;
		}
		accepted.push(coupon);
	}
	const ordered = [...accepted].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
	const applied: AppliedCoupon[] = [];
	let deliveryLeft = contexts.values().next().value?.deliveryINR ?? 0;
	for (const coupon of ordered) {
		const reasons = lines.map((line) => ({ line, reason: couponLineReason(coupon, line) }));
		const eligible = reasons.filter((row) => row.reason === 'applied');
		const eligibleTotal = round2(eligible.reduce((sum, row) => sum + leftOn(row.line.lineId), 0));
		if (eligibleTotal < coupon.minOrderINR && coupon.kind !== 'freeDelivery') {
			refused.push({ code: coupon.code, refusal: 'belowMinimum' });
			continue;
		}
		if (coupon.kind === 'freeDelivery') {
			const goods = round2(lines.reduce((sum, line) => sum + leftOn(line.lineId), 0));
			if (goods < coupon.minOrderINR) {
				refused.push({ code: coupon.code, refusal: 'belowMinimum' });
				continue;
			}
			const off = round2(deliveryLeft);
			deliveryLeft = 0;
			applied.push({
				couponId: coupon.id,
				code: coupon.code,
				kind: coupon.kind,
				amountINR: 0,
				deliveryAmountINR: off,
				lines: reasons.map(({ line }) => ({ lineId: line.lineId, reason: 'applied', amountINR: 0 })),
				combines: coupon.combines,
				value: coupon.value,
			});
			continue;
		}
		if (eligibleTotal <= 0) {
			refused.push({ code: coupon.code, refusal: 'nothingEligible' });
			continue;
		}
		let total =
			coupon.kind === 'percentOff'
				? round2((eligibleTotal * coupon.value) / 100)
				: Math.min(coupon.value, eligibleTotal);
		if (coupon.kind === 'percentOff' && coupon.capINR !== null) total = Math.min(total, coupon.capINR);
		total = round2(Math.min(total, eligibleTotal));
		// Share the money across eligible lines by what is left on each; the last line takes the rounding.
		const shares: AppliedCouponLine[] = [];
		let given = 0;
		eligible.forEach((row, index) => {
			const left = leftOn(row.line.lineId);
			const share =
				index === eligible.length - 1 ? round2(total - given) : round2((total * left) / eligibleTotal);
			const amount = Math.min(share, left);
			given = round2(given + amount);
			remaining.set(row.line.lineId, round2(left - amount));
			shares.push({ lineId: row.line.lineId, reason: amount > 0 ? 'applied' : 'nothingLeft', amountINR: amount });
		});
		for (const row of reasons) {
			if (row.reason !== 'applied') shares.push({ lineId: row.line.lineId, reason: row.reason, amountINR: 0 });
		}
		applied.push({
			couponId: coupon.id,
			code: coupon.code,
			kind: coupon.kind,
			amountINR: given,
			deliveryAmountINR: 0,
			lines: lines.map((line) => shares.find((share) => share.lineId === line.lineId) as AppliedCouponLine),
			combines: coupon.combines,
			value: coupon.value,
		});
	}
	return { applied, refused, remainingByLine: Object.fromEntries(remaining), deliveryLeftINR: round2(deliveryLeft) };
}
