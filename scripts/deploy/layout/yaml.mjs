/**
 * The small part of YAML a layout file uses (docker/production/layouts/README.md): block mappings and lists,
 * `{ … }` and `[ … ]` that may run over several lines, comments, whole numbers, and plain, "double" or 'single'
 * quoted text. Anything else (anchors, tags, `|` text, several documents, tabs) is refused with its line number, so
 * a file means the same thing to this reader, to the Release Console and to a person. The deploy job runs this in a
 * bare checkout, with no package installed.
 */

export class LayoutError extends Error {}

/** Keys that would reach an object's prototype. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const KEY = /^([A-Za-z0-9_.-]+)\s*:(?:\s+|$)(.*)$/;
const NUMBER = /^-?(?:0|[1-9]\d*)$/;

/**
 * Cuts a line's comment: a `#` at the start or after a space, outside quotes.
 * @param {string} line
 * @param {number} number
 */
function withoutComment(line, number) {
	let quote = '';
	for (let i = 0; i < line.length; i += 1) {
		const c = line[i];
		if (quote === '"') {
			if (c === '\\') i += 1;
			else if (c === '"') quote = '';
		} else if (quote === "'") {
			if (c === "'") {
				if (line[i + 1] === "'") i += 1;
				else quote = '';
			}
		} else if (c === '"' || c === "'") {
			quote = c;
		} else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
			return line.slice(0, i).trimEnd();
		}
	}
	if (quote) throw new LayoutError(`Line ${number}: a quote is not closed.`);
	return line.trimEnd();
}

/**
 * @typedef {{ indent: number, text: string, number: number }} Line
 */

/**
 * @param {string} source
 * @returns {Line[]}
 */
function readLines(source) {
	/** @type {Line[]} */
	const lines = [];
	for (const [index, raw] of source.replace(/\r\n/g, '\n').split('\n').entries()) {
		const number = index + 1;
		if (/^\s*\t/.test(raw)) throw new LayoutError(`Line ${number}: indent with spaces, not tabs.`);
		const text = withoutComment(raw, number);
		if (text.trim() === '') continue;
		if (/^(---|\.\.\.)(\s|$)/.test(text)) throw new LayoutError(`Line ${number}: a layout file is one document.`);
		lines.push({ indent: text.length - text.trimStart().length, text: text.trim(), number });
	}
	return lines;
}

/**
 * Reads one scalar: quoted text, a whole number, true or false, or plain text.
 * @param {string} raw
 * @param {number} number
 * @returns {string | number | boolean}
 */
export function readScalar(raw, number) {
	const text = raw.trim();
	if (text.startsWith('"')) {
		if (!/^"(?:[^"\\]|\\.)*"$/.test(text)) throw new LayoutError(`Line ${number}: the quoted text is not closed.`);
		return text.slice(1, -1).replace(/\\(.)/g, (_, c) => {
			if (c === 'n') return '\n';
			if (c === 't') return '\t';
			if (c === '"' || c === '\\') return c;
			throw new LayoutError(`Line ${number}: \\${c} is not an escape a layout file uses.`);
		});
	}
	if (text.startsWith("'")) {
		if (!/^'(?:[^']|'')*'$/.test(text)) throw new LayoutError(`Line ${number}: the quoted text is not closed.`);
		return text.slice(1, -1).replace(/''/g, "'");
	}
	if (text === '') throw new LayoutError(`Line ${number}: a value is missing.`);
	if (/^[&*!|>%@`]/.test(text)) {
		throw new LayoutError(`Line ${number}: anchors, tags and block text are not used in a layout file.`);
	}
	if (/[{}[\]]/.test(text) || /:(\s|$)/.test(text)) {
		throw new LayoutError(`Line ${number}: put text with brackets or ": " in quotes.`);
	}
	if (text === 'true' || text === 'false') return text === 'true';
	return NUMBER.test(text) ? Number(text) : text;
}

/**
 * @param {string} key
 * @param {Record<string, unknown>} into
 * @param {number} number
 */
function checkKey(key, into, number) {
	if (UNSAFE_KEYS.has(key)) throw new LayoutError(`Line ${number}: ${key} cannot be a name.`);
	if (Object.hasOwn(into, key)) throw new LayoutError(`Line ${number}: ${key} is written twice.`);
}

/**
 * Reads a `{ … }` or `[ … ]` value whose text is complete (brackets balanced).
 * @param {string} text
 * @param {number} number
 */
function readFlow(text, number) {
	let at = 0;
	const skip = () => {
		while (at < text.length && /\s/.test(text[at])) at += 1;
	};
	const scalarEnd = () => {
		let quote = '';
		let i = at;
		for (; i < text.length; i += 1) {
			const c = text[i];
			if (quote === '"') {
				if (c === '\\') i += 1;
				else if (c === '"') quote = '';
			} else if (quote === "'") {
				if (c === "'" && text[i + 1] === "'") i += 1;
				else if (c === "'") quote = '';
			} else if (c === '"' || c === "'") quote = c;
			else if (c === ',' || c === '}' || c === ']') break;
			else if (c === ':' && /\s/.test(text.charAt(i + 1))) break;
		}
		return i;
	};
	/** @returns {unknown} */
	const value = () => {
		skip();
		if (text[at] === '{') return mapping();
		if (text[at] === '[') return list();
		const end = scalarEnd();
		const raw = text.slice(at, end);
		at = end;
		return readScalar(raw, number);
	};
	const mapping = () => {
		at += 1;
		/** @type {Record<string, unknown>} */
		const out = {};
		skip();
		if (text[at] === '}') {
			at += 1;
			return out;
		}
		for (;;) {
			skip();
			const end = scalarEnd();
			const key = readScalar(text.slice(at, end), number);
			at = end;
			if (typeof key !== 'string' || text[at] !== ':') {
				throw new LayoutError(`Line ${number}: each entry in { } is name: value.`);
			}
			at += 1;
			checkKey(key, out, number);
			out[key] = value();
			skip();
			if (text[at] === ',') {
				at += 1;
				continue;
			}
			if (text[at] === '}') {
				at += 1;
				return out;
			}
			throw new LayoutError(`Line ${number}: expected , or } in { }.`);
		}
	};
	const list = () => {
		at += 1;
		/** @type {unknown[]} */
		const out = [];
		skip();
		if (text[at] === ']') {
			at += 1;
			return out;
		}
		for (;;) {
			out.push(value());
			skip();
			if (text[at] === ',') {
				at += 1;
				continue;
			}
			if (text[at] === ']') {
				at += 1;
				return out;
			}
			throw new LayoutError(`Line ${number}: expected , or ] in [ ].`);
		}
	};
	const out = value();
	skip();
	if (at !== text.length) throw new LayoutError(`Line ${number}: something follows the closing bracket.`);
	return out;
}

/** How far the brackets in a text are from balanced (quotes skipped). */
function openBrackets(text) {
	let depth = 0;
	let quote = '';
	for (let i = 0; i < text.length; i += 1) {
		const c = text[i];
		if (quote === '"') {
			if (c === '\\') i += 1;
			else if (c === '"') quote = '';
		} else if (quote === "'") {
			if (c === "'") quote = '';
		} else if (c === '"' || c === "'") quote = c;
		else if (c === '{' || c === '[') depth += 1;
		else if (c === '}' || c === ']') depth -= 1;
	}
	return depth;
}

/**
 * Parses a layout file's text into plain objects, lists, text and numbers.
 * @param {string} source
 * @returns {unknown}
 */
export function parseYaml(source) {
	const lines = readLines(source);
	let at = 0;

	/** A value that starts on this line's text; a { or [ may take the lines after it. */
	const inlineValue = (/** @type {string} */ text, /** @type {number} */ number) => {
		if (!text.startsWith('{') && !text.startsWith('[')) return readScalar(text, number);
		let whole = text;
		while (openBrackets(whole) > 0) {
			if (at >= lines.length) throw new LayoutError(`Line ${number}: a bracket is not closed.`);
			whole += ` ${lines[at].text}`;
			at += 1;
		}
		return readFlow(whole, number);
	};

	/** @returns {unknown} */
	const block = (/** @type {number} */ indent) => {
		const first = lines[at];
		return first.text.startsWith('- ') || first.text === '-' ? sequence(indent) : mapping(indent);
	};

	const mapping = (/** @type {number} */ indent) => {
		/** @type {Record<string, unknown>} */
		const out = {};
		while (at < lines.length && lines[at].indent === indent) {
			const { text, number } = lines[at];
			const match = KEY.exec(text);
			if (!match || text.startsWith('- ')) throw new LayoutError(`Line ${number}: expected name: value.`);
			const [, key, rest] = match;
			checkKey(key, out, number);
			at += 1;
			if (rest !== '') {
				out[key] = inlineValue(rest, number);
			} else if (at < lines.length && lines[at].indent > indent) {
				out[key] = block(lines[at].indent);
			} else if (at < lines.length && lines[at].indent === indent && lines[at].text.startsWith('- ')) {
				// A list may sit at its key's own indent.
				out[key] = sequence(indent);
			} else {
				throw new LayoutError(`Line ${number}: ${key} has no value.`);
			}
		}
		if (at < lines.length && lines[at].indent > indent) {
			throw new LayoutError(`Line ${lines[at].number}: this line is indented more than the lines above it.`);
		}
		return out;
	};

	const sequence = (/** @type {number} */ indent) => {
		/** @type {unknown[]} */
		const out = [];
		while (at < lines.length && lines[at].indent === indent && lines[at].text.startsWith('- ')) {
			const { text, number } = lines[at];
			const rest = text.slice(2).trim();
			if (KEY.test(rest) && !rest.startsWith('"') && !rest.startsWith("'")) {
				// `- name: value` starts a mapping whose other entries sit two spaces further in.
				lines[at] = { indent: indent + 2, text: rest, number };
				out.push(mapping(indent + 2));
			} else {
				at += 1;
				out.push(inlineValue(rest, number));
			}
		}
		if (at < lines.length && lines[at].indent > indent) {
			throw new LayoutError(`Line ${lines[at].number}: this line is indented more than the lines above it.`);
		}
		return out;
	};

	if (lines.length === 0) throw new LayoutError('The layout file is empty.');
	if (lines[0].indent !== 0) throw new LayoutError(`Line ${lines[0].number}: the file must start at the left edge.`);
	// mapping(0) reads every line: a line further in than its block has already been refused.
	return mapping(0);
}

/** Text as a layout file writes it: plain when that reads back the same, else in double quotes. */
export function yamlText(value) {
	if (typeof value === 'number') return String(value);
	// Text that would read back as a number or as true or false is quoted.
	if (/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !NUMBER.test(value) && !/^(true|false)$/.test(value)) {
		return value;
	}
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;
}
