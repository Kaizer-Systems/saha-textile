import { combinations, quoteBundle, type QuoteBundle } from './price';
import { splitShares } from './shares';

/**
 * Checks before a bundle goes live (rev 1 S6/S7, rev 3 C09). Errors hold Go Live; warnings only inform. Words are
 * the admin's job (translated keys by `code`); this returns codes and numbers.
 */
export interface BundleCheck {
	severity: 'error' | 'warn' | 'ok';
	code:
		| 'no_levels'
		| 'level_empty'
		| 'level_takes_too_many'
		| 'level_sold_out'
		| 'item_not_live'
		| 'item_is_bundle'
		| 'input_missing'
		| 'method_inactive'
		| 'set_dearer'
		| 'set_dearer_kept'
		| 'garment_band'
		| 'all_good';
	level?: string;
	key?: string;
	input?: string;
	/** For set_dearer: the picks, the set total and what the pieces cost separately. For garment_band: a piece's share
	 * of the set price (per piece) as the total, and its own price (per piece) as separately, when the two fall under
	 * different GST rates. */
	picks?: Record<string, string[]>;
	totalINR?: number;
	separatelyINR?: number;
}

export interface CheckItem {
	key: string;
	live: boolean;
	isBundle: boolean;
	inStock: boolean;
	/** The piece's HSN: its GST rate may change with its price (a garment's band; CA round 2, B2.9). */
	hsn?: string | null;
}

export interface CheckInput {
	bundle: QuoteBundle;
	levels: readonly { code: string; take: number; items: readonly CheckItem[] }[];
	extras: readonly CheckItem[];
	methodActive: boolean;
	/** The bundle priced with today's sale prices as "today" (Bought separately), to find dearer combinations. */
	dearerReason: string | null;
	/**
	 * The GST rate an HSN takes at a piece's price, tax included, on the day of the check: RS-HSN-RATES as installed
	 * (owner lock 12 Dec 2026: no band or rate in code; the API passes `hsnRateOn` over the entries). Without it no
	 * piece's band is checked.
	 */
	gstRateOf?: (hsn: string, unitPriceINR: number) => number | null;
}

export function bundleChecks(input: CheckInput, now: Date = new Date()): BundleCheck[] {
	const out: BundleCheck[] = [];
	if (input.levels.length === 0) out.push({ severity: 'error', code: 'no_levels' });
	if (!input.methodActive) out.push({ severity: 'error', code: 'method_inactive' });
	for (const level of input.levels) {
		if (level.items.length === 0) out.push({ severity: 'error', code: 'level_empty', level: level.code });
		else if (level.take > level.items.length)
			out.push({ severity: 'error', code: 'level_takes_too_many', level: level.code });
		else if (level.items.filter((item) => item.inStock && item.live).length < level.take) {
			out.push({ severity: 'error', code: 'level_sold_out', level: level.code });
		}
		for (const item of level.items) {
			if (item.isBundle)
				out.push({ severity: 'error', code: 'item_is_bundle', level: level.code, key: item.key });
			else if (!item.live)
				out.push({ severity: 'error', code: 'item_not_live', level: level.code, key: item.key });
		}
	}
	for (const extra of input.extras) {
		if (extra.isBundle) out.push({ severity: 'error', code: 'item_is_bundle', key: extra.key });
		else if (!extra.live) out.push({ severity: 'error', code: 'item_not_live', key: extra.key });
	}
	const { method, params } = input.bundle;
	for (const field of method.inputs) {
		if (typeof params[field.code] !== 'number')
			out.push({ severity: 'error', code: 'input_missing', input: field.code });
	}
	if (out.length === 0) {
		// Every combination: the set must not cost more than its pieces bought separately today (sales included).
		for (const picks of combinations(input.bundle.levels, 2000)) {
			const quote = quoteBundle(input.bundle, { picks }, now);
			if (!quote.ok) continue;
			const piecesToday = quote.pieces.reduce((sum, piece) => sum + piece.todayINR, 0);
			if (quote.setPriceINR > piecesToday + 0.005) {
				out.push({
					severity: input.dearerReason ? 'warn' : 'error',
					code: input.dearerReason ? 'set_dearer_kept' : 'set_dearer',
					picks,
					totalINR: quote.setPriceINR,
					separatelyINR: piecesToday,
				});
				break;
			}
		}
	}
	out.push(...garmentBand(input, now));
	if (!out.some((check) => check.severity === 'error')) out.push({ severity: 'ok', code: 'all_good' });
	return out;
}

/**
 * A piece whose share of the set price falls under another GST rate than its own price (a garment's band, read from
 * RS-HSN-RATES through `gstRateOf`): billed at its share (owner-final, 22 Nov 2026), its GST rate would differ from the
 * piece sold alone. A warning only, until the CA answers B2.9; each piece is named once, from the first combination that
 * shows it.
 */
function garmentBand(input: CheckInput, now: Date): BundleCheck[] {
	const rateOf = input.gstRateOf;
	const hsnOf = new Map(
		[...input.levels.flatMap((level) => level.items), ...input.extras].flatMap((item) =>
			item.hsn ? [[item.key, item.hsn] as const] : [],
		),
	);
	if (!rateOf || hsnOf.size === 0) return [];
	const out: BundleCheck[] = [];
	const named = new Set<string>();
	for (const picks of combinations(input.bundle.levels, 500)) {
		const quote = quoteBundle(input.bundle, { picks }, now);
		if (!quote.ok) continue;
		const shares = splitShares(
			quote.setPriceINR,
			quote.pieces.map((piece) => ({ key: piece.key, weightINR: piece.priceInSetINR })),
		);
		for (const piece of quote.pieces) {
			const hsn = hsnOf.get(piece.key);
			if (!hsn || named.has(piece.key)) continue;
			const quantity = Math.max(1, piece.quantity);
			// splitShares gives every piece it was handed a share.
			const share = (shares.get(piece.key) as number) / quantity;
			const own = piece.todayINR / quantity;
			if (rateOf(hsn, share) !== rateOf(hsn, own)) {
				named.add(piece.key);
				out.push({
					severity: 'warn',
					code: 'garment_band',
					key: piece.key,
					totalINR: Math.round(share * 100) / 100,
					separatelyINR: Math.round(own * 100) / 100,
				});
			}
		}
	}
	return out;
}

export const blocksGoLive = (checks: readonly BundleCheck[]): boolean =>
	checks.some((check) => check.severity === 'error');
