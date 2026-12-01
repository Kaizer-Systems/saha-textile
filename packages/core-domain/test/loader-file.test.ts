import { describe, expect, it } from 'vitest';

import { checkLoaderFile as check, safeLoaderCss, sanitizeLoaderSvg } from '../src/media/loader-file';

const codec = {
	decode: (bytes: Uint8Array) => new TextDecoder().decode(bytes),
	encode: (text: string) => new TextEncoder().encode(text),
};
const checkLoaderFile = (bytes: Uint8Array, type: 'image/svg+xml' | 'image/webp', max: number) =>
	check(bytes, type, max, codec);

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const wrap = (inner: string, attrs = 'viewBox="0 0 10 10"') => `<svg ${attrs}>${inner}</svg>`;

describe('sanitizeLoaderSvg (Brand Kit loader files, owner 1 Dec 2026)', () => {
	it('keeps an animated drawing as it is, case-sensitive names and self-closing tags included', () => {
		const svg = wrap(
			'<defs><clipPath id="c"><rect x="0" y="0" width="5" height="5"/></clipPath></defs>' +
				'<g clip-path="url(#c)" style="--a:3deg;animation-delay:.1s"><path d="M0,0 L1,1" pathLength="100"/>' +
				'<animateTransform attributeName="transform" type="rotate" dur="2s" repeatCount="indefinite" values="0;360"/></g>' +
				`<image href="${PNG}" x="1" y="1" width="8" height="8"/><use xlink:href="#c"/>` +
				'<style>.a{fill:url(#c)}@keyframes s{to{opacity:0}}</style><text><textPath href="#c">10 20</textPath></text>',
			'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" role="img" aria-label="Loom"',
		);
		expect(sanitizeLoaderSvg(svg)).toBe(svg);
	});

	it('drops scripts, foreign content and event handlers, with whatever is inside them', () => {
		const out = sanitizeLoaderSvg(
			wrap(
				'<script>alert(1)<script>x</script>y</script><foreignObject><div onclick="x">hi</div></foreignObject>' +
					'<onload>z</onload><onx/><g onclick="alert(1)" fill="red"><script/>ok</g><iframe src="x"/>',
			),
		);
		expect(out).toBe(wrap('<g fill="red">ok</g>'));
	});

	it('lets links point only inside the file or at a picture carried in it, and fills only at paint in the file', () => {
		const out = sanitizeLoaderSvg(
			wrap(
				'<image href="https://evil.test/x.png"/><image href="&#x6a;avascript:alert(1)"/><use href="#ok"/>' +
					`<image xlink:href="${PNG}"/><use href="data:image/svg+xml;base64,PHN2Zy8+"/>` +
					'<rect fill="url(https://evil.test/p.svg#a)" stroke="url(#g)" mask="url(\'#m\')"/>',
			),
		);
		expect(out).toBe(
			wrap(
				`<image/><image/><use href="#ok"/><image xlink:href="${PNG}"/><use/><rect stroke="url(#g)" mask="url('#m')"/>`,
			),
		);
	});

	it('drops what the allowlist does not know, keeping the text inside, and the first of a repeated attribute', () => {
		expect(sanitizeLoaderSvg(wrap('<a href="#x"><circle r="1" r="2" bogus="1" data-x="y" hidden/></a>'))).toBe(
			wrap('<circle r="1"/>'),
		);
	});

	it('reads values in any quoting, and sees through entities a scheme could hide behind', () => {
		expect(
			sanitizeLoaderSvg(
				wrap(
					`<image href='&#106;avascript:x'/><g fill='red' stroke=blue opacity/><use href=#a />` +
						'<script><script/>still dropped</script><rect/>',
				),
			),
		).toBe(wrap('<image/><g fill="red" stroke="blue" opacity=""/><use href="#a"/><rect/>'));
	});

	it('takes out comments, declarations, a DOCTYPE and its entities, CDATA markers, NUL bytes', () => {
		const out = sanitizeLoaderSvg(
			'<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "boom">]>' +
				wrap('<!-- note --><title>A\u0000 &amp; B &x; &copy; 1 > 0</title><!-- left open'),
		);
		expect(out).toBeNull();
		expect(sanitizeLoaderSvg(wrap('<title>A\u0000 &amp; B &x; 1 > 0 &lt;</title><!-- a -->'))).toBe(
			wrap('<title>A &amp; B &amp;x; 1 &gt; 0 &lt;</title>'),
		);
	});

	it('escapes a stray "<" in text, and drops one inside style or inside a dropped element', () => {
		expect(sanitizeLoaderSvg(wrap('<title>1 < 2</title>'))).toBe(wrap('<title>1 &lt; 2</title>'));
		expect(sanitizeLoaderSvg(wrap('<style>.a{opacity:1}< </style>'))).toBe(wrap('<style>.a{opacity:1} </style>'));
		expect(sanitizeLoaderSvg(wrap('<script>1 < 2</script><style/>'))).toBe(wrap(''));
	});

	it('refuses a file whose style could fetch or run something, and a style attribute that could', () => {
		expect(sanitizeLoaderSvg(wrap('<style>@import url(x.css);</style>'))).toBeNull();
		expect(sanitizeLoaderSvg(wrap('<style>.a{background:url(https://x.test/a.png)}</style>'))).toBeNull();
		expect(sanitizeLoaderSvg(wrap('<g style="background:url(//x.test)"/>'))).toBe(wrap('<g/>'));
	});

	it('is not an SVG drawing without an svg root, with an open style, or without its end', () => {
		expect(sanitizeLoaderSvg('<html><body>x</body></html>')).toBeNull();
		expect(sanitizeLoaderSvg('<svg><style>.a{}')).toBeNull();
		expect(sanitizeLoaderSvg('<svg><g>')).toBeNull();
		expect(sanitizeLoaderSvg('')).toBeNull();
		expect(sanitizeLoaderSvg('<svg></svg><!DOCTYPE never closed')).toBe('<svg></svg>');
	});
});

describe('safeLoaderCss', () => {
	it('allows animation and paint, and links only to a place in the file', () => {
		expect(
			safeLoaderCss(
				'.a{fill:url( "#g" );animation:x 2s}@media (prefers-reduced-motion:reduce){*{animation:none}}',
			),
		).toBe(true);
		for (const bad of [
			'@im\\port "x"',
			'a{width:expression(alert(1))}',
			'a{background:javascript:x}',
			'a{behavior:url(#x)}',
			'a{-moz-binding:url(#x)}',
			'</style><script>',
			'a{background:url(x.png)}',
		])
			expect(safeLoaderCss(bad), bad).toBe(false);
	});
});

describe('checkLoaderFile', () => {
	const bytes = (text: string) => new TextEncoder().encode(text);
	const webp = new Uint8Array([...bytes('RIFF'), 1, 2, 3, 4, ...bytes('WEBPVP8X')]);

	it('keeps a WebP byte for byte, and cleans an SVG', () => {
		expect(checkLoaderFile(webp, 'image/webp', 100)).toEqual({ ok: true, body: webp, extension: 'webp' });
		const svg = checkLoaderFile(bytes(wrap('<script/><g/>')), 'image/svg+xml', 100);
		expect(svg.ok && new TextDecoder().decode(svg.body)).toBe(wrap('<g/>'));
		expect(svg.ok && svg.extension).toBe('svg');
	});

	it('refuses an empty or too big file, a WebP that is not one, and an SVG that is not a drawing', () => {
		expect(checkLoaderFile(new Uint8Array(), 'image/webp', 100)).toEqual({
			ok: false,
			reason: 'loader_file_too_big',
		});
		expect(checkLoaderFile(webp, 'image/webp', 5)).toEqual({ ok: false, reason: 'loader_file_too_big' });
		expect(checkLoaderFile(bytes('RIFF1234WEBX'), 'image/webp', 100)).toEqual({
			ok: false,
			reason: 'loader_file_not_webp',
		});
		expect(checkLoaderFile(bytes('GIF89a'), 'image/webp', 100)).toEqual({
			ok: false,
			reason: 'loader_file_not_webp',
		});
		expect(checkLoaderFile(bytes('GIF89a-and-more'), 'image/webp', 100)).toEqual({
			ok: false,
			reason: 'loader_file_not_webp',
		});
		expect(checkLoaderFile(bytes('<html/>'), 'image/svg+xml', 100)).toEqual({
			ok: false,
			reason: 'loader_file_not_svg',
		});
	});
});
