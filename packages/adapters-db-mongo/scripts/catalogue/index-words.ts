import type { CompiledIndex } from './models';

/**
 * C4: an index in plain words, as a kind and a line: `{ orderNumber: 1 } { unique: true }` reads "Unique · order
 * number"; a TTL index reads "Expires · 30 days after created"; a compound one reads "Finds · status, then created,
 * newest first".
 */
export type IndexWords = {
	kind: 'Unique' | 'Expires' | 'Finds' | 'Searches' | 'Places';
	text: string;
	/** The index exactly as declared, for a reader who wants the keys and options. */
	declared: string;
};

/** `buyer.customerId` → "buyer customer"; `createdAt` → "created"; `orderNumber` → "order number". */
export function fieldWords(path: string): string {
	return path
		.split(/\[\]\.|\./)
		.map((part) =>
			part
				.replace(/^_id$/, 'id')
				.replace(/(?<=[a-z0-9])(Ids|Id|At)$/, '')
				.replace(/(?<=[a-z0-9])([A-Z])/g, ' $1')
				.replace(/INR\b/, ' in rupees')
				.toLowerCase(),
		)
		.join(' ')
		.replace(/\s+/g, ' ')
		.trim();
}

const UNITS: ReadonlyArray<[number, string]> = [
	[86_400, 'day'],
	[3_600, 'hour'],
	[60, 'minute'],
	[1, 'second'],
];

/** 2592000 → "30 days"; 900 → "15 minutes"; 90 → "90 seconds". */
export function duration(seconds: number): string {
	for (const [size, unit] of UNITS) {
		if (seconds % size === 0) {
			const count = seconds / size;
			return `${count.toLocaleString('en-IN')} ${unit}${count === 1 ? '' : 's'}`;
		}
	}
	return `${seconds} seconds`;
}

function keyWords(path: string, direction: unknown, dates: ReadonlySet<string>): string {
	const words = fieldWords(path);
	if (direction === -1) return `${words}, ${dates.has(path) ? 'newest' : 'highest'} first`;
	return words;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The documents a partial index covers, in words: ", when order number key is set". */
function partialWords(filter: unknown): string {
	if (!isRecord(filter)) return '';
	const parts = Object.entries(filter).map(([path, condition]) => {
		const words = fieldWords(path);
		if (isRecord(condition)) {
			// `$gte: ''` is `IS_TEXT` of the models: every text, and nothing that isn't one.
			if ('$type' in condition || condition.$gte === '' || condition.$exists === true || '$ne' in condition)
				return `${words} is set`;
			if (Array.isArray(condition.$in)) return `${words} is ${condition.$in.map(String).join(' or ')}`;
			return `${words} matches a condition`;
		}
		if (condition === null) return `${words} is not set`;
		return `${words} is ${String(condition)}`;
	});
	return parts.length ? `, when ${parts.join(' and ')}` : '';
}

/** Describes one index; `dates` holds the date fields, so a descending date reads "newest first". */
export function describeIndex(index: CompiledIndex, dates: ReadonlySet<string> = new Set()): IndexWords {
	const declared = `${JSON.stringify(index.keys)}${Object.keys(index.options).length ? ` ${JSON.stringify(index.options)}` : ''}`;
	const entries = Object.entries(index.keys);
	const when = partialWords(index.options.partialFilterExpression) + (index.options.sparse ? ', when set' : '');
	const seconds = index.options.expireAfterSeconds;
	if (typeof seconds === 'number') {
		const field = entries[0]?.[0] ?? '';
		const text =
			seconds === 0
				? `at its ${fieldWords(field).replace(/\bexpires$/, 'expiry')} time`
				: `${duration(seconds)} after ${fieldWords(field)}`;
		return { kind: 'Expires', text: `${text}${when}`, declared };
	}
	const text = entries.filter(([, direction]) => direction === 'text').map(([path]) => fieldWords(path));
	if (text.length > 0 || isRecord(index.options.weights)) {
		const fields = text.length
			? text
			: Object.keys(index.options.weights as Record<string, unknown>).map(fieldWords);
		return { kind: 'Searches', text: `the words in ${fields.join(', ')}${when}`, declared };
	}
	const places = entries.filter(([, direction]) => direction === '2dsphere' || direction === '2d');
	if (places.length > 0) {
		return { kind: 'Places', text: `${places.map(([path]) => fieldWords(path)).join(', ')}${when}`, declared };
	}
	const words = entries.map(([path, direction]) => keyWords(path, direction, dates)).join(', then ');
	return { kind: index.options.unique ? 'Unique' : 'Finds', text: `${words}${when}`, declared };
}
