import { type Act, RATES, type Sale } from './papers-of-a-sale';

/** The sales that `playSale` plays: every way some pieces can come back, and sales drawn at random from a seed. */

/** Whole numbers below `most`, the same ones for the same seed. */
export type Draw = (most: number) => number;
export function seeded(seed: number): Draw {
	let state = seed >>> 0;
	return (most) => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
		return Math.floor((state / 4_294_967_296) * most);
	};
}

/** Every way `pieces` can come back, in every order: 3 as 1+1+1, 1+2, 2+1 and 3. */
export function ways(pieces: number): number[][] {
	if (!pieces) return [[]];
	return Array.from({ length: pieces }, (_, at) => at + 1).flatMap((first) =>
		ways(pieces - first).map((rest) => [first, ...rest]),
	);
}

/** One way of them, drawn. */
export function someWay(pieces: number, draw: Draw): number[] {
	const way: number[] = [];
	for (let left = pieces; left > 0;) {
		const next = 1 + draw(left);
		way.push(next);
		left -= next;
	}
	return way;
}

/** One line coming back in this way, each note issued before the next is drafted. */
export const oneByOne = (way: readonly number[]): Act[] =>
	way.flatMap((pieces, as) => [
		{ do: 'back', line: 0, pieces, as },
		{ do: 'issue', note: as },
	]);

/** All notes drafted first, then issued in an order of their own. */
export function draftedTogether(way: readonly number[], draw: Draw): Act[] {
	const names = way.map((_, as) => as);
	const order = way.map(() => names.splice(draw(names.length), 1)[0] as number);
	return [
		...way.map((pieces, as): Act => ({ do: 'back', line: 0, pieces, as })),
		...order.map((note): Act => ({ do: 'issue', note })),
	];
}

/** One of the notes undone on the way, and its pieces coming back again at the end. */
export function oneUndone(way: readonly number[], draw: Draw): Act[] {
	const undone = draw(way.length);
	const after = undone + draw(way.length - undone);
	const by = draw(2) ? 'cancel' : 'debitNote';
	const acts = way.flatMap((pieces, as): Act[] => [
		{ do: 'back', line: 0, pieces, as },
		{ do: 'issue', note: as },
		...(as === after ? [{ do: 'undo', note: undone, by } as const] : []),
	]);
	return [
		...acts,
		{ do: 'back', line: 0, pieces: way[undone] as number, as: way.length },
		{ do: 'issue', note: way.length },
	];
}

/** A price agreed lower before or between the pieces that come back; a hundredth of it stays, a paisa a piece or more. */
export function withACut(way: readonly number[], draw: Draw): Act[] {
	const at = draw(way.length);
	const percent = 1 + draw(99);
	return way.flatMap((pieces, as): Act[] => [
		...(as === at ? [{ do: 'cutAtOnce', line: 0, percent, as: way.length } as const] : []),
		{ do: 'back', line: 0, pieces, as },
		{ do: 'issue', note: as },
	]);
}

/** What a sale is paid and lowered by, drawn. */
export function termsOf(totalPaise: number, draw: Draw): Partial<Sale> {
	return {
		interState: !!draw(2),
		...(draw(8) ? {} : { untaxed: draw(2) ? ('composition' as const) : ('export' as const) }),
		...(draw(2) ? { offPaise: draw(Math.ceil(totalPaise / 2)) } : {}),
		...(draw(3) ? {} : { promoPaise: draw(Math.ceil(totalPaise / 3)) }),
		...(draw(3) ? {} : { deliveryPaise: 1 + draw(25_000) }),
		...(draw(2) ? { paidBy: { wallet: draw(totalPaise), giftCard: draw(3) ? 0 : draw(totalPaise) } } : {}),
		...(draw(6) ? {} : { paidBy: { setOff: draw(totalPaise), wallet: draw(totalPaise) } }),
	};
}

/**
 * Any sale: up to four lines, and its pieces coming back in any order by every kind of note, some drafted together, some
 * undone and made again, with prices agreed lower on the way. Four of five come back whole.
 */
export function anySale(draw: Draw): { sale: Sale; acts: Act[] } {
	const lines = Array.from({ length: 1 + draw(4) }, () => ({
		// Whole rupees, any paise, and now and then ₹0 or a few paise (at least one a piece after every money off).
		unitPaise: draw(12) ? (draw(2) ? 100 * (1 + draw(20_000)) : 6 + draw(2_000_000)) : draw(4) ? 6 + draw(30) : 0,
		quantity: 1 + draw(draw(4) ? 4 : 12),
		rate: draw(RATES.length),
	}));
	const sale: Sale = {
		lines,
		...termsOf(
			lines.reduce((sum, line) => sum + line.unitPaise * line.quantity, 0),
			draw,
		),
	};
	const out = lines.map((line) => line.quantity);
	const drafts: { as: number; line: number; pieces: number }[] = [];
	const issued: typeof drafts = [];
	const acts: Act[] = [];
	const stopsAt = draw(5) ? 0 : draw(out.reduce((sum, pieces) => sum + pieces, 0));
	let as = 0;
	let cuts = 0;
	let delivery = !sale.deliveryPaise || !draw(3);
	for (let undos = draw(4); ;) {
		const left = out.reduce((sum, pieces) => sum + pieces, 0);
		const open = out.flatMap((pieces, line) => (pieces > 0 ? [line] : []));
		if (left <= stopsAt && !drafts.length) break;
		const what = draw(10);
		if (drafts.length && (what < 4 || left <= stopsAt)) {
			const [next] = drafts.splice(draw(drafts.length), 1) as [(typeof drafts)[number]];
			acts.push({ do: 'issue', note: next.as });
			issued.push(next);
		} else if (undos && issued.length && what === 4) {
			undos -= 1;
			const [back] = issued.splice(draw(issued.length), 1) as [(typeof issued)[number]];
			acts.push({ do: 'undo', note: back.as, by: draw(2) ? 'cancel' : 'debitNote' });
			(out[back.line] as number) += back.pieces;
			// A price cut taken back once every piece is gone: what it had lowered is agreed again, on a note of its own.
			if (!out[back.line] && !drafts.some((one) => one.line === back.line)) {
				acts.push({ do: 'cutAtOnce', line: back.line, percent: 100, as });
				issued.push({ as, line: back.line, pieces: 0 });
				as += 1;
			}
		} else if (open.length) {
			const line = open[draw(open.length)] as number;
			const worth = (lines[line] as (typeof lines)[number]).unitPaise > 5_000;
			// Lowered at most three times and never to less than a paisa a piece, which is nothing to give back.
			if (what === 5 && worth && cuts < 3) {
				cuts += 1;
				acts.push({ do: 'cutAtOnce', line, percent: 1 + draw(60), as });
				issued.push({ as, line, pieces: 0 });
			} else {
				const pieces = 1 + draw(out[line] as number);
				(out[line] as number) -= pieces;
				if (what === 6) {
					acts.push({ do: 'unsent', line, pieces, as, ...(delivery ? {} : { delivery: true }) });
					delivery = true;
				} else {
					// A price adjustment gives money back or is refused: never for a piece of a few paise.
					const kind = worth && what === 7 ? 'kept' : worth && what === 8 ? 'older' : 'back';
					acts.push({ do: kind, line, pieces, as });
					drafts.push({ as, line, pieces });
				}
			}
			as += 1;
		}
	}
	return { sale, acts };
}
