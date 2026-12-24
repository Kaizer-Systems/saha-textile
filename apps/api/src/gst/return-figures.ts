import { GstReturnDraft } from '@saha-textile/contracts';

/**
 * The parts of a GST return draft worked out from the books: what Approve compares (copy check 6). A GSTR-3B's credit
 * list is one of them: a bill entered again in place of another moves no total, but is another bill's credit.
 */
const FIGURES = GstReturnDraft.pick({
	summary: true,
	problems: true,
	portal: true,
	setOff: true,
	isdShares: true,
	credit: true,
});

/** Rounds away float noise from adding the same amounts in another order; real amounts carry at most paise. */
const steady = (value: number): number => Math.round(value * 1e6) / 1e6;

/**
 * One text for a value, whatever order its keys or list rows were kept in: object keys sorted, empty values (null,
 * undefined) left out, list rows sorted by their own text, numbers rounded past any float noise.
 */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).sort().join(',')}]`;
	if (value && typeof value === 'object')
		return `{${Object.entries(value)
			.filter(([, item]) => item !== null && item !== undefined)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
			.join(',')}}`;
	return JSON.stringify(typeof value === 'number' ? steady(value) : value);
}

/** Read through the draft's schema, so defaults fill in the same way on both sides; kept as it is when it doesn't fit. */
function figuresOf(value: unknown): unknown {
	const read = FIGURES.safeParse(value);
	return read.success ? read.data : value;
}

/**
 * Whether two sets of return figures agree: the prepared draft's own copy (as the database kept it) and the return
 * worked out from the books now.
 */
export function sameReturnFigures(prepared: unknown, now: unknown): boolean {
	return canonical(figuresOf(prepared)) === canonical(figuresOf(now));
}
