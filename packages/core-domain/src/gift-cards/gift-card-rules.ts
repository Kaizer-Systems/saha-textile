import type {
	AdminGiftCardFilter,
	ChartTemplateLedger,
	GiftCard,
	GiftCardDraw,
	GiftCardLot,
	GiftCardLotWhy,
	GiftCardPromoBack,
	GiftCardRefundLot,
	GiftCardStatus,
	OrderGiftCard,
	Order,
	OrderLine,
	OrderPayment,
	ReportPreviewRow,
	StatementCheck,
} from '@saha-textile/contracts';

import { rolesOf } from '../ledger/roles';
import { wholeRupeesDown } from '../orders/whole-rupees';
import type { ReportBooks } from '../templates/report-rules';
import { addDays, daysBetween, istDay } from '../days/days';

/**
 * Gift card rules (brief "Gift cards", approved 7 Dec 2026; owner, REQUEST.md messages 9–11): pure. The API asks them
 * which lots a payment draws, what date a refund's lot gets, what lapses and who is reminded, and what the books post.
 */

const paise = (rupees: number): number => Math.round(rupees * 100);
const rupees = (p: number): number => p / 100;

/** The refund grace: 90 days, given once per amount (owner, message 11). */
export const REFUND_GRACE_DAYS = 90;
/** Reminders go out 30 and 7 days before a lot lapses. */
export const REMINDER_DAYS: readonly number[] = [30, 7];
/** "Expiring soon" on the admin list and the account: within 30 days. */
export const EXPIRING_SOON_DAYS = 30;
/** Decision 3 (a): a buyer's money back within 7 days of the card going out, only while nobody has added it. */
export const BUYER_REFUND_DAYS = 7;

/* ------------------------------------------------------------------ spending */

/** A lot can be spent on a day: money left, not past its last day, and its card not blocked. */
export function spendable(lot: Pick<GiftCardLot, 'leftINR' | 'expiresOn'>, today: string): boolean {
	return paise(lot.leftINR) > 0 && lot.expiresOn >= today;
}

/** Soonest expiry first, then the oldest (added first, then made first). */
export function drawOrder<T extends Pick<GiftCardLot, 'expiresOn' | 'addedOn' | 'createdAt'>>(lots: readonly T[]): T[] {
	return [...lots].sort(
		(a, b) =>
			a.expiresOn.localeCompare(b.expiresOn) ||
			a.addedOn.localeCompare(b.addedOn) ||
			a.createdAt.localeCompare(b.createdAt),
	);
}

/**
 * What an order never paid gives back to its lots: the draws of its gift card payments still received, and what is left
 * of the promotional money taken off its price (a cancel may have given some of that back as a new lot already).
 */
export function drawsToReturn(
	order: Pick<Order, 'giftCardDiscounts'>,
	payments: readonly Pick<OrderPayment, 'method' | 'state' | 'giftCardDraws'>[],
): GiftCardDraw[] {
	return [
		...payments
			.filter((payment) => payment.method === 'giftCard' && payment.state === 'received')
			.flatMap((payment) => payment.giftCardDraws ?? []),
		...(order.giftCardDiscounts ?? [])
			.map((draw) => ({ ...draw, amountINR: rupees(paise(draw.amountINR) - paise(draw.refundedINR)) }))
			.filter((draw) => draw.amountINR > 0),
	];
}

/** The lots as they would stand with these draws given back to them. */
export function lotsWithReturned(
	lots: readonly GiftCardLot[],
	draws: readonly Pick<GiftCardDraw, 'lotId' | 'amountINR'>[],
): GiftCardLot[] {
	const back = new Map<string, number>();
	for (const draw of draws) back.set(draw.lotId, (back.get(draw.lotId) ?? 0) + paise(draw.amountINR));
	return lots.map((lot) => ({ ...lot, leftINR: rupees(paise(lot.leftINR) + (back.get(lot.id) ?? 0)) }));
}

/** What can be spent today, in rupees. */
export function spendableINR(lots: readonly Pick<GiftCardLot, 'leftINR' | 'expiresOn'>[], today: string): number {
	return rupees(lots.filter((lot) => spendable(lot, today)).reduce((sum, lot) => sum + paise(lot.leftINR), 0));
}

export interface LotDraw {
	lot: GiftCardLot;
	paise: number;
}

/** The lots in the order they are drawn, each taking what it can of what is still due. */
function drawInOrder(lots: readonly GiftCardLot[], duePaise: number, today: string, promoCapPaise: number): LotDraw[] {
	const draws: LotDraw[] = [];
	let due = Math.max(0, duePaise);
	let promo = Math.max(0, promoCapPaise);
	for (const lot of drawOrder(lots.filter((candidate) => spendable(candidate, today)))) {
		if (due <= 0) break;
		const cap = lot.kind === 'promotional' ? Math.min(due, promo) : due;
		const take = Math.min(cap, paise(lot.leftINR));
		if (take <= 0) continue;
		draws.push({ lot, paise: take });
		due -= take;
		if (lot.kind === 'promotional') promo -= take;
	}
	return draws;
}

const drawn = (draws: readonly LotDraw[], promotional: boolean): number =>
	draws
		.filter((draw) => (draw.lot.kind === 'promotional') === promotional)
		.reduce((sum, draw) => sum + draw.paise, 0);

/**
 * The lots a payment of up to `duePaise` draws, soonest expiry first, then the oldest. Promotional lots are a discount
 * on the goods (never on delivery or a gift card), so together they draw no more than `promoCapPaise`.
 *
 * The whole-rupee rule (owner, 19 Dec 2026: a balance pays whole rupees, so what is left for the gateway is a whole
 * rupee). Promotional money is a discount, so it is taken in whole rupees: the order's total after it stays whole.
 * Sold money that cannot cover what is left is taken in whole rupees too; when it covers it, it takes exactly that.
 * The paise not taken stay on their lots.
 */
export function drawLots(
	lots: readonly GiftCardLot[],
	duePaise: number,
	today: string,
	promoCapPaise = duePaise,
): LotDraw[] {
	const first = drawInOrder(lots, duePaise, today, promoCapPaise);
	// The promotional share in whole rupees: drawn again under that cap, so sold lots take up what it leaves.
	const draws = drawInOrder(lots, duePaise, today, wholeRupeesDown(drawn(first, true)));
	const sold = drawn(draws, false);
	const covers = drawn(draws, true) + sold >= Math.max(0, duePaise);
	let over = covers ? 0 : sold - wholeRupeesDown(sold);
	// The paise come off the last sold lots drawn (the latest to expire), which keep them.
	for (let index = draws.length - 1; index >= 0 && over > 0; index -= 1) {
		const draw = draws[index] as LotDraw;
		if (draw.lot.kind === 'promotional') continue;
		const off = Math.min(over, draw.paise);
		draws[index] = { ...draw, paise: draw.paise - off };
		over -= off;
	}
	return draws.filter((draw) => draw.paise > 0);
}

/** The draws as a payment keeps them. */
export function paymentDraws(draws: readonly LotDraw[], last4Of: (cardId: string) => string): GiftCardDraw[] {
	return draws.map(({ lot, paise: amount }) => ({
		lotId: lot.id,
		cardId: lot.cardId,
		last4: last4Of(lot.cardId),
		lotKind: lot.kind,
		amountINR: rupees(amount),
		expiresOn: lot.expiresOn,
		refundedINR: 0,
	}));
}

/**
 * A promotional share is a discount on the goods: spread over the lines in proportion to what each still costs after
 * coupons, to the paisa (largest remainder), so the invoice shows it line by line.
 */
export function spreadDiscount(
	lines: readonly { lineId: string; netPaise: number }[],
	totalPaise: number,
): Map<string, number> {
	const out = new Map<string, number>();
	const base = lines.reduce((sum, line) => sum + Math.max(0, line.netPaise), 0);
	if (base <= 0 || totalPaise <= 0) return out;
	const share = Math.min(totalPaise, base);
	const rows = lines.map((line) => {
		const exact = (share * Math.max(0, line.netPaise)) / base;
		return { lineId: line.lineId, floor: Math.floor(exact), rest: exact - Math.floor(exact) };
	});
	let left = share - rows.reduce((sum, row) => sum + row.floor, 0);
	for (const row of [...rows].sort((a, b) => b.rest - a.rest)) {
		if (left <= 0) break;
		row.floor += 1;
		left -= 1;
	}
	for (const row of rows) if (row.floor > 0) out.set(row.lineId, row.floor);
	return out;
}

/* ------------------------------------------------------------------ refunds */

/**
 * The date of a refund's lot, given back from one draw: a loaded card's money gets max(the lot's own date, the refund day +
 * 90 days); money that came from a refund lot keeps that lot's date (the grace is given once per amount). Promotional
 * money (B10-PROMO, owner 22 Dec 2026) is never money: it comes back as promotional balance until the promotion's own
 * date, the date of the lot it was drawn from, never a fresh one and never a grace.
 */
export function refundLotDate(
	draw: Pick<GiftCardDraw, 'lotKind' | 'expiresOn'>,
	refundDay: string,
): { until: string; why: GiftCardLotWhy } {
	if (draw.lotKind === 'promotional') return { until: draw.expiresOn, why: { rule: 'promotional' } };
	if (draw.lotKind === 'refund')
		return { until: draw.expiresOn, why: { rule: 'once', lotExpiresOn: draw.expiresOn } };
	const grace = addDays(refundDay, REFUND_GRACE_DAYS);
	return grace > draw.expiresOn
		? { until: grace, why: { rule: 'grace', cardExpiresOn: draw.expiresOn, days: REFUND_GRACE_DAYS } }
		: { until: draw.expiresOn, why: { rule: 'card_date', cardExpiresOn: draw.expiresOn } };
}

export interface RefundShare {
	draw: GiftCardDraw;
	paise: number;
}

/** The latest expiry first: the kindest to the shopper. */
const latestFirst = <T extends Pick<GiftCardDraw, 'expiresOn'>>(draws: readonly T[]): T[] =>
	[...draws].sort((a, b) => b.expiresOn.localeCompare(a.expiresOn));

/**
 * How a gift card refund of `refundPaise` spreads over the payment's draws: the money draws first, the latest expiry
 * first (the kindest to the shopper), each up to what it paid less what came back before; then the promotional draws the
 * same way (B10-PROMO, owner 22 Dec 2026), whose share comes back as promotional balance, never as money.
 */
export function refundShares(draws: readonly GiftCardDraw[], refundPaise: number): RefundShare[] {
	let left = Math.max(0, refundPaise);
	const shares: RefundShare[] = [];
	const order = [
		...latestFirst(draws.filter((draw) => draw.lotKind !== 'promotional')),
		...latestFirst(draws.filter((draw) => draw.lotKind === 'promotional')),
	];
	for (const draw of order) {
		if (left <= 0) break;
		const room = paise(draw.amountINR) - paise(draw.refundedINR);
		const take = Math.min(room, left);
		if (take <= 0) continue;
		shares.push({ draw, paise: take });
		left -= take;
	}
	return shares;
}

/** One share of a gift card refund with the lot it makes, or (B10-PROMO) a promotion already ended that makes none. */
export interface RefundBack extends RefundShare {
	until: string;
	why: GiftCardLotWhy;
	/** A promotional share whose promotion's date passed before the refund day: nothing usable comes back. */
	ended: boolean;
}

/**
 * B10-PROMO: whether a promotional share can come back on a day. Its lot would be usable only until the promotion's own
 * date, so once that date has passed nothing usable can be put back (the owner's rule allows no fresh date).
 */
export function promotionEnded(draw: Pick<GiftCardDraw, 'lotKind' | 'expiresOn'>, day: string): boolean {
	return draw.lotKind === 'promotional' && draw.expiresOn < day;
}

/** Each share of a gift card refund with its new lot's date and why, and whether its promotion has ended. */
export function refundBacks(draws: readonly GiftCardDraw[], refundPaise: number, refundDay: string): RefundBack[] {
	return refundShares(draws, refundPaise).map((share) => ({
		...share,
		...refundLotDate(share.draw, refundDay),
		ended: promotionEnded(share.draw, refundDay),
	}));
}

/**
 * Where a gift card payment's refund of `refundPaise` comes back, before it is made (brief "Gift cards" A3): new lots on
 * the cards it was drawn from, the latest expiry first, each with its date and why. The refund popups show these. A
 * promotional share whose promotion has ended makes no lot, so it is not among them.
 */
export function refundPreviewLots(
	draws: readonly GiftCardDraw[],
	refundPaise: number,
	refundDay: string,
): GiftCardRefundLot[] {
	return refundBacks(draws, refundPaise, refundDay)
		.filter((back) => !back.ended)
		.map((back) => ({
			cardId: back.draw.cardId,
			last4: back.draw.last4,
			paidINR: back.draw.amountINR,
			backINR: rupees(back.paise),
			until: back.until,
			why: back.why,
		}));
}

/* ------------------------------------------------------------------ promotional money on a cancel (B10-PROMO) */

/** What of an order's promotional money is still out: each draw's amount less what came back before, in paise. */
export function promoLeftPaise(draws: readonly Pick<GiftCardDraw, 'amountINR' | 'refundedINR'>[] | undefined): number {
	return (draws ?? []).reduce((sum, draw) => sum + paise(draw.amountINR) - paise(draw.refundedINR), 0);
}

/**
 * The promotional share of pieces that carry `valuePaise` of it, as `promoMeasure` measures them. Checkout spread the
 * promotional money over the goods in proportion to what each line cost after its coupons (`spreadDiscount`), and a cancel
 * shrinks a line's money alike, so what is still out stands to what the lines still carry (`carryingPaise`) in the same
 * proportion as it did at checkout: the pieces' share is that proportion of theirs, to the paisa, never more than is out;
 * the last pieces take all of it. Pieces it paid nothing of give nothing.
 */
export function promoShareOf(input: { leftPaise: number; carryingPaise: number; valuePaise: number }): number {
	const left = Math.max(0, input.leftPaise);
	if (input.valuePaise <= 0) return 0;
	if (input.valuePaise >= input.carryingPaise) return left;
	return Math.min(left, Math.round((left * input.valuePaise) / input.carryingPaise));
}

/** Whether the order's lines say what promotional money paid of each (`promoINR`); those placed before that don't. */
export function linesCarryPromo(lines: readonly Pick<OrderLine, 'promoINR'>[]): boolean {
	return lines.some((line) => line.promoINR !== undefined);
}

/**
 * What pieces of an order's lines carry of its promotional money, and what all its lines still carry, for
 * `promoShareOf`: what it paid of each line (`promoINR`), the pieces at that line's part per piece. An order placed
 * before its lines said so is measured by what they cost the buyer, which the money was spread by: each line's total
 * less its coupon share (the promotional share is part of it), or, with nothing left to pay, the lines' own totals.
 */
export function promoMeasure(
	lines: readonly Pick<OrderLine, 'lineId' | 'quantity' | 'lineTotalINR' | 'couponINR' | 'promoINR'>[],
	pieces: readonly { lineId: string; quantity: number }[],
): { valuePaise: number; carryingPaise: number } {
	const paidOf = (line: (typeof lines)[number]) => Math.max(0, paise(line.lineTotalINR) - paise(line.couponINR));
	const paid = lines.reduce((sum, line) => sum + paidOf(line), 0);
	const measure = linesCarryPromo(lines)
		? (line: (typeof lines)[number]) => paise(line.promoINR ?? 0)
		: paid > 0
			? paidOf
			: (line: (typeof lines)[number]) => Math.max(0, paise(line.lineTotalINR));
	let value = 0;
	for (const piece of pieces) {
		const line = lines.find((row) => row.lineId === piece.lineId);
		if (line) value += Math.round((measure(line) * piece.quantity) / line.quantity);
	}
	return { valuePaise: value, carryingPaise: lines.reduce((sum, line) => sum + measure(line), 0) };
}

/** Give-backs whose pieces stay on the order's lines: credited on a note, or left out by a stock-out note. */
const STAYING: ReadonlySet<string> = new Set(['credit_note', 'pieces_left_out']);

/**
 * What the order's lines still carry of its promotional money, for `promoShareOf`: what they carry now
 * (`promoMeasure`), less the pieces whose promotional share already came back while they stay on the lines (returned on
 * a refunded credit note, or left out by a stock-out note). Cancelled pieces leave the lines with their share; once their
 * credit note is undone that share is out again, for no piece on the lines, so what they carried counts again: the pieces
 * still on the order never get it.
 */
export function promoCarryingPaise(order: Pick<Order, 'lines' | 'promoBacks'>): number {
	const valueOf = (counts: (back: GiftCardPromoBack) => boolean) =>
		(order.promoBacks ?? []).filter(counts).reduce((sum, back) => sum + paise(back.valueINR), 0);
	const credited = valueOf((back) => !back.undoneAt && STAYING.has(back.reason));
	const offTheLines = valueOf((back) => !!back.undoneAt && back.reason === 'pieces_cancelled');
	return Math.max(0, promoMeasure(order.lines, []).carryingPaise + offTheLines - credited);
}

/**
 * The promotional share of pieces credited again after a debit note undid their first credit note. What the buyer had
 * spent by then stayed with them (`kept`), so it counts towards the pieces' share and only the rest goes back now. The
 * share is worked out as if none of it had gone back before.
 */
export function promoShareAgain(
	input: { leftPaise: number; carryingPaise: number; valuePaise: number },
	kept: readonly Pick<GiftCardPromoBack, 'amountINR' | 'valueINR'>[],
): { sharePaise: number; valuePaise: number } {
	const had = kept.reduce((sum, back) => sum + paise(back.amountINR), 0);
	const value = kept.reduce((sum, back) => sum + paise(back.valueINR), 0);
	const all = promoShareOf({
		...input,
		leftPaise: input.leftPaise + had,
		carryingPaise: input.carryingPaise + value,
	});
	return { sharePaise: Math.max(0, all - had), valuePaise: Math.max(0, input.valuePaise - value) };
}

/**
 * A give-back once `takenPaise` of it went off its card again: that part undone on `at`, the rest still standing with the
 * holder who had spent it, each with its part of what the pieces cost.
 */
export function promoBackTaken(back: GiftCardPromoBack, takenPaise: number, at: string): GiftCardPromoBack[] {
	const all = paise(back.amountINR);
	if (takenPaise >= all) return [{ ...back, undoneAt: at }];
	if (takenPaise <= 0) return [back];
	const value = Math.round((paise(back.valueINR) * takenPaise) / all);
	return [
		{ ...back, amountINR: rupees(takenPaise), valueINR: rupees(value), undoneAt: at },
		{ ...back, amountINR: rupees(all - takenPaise), valueINR: rupees(paise(back.valueINR) - value) },
	];
}

/** B10-PROMO: the pieces stock-out notes left out of an order's lines (never supplied), for `promoMeasure`. */
export function leftOutPieces(
	lines: readonly Pick<OrderLine, 'lineId' | 'leftOut'>[],
): { lineId: string; quantity: number }[] {
	return lines.flatMap((line) =>
		(line.leftOut ?? []).map((piece) => ({ lineId: line.lineId ?? '', quantity: piece.quantity })),
	);
}

/**
 * How a promotional give-back of `sharePaise` spreads over the order's promotional draws, the latest expiry first (the
 * same order a refund uses), each up to what it drew less what came back before. Each part goes back as a promotional
 * lot until its draw's own date, or is ended when that date has passed on `day`.
 */
export function promoBackShares(
	draws: readonly GiftCardDraw[],
	sharePaise: number,
	day: string,
): { draw: GiftCardDraw; paise: number; ended: boolean }[] {
	return refundShares(
		draws.filter((draw) => draw.lotKind === 'promotional'),
		sharePaise,
	).map((share) => ({ ...share, ended: promotionEnded(share.draw, day) }));
}

/**
 * Where each received gift card payment's money would come back if refunded in full on `refundDay`, by payment id: what
 * Cancel and refund shows as the gift card share's new date and why before the refund is made (brief "Gift cards" A3).
 */
export function giftCardRefundPreviews(
	payments: readonly OrderPayment[],
	refundDay: string,
): Record<string, GiftCardRefundLot[]> {
	return Object.fromEntries(
		payments
			.filter((p) => refundsToGiftCard(p) && p.state === 'received')
			.map((p) => [p.id, refundPreviewLots(p.giftCardDraws ?? [], paise(p.amountINR), refundDay)]),
	);
}

/** What a gift card payment can still give back. */
export function refundableINR(payment: Pick<OrderPayment, 'giftCardDraws'>): number {
	return rupees(
		(payment.giftCardDraws ?? [])
			.filter((draw) => draw.lotKind !== 'promotional')
			.reduce((sum, draw) => sum + paise(draw.amountINR) - paise(draw.refundedINR), 0),
	);
}

/* ------------------------------------------------------------------ lapses and reminders */

/** Lots whose last day has passed with money left: they lapse into income, booked on their last day. */
export function lapsing(lots: readonly GiftCardLot[], today: string): GiftCardLot[] {
	return lots.filter((lot) => paise(lot.leftINR) > 0 && lot.expiresOn < today);
}

/** The lapses grouped by their last day: one journal a day. */
export function lapsesByDay(lots: readonly GiftCardLot[]): { day: string; lots: GiftCardLot[]; paise: number }[] {
	const days = new Map<string, GiftCardLot[]>();
	for (const lot of lots) days.set(lot.expiresOn, [...(days.get(lot.expiresOn) ?? []), lot]);
	return [...days.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([day, group]) => ({
			day,
			lots: group,
			paise: group.filter((lot) => lot.kind !== 'promotional').reduce((sum, lot) => sum + paise(lot.leftINR), 0),
		}));
}

/** One reminder of a day: how many days before, and the last days of the lots it is for. */
export interface ReminderRound {
	days: number;
	from: string;
	to: string;
}

/**
 * The reminders of a day, each with the last days of the lots it is for: the 30-day one for lots that end 8 to 30 days
 * from now, the 7-day one for lots that end within 7. So a reminder whose day was missed (the server was down, the send
 * failed) still goes on a later day, until the next one takes its place or the lot ends.
 */
export function reminderRounds(today: string): ReminderRound[] {
	return REMINDER_DAYS.map((days, index) => {
		const next = REMINDER_DAYS[index + 1];
		return { days, from: addDays(today, next === undefined ? 0 : next + 1), to: addDays(today, days) };
	});
}

/**
 * The reminder a lot is due on a day, once each; null when none. A lot that came to the account after a reminder's own
 * day (a card added 20 days before it ends) skips that one: its holder has just been told the date.
 */
export function reminderDue(
	lot: Pick<GiftCardLot, 'customerId' | 'leftINR' | 'expiresOn' | 'addedOn' | 'reminded'>,
	today: string,
	addedAt: string | null,
): number | null {
	if (!lot.customerId || paise(lot.leftINR) <= 0) return null;
	const round = reminderRounds(today).find(({ from, to }) => from <= lot.expiresOn && lot.expiresOn <= to);
	if (!round || lot.reminded.includes(round.days)) return null;
	const own = addDays(lot.expiresOn, -round.days);
	const here = addedAt ? istDay(new Date(addedAt)) : lot.addedOn;
	return own >= lot.addedOn && own >= here ? round.days : null;
}

/** The days the reminders go out for a lot. */
export function reminderDays(expiresOn: string): string[] {
	return REMINDER_DAYS.map((days) => addDays(expiresOn, -days));
}

/* ------------------------------------------------------------------ a card's state */

export interface CardFacts {
	card: Pick<GiftCard, 'kind' | 'blocked' | 'refundedAt' | 'heldBy' | 'sentAt' | 'sendAt' | 'delivery'>;
	lots: readonly Pick<GiftCardLot, 'leftINR' | 'expiresOn' | 'lapsedOn' | 'amountINR'>[];
}

/** What a card's chip says, worked out from the card and its lots on a day (and, for a card to send, the instant). */
export function cardStatus({ card, lots }: CardFacts, today: string, at = `${today}T00:00:00.000Z`): GiftCardStatus {
	if (card.refundedAt) return 'refunded';
	if (card.blocked) return 'blocked';
	const open = lots.some((lot) => spendable(lot, today));
	if (!card.heldBy) {
		if (!open) return 'expired';
		return card.kind === 'sold' && card.delivery === 'send' && !card.sentAt && card.sendAt && card.sendAt > at
			? 'scheduled'
			: 'not_added';
	}
	if (open) return 'active';
	return lots.some((lot) => lot.lapsedOn || paise(lot.leftINR) > 0) ? 'expired' : 'used_up';
}

/** The money left on a card's lots. */
export function cardLeftINR(lots: readonly Pick<GiftCardLot, 'leftINR'>[]): number {
	return rupees(lots.reduce((sum, lot) => sum + paise(lot.leftINR), 0));
}

/** The soonest last day among the lots still open, else the card's own. */
export function cardExpiresOn(card: Pick<GiftCard, 'expiresOn'>, lots: readonly GiftCardLot[], today: string): string {
	return drawOrder(lots.filter((lot) => spendable(lot, today)))[0]?.expiresOn ?? card.expiresOn;
}

/** Whether a card with money left lapses within 30 days. */
export function expiringSoon(lots: readonly GiftCardLot[], today: string): boolean {
	return lots.some((lot) => spendable(lot, today) && daysBetween(today, lot.expiresOn) <= EXPIRING_SOON_DAYS);
}

/** Whether a card falls under an admin list's filter. */
export function matchesFilter(status: GiftCardStatus, soon: boolean, filter: AdminGiftCardFilter): boolean {
	if (filter === 'all') return true;
	if (filter === 'expiring_soon') return soon && status === 'active';
	if (filter === 'not_added') return status === 'not_added' || status === 'scheduled';
	if (filter === 'expired') return status === 'expired';
	return status === filter;
}

/** What says whether a bought card still has to go to the person it is for. */
type SendingFacts = Pick<GiftCard, 'kind' | 'delivery' | 'recipientEmail' | 'sentAt' | 'refundedAt'>;

/**
 * NA-21: a bought card that hasn't gone yet to the person it is for: on its day, or as soon as its email goes. One
 * stopped before it went is still owed. A card for the buyer to give went to the buyer when it was made, and one with
 * no email address (7–22 Dec 2026) can never go.
 */
export function cardStillToSend(card: SendingFacts): boolean {
	return (
		card.kind === 'sold' && card.delivery === 'send' && !!card.recipientEmail && !card.sentAt && !card.refundedAt
	);
}

/**
 * NA-21: what an order of gift cards alone becomes, there being nothing to ship: `delivered` once nothing of it is
 * left to send, `cancelled` when every card's money went back before that, null while a card still has to go.
 */
export function giftCardOrderEnd(cards: readonly SendingFacts[]): 'delivered' | 'cancelled' | null {
	if (cards.some(cardStillToSend)) return null;
	return cards.some((card) => !card.refundedAt) ? 'delivered' : 'cancelled';
}

/**
 * Decision 3 (a): a sold card's buyer may have the money back while nobody has added it: until it goes to the person it
 * is for, and for 7 days after (NA-21: a card for a later day would else run out of days before anyone saw it). A card
 * for the buyer to give counts from the day it was sent to them.
 */
export function buyerRefundAllowed(
	card: SendingFacts & Pick<GiftCard, 'heldBy' | 'blocked' | 'createdAt' | 'orderId'>,
	now: Date,
): boolean {
	if (card.kind !== 'sold' || card.heldBy || card.blocked || card.refundedAt || !card.orderId) return false;
	if (cardStillToSend(card)) return true;
	return now.getTime() - Date.parse(card.sentAt ?? card.createdAt) <= BUYER_REFUND_DAYS * 86_400_000;
}

/**
 * A-74 (lead's decision, 23 Dec 2026): what becomes of a bought gift card when its order is cancelled. A card nobody
 * has added and none of whose money has been spent is undone and its money goes back with the order's refund, whatever
 * its age (the buyer's own 7 days are for a refund they ask for on a live order, `buyerRefundAllowed`). A card someone
 * has added, or with any of its money gone, stays with its holder: the cancelled order stays worth that card and its
 * money is not refunded. A card already given back is not given back twice; only a sold card has a sale to undo.
 * A blocked card nobody has added is undone too: no one holds it, and its order is gone.
 */
export function giftCardUndoneOnCancel(
	card: Pick<GiftCard, 'kind' | 'heldBy' | 'refundedAt' | 'orderId' | 'amountINR' | 'leftINR'>,
): boolean {
	if (card.kind !== 'sold' || !card.orderId || card.refundedAt || card.heldBy) return false;
	return paise(card.leftINR) >= paise(card.amountINR);
}

/* ------------------------------------------------------------------ adding a code */

/** 5 wrong codes in an hour make adding wait 15 minutes from the fifth. */
export function addingPausedUntil(
	wrongAt: readonly string[],
	now: Date,
	rule = { allowed: 5, windowMinutes: 60, pauseMinutes: 15 },
): Date | null {
	const since = now.getTime() - rule.windowMinutes * 60_000;
	const recent = wrongAt
		.map((at) => Date.parse(at))
		.filter((at) => at > since)
		.sort((a, b) => a - b);
	if (recent.length < rule.allowed) return null;
	const until = (recent[recent.length - 1] as number) + rule.pauseMinutes * 60_000;
	return until > now.getTime() ? new Date(until) : null;
}

/* ------------------------------------------------------------------ the order */

/** What an order's gift cards come to, less any given back to the buyer. */
export function orderGiftCardsINR(
	cards: readonly Pick<OrderGiftCard, 'amountINR' | 'refundedAt'>[] | undefined,
): number {
	return rupees(
		(cards ?? []).filter((card) => !card.refundedAt).reduce((sum, card) => sum + paise(card.amountINR), 0),
	);
}

/* ------------------------------------------------------------------ books */

/** CH-COMMON v12 (brief "Gift cards", 7 Dec 2026): money owed on cards, and what lapsed into income. */
export const GIFT_CARDS_OUTSTANDING_LEDGER_NAME = 'Gift cards outstanding';
export const GIFT_CARDS_LAPSED_LEDGER_NAME = 'Gift cards lapsed';

export const GIFT_CARD_LEDGERS: ChartTemplateLedger[] = [
	{
		key: 'gift_cards_outstanding',
		name: GIFT_CARDS_OUTSTANDING_LEDGER_NAME,
		groupKey: 'current_liabilities',
		handPosting: false,
		roles: ['gift_cards_outstanding'],
		ruleSetCode: null,
		source: '',
	},
	{
		key: 'gift_cards_lapsed',
		name: GIFT_CARDS_LAPSED_LEDGER_NAME,
		groupKey: 'indirect_incomes',
		handPosting: false,
		roles: ['gift_cards_lapsed'],
		ruleSetCode: null,
		source: '',
	},
];

type Ref = { role: string } | { id: string };
export interface GiftCardPostingRow {
	ledger: Ref;
	debitPaise?: number;
	creditPaise?: number;
}

/**
 * Selling a card: its money moves from the order's customer advance (where the receipt put it) to Gift cards outstanding,
 * with no GST (a voucher is no supply until it is used).
 */
export function giftCardSalePosting(amountINR: number, outstanding: Ref): GiftCardPostingRow[] {
	return [
		{ ledger: { role: 'customer_advances' }, debitPaise: paise(amountINR) },
		{ ledger: outstanding, creditPaise: paise(amountINR) },
	];
}

/** A sold card given back to its buyer within 7 days: the sale undone, the money back to the customer advance. */
export function giftCardSaleUndonePosting(amountINR: number, outstanding: Ref): GiftCardPostingRow[] {
	return [
		{ ledger: outstanding, debitPaise: paise(amountINR) },
		{ ledger: { role: 'customer_advances' }, creditPaise: paise(amountINR) },
	];
}

/** Unused lots on their last day: Gift cards outstanding to Gift cards lapsed (other income), one journal a day. */
export function giftCardLapsePosting(amountPaise: number, outstanding: Ref, lapsed: Ref): GiftCardPostingRow[] {
	return [
		{ ledger: outstanding, debitPaise: amountPaise },
		{ ledger: lapsed, creditPaise: amountPaise },
	];
}

/**
 * The gift card balance's share of an order as a payment of its own: received at once, with its receipt and the
 * Gift cards outstanding ledger it came from. A tender, never a discount: the invoice keeps its full value.
 */
export function giftCardPayment(input: {
	id: string;
	order: { id: string; currency: string };
	share: { takesINR: number; takes: number };
	draws: GiftCardDraw[];
	receiptNumber: string;
	ledgerId: string;
	receivedOn: string;
	recordedBy: string | null;
	at: string;
}): OrderPayment {
	return {
		id: input.id,
		orderId: input.order.id,
		method: 'giftCard',
		state: 'received',
		amountINR: input.share.takesINR,
		currency: input.order.currency,
		amount: input.share.takes,
		reference: input.draws.map((draw) => draw.last4).join(', '),
		gateway: null,
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: input.receivedOn,
		receiptNumber: input.receiptNumber,
		ledgerId: input.ledgerId,
		note: null,
		proofMediaId: null,
		giftCardDraws: input.draws,
		recordedBy: input.recordedBy,
		recordedAt: input.at,
	};
}

/** Whether a payment is the gift card balance's: its refunds come back to the gift card balance as lots. */
export function refundsToGiftCard(payment: Pick<OrderPayment, 'method'>): boolean {
	return payment.method === 'giftCard';
}

/** One entry per document and kind (and lot), so a retry never moves money twice. */
export function giftCardEntryKey(...parts: readonly string[]): string {
	return parts.join(':');
}

/**
 * The balance sheet's check (brief "In the books"): the open lots at a date must equal the Gift cards outstanding
 * ledger. Promotional lots are not money owed and stay out.
 */
export function giftCardsCheck(ledgerPaise: number, lotsPaise: number): { agrees: boolean; apartPaise: number } {
	return { agrees: ledgerPaise === lotsPaise, apartPaise: ledgerPaise - lotsPaise };
}

/**
 * The balance sheet's gift card check, for its own column: the Gift cards outstanding ledger (found by its role) against
 * the open lots on the statement's day. Null when the books have no such ledger and no lot is open.
 */
export function giftCardsStatementCheck(
	rows: readonly ReportPreviewRow[],
	books: ReportBooks,
	lotsPaise: number,
): StatementCheck | null {
	const ids = new Set(
		books.ledgers.filter((ledger) => rolesOf(ledger).includes('gift_cards_outstanding')).map((ledger) => ledger.id),
	);
	let ledgerPaise = 0;
	let line: string | null = null;
	for (const row of rows)
		for (const ledger of row.ledgers.filter((candidate) => ids.has(candidate.id))) {
			ledgerPaise += Math.abs(ledger.thisYearPaise);
			line ??= row.label;
		}
	if (!ids.size && lotsPaise === 0) return null;
	const { agrees } = giftCardsCheck(ledgerPaise, lotsPaise);
	return {
		kind: agrees ? 'giftCardsAgree' : 'giftCardsApart',
		column: 'this',
		paise: ledgerPaise,
		line,
		cleared: null,
		lotsPaise,
	};
}
