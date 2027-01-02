import type { CreditNote, GiftCardDraw, GiftCardPromoBack, Order, OrderLine } from '@saha-textile/contracts';

import { promoBackShares, promoBackTaken, promoLeftPaise, spreadDiscount } from '../src/gift-cards/gift-card-rules';
import { creditedAgain, promoBefore, promoKept, promoSharePaise } from '../src/gift-cards/promo-share';
import { shrinkLine } from '../src/orders/shipments';

/**
 * The promotional gift card money of one order, played out: used at checkout, then back on its cards with every piece
 * that is cancelled, left out of the parcel or returned, also when a card's promotion has ended by then, and taken off
 * again when a credit note or its refund is undone. The shares are the rules' own, in the order the API asks for them.
 */

const TODAY = '2027-01-02';
const inPaise = (inr: number): number => Math.round(inr * 100);
const sumOf = (amounts: readonly number[]): number => amounts.reduce((sum, amount) => sum + amount, 0);

export interface PromoSale {
	lines: readonly { unitPaise: number; quantity: number; couponPaise?: number }[];
	/** What each promotional lot paid, in paise, and whether its promotion has ended since. */
	lots: readonly { paise: number; ended?: boolean }[];
	/** Placed before an order's lines said what promotional money paid of each. */
	older?: boolean;
}
export type PromoAct =
	/** Pieces that came back on a credit note, by its name; refunded later, or `free`: a note of ₹0 gives it at once. */
	| { do: 'back'; pieces: readonly PromoPieces[]; as: number; free?: boolean }
	| { do: 'refund'; note: number }
	/** The refund never went out: all of its lots are still whole. */
	| { do: 'refundUndone'; note: number }
	/** The note undone: of each lot so many hundredths were spent by then, and stay with the buyer. */
	| { do: 'undo'; note: number; spentPercent: number }
	/** Cancelled before they left; `noteUndone`: their credit note is undone by a debit note later. */
	| { do: 'cancel'; pieces: readonly PromoPieces[] }
	| { do: 'leaveOut'; pieces: readonly PromoPieces[] };
export interface PromoPieces {
	line: number;
	pieces: number;
}

type Note = Pick<
	CreditNote,
	'id' | 'kind' | 'reason' | 'status' | 'debitNoteId' | 'returnId' | 'shipmentId' | 'totalINR' | 'refund' | 'lines'
>;

/** Plays one order's acts in turn and says what came out wrong: nothing, for every order there is. */
export function playPromo(sale: PromoSale, acts: readonly PromoAct[]): { wrong: string[]; leftPaise: number } {
	const wrong: string[] = [];
	const goods = sale.lines.map((line) => line.unitPaise * line.quantity - (line.couponPaise ?? 0));
	const used = sumOf(sale.lots.map((lot) => lot.paise));
	const spread = spreadDiscount(
		goods.map((netPaise, at) => ({ lineId: `L${at}`, netPaise })),
		used,
	);
	const paid = goods.map((_, at) => spread.get(`L${at}`) ?? 0);
	let order = {
		lines: sale.lines.map((line, at) => ({
			lineId: `L${at}`,
			quantity: line.quantity,
			lineTotalINR: (line.unitPaise * line.quantity) / 100,
			lineTotalPaid: 0,
			couponINR: ((line.couponPaise ?? 0) + (paid[at] as number)) / 100,
			...(sale.older ? {} : { promoINR: (paid[at] as number) / 100 }),
		})) as unknown as OrderLine[],
		giftCardDiscounts: sale.lots.map((lot, at) => ({
			lotId: `lot${at}`,
			lotKind: 'promotional',
			amountINR: lot.paise / 100,
			refundedINR: 0,
			expiresOn: lot.ended ? `2026-12-${10 + at}` : `2027-06-${10 + at}`,
		})) as unknown as GiftCardDraw[],
		promoBacks: [] as GiftCardPromoBack[],
	} satisfies Pick<Order, 'lines' | 'giftCardDiscounts' | 'promoBacks'>;
	const notes: Note[] = [];
	const noteOf = (as: number) => notes.find((note) => note.id === `n${as}`) as Note;
	const named = (pieces: readonly PromoPieces[]) =>
		pieces.map(({ line, pieces: quantity }) => ({ lineId: `L${line}`, quantity }));
	/** What each piece of a line cost the promotion at checkout, in paise. */
	const ownOf = (pieces: readonly PromoPieces[]) =>
		sumOf(
			pieces.map(
				({ line, pieces: count }) =>
					((paid[line] as number) * count) / (sale.lines[line] as { quantity: number }).quantity,
			),
		);

	/** What one step gives back: new parts on the order, and the draws lowered by them. */
	const give = (
		{ sharePaise, valuePaise }: { sharePaise: number; valuePaise: number },
		patch: Pick<GiftCardPromoBack, 'reason'> & Partial<GiftCardPromoBack>,
	) => {
		const parts = promoBackShares(order.giftCardDiscounts, sharePaise, TODAY, valuePaise);
		if (sumOf(parts.map((part) => part.paise)) !== sharePaise) wrong.push('a share its draws could not hold');
		if (sharePaise && sumOf(parts.map((part) => part.valuePaise)) !== valuePaise)
			wrong.push('a value lost on its parts');
		order = {
			...order,
			giftCardDiscounts: order.giftCardDiscounts.map((draw) => {
				const back = parts.find((part) => part.draw.lotId === draw.lotId)?.paise ?? 0;
				return { ...draw, refundedINR: (inPaise(draw.refundedINR) + back) / 100 };
			}),
			promoBacks: [
				...order.promoBacks,
				...parts.map(
					(part) =>
						({
							document: null,
							round: 0,
							undoneAt: null,
							...patch,
							drawLotId: part.draw.lotId,
							amountINR: part.paise / 100,
							valueINR: part.valuePaise / 100,
							lotId: part.ended ? null : 'lot',
							ended: part.ended,
						}) as unknown as GiftCardPromoBack,
				),
			],
		};
	};
	const roundOf = (note: Note) => note.refund?.undone?.length ?? 0;
	/** A note's pieces have their turn: with its refund, or at once when no refund follows. */
	const turn = (note: Note) => {
		const pieces = note.lines.map(({ lineId, quantity }) => ({ lineId, quantity }));
		const before = promoBefore(order, notes, note.id);
		give(promoSharePaise(order, pieces, before, promoKept(order, note, notes)), {
			reason: 'credit_note',
			document: { type: 'creditNote', id: note.id, number: null },
			round: roundOf(note),
		});
	};
	/** A note's parts off their cards again, but for what was spent of them. */
	const takeOff = (note: Note, spentPercent: number) => {
		const off = new Map<string, number>();
		order = {
			...order,
			promoBacks: order.promoBacks.flatMap((back) => {
				if (back.undoneAt || back.document?.id !== note.id || back.reason !== 'credit_note') return [back];
				const amount = inPaise(back.amountINR);
				// A promotion that had ended put nothing on a card, so nothing of it was spent.
				const taken = back.lotId ? amount - Math.round((amount * spentPercent) / 100) : amount;
				off.set(back.drawLotId, (off.get(back.drawLotId) ?? 0) + taken);
				return promoBackTaken(back, taken, `${TODAY}T10:00:00.000Z`);
			}),
		};
		order.giftCardDiscounts = order.giftCardDiscounts.map((draw) => ({
			...draw,
			refundedINR: (inPaise(draw.refundedINR) - (off.get(draw.lotId) ?? 0)) / 100,
		}));
	};

	for (const act of acts) {
		if (act.do === 'back') {
			const note = {
				id: `n${act.as}`,
				kind: 'goods_returned',
				reason: 'Returned',
				status: 'issued',
				debitNoteId: null,
				returnId: `r${act.pieces.map(({ line, pieces }) => `${line}x${pieces}`).join('+')}~${act.as % 100}`,
				shipmentId: null,
				totalINR: act.free ? 0 : 100,
				refund: { status: 'due' },
				lines: named(act.pieces).map((piece) => ({ ...piece, delivery: false })),
			} as unknown as Note;
			notes.push(note);
			// No refund of its own follows: a note of ₹0, or the money of its pieces went back with an earlier note.
			if (act.free || creditedAgain(note, notes)) turn(note);
		} else if (act.do === 'refund') {
			const note = noteOf(act.note);
			if (note.totalINR === 0 || creditedAgain(note, notes)) continue;
			turn(note);
			note.refund = { ...note.refund, status: 'paid' } as Note['refund'];
		} else if (act.do === 'refundUndone') {
			const note = noteOf(act.note);
			takeOff(note, 0);
			note.refund = { status: 'due', undone: [...(note.refund?.undone ?? []), {}] } as unknown as Note['refund'];
		} else if (act.do === 'undo') {
			const note = noteOf(act.note);
			if (note.totalINR === 0) note.status = 'cancelled';
			else note.debitNoteId = `dn${act.note}`;
			takeOff(note, act.spentPercent);
		} else if (act.do === 'cancel') {
			// Two invoices' pieces get a share each, one after the other, measured on the lines as they were before.
			let settled = promoBefore(order, notes);
			const lines = order.lines;
			for (const pieces of act.pieces.map((one) => named([one]))) {
				give(promoSharePaise({ ...order, lines }, pieces, settled), { reason: 'pieces_cancelled' });
				settled = { ...settled, pieces: [...settled.pieces, ...pieces] };
			}
			order = {
				...order,
				lines: lines.flatMap((line) => {
					const gone = named(act.pieces).filter((piece) => piece.lineId === line.lineId);
					const kept = gone.length
						? shrinkLine(line, line.quantity - sumOf(gone.map((p) => p.quantity)))
						: line;
					return kept ? [kept] : [];
				}),
			};
		} else {
			give(promoSharePaise(order, named(act.pieces), promoBefore(order, notes)), { reason: 'pieces_left_out' });
			order = {
				...order,
				lines: order.lines.map((line) => {
					const out = named(act.pieces).filter((piece) => piece.lineId === line.lineId);
					return { ...line, leftOut: [...(line.leftOut ?? []), ...out] } as unknown as OrderLine;
				}),
			};
		}
		for (const draw of order.giftCardDiscounts) {
			const back = inPaise(draw.refundedINR);
			if (back < 0 || back > inPaise(draw.amountINR)) wrong.push(`${draw.lotId}: ${back} paise back`);
			const standing = order.promoBacks.filter((part) => !part.undoneAt && part.drawLotId === draw.lotId);
			if (sumOf(standing.map((part) => inPaise(part.amountINR))) !== back)
				wrong.push(`${draw.lotId}: its parts differ`);
		}
	}
	// Every note in force gave its pieces their own part, within the paise its roundings can move.
	if (!sale.older)
		for (const note of notes.filter((one) => one.status === 'issued' && !one.debitNoteId)) {
			const mine = [note, ...notes.filter((one) => one.returnId === note.returnId && one !== note)];
			const gave = sumOf(
				order.promoBacks
					.filter((back) => !back.undoneAt && mine.some((one) => one.id === back.document?.id))
					.map((back) => inPaise(back.amountINR)),
			);
			const own = ownOf(
				note.lines.map(({ lineId, quantity }) => ({ line: Number(lineId.slice(1)), pieces: quantity })),
			);
			if (note.refund?.status === 'paid' && Math.abs(gave - own) > 1 + note.lines.length + notes.length)
				wrong.push(`${note.id}: ${gave} paise for pieces that carried ${own}`);
		}
	const everything = sumOf(sale.lines.map((line) => line.quantity));
	const out =
		sumOf(acts.flatMap((act) => ('pieces' in act && act.do !== 'back' ? act.pieces.map((p) => p.pieces) : []))) +
		sumOf(
			notes
				.filter((note) => note.status === 'issued' && !note.debitNoteId)
				.filter((note) => note.totalINR === 0 || note.refund?.status === 'paid' || creditedAgain(note, notes))
				.flatMap((note) => note.lines.map((line) => line.quantity)),
		);
	const leftPaise = promoLeftPaise(order.giftCardDiscounts);
	if (out === everything && leftPaise) wrong.push(`${leftPaise} paise of ${used} never came back`);
	return { wrong, leftPaise };
}

/** An order with promotional money on it, and its pieces going back in any way there is. */
export function anyPromo(draw: (below: number) => number): { sale: PromoSale; acts: PromoAct[] } {
	const older = draw(4) === 0;
	const lines = Array.from({ length: 1 + draw(4) }, () => {
		const unitPaise = [1 + draw(100), 100 * (1 + draw(20_000)), 1 + draw(2_000_000)][draw(3)] as number;
		const quantity = 1 + draw(draw(2) ? 5 : 12);
		const couponPaise = older || draw(3) ? 0 : draw(unitPaise * quantity + 1);
		return { unitPaise, quantity, couponPaise };
	});
	const goods = sumOf(lines.map((line) => line.unitPaise * line.quantity - line.couponPaise));
	let used = draw(3) ? draw(goods + 1) : draw(Math.min(goods, 20) + 1);
	const lots: { paise: number; ended?: boolean }[] = [];
	for (let at = 0; at < 1 + draw(3) && used > 0; at += 1) {
		const paise = at === 2 || draw(2) ? used : 1 + draw(used);
		lots.push({ paise, ended: draw(3) === 0 });
		used -= paise;
	}
	// The pieces in hands of any size, from one or more lines at a time.
	const waiting = lines.map((line) => line.quantity);
	const hands: PromoPieces[][] = [];
	while (sumOf(waiting) > 0) {
		const hand: PromoPieces[] = [];
		for (const [line, count] of waiting.entries())
			if (count && (hand.length === 0 || draw(4) === 0)) {
				const pieces = 1 + draw(count);
				waiting[line] = count - pieces;
				hand.push({ line, pieces });
			}
		hands.push(hand);
	}
	const mixed = hands.map((hand) => ({ hand, at: draw(1_000) })).sort((a, b) => a.at - b.at);
	const late: PromoAct[] = [];
	const acts = mixed.flatMap(({ hand }, as): PromoAct[] => {
		// A piece is cancelled or left out before any parcel goes; a few orders send the rest first.
		const how = draw(8);
		if (how === 0) return [{ do: 'cancel', pieces: hand }];
		if (how === 1) return [{ do: 'leaveOut', pieces: hand }];
		const free = draw(6) === 0;
		const back: PromoAct = { do: 'back', pieces: hand, as, ...(free ? { free } : {}) };
		const refund: PromoAct = { do: 'refund', note: as };
		const again: PromoAct = { do: 'back', pieces: hand, as: as + 100, ...(free ? { free } : {}) };
		if (how === 2)
			return [
				back,
				refund,
				{ do: 'undo', note: as, spentPercent: [0, 100, draw(101)][draw(3)] as number },
				again,
				{ do: 'refund', note: as + 100 },
			];
		if (how === 3 && !free) return [back, refund, { do: 'refundUndone', note: as }, refund];
		// Undone before it was refunded, or refunded only after the other notes.
		if (how === 4)
			return [back, { do: 'undo', note: as, spentPercent: 0 }, again, { do: 'refund', note: as + 100 }];
		if (how === 5) {
			late.push(refund);
			return [back];
		}
		return [back, refund];
	});
	return { sale: { lines, lots, ...(older ? { older } : {}) }, acts: [...acts, ...late] };
}
