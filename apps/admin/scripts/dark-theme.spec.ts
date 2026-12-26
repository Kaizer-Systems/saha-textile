import { resolve } from 'node:path';

import postcss from 'postcss';
import { compile } from 'sass';
import { describe, expect, it } from 'vitest';

import { colourOf, darkRulesOnly, isDarkSelector, stripDarkRules, withoutDarkRules } from './dark-theme.mjs';
import { AA_TEXT, contrast } from '../src/app/core/brand/theme-shades';

const THEME = `
@charset "UTF-8";
@font-face { font-family: x; src: url(x.woff2); }
@keyframes spin { from { color: red } to { color: blue } }
body { color: #222; background-color: #f9f9f6; }
body.dark-only { color: rgba(255, 255, 255, 0.6); background-color: #0b141d; }
/* the theme's own comment */
body.dark-only .card { background-color: #1c2128; padding: 40px; border: 1px solid #1d3436; border-radius: 4px; }
body.dark-only .card-header { border-bottom: none; }
body.dark-only .tree li:after { filter: invert(0.4); opacity: 0.8; }
body.dark-only .sidebar { animation: none; }
body.dark-only .skeleton { animation: shimmer 1s; display: none; }
body.dark-only .divider { border-top: 2px dashed; }
.badge, body.dark-only .badge { color: #fff; }
.dark-only-ish { color: red; }
@media (max-width: 767px) { body.dark-only .menu { color: #c9d1d9; margin: 0; } .menu { margin: 4px; } }
@media (max-width: 575px) { body.dark-only .only-layout { width: 10px; } }
`;

describe('isDarkSelector', () => {
	it('matches the class as a whole word only', () => {
		expect(isDarkSelector('body.dark-only .x')).toBe(true);
		expect(isDarkSelector('[dir=rtl] body.dark-only')).toBe(true);
		expect(isDarkSelector('.dark-only-ish')).toBe(false);
		expect(isDarkSelector('body.light-only')).toBe(false);
	});
});

describe('colourOf', () => {
	it('finds the colour inside a shorthand', () => {
		expect(colourOf('1px solid #1d3436')).toBe('#1d3436');
		expect(colourOf('2px dashed rgba(0, 0, 0, 0.5)')).toBe('rgba(0, 0, 0, 0.5)');
		expect(colourOf('1px solid var(--theme-color)')).toBe('var(--theme-color)');
		expect(colourOf('2px dashed')).toBeNull();
		expect(colourOf('none')).toBeNull();
	});

	it('keeps a nested colour function whole', () => {
		expect(colourOf('1px solid color-mix(in srgb, var(--theme-color) 10%, transparent)')).toBe(
			'color-mix(in srgb, var(--theme-color) 10%, transparent)',
		);
		expect(colourOf('1px dashed rgba(var(--theme-rgb), 0.5)')).toBe('rgba(var(--theme-rgb), 0.5)');
	});
});

describe('withoutDarkRules (the main stylesheet)', () => {
	it('drops dark selectors, keeps the light half of a mixed list, and prunes empty media', () => {
		const root = postcss.parse(THEME);
		expect(withoutDarkRules(root)).toBe(10);
		const css = root.toString();
		expect(css).not.toContain('dark-only ');
		expect(css).not.toMatch(/body\.dark-only[ ,{]/);
		expect(css).toContain('.badge { color: #fff; }');
		expect(css).toContain('.dark-only-ish');
		expect(css).toContain('.menu { margin: 4px; }');
		expect(css).not.toContain('575px');
		expect(css).toContain('@keyframes spin');
	});
});

describe('darkRulesOnly (the dark stylesheet)', () => {
	const report = { kept: new Map<string, number>(), notColour: [] as string[] };
	const css = darkRulesOnly(THEME, report);

	it('keeps only dark selectors, with their colours', () => {
		expect(css).toContain('body.dark-only { color: rgba(255, 255, 255, 0.6); background-color: #0b141d; }');
		expect(css).toContain('body.dark-only .badge { color: #fff; }');
		expect(css).not.toMatch(/(^|\n)\.badge/);
		expect(css).not.toContain('#f9f9f6');
		expect(css).not.toContain('dark-only-ish');
		expect(css).not.toContain('@font-face');
		expect(css).not.toContain('@keyframes');
		expect(css).not.toContain('@charset');
		expect(css).not.toContain('the theme');
	});

	it('leaves out anything that would move or resize, and says so', () => {
		expect(css).not.toMatch(/[{;]\s*(padding|border-radius|margin|display|width)\s*:/);
		expect(css).not.toContain('575px');
		expect(report.notColour).toEqual(
			expect.arrayContaining([
				'body.dark-only .card { padding: 40px }',
				'body.dark-only .skeleton { display: none }',
				'body.dark-only .skeleton { animation: shimmer 1s }',
				'body.dark-only .divider { border-top: 2px dashed }',
				'body.dark-only .only-layout { width: 10px }',
			]),
		);
	});

	it('turns borders into colours only, and a hidden line into a transparent one', () => {
		expect(css).toContain('border-color: #1d3436');
		expect(css).toContain('body.dark-only .card-header { border-bottom-color: transparent; }');
	});

	it('keeps paint-only effects and stopping an animation', () => {
		expect(css).toContain('filter: invert(0.4); opacity: 0.8;');
		expect(css).toContain('body.dark-only .sidebar { animation: none; }');
	});

	it('keeps media queries around dark rules that survive', () => {
		expect(css).toMatch(/@media \(max-width: 767px\) \{\s*body\.dark-only \.menu \{ color: #c9d1d9; \}/);
		expect(report.kept.get('color')).toBeGreaterThan(0);
	});
});

describe('stripDarkRules (Vite)', () => {
	const run = async (from: string) => (await postcss([stripDarkRules()]).process(THEME, { from })).css;

	it('cleans only the admin’s global stylesheet', async () => {
		expect(await run('/repo/apps/admin/src/styles.scss')).not.toContain('body.dark-only');
		// A component's own `:host-context(body.dark-only)` styles stay with the component.
		expect(await run('/repo/apps/admin/src/app/features/inbox/inbox.scss')).toContain('body.dark-only');
		expect(await run(undefined as unknown as string)).toContain('body.dark-only');
	});
});

describe('the real admin theme', () => {
	const scss = resolve(__dirname, '../public/assets/scss/app.scss');
	const theme = compile(scss, {
		loadPaths: [
			resolve(__dirname, '../public/assets/scss'),
			resolve(__dirname, '../node_modules'),
			resolve(__dirname, '../../../node_modules'),
		],
		quietDeps: true,
		logger: { warn: () => undefined, debug: () => undefined },
	}).css;
	const dark = darkRulesOnly(theme);
	const darkRoot = postcss.parse(dark);
	const declared = (selector: string, prop: string) => {
		let value: string | undefined;
		darkRoot.walkRules((rule) => {
			if (rule.selectors.includes(selector))
				rule.walkDecls(prop, (decl) => {
					value = decl.value;
				});
		});
		return value;
	};

	it('splits into a dark file with every dark rule intact', () => {
		let rules = 0;
		darkRoot.walkRules(() => {
			rules++;
		});
		expect(rules).toBeGreaterThan(1000);
		expect(declared('body.dark-only', 'background-color')).toBe('#0b141d');
		expect(declared('body.dark-only .page-wrapper .page-body-wrapper .page-body', 'background-color')).toBe(
			'#0b141d',
		);
	});

	it('gives a plain button the text colour around it, and leaves coloured buttons alone (owner, 2 Dec 2026)', () => {
		const plain: string[] = [];
		darkRoot.walkDecls('--bs-btn-color', (decl) => {
			const rule = decl.parent;
			if (rule?.type === 'rule' && (rule as postcss.Rule).selector.startsWith('body.dark-only .btn:not(')) {
				plain.push(`${(rule as postcss.Rule).selector} ${decl.value}`);
			}
		});
		expect(plain).toHaveLength(1);
		expect(plain[0]).toMatch(/ currentColor$/);
		for (const coloured of ['btn-theme', 'btn-outline', 'btn-primary', 'btn-danger', 'btn-link', 'btn-close']) {
			expect(plain[0]).toContain(coloured);
		}
	});

	/**
	 * What the browser paints on an element: of the dark rules that match it, forced ones first, then the one that names
	 * it most closely, then the last one written. An element is judged where it stands, because the theme writes some
	 * rules for everything on a page.
	 */
	const painted = (element: Element, prop: string) => {
		const weight = (selector: string) =>
			[/#[\w-]+/g, /\.[\w-]+|\[[^\]]+\]|:(?!not\(|:)[\w-]+/g, /(?<![\w.#:[-])[a-z][\w-]*/g].reduce(
				(sum, kind) => sum * 100 + (selector.match(kind)?.length ?? 0),
				0,
			);
		let best: { value: string; rank: number } | undefined;
		darkRoot.walkDecls(prop, (decl) => {
			const rule = decl.parent as postcss.Rule;
			// Only the plain states: no hover, no before or after.
			for (const selector of rule.selectors.filter((s) => !/:(?!not\()/.test(s) && element.matches(s))) {
				const rank = weight(selector) + (decl.important ? 1_000_000 : 0);
				if (rank >= (best?.rank ?? 0)) best = { value: decl.value, rank };
			}
		});
		return best?.value ?? '';
	};

	it('draws the grey note box as a dark surface whose words, help lines and links can be read', () => {
		const page = document.createElement('div');
		page.className = 'page-wrapper';
		page.innerHTML = `<div class="page-body-wrapper"><div class="page-body"><div class="card"><div class="card-body">
			<div class="alert alert-light border">Words <a href="/">a link</a></div>
			<div class="alert alert-light border-success border">An extra day</div>
			<div class="alert alert-light inverse">Words</div>
		</div></div></div></div>`;
		document.body.classList.add('dark-only');
		document.body.append(page);
		const [box, green, inverse] = [...page.querySelectorAll('.alert-light')] as [Element, Element, Element];

		const ground = painted(box, 'background-color');
		const words = painted(box, 'color');
		// The contrast sum reads whole `#rrggbb` colours only: any other way of writing one must not pass by accident.
		expect([ground, words]).toEqual([1, 2].map(() => expect.stringMatching(/^#[0-9a-f]{6}$/)));
		expect(contrast(words, ground), 'words').toBeGreaterThanOrEqual(AA_TEXT);
		expect(contrast(declared('body.dark-only', '--admin-muted') ?? '', ground), 'help').toBeGreaterThanOrEqual(
			AA_TEXT,
		);
		// The ink of a link is the theme colour itself in dark mode.
		expect(painted(box.querySelector('a') as Element, 'color')).toBe('var(--theme-ink)');
		expect(declared('body.dark-only', '--theme-ink')).toBe('var(--theme-color)');
		const themeColour = /--theme-color:\s*(#[0-9a-f]{6})/.exec(theme)?.[1] ?? '';
		expect(contrast(themeColour, ground), 'links').toBeGreaterThanOrEqual(AA_TEXT);
		// A box marked green (an extra working day in the calendar) keeps a green line on the same ground.
		expect(painted(green, 'background-color')).toBe(ground);
		expect(painted(green, 'border-color')).toBe('rgba(var(--bs-success-rgb), var(--bs-border-opacity))');
		expect(painted(box, 'border-color')).toBe('#1d3436');
		// The theme's inverse kind keeps its own words and no ground.
		expect(painted(inverse, 'background-color')).toBe('transparent');
		expect(painted(inverse, 'color')).toBe('rgba(255, 255, 255, 0.6)');

		page.remove();
		document.body.classList.remove('dark-only');
	});

	it('leaves no dark rule in the main stylesheet', () => {
		const root = postcss.parse(theme);
		withoutDarkRules(root);
		expect(root.toString()).not.toMatch(/\.dark-only(?![\w-])/);
	});
}, 30_000);
