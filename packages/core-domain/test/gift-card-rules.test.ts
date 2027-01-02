import type { GiftCardDraw, GiftCardLot, GiftCardPromoBack } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { linesCarryPromo } from '../src/gift-cards/gift-card-basics';
import {
	addingPausedUntil,
	buyerRefundAllowed,
	cardStillToSend,
	cardExpiresOn,
	cardLeftINR,
	cardStatus,
	drawLots,
	drawOrder,
	drawsToReturn,
	expiringSoon,
	giftCardEntryKey,
	giftCardLapsePosting,
	giftCardOrderEnd,
	giftCardPayment,
	giftCardRefundPreviews,
	giftCardSalePosting,
	giftCardSaleUndonePosting,
	giftCardsCheck,
	giftCardsStatementCheck,
	GIFT_CARD_LEDGERS,
	lapsesByDay,
	lapsing,
	lotsWithReturned,
	matchesFilter,
	orderGiftCardsINR,
	paymentDraws,
	leftOutPieces,
	promoBackShares,
	promoBackTaken,
	promoCarryingPaise,
	promoLeftPaise,
	promoMeasure,
	promoShareAgain,
	promoShareOf,
	promotionEnded,
	refundableINR,
	refundBacks,
	refundLotDate,
	refundPreviewLots,
	refundShares,
	refundsToGiftCard,
	reminderDays,
	reminderDue,
	reminderRounds,
	spendable,
	spendableINR,
	spreadDiscount,
} from '../src/gift-cards/gift-card-rules';
import { orderBalance } from '../src/orders/balance';
import { shrinkLine } from '../src/orders/shipments';

/** Gift card lots, refunds, lapses and books (brief "Gift cards", approved 7 Dec 2026; owner messages 9–11). */

const lot = (over: Partial<GiftCardLot> = {}): GiftCardLot => ({
	id: 'lot_1',
	cardId: 'gc_1',
	customerId: 'cus_1',
	kind: 'loaded',
	amountINR: 5_000,
	leftINR: 2_000,
	expiresOn: '2027-01-10',
	addedOn: '2026-01-12',
	why: { rule: 'validity', months: 12 },
	source: { orderId: null, orderNumber: null, document: null },
	lapsedOn: null,
	reminded: [],
	createdAt: '2026-01-12T05:00:00.000Z',
	...over,
});

const draw = (over: Partial<GiftCardDraw> = {}): GiftCardDraw => ({
	lotId: 'lot_1',
	cardId: 'gc_1',
	last4: '7Q4R',
	lotKind: 'loaded',
	amountINR: 2_000,
	expiresOn: '2027-01-10',
	refundedINR: 0,
	...over,
});

describe('spending: soonest expiry first, then the oldest', () => {
	const today = '2026-12-07';
	const soon = lot({ id: 'soon', expiresOn: '2027-01-10', leftINR: 2_000 });
	const refund = lot({
		id: 'refund',
		kind: 'refund',
		expiresOn: '2027-04-05',
		leftINR: 1_200,
		addedOn: '2027-01-05',
	});
	const older = lot({ id: 'older', expiresOn: '2027-04-05', leftINR: 500, addedOn: '2026-01-01' });
	const gone = lot({ id: 'gone', expiresOn: '2026-12-06', leftINR: 300 });
	const empty = lot({ id: 'empty', leftINR: 0 });

	it('spends only lots with money left and still in date', () => {
		expect(spendable(soon, today)).toBe(true);
		expect(spendable(gone, today)).toBe(false);
		expect(spendable(empty, today)).toBe(false);
		expect(spendable(lot({ expiresOn: today }), today)).toBe(true);
		expect(spendableINR([soon, refund, gone, empty], today)).toBe(3_200);
	});

	it('orders by expiry, then the day added, then when it was made', () => {
		const twin = lot({
			id: 'twin',
			expiresOn: '2027-04-05',
			addedOn: '2026-01-01',
			createdAt: '2026-01-01T09:00:00Z',
		});
		const first = { ...older, createdAt: '2026-01-01T08:00:00Z' };
		expect(drawOrder([refund, twin, soon, first]).map((l) => l.id)).toEqual(['soon', 'older', 'twin', 'refund']);
	});

	it('draws what is due across lots, and never more than the promotional cap from promotional lots', () => {
		const draws = drawLots([refund, soon, gone, empty, older], 300_000, today);
		expect(draws.map((d) => [d.lot.id, d.paise])).toEqual([
			['soon', 200_000],
			['older', 50_000],
			['refund', 50_000],
		]);
		expect(drawLots([soon], 0, today)).toEqual([]);
		expect(drawLots([soon], -5, today)).toEqual([]);
		const promo = lot({ id: 'promo', kind: 'promotional', expiresOn: '2026-12-31', leftINR: 500 });
		expect(drawLots([promo, soon], 100_000, today, 20_000).map((d) => [d.lot.id, d.paise])).toEqual([
			['promo', 20_000],
			['soon', 80_000],
		]);
		const promoTwo = lot({ id: 'promo2', kind: 'promotional', expiresOn: '2026-12-30', leftINR: 100 });
		expect(drawLots([promo, promoTwo], 100_000, today, 10_000).map((d) => [d.lot.id, d.paise])).toEqual([
			['promo2', 10_000],
		]);
	});

	it('keeps the draws on the payment with each card’s last four', () => {
		const made = paymentDraws([{ lot: soon, paise: 150_050 }], () => '7Q4R');
		expect(made).toEqual([
			{
				lotId: 'soon',
				cardId: 'gc_1',
				last4: '7Q4R',
				lotKind: 'loaded',
				amountINR: 1_500.5,
				expiresOn: '2027-01-10',
				refundedINR: 0,
			},
		]);
	});

	it('spreads a promotional share over the goods to the paisa', () => {
		const spread = spreadDiscount(
			[
				{ lineId: 'a', netPaise: 100_000 },
				{ lineId: 'b', netPaise: 200_000 },
				{ lineId: 'c', netPaise: 0 },
			],
			10_001,
		);
		expect([...spread.entries()]).toEqual([
			['a', 3_334],
			['b', 6_667],
		]);
		expect(spreadDiscount([{ lineId: 'a', netPaise: 500 }], 1_000).get('a')).toBe(500);
		expect(spreadDiscount([], 100).size).toBe(0);
		expect(spreadDiscount([{ lineId: 'a', netPaise: 500 }], 0).size).toBe(0);
	});
});

describe('an order never paid gives its gift card money back to its lots', () => {
	const drawn = (over: Partial<GiftCardDraw> = {}): GiftCardDraw => ({
		lotId: 'lot_1',
		cardId: 'gc_1',
		last4: '4242',
		lotKind: 'loaded',
		amountINR: 1_500,
		expiresOn: '2027-01-10',
		refundedINR: 0,
		...over,
	});
	const promo = drawn({ lotId: 'lot_promo', lotKind: 'promotional', amountINR: 500 });

	it('what its received gift card payments drew, and what is left of the promotional money off its price', () => {
		expect(
			drawsToReturn({ giftCardDiscounts: [promo, { ...promo, lotId: 'lot_back', refundedINR: 500 }] }, [
				{ method: 'giftCard', state: 'received', giftCardDraws: [drawn()] },
				{ method: 'giftCard', state: 'void', giftCardDraws: [drawn({ lotId: 'lot_void' })] },
				{ method: 'wallet', state: 'received' },
			]),
		).toEqual([drawn(), promo]);
		expect(drawsToReturn({ giftCardDiscounts: [{ ...promo, refundedINR: 200 }] }, [])).toMatchObject([
			{ lotId: 'lot_promo', amountINR: 300 },
		]);
		// An older order without draws or discounts gives nothing back.
		expect(drawsToReturn({}, [{ method: 'giftCard', state: 'received' }])).toEqual([]);
	});

	it('its lots stand as they did before it, to the paisa', () => {
		const lots = [lot({ leftINR: 0.1 }), lot({ id: 'lot_2', leftINR: 700 })];
		const back = lotsWithReturned(lots, [drawn({ amountINR: 0.2 }), drawn({ amountINR: 100 })]);
		expect(back.map((row) => row.leftINR)).toEqual([100.3, 700]);
		expect(lots[0]?.leftINR).toBe(0.1);
	});
});

describe('refunds: a new lot, max(card date, refund + 90 days), once per amount', () => {
	it('gives 90 days when the card’s own date is sooner (picture gc-a3-refund)', () => {
		expect(refundLotDate(draw(), '2027-01-05')).toEqual({
			until: '2027-04-05',
			why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
		});
	});

	it('keeps the card’s own date when it is later, and a refund lot’s date once given', () => {
		expect(refundLotDate(draw({ expiresOn: '2027-12-07' }), '2027-01-05')).toEqual({
			until: '2027-12-07',
			why: { rule: 'card_date', cardExpiresOn: '2027-12-07' },
		});
		expect(refundLotDate(draw({ lotKind: 'refund', expiresOn: '2027-04-05' }), '2027-03-30')).toEqual({
			until: '2027-04-05',
			why: { rule: 'once', lotExpiresOn: '2027-04-05' },
		});
	});

	it('spreads a refund over the draws, latest expiry first, never past what each paid less earlier refunds', () => {
		const a = draw({ lotId: 'a', expiresOn: '2027-01-10', amountINR: 2_000 });
		const b = draw({ lotId: 'b', expiresOn: '2027-04-05', amountINR: 1_000, refundedINR: 400 });
		const promo = draw({ lotId: 'p', lotKind: 'promotional', expiresOn: '2027-12-31', amountINR: 500 });
		const shares = refundShares([a, b, promo], 120_000);
		expect(shares.map((s) => [s.draw.lotId, s.paise])).toEqual([
			['b', 60_000],
			['a', 60_000],
		]);
		expect(refundShares([a], 0)).toEqual([]);
		expect(refundShares([b, a], 10_000).map((s) => s.draw.lotId)).toEqual(['b']);
		expect(refundShares([draw({ amountINR: 100, refundedINR: 100 })], 5_000)).toEqual([]);
		expect(refundableINR({ giftCardDraws: [a, b, promo] })).toBe(2_600);
		expect(refundableINR({})).toBe(0);
	});

	it('previews the new lots before the refund: each card, what it paid, what comes back, its date and why', () => {
		const a = draw({ lotId: 'a', cardId: 'gc_a', last4: 'AAAA', expiresOn: '2027-01-10', amountINR: 2_000 });
		const b = draw({ lotId: 'b', cardId: 'gc_b', last4: 'BBBB', lotKind: 'refund', expiresOn: '2027-04-05' });
		expect(refundPreviewLots([a, b], 300_000, '2027-01-05')).toEqual([
			{
				cardId: 'gc_b',
				last4: 'BBBB',
				paidINR: 2_000,
				backINR: 2_000,
				until: '2027-04-05',
				why: { rule: 'once', lotExpiresOn: '2027-04-05' },
			},
			{
				cardId: 'gc_a',
				last4: 'AAAA',
				paidINR: 2_000,
				backINR: 1_000,
				until: '2027-04-05',
				why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
			},
		]);
		expect(refundPreviewLots([], 10_000, '2027-01-05')).toEqual([]);
	});

	it('B10-PROMO: gives promotional money back after the money, as promotional balance until the promotion’s own date', () => {
		const money = draw({ lotId: 'm', cardId: 'gc_m', last4: 'MMMM', expiresOn: '2027-01-10', amountINR: 1_000 });
		const promo = draw({
			lotId: 'p',
			cardId: 'gc_p',
			last4: 'CZQP',
			lotKind: 'promotional',
			expiresOn: '2027-12-31',
			amountINR: 1_750,
		});
		expect(refundLotDate(promo, '2027-01-05')).toEqual({ until: '2027-12-31', why: { rule: 'promotional' } });
		// The money draw first though the promotion runs later; then the promotional share, on its own date (no grace).
		expect(refundShares([promo, money], 200_000).map((s) => [s.draw.lotId, s.paise])).toEqual([
			['m', 100_000],
			['p', 100_000],
		]);
		expect(refundPreviewLots([money, promo], 275_000, '2027-01-05')).toEqual([
			{
				cardId: 'gc_m',
				last4: 'MMMM',
				paidINR: 1_000,
				backINR: 1_000,
				until: '2027-04-05',
				why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
			},
			{
				cardId: 'gc_p',
				last4: 'CZQP',
				paidINR: 1_750,
				backINR: 1_750,
				until: '2027-12-31',
				why: { rule: 'promotional' },
			},
		]);
	});

	it('B10-PROMO: a promotion already ended on the refund day makes no lot, though its share is used up', () => {
		const promo = draw({ lotId: 'p', lotKind: 'promotional', expiresOn: '2026-12-20', amountINR: 1_750 });
		expect(promotionEnded(promo, '2026-12-23')).toBe(true);
		expect(promotionEnded(promo, '2026-12-20')).toBe(false);
		expect(promotionEnded(draw({ expiresOn: '2026-12-01' }), '2026-12-23')).toBe(false);
		expect(refundBacks([promo], 175_000, '2026-12-23')).toEqual([
			{ draw: promo, paise: 175_000, until: '2026-12-20', why: { rule: 'promotional' }, ended: true },
		]);
		expect(refundPreviewLots([promo], 175_000, '2026-12-23')).toEqual([]);
	});

	it('previews each received gift card payment in full, by payment id, for Cancel and refund', () => {
		const base = giftCardPayment({
			id: 'pay_gc',
			order: { id: 'ord_1', currency: 'INR' },
			share: { takesINR: 750, takes: 750 },
			draws: [draw({ amountINR: 750 })],
			receiptNumber: 'RC/26-27/000004',
			ledgerId: 'led_gc',
			receivedOn: '2026-12-12',
			recordedBy: null,
			at: '2026-12-12T05:00:00.000Z',
		});
		const previews = giftCardRefundPreviews(
			[
				base,
				{ ...base, id: 'pay_refunded', state: 'refunded' },
				{ ...base, id: 'pay_upi', method: 'upi', giftCardDraws: undefined },
				{ ...base, id: 'pay_no_draws', giftCardDraws: undefined },
			],
			'2026-12-12',
		);
		expect(Object.keys(previews)).toEqual(['pay_gc', 'pay_no_draws']);
		expect(previews['pay_gc']).toEqual([
			{
				cardId: 'gc_1',
				last4: '7Q4R',
				paidINR: 750,
				backINR: 750,
				until: '2027-03-12',
				why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
			},
		]);
		expect(previews['pay_no_draws']).toEqual([]);
	});
});

describe('B10-PROMO: an order’s promotional money back on a cancel', () => {
	const later = draw({
		lotId: 'p1',
		cardId: 'gc_p1',
		lotKind: 'promotional',
		expiresOn: '2027-06-30',
		amountINR: 500,
	});
	const sooner = draw({
		lotId: 'p2',
		cardId: 'gc_p2',
		lotKind: 'promotional',
		expiresOn: '2026-12-20',
		amountINR: 300,
		refundedINR: 100,
	});

	it('counts what is still out, and spreads a give-back latest expiry first, an ended promotion marked', () => {
		expect(promoLeftPaise([later, sooner])).toBe(70_000);
		expect(promoLeftPaise(undefined)).toBe(0);
		expect(promoBackShares([sooner, later, draw()], 60_000, '2026-12-23')).toEqual([
			{ draw: later, paise: 50_000, ended: false },
			{ draw: sooner, paise: 10_000, ended: true },
		]);
		expect(promoBackShares([], 60_000, '2026-12-23')).toEqual([]);
	});

	it('shares it over the pieces as checkout spread it: in proportion to what they cost, never more than is out', () => {
		expect(promoShareOf({ leftPaise: 175_000, carryingPaise: 325_000, valuePaise: 65_000 })).toBe(35_000);
		// The last pieces take all that is out.
		expect(promoShareOf({ leftPaise: 175_000, carryingPaise: 325_000, valuePaise: 325_000 })).toBe(175_000);
		expect(promoShareOf({ leftPaise: -5, carryingPaise: 0, valuePaise: 0 })).toBe(0);
		expect(promoShareOf({ leftPaise: 100, carryingPaise: 300, valuePaise: -10 })).toBe(0);
		// Pieces it paid nothing of give nothing, also when nothing else is left to carry a last paisa.
		expect(promoShareOf({ leftPaise: 1, carryingPaise: 0, valuePaise: 0 })).toBe(0);
	});

	it('measures the pieces by what the buyer paid for them, or by the lines’ totals when nothing was left to pay', () => {
		const lines = [
			{ lineId: 'l1', quantity: 2, lineTotalINR: 4_000, couponINR: 1_400 },
			{ lineId: 'l2', quantity: 1, lineTotalINR: 1_000, couponINR: 350 },
			{ quantity: 1, lineTotalINR: 0, couponINR: 0 },
		];
		expect(promoMeasure(lines, [{ lineId: 'l1', quantity: 1 }])).toEqual({
			valuePaise: 130_000,
			carryingPaise: 325_000,
		});
		// A line not on the order adds nothing.
		expect(promoMeasure(lines, [{ lineId: 'gone', quantity: 1 }]).valuePaise).toBe(0);
		const free = [
			{ lineId: 'l1', quantity: 2, lineTotalINR: 4_000, couponINR: 4_000 },
			{ lineId: 'l2', quantity: 1, lineTotalINR: 1_000, couponINR: 1_200 },
		];
		expect(promoMeasure(free, [{ lineId: 'l2', quantity: 1 }])).toEqual({
			valuePaise: 100_000,
			carryingPaise: 500_000,
		});
	});

	it('measures the pieces by what promotional money paid of them, where the order’s lines say it', () => {
		// A coupon paid the saree, promotional money the shawl: nothing was left to pay, and only the shawl gives some back.
		const saree = { lineId: 'saree', quantity: 1, lineTotalINR: 2_000, couponINR: 2_000, promoINR: 0 };
		const shawl = { lineId: 'shawl', quantity: 1, lineTotalINR: 1_500, couponINR: 1_500, promoINR: 1_500 };
		const lines = [saree, shawl, { quantity: 1, lineTotalINR: 0, couponINR: 0, promoINR: undefined }];
		expect(linesCarryPromo(lines)).toBe(true);
		const shareOf = (order: { lines: unknown; promoBacks?: unknown }, lineId: string, leftPaise: number) =>
			promoShareOf({
				leftPaise,
				carryingPaise: promoCarryingPaise(order as never),
				valuePaise: promoMeasure(order.lines as never, [{ lineId, quantity: 1 }]).valuePaise,
			});
		expect([shareOf({ lines }, 'saree', 150_000), shareOf({ lines }, 'shawl', 150_000)]).toEqual([0, 150_000]);
		const promoBacks = [{ reason: 'credit_note', valueINR: 1_500, undoneAt: null }];
		expect(shareOf({ lines, promoBacks }, 'saree', 0)).toBe(0);

		// An order placed before its lines said so is measured as it always was.
		const before = lines.map((line) => ({ ...line, promoINR: undefined }));
		expect(linesCarryPromo(before)).toBe(false);
		expect(shareOf({ lines: before }, 'saree', 150_000)).toBe(85_714);
	});

	it('leaves out of what carries it the pieces a refunded credit note gave the share back for', () => {
		const lines = [{ lineId: 'l1', quantity: 2, lineTotalINR: 5_000, couponINR: 1_750 }] as never;
		const back = (patch: Record<string, unknown>) => ({
			reason: 'credit_note',
			valueINR: 1_625,
			undoneAt: null,
			...patch,
		});
		expect(promoCarryingPaise({ lines })).toBe(325_000);
		expect(
			promoCarryingPaise({
				lines,
				promoBacks: [
					back({}),
					back({ undoneAt: '2026-12-23T00:00:00.000Z' }),
					back({ reason: 'pieces_cancelled' }),
				] as never,
			}),
		).toBe(162_500);
		expect(promoCarryingPaise({ lines, promoBacks: [back({ valueINR: 9_000 })] as never })).toBe(0);
		// Pieces left out stay on the lines too.
		expect(promoCarryingPaise({ lines, promoBacks: [back({ reason: 'pieces_left_out' })] as never })).toBe(162_500);
		// Cancelled pieces whose credit note was undone: their share is out again, for none of the pieces on the lines.
		const undone = back({ reason: 'pieces_cancelled', undoneAt: '2026-12-23T00:00:00.000Z' });
		expect(promoCarryingPaise({ lines, promoBacks: [undone] as never })).toBe(487_500);
	});

	it.each([
		['whose lines say what it paid of each', true],
		['placed before its lines said so', false],
	])(
		'on an order %s, each piece gives its own share whatever went before it, never more than was used',
		(_, says) => {
			let seed = 20_270_102;
			const pick = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
			for (let run = 0; run < 400; run++) {
				// An order as checkout makes it: one to four lines of one to four pieces, part of it paid by promotional money.
				const totals = Array.from({ length: 1 + pick(4) }, () => ({
					quantity: 1 + pick(4),
					paise: 100 + pick(900_000),
				}));
				// Coupons first: nothing, a part or the whole of a line. Without the figure on the lines, a line a coupon paid in
				// full can't be told apart once nothing is left to pay, so those orders have neither here.
				const coupons = totals.map((line) => (says ? [0, pick(line.paise + 1), line.paise][pick(3)]! : 0));
				const goods = totals.reduce((sum, line, index) => sum + line.paise - coupons[index]!, 0);
				if (goods < 2) continue;
				const used = 1 + pick(says ? goods : goods - 1);
				const parts = spreadDiscount(
					totals.map((line, index) => ({ lineId: `l${index}`, netPaise: line.paise - coupons[index]! })),
					used,
				);
				const paid = totals.map((_line, index) => parts.get(`l${index}`) ?? 0);
				let lines = totals.map((line, index) => ({
					lineId: `l${index}`,
					quantity: line.quantity,
					lineTotalINR: line.paise / 100,
					lineTotalPaid: 0,
					couponINR: (coupons[index]! + paid[index]!) / 100,
					...(says ? { promoINR: paid[index]! / 100 } : {}),
				}));
				const ownOf = new Map(lines.map((line, index) => [line.lineId, paid[index]! / line.quantity] as const));
				const returned = new Map<string, number>();
				const promoBacks: unknown[] = [];
				// What a paisa of rounding can move a share by: measured by what was paid, more, the smaller that part was.
				const paisa = says ? 1 : goods / (goods - used);
				let out = used;
				let steps = 0;
				for (;;) {
					const open = lines.filter((line) => line.quantity > (returned.get(line.lineId) ?? 0));
					const line = open[pick(Math.max(1, open.length))];
					if (!line) break;
					const { valuePaise } = promoMeasure(lines, [{ lineId: line.lineId, quantity: 1 }]);
					const carryingPaise = promoCarryingPaise({ lines, promoBacks } as never);
					const share = promoShareOf({ leftPaise: out, carryingPaise, valuePaise });
					expect(share).toBeLessThanOrEqual(out);
					// What checkout took off that piece.
					const own = ownOf.get(line.lineId)!;
					if (says && own === 0) expect(share).toBe(0);
					expect(Math.abs(share - own)).toBeLessThanOrEqual((2 + 2 * steps) * paisa);
					out -= share;
					steps += 1;
					const cancelled = pick(2) === 0;
					promoBacks.push({
						reason: cancelled ? 'pieces_cancelled' : 'credit_note',
						valueINR: valuePaise / 100,
						undoneAt: null,
					});
					if (!cancelled) returned.set(line.lineId, (returned.get(line.lineId) ?? 0) + 1);
					else {
						const left = line.quantity - 1;
						lines = lines.flatMap((row) => {
							const kept = row === line ? shrinkLine(row as never, left) : row;
							return kept ? [kept as typeof row] : [];
						});
					}
				}
				// Every piece is gone: all of it came back, but for the last paise of that rounding.
				expect(out).toBeGreaterThanOrEqual(0);
				expect(out).toBeLessThanOrEqual((says ? 4 : 2) * paisa);
			}
		},
	);

	it('gives pieces credited again their share less what the buyer had spent of it', () => {
		// Two pieces at ₹1,625 each, ₹1,750 of promotional money: ₹875 a piece.
		const piece = { leftPaise: 175_000, carryingPaise: 325_000, valuePaise: 162_500 };
		expect(promoShareAgain(piece, [])).toEqual({ sharePaise: 87_500, valuePaise: 162_500 });
		// ₹375 of it, worth ₹696.43 of the piece, stayed with the buyer: ₹500 goes back, for the rest of the piece.
		const kept = { amountINR: 375, valueINR: 696.43 };
		const after = { ...piece, leftPaise: 137_500, carryingPaise: 325_000 - 69_643 };
		expect(promoShareAgain(after, [kept])).toEqual({ sharePaise: 50_000, valuePaise: 92_857 });
		// All of it spent: nothing goes back a second time.
		const all = { amountINR: 875, valueINR: 1_625 };
		expect(promoShareAgain({ leftPaise: 87_500, carryingPaise: 162_500, valuePaise: 162_500 }, [all])).toEqual({
			sharePaise: 0,
			valuePaise: 0,
		});
		// Fewer pieces than before never take money off the card.
		expect(promoShareAgain({ leftPaise: 87_500, carryingPaise: 162_500, valuePaise: 10_000 }, [all])).toEqual({
			sharePaise: 0,
			valuePaise: 0,
		});
	});

	it('splits a give-back into what went off its card again and what had been spent', () => {
		const at = '2026-12-23T00:00:00.000Z';
		const back = { amountINR: 875, valueINR: 1_625, lotId: 'gcl_1', undoneAt: null } as GiftCardPromoBack;
		expect(promoBackTaken(back, 87_500, at)).toEqual([{ ...back, undoneAt: at }]);
		expect(promoBackTaken(back, 0, at)).toEqual([back]);
		expect(promoBackTaken(back, 50_000, at)).toEqual([
			{ ...back, amountINR: 500, valueINR: 928.57, undoneAt: at },
			{ ...back, amountINR: 375, valueINR: 696.43 },
		]);
	});

	it('lists the pieces stock-out notes left out, line by line', () => {
		const piece = (quantity: number) => ({ quantity }) as never;
		expect(
			leftOutPieces([{ lineId: 'l1', leftOut: [piece(1), piece(2)] }, { lineId: 'l2' }, { leftOut: [piece(1)] }]),
		).toEqual([
			{ lineId: 'l1', quantity: 1 },
			{ lineId: 'l1', quantity: 2 },
			{ lineId: '', quantity: 1 },
		]);
	});
});

describe('lapses and reminders', () => {
	const today = '2027-01-11';

	it('lapses lots past their last day with money left, one journal a day, promotional money left out', () => {
		const a = lot({ id: 'a', expiresOn: '2027-01-10', leftINR: 2_000 });
		const b = lot({ id: 'b', expiresOn: '2027-01-09', leftINR: 100 });
		const c = lot({ id: 'c', expiresOn: '2027-01-10', leftINR: 50, kind: 'promotional' });
		const d = lot({ id: 'd', expiresOn: '2027-01-11', leftINR: 50 });
		const e = lot({ id: 'e', expiresOn: '2027-01-01', leftINR: 0 });
		const due = lapsing([a, b, c, d, e], today);
		expect(due.map((l) => l.id)).toEqual(['a', 'b', 'c']);
		expect(lapsesByDay(due).map((g) => [g.day, g.lots.length, g.paise])).toEqual([
			['2027-01-09', 1, 10_000],
			['2027-01-10', 2, 200_000],
		]);
	});

	it('reminds a holder 30 and 7 days before, once each (picture gc-a2: 11 Dec and 3 Jan for 10 Jan)', () => {
		expect(reminderDays('2027-01-10')).toEqual(['2026-12-11', '2027-01-03']);
		expect(reminderDue(lot(), '2026-12-10', null)).toBeNull();
		expect(reminderDue(lot(), '2026-12-11', null)).toBe(30);
		expect(reminderDue(lot({ reminded: [30] }), '2026-12-11', null)).toBeNull();
		expect(reminderDue(lot(), '2027-01-03', null)).toBe(7);
		expect(reminderDue(lot({ customerId: null }), '2026-12-11', null)).toBeNull();
		expect(reminderDue(lot({ leftINR: 0 }), '2026-12-11', null)).toBeNull();
	});

	it('still sends a reminder whose day was missed, until the next one or the last day', () => {
		expect(reminderRounds('2026-12-11')).toEqual([
			{ days: 30, from: '2026-12-19', to: '2027-01-10' },
			{ days: 7, from: '2026-12-11', to: '2026-12-18' },
		]);
		expect(reminderDue(lot(), '2027-01-02', null)).toBe(30);
		// From 7 days on, the 7-day one alone.
		expect(reminderDue(lot(), '2027-01-04', null)).toBe(7);
		expect(reminderDue(lot(), '2027-01-10', null)).toBe(7);
		expect(reminderDue(lot(), '2027-01-11', null)).toBeNull();
	});

	it('skips a reminder whose day had passed when the money came to the account', () => {
		// Added on 21 Dec, 20 days before the end; a refund's lot made then.
		expect(reminderDue(lot(), '2026-12-22', '2026-12-21T05:00:00.000Z')).toBeNull();
		expect(reminderDue(lot(), '2027-01-03', '2026-12-21T05:00:00.000Z')).toBe(7);
		expect(reminderDue(lot({ addedOn: '2026-12-21' }), '2026-12-22', '2026-01-12T05:00:00.000Z')).toBeNull();
	});
});

describe('a card’s chip and the admin filters', () => {
	const base = {
		kind: 'sold' as const,
		blocked: null,
		refundedAt: null,
		heldBy: { customerId: 'cus_1', name: 'Priya Sharma' },
		sentAt: '2026-01-10T05:00:00Z',
		sendAt: null,
		delivery: 'send' as const,
	};
	const open = [lot()];
	const today = '2026-12-07';

	it('reads refunded, blocked, scheduled, not added, active, expired and used up', () => {
		expect(cardStatus({ card: { ...base, refundedAt: 'x' }, lots: open }, today)).toBe('refunded');
		expect(
			cardStatus({ card: { ...base, blocked: { at: 'x', by: null, reason: 'lost' } }, lots: open }, today),
		).toBe('blocked');
		const unsent = { ...base, heldBy: null, sentAt: null, sendAt: '2026-12-20T02:30:00.000Z' };
		expect(cardStatus({ card: unsent, lots: open }, today)).toBe('scheduled');
		expect(cardStatus({ card: unsent, lots: open }, today, '2026-12-20T02:30:00.000Z')).toBe('not_added');
		expect(cardStatus({ card: { ...unsent, sendAt: null }, lots: open }, today)).toBe('not_added');
		expect(cardStatus({ card: { ...unsent, sentAt: 'x' }, lots: open }, today)).toBe('not_added');
		expect(cardStatus({ card: { ...unsent, delivery: 'self' }, lots: open }, today)).toBe('not_added');
		expect(cardStatus({ card: { ...unsent, kind: 'promotional' }, lots: open }, today)).toBe('not_added');
		expect(cardStatus({ card: unsent, lots: [lot({ expiresOn: '2026-12-01' })] }, today)).toBe('expired');
		expect(cardStatus({ card: base, lots: open }, today)).toBe('active');
		expect(cardStatus({ card: base, lots: [lot({ leftINR: 0 })] }, today)).toBe('used_up');
		expect(cardStatus({ card: base, lots: [lot({ leftINR: 0, lapsedOn: '2026-11-01' })] }, today)).toBe('expired');
		expect(cardStatus({ card: base, lots: [lot({ expiresOn: '2026-12-01' })] }, today)).toBe('expired');
	});

	it('adds up what is left and finds the soonest open date', () => {
		expect(cardLeftINR([lot({ leftINR: 0.1 }), lot({ leftINR: 0.2 })])).toBe(0.3);
		const card = { expiresOn: '2027-01-10' };
		expect(cardExpiresOn(card, [lot({ expiresOn: '2027-04-05' }), lot({ leftINR: 0 })], today)).toBe('2027-04-05');
		expect(cardExpiresOn(card, [lot({ leftINR: 0 })], today)).toBe('2027-01-10');
		expect(expiringSoon([lot({ expiresOn: '2027-01-06' })], today)).toBe(true);
		expect(expiringSoon([lot({ expiresOn: '2027-01-07' })], today)).toBe(false);
	});

	it('filters by chip, with expiring soon only among active cards', () => {
		expect(matchesFilter('used_up', false, 'all')).toBe(true);
		expect(matchesFilter('active', true, 'expiring_soon')).toBe(true);
		expect(matchesFilter('active', false, 'expiring_soon')).toBe(false);
		expect(matchesFilter('not_added', true, 'expiring_soon')).toBe(false);
		expect(matchesFilter('scheduled', false, 'not_added')).toBe(true);
		expect(matchesFilter('not_added', false, 'not_added')).toBe(true);
		expect(matchesFilter('expired', false, 'expired')).toBe(true);
		expect(matchesFilter('blocked', false, 'blocked')).toBe(true);
		expect(matchesFilter('active', false, 'blocked')).toBe(false);
	});

	it('gives a buyer’s money back within 7 days of the sale, only while nobody has added it', () => {
		const card: Parameters<typeof buyerRefundAllowed>[0] = {
			kind: 'sold',
			heldBy: null,
			blocked: null,
			refundedAt: null,
			createdAt: '2026-12-01T05:00:00.000Z',
			orderId: 'ord_1',
			delivery: 'send',
			recipientEmail: 'riya@example.com',
			sentAt: '2026-12-01T05:00:00.000Z',
		};
		expect(buyerRefundAllowed(card, new Date('2026-12-08T05:00:00.000Z'))).toBe(true);
		expect(buyerRefundAllowed(card, new Date('2026-12-08T05:00:01.000Z'))).toBe(false);
		expect(buyerRefundAllowed({ ...card, heldBy: { customerId: 'c', name: 'x' } }, new Date('2026-12-02'))).toBe(
			false,
		);
		expect(buyerRefundAllowed({ ...card, kind: 'promotional' }, new Date('2026-12-02'))).toBe(false);
		expect(
			buyerRefundAllowed({ ...card, blocked: { at: 'x', by: null, reason: 'r' } }, new Date('2026-12-02')),
		).toBe(false);
		expect(buyerRefundAllowed({ ...card, refundedAt: 'x' }, new Date('2026-12-02'))).toBe(false);
		expect(buyerRefundAllowed({ ...card, orderId: null }, new Date('2026-12-02'))).toBe(false);
	});

	it('counts a card for a later day from the day it goes, not the day it was bought (NA-21)', () => {
		const card = {
			kind: 'sold' as const,
			heldBy: null,
			blocked: null,
			refundedAt: null,
			createdAt: '2026-12-01T05:00:00.000Z',
			orderId: 'ord_1',
			delivery: 'send' as const,
			recipientEmail: 'riya@example.com',
			sentAt: null as string | null,
		};
		// Bought on 1 Dec for 21 Oct: any day until it goes, then 7 days.
		expect(buyerRefundAllowed(card, new Date('2027-09-30T05:00:00.000Z'))).toBe(true);
		const gone = { ...card, sentAt: '2027-10-21T02:30:00.000Z' };
		expect(buyerRefundAllowed(gone, new Date('2027-10-28T02:30:00.000Z'))).toBe(true);
		expect(buyerRefundAllowed(gone, new Date('2027-10-28T02:30:01.000Z'))).toBe(false);
		// One that can never go, or that its buyer gives, counts from the day it was bought.
		for (const over of [{ recipientEmail: null }, { delivery: 'self' as const }])
			expect(buyerRefundAllowed({ ...card, ...over }, new Date('2026-12-09T05:00:00.000Z'))).toBe(false);
	});
});

describe('an order of gift cards alone ends with its last card (NA-21)', () => {
	const at = '2026-12-07T05:00:00.000Z';
	const waiting = {
		kind: 'sold' as const,
		delivery: 'send' as const,
		recipientEmail: 'riya@example.com',
		sentAt: null,
		refundedAt: null,
	};
	const gone = { ...waiting, sentAt: at };
	const back = { ...waiting, refundedAt: at };
	const byHand = { ...waiting, delivery: 'self' as const };

	it('waits while a card still has to go, then is delivered, or cancelled when all the money went back', () => {
		expect(cardStillToSend(waiting)).toBe(true);
		expect(giftCardOrderEnd([gone, waiting])).toBeNull();
		expect(giftCardOrderEnd([gone, gone])).toBe('delivered');
		expect(giftCardOrderEnd([byHand])).toBe('delivered');
		expect(giftCardOrderEnd([gone, back])).toBe('delivered');
		expect(giftCardOrderEnd([{ ...waiting, recipientEmail: null }])).toBe('delivered');
		expect(giftCardOrderEnd([back])).toBe('cancelled');
		expect(giftCardOrderEnd([back, { ...gone, refundedAt: at }])).toBe('cancelled');
	});
});

describe('adding a code: 5 wrong in an hour → wait 15 minutes', () => {
	const now = new Date('2026-12-07T10:00:00.000Z');
	const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

	it('pauses for 15 minutes from the fifth wrong code in the last hour', () => {
		expect(addingPausedUntil([at(1), at(2), at(3), at(4)], now)).toBeNull();
		expect(addingPausedUntil([at(1), at(2), at(3), at(4), at(5)], now)?.toISOString()).toBe(
			'2026-12-07T10:14:00.000Z',
		);
		expect(addingPausedUntil([at(20), at(21), at(22), at(23), at(24)], now)).toBeNull();
		expect(addingPausedUntil([at(1), at(2), at(3), at(4), at(70)], now)).toBeNull();
	});
});

describe('the order’s money and the books', () => {
	it('counts bought gift cards in the order’s total, less any given back to the buyer', () => {
		expect(orderGiftCardsINR(undefined)).toBe(0);
		expect(
			orderGiftCardsINR([
				{ amountINR: 5_000, refundedAt: null },
				{ amountINR: 100, refundedAt: 'x' },
			]),
		).toBe(5_000);
		const balance = orderBalance({
			lineTotalsINR: [5_900],
			couponINR: 0,
			shippingINR: 45,
			giftCardsINR: 5_000,
			payments: [],
		});
		expect(balance).toMatchObject({ goodsINR: 5_900, totalINR: 10_945, giftCardsINR: 5_000, dueINR: 10_945 });
		expect(orderBalance({ lineTotalsINR: [10], couponINR: 0, shippingINR: 0, payments: [] }).giftCardsINR).toBe(0);
	});

	it('posts a sale to Gift cards outstanding with no GST, its undoing, and lapses to income', () => {
		const out = { id: 'led_gc' };
		expect(giftCardSalePosting(5_000, out)).toEqual([
			{ ledger: { role: 'customer_advances' }, debitPaise: 500_000 },
			{ ledger: out, creditPaise: 500_000 },
		]);
		expect(giftCardSaleUndonePosting(5_000, out)).toEqual([
			{ ledger: out, debitPaise: 500_000 },
			{ ledger: { role: 'customer_advances' }, creditPaise: 500_000 },
		]);
		expect(giftCardLapsePosting(12_400, out, { id: 'led_lapsed' })).toEqual([
			{ ledger: out, debitPaise: 12_400 },
			{ ledger: { id: 'led_lapsed' }, creditPaise: 12_400 },
		]);
		expect(GIFT_CARD_LEDGERS.map((l) => [l.key, l.groupKey])).toEqual([
			['gift_cards_outstanding', 'current_liabilities'],
			['gift_cards_lapsed', 'indirect_incomes'],
		]);
	});

	it('makes the gift card share a payment of its own with its draws', () => {
		const payment = giftCardPayment({
			id: 'pay_1',
			order: { id: 'ord_1', currency: 'INR' },
			share: { takesINR: 3_200, takes: 3_200 },
			draws: [draw(), draw({ last4: '9ZZZ' })],
			receiptNumber: 'RC/26-27/000001',
			ledgerId: 'led_gc',
			receivedOn: '2026-12-07',
			recordedBy: null,
			at: '2026-12-07T05:00:00Z',
		});
		expect(payment).toMatchObject({
			method: 'giftCard',
			state: 'received',
			amountINR: 3_200,
			reference: '7Q4R, 9ZZZ',
		});
		expect(refundsToGiftCard(payment)).toBe(true);
		expect(refundsToGiftCard({ method: 'wallet' })).toBe(false);
		expect(giftCardEntryKey('payment', 'pay_1', 'spent')).toBe('payment:pay_1:spent');
	});

	it('checks the open lots against the ledger on the balance sheet', () => {
		expect(giftCardsCheck(100, 100)).toEqual({ agrees: true, apartPaise: 0 });
		expect(giftCardsCheck(100, 40)).toEqual({ agrees: false, apartPaise: 60 });
		const books = {
			ledgers: [
				{ id: 'gc', name: 'Gift cards outstanding', roles: ['gift_cards_outstanding'] },
				{ id: 'x', name: 'Other', roles: [] },
			],
		} as unknown as Parameters<typeof giftCardsStatementCheck>[1];
		const rows = [
			{
				label: 'Other current liabilities',
				ledgers: [
					{ id: 'gc', thisYearPaise: -500_000 },
					{ id: 'x', thisYearPaise: 1 },
				],
			},
		] as unknown as Parameters<typeof giftCardsStatementCheck>[0];
		expect(giftCardsStatementCheck(rows, books, 500_000)).toEqual({
			kind: 'giftCardsAgree',
			column: 'this',
			paise: 500_000,
			line: 'Other current liabilities',
			cleared: null,
			lotsPaise: 500_000,
		});
		expect(giftCardsStatementCheck(rows, books, 400_000)?.kind).toBe('giftCardsApart');
		const none = { ledgers: [] } as unknown as Parameters<typeof giftCardsStatementCheck>[1];
		expect(giftCardsStatementCheck([], none, 0)).toBeNull();
		expect(giftCardsStatementCheck([], none, 100)).toMatchObject({ kind: 'giftCardsApart', paise: 0, line: null });
	});
});
