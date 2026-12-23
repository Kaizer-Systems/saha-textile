/**
 * Loader files for the Brand Kit (loader brief version 3, owner 1 Dec 2026): animated SVG or WebP, kept as uploaded on
 * the CDN, never resized or flattened to one frame. An SVG is rebuilt from an allowlist first, in the manner of the
 * blog's article markup: every byte written back is either escaped text or a tag this module wrote itself, so no
 * script, event handler, foreign content or outside link survives, even when the file is opened on its own.
 */

/** SVG elements a loader may use, in their real (case-sensitive) names. */
const ELEMENTS = new Set([
	'svg',
	'g',
	'defs',
	'symbol',
	'use',
	'path',
	'rect',
	'circle',
	'ellipse',
	'line',
	'polyline',
	'polygon',
	'text',
	'tspan',
	'textPath',
	'image',
	'clipPath',
	'mask',
	'linearGradient',
	'radialGradient',
	'stop',
	'pattern',
	'title',
	'desc',
	'style',
	'animate',
	'animateTransform',
	'animateMotion',
	'mpath',
	'set',
]);

/** Elements dropped together with everything inside them. */
const DROP_WITH_CONTENT = new Set(['script', 'foreignObject', 'iframe', 'object', 'embed', 'audio', 'video']);

/** Attributes any kept element may carry: geometry, paint, text, animation and accessibility. */
const ATTRIBUTES = new Set([
	'id',
	'class',
	'style',
	'transform',
	'viewBox',
	'version',
	'xmlns',
	'xmlns:xlink',
	'width',
	'height',
	'x',
	'y',
	'x1',
	'y1',
	'x2',
	'y2',
	'cx',
	'cy',
	'r',
	'rx',
	'ry',
	'fx',
	'fy',
	'd',
	'points',
	'pathLength',
	'href',
	'xlink:href',
	'preserveAspectRatio',
	'fill',
	'fill-opacity',
	'fill-rule',
	'stroke',
	'stroke-width',
	'stroke-linecap',
	'stroke-linejoin',
	'stroke-dasharray',
	'stroke-dashoffset',
	'stroke-opacity',
	'stroke-miterlimit',
	'opacity',
	'visibility',
	'display',
	'clip-path',
	'clip-rule',
	'clipPathUnits',
	'mask',
	'maskUnits',
	'maskContentUnits',
	'offset',
	'stop-color',
	'stop-opacity',
	'gradientUnits',
	'gradientTransform',
	'spreadMethod',
	'patternUnits',
	'patternContentUnits',
	'patternTransform',
	'font-family',
	'font-size',
	'font-weight',
	'font-style',
	'text-anchor',
	'dominant-baseline',
	'letter-spacing',
	'textLength',
	'lengthAdjust',
	'startOffset',
	'role',
	'aria-label',
	'aria-hidden',
	// SMIL animation, written as one string: a quoted `from` reads as a module import to the purity check.
	...'attributeName attributeType begin dur end repeatCount repeatDur restart values keyTimes keySplines keyPoints calcMode from to by type additive accumulate rotate path'.split(
		' ',
	),
]);

/** Inside the file only, or a picture carried inside it: nothing is fetched from anywhere else. */
const LOCAL_LINK = /^#[A-Za-z_][\w.-]*$/;
const EMBEDDED_PICTURE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/;

const TAG = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/;
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const ENTITY = /^&(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|amp|lt|gt|quot|apos);/;

const escapeAttribute = (value: string): string =>
	value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const decodeAttribute = (value: string): string =>
	value
		.replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
		.replace(/&#(\d+);?/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');

/** Style without a way out: no `@import`, no `url()` but to a place in the file, no script or old browser bindings. */
export function safeLoaderCss(css: string): boolean {
	const compact = css.replace(/\\/g, '').replace(/\s+/g, '').toLowerCase();
	if (/@import|expression\(|javascript:|behavior:|-moz-binding|<\/?\w/.test(compact)) return false;
	return [...compact.matchAll(/url\(([^)]*)\)/g)].every((match) => /^['"]?#/.test(match[1] as string));
}

function attributesFor(raw: string): string {
	const kept: string[] = [];
	const seen = new Set<string>();
	for (const match of raw.matchAll(ATTRIBUTE)) {
		// The name group always takes part.
		const name = match[1] as string;
		if (!ATTRIBUTES.has(name) || seen.has(name)) continue;
		const value = decodeAttribute(match[2] ?? match[3] ?? match[4] ?? '').trim();
		if ((name === 'href' || name === 'xlink:href') && !LOCAL_LINK.test(value) && !EMBEDDED_PICTURE.test(value))
			continue;
		if (name === 'style' && !safeLoaderCss(value)) continue;
		if (/^(?:fill|stroke|clip-path|mask)$/.test(name) && /url\(/i.test(value) && !/^url\(['"]?#/i.test(value))
			continue;
		seen.add(name);
		kept.push(`${name}="${escapeAttribute(value)}"`);
	}
	return kept.length ? ` ${kept.join(' ')}` : '';
}

function escapeText(text: string): string {
	let out = '';
	for (let index = 0; index < text.length; index += 1) {
		const char = text[index] as string;
		// Text never holds '<': the reader stops at every one.
		if (char === '>') out += '&gt;';
		else if (char === '&') {
			const entity = ENTITY.exec(text.slice(index));
			if (entity) {
				out += entity[0];
				index += entity[0].length - 1;
			} else out += '&amp;';
		} else out += char;
	}
	return out;
}

/** An SVG rebuilt from the allowlist; null when what is left is not an SVG drawing or its style is unsafe. */
export function sanitizeLoaderSvg(input: string): string | null {
	let out = '';
	let index = 0;
	let dropping: { name: string; depth: number } | null = null;
	let inStyle = false;
	let styleText = '';
	const source = input.split(String.fromCharCode(0)).join('');

	while (index < source.length) {
		const next = source.indexOf('<', index);
		const textEnd = next === -1 ? source.length : next;
		if (textEnd > index && !dropping) {
			const text = source.slice(index, textEnd);
			if (inStyle) styleText += text;
			else out += escapeText(text);
		}
		if (next === -1) break;
		index = next;

		if (source.startsWith('<!--', index)) {
			const close = source.indexOf('-->', index + 4);
			index = close === -1 ? source.length : close + 3;
			continue;
		}
		// Declarations, a DOCTYPE (with any entities it would define) and CDATA are all dropped.
		if (source.startsWith('<!', index) || source.startsWith('<?', index)) {
			const close = source.indexOf('>', index);
			index = close === -1 ? source.length : close + 1;
			continue;
		}

		const match = TAG.exec(source.slice(index));
		if (!match) {
			if (!dropping && !inStyle) out += '&lt;';
			index += 1;
			continue;
		}
		index += match[0].length;
		const closing = match[1] === '/';
		const selfClosing = match[4] === '/';
		// The tag-name group always takes part.
		const name = match[2] as string;

		if (dropping) {
			if (name === dropping.name) dropping.depth += closing ? -1 : selfClosing ? 0 : 1;
			if (dropping.depth === 0) dropping = null;
			continue;
		}
		if (DROP_WITH_CONTENT.has(name) || /^on/i.test(name)) {
			if (!closing && !selfClosing) dropping = { name, depth: 1 };
			continue;
		}
		if (!ELEMENTS.has(name)) continue;
		if (name === 'style') {
			if (closing) {
				if (!safeLoaderCss(styleText)) return null;
				out += `${escapeText(styleText)}</style>`;
				inStyle = false;
				styleText = '';
			} else if (!selfClosing) {
				out += '<style>';
				inStyle = true;
			}
			continue;
		}
		if (closing) {
			out += `</${name}>`;
			continue;
		}
		// The attributes group always takes part (empty when there are none).
		out += `<${name}${attributesFor(match[3] as string)}${selfClosing ? '/' : ''}>`;
	}
	const svg = out.trim();
	return inStyle || !/^<svg[\s>]/.test(svg) || !svg.endsWith('</svg>') ? null : svg;
}

export type LoaderFileType = 'image/svg+xml' | 'image/webp';

export type LoaderFileCheck =
	| { ok: true; body: Uint8Array; extension: 'svg' | 'webp' }
	| { ok: false; reason: 'loader_file_too_big' | 'loader_file_not_svg' | 'loader_file_not_webp' };

/** UTF-8 text from bytes and back; the caller brings its platform's own. */
export interface LoaderTextCodec {
	decode(bytes: Uint8Array): string;
	encode(text: string): Uint8Array;
}

/** A loader file as the CDN will hold it, or why it is refused. */
export function checkLoaderFile(
	bytes: Uint8Array,
	type: LoaderFileType,
	maxBytes: number,
	codec: LoaderTextCodec,
): LoaderFileCheck {
	if (bytes.length === 0 || bytes.length > maxBytes) return { ok: false, reason: 'loader_file_too_big' };
	if (type === 'image/webp') {
		const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
		if (bytes.length < 12 || ascii(0, 4) !== 'RIFF' || ascii(8, 12) !== 'WEBP')
			return { ok: false, reason: 'loader_file_not_webp' };
		return { ok: true, body: bytes, extension: 'webp' };
	}
	const clean = sanitizeLoaderSvg(codec.decode(bytes));
	if (!clean) return { ok: false, reason: 'loader_file_not_svg' };
	return { ok: true, body: codec.encode(clean), extension: 'svg' };
}
