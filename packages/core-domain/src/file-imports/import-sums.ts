import type { ExactSum, FileImportMark, FileImportRow } from '@saha-textile/contracts';

/** The sums every import keeps beside its kind's own: the lines its rows take, the blank ones, and a print of every row. */
export const LINES = 'lines';
export const BLANK = 'blank';
export const PRINT = 'print';

export type ExactSums = Readonly<Record<string, ExactSum>>;

/** Two lots of sums added up, whole numbers of any length. */
export function sumsWith(one: ExactSums, other: Readonly<Record<string, bigint | ExactSum>>): Record<string, ExactSum> {
	const sums: Record<string, ExactSum> = { ...one };
	for (const [key, more] of Object.entries(other)) sums[key] = String(BigInt(sums[key] ?? 0) + BigInt(more));
	return sums;
}

/** What has to be added to one lot of sums to get another. */
export function sumsBetween(
	one: Readonly<Record<string, bigint>>,
	other: Readonly<Record<string, bigint>>,
): Record<string, ExactSum> {
	return sumsWith(sumsWith({}, other), Object.fromEntries(Object.entries(one).map(([key, sum]) => [key, -sum])));
}

/** Whether two lots of sums say the same; a sum that isn't there is nil. */
export function sameSums(one: ExactSums, other: ExactSums): boolean {
	return [...new Set([...Object.keys(one), ...Object.keys(other)])].every(
		(key) => BigInt(one[key] ?? 0) === BigInt(other[key] ?? 0),
	);
}

/** How often each mark came up, with those of more rows. */
export function addMarks(
	counts: Readonly<Record<string, number>>,
	marks: readonly FileImportMark[],
): Record<string, number> {
	const more: Record<string, number> = { ...counts };
	for (const { code } of marks) more[code] = (more[code] ?? 0) + 1;
	return more;
}

/** Something as text, with the names in it in one order: the database may give them back in another. */
export function inOneOrder(value: unknown): string {
	return JSON.stringify(value, (_key, part: unknown) =>
		part && typeof part === 'object' && !Array.isArray(part)
			? Object.fromEntries(Object.entries(part).sort(([one], [other]) => (one < other ? -1 : 1)))
			: part,
	);
}

/**
 * A number that stands for what a row holds. Added up over all rows, in whatever order, it shows a row that was lost,
 * doubled or changed. (A hash of 53 bits after cyrb53, public domain; nobody has to be kept from forging it.)
 */
export function printOf(row: Pick<FileImportRow, 'row' | 'from' | 'to' | 'values' | 'marks'>): bigint {
	const text = inOneOrder([row.row, row.from, row.to, row.values, row.marks]);
	let [high, low] = [0xdeadbeef, 0x41c6ce57];
	for (let at = 0; at < text.length; at += 1) {
		const unit = text.charCodeAt(at);
		high = Math.imul(high ^ unit, 2654435761);
		low = Math.imul(low ^ unit, 1597334677);
	}
	high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
	low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
	return BigInt(4294967296 * (2097151 & low) + (high >>> 0));
}
