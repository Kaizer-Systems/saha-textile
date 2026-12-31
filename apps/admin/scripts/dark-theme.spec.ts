import { resolve } from 'node:path';

import postcss from 'postcss';
import { compile } from 'sass';
import { describe, expect, it } from 'vitest';

import { colourOf, darkRulesOnly, isDarkSelector, stripDarkRules, withoutDarkRules } from './dark-theme.mjs';
import { AA_TEXT, channels, contrast, over } from '../src/app/core/brand/theme-shades';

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

	const lightRoot = postcss.parse(theme);
	withoutDarkRules(lightRoot);
	/** How closely a selector names its element: ids, then classes, then tags. */
	const weight = (selector: string) =>
		[/#[\w-]+/g, /\.[\w-]+|\[[^\]]+\]|:(?!not\(|:)[\w-]+/g, /(?<![\w.#:[-])[a-z][\w-]*/g].reduce(
			(sum, kind) => sum * 100 + (selector.match(kind)?.length ?? 0),
			0,
		);
	const strongestFirst = new Map<string, { selector: string; value: string; rank: number }[]>();
	/**
	 * Everything the admin's two stylesheets say about a property, the light one read first, as in the browser: at rest,
	 * or for an element `reached` with the Tab key while the cursor is elsewhere.
	 */
	const rulesFor = (prop: string, reached = false) => {
		const known = strongestFirst.get(`${prop} ${reached}`);
		if (known) return known;
		const found: { selector: string; value: string; rank: number }[] = [];
		for (const root of [lightRoot, darkRoot]) {
			root.walkDecls(prop, (decl) => {
				const rule = decl.parent as postcss.Rule;
				// Only the plain states: no hover, no before or after, no rule for one screen width.
				if (rule.parent?.type !== 'root') return;
				for (const written of rule.selectors) {
					// The cursor is elsewhere in both states, so what holds only without it holds here.
					const away = written.replaceAll(':not(:hover)', '');
					const selector = reached ? away.replace(/:focus(-visible)?(?![\w-])/g, '') || '*' : away;
					if (/:(?!not\(|root)/.test(selector)) continue;
					found.unshift({ selector, value: decl.value, rank: weight(written) + (decl.important ? 1e6 : 0) });
				}
			});
		}
		// The sort keeps the order of equals, so the last written stands before the ones above it.
		found.sort((a, b) => b.rank - a.rank);
		strongestFirst.set(`${prop} ${reached}`, found);
		return found;
	};
	/**
	 * What the browser paints on an element: of the rules that match it, forced ones first, then the one that names it
	 * most closely, then the last one written. An element is judged where it stands, because the theme writes some
	 * rules for everything on a page.
	 */
	const painted = (element: Element, prop: string, reached = false) =>
		rulesFor(prop, reached).find((rule) => element.matches(rule.selector))?.value ?? '';
	/** The same for what an element takes from the ones around it: its words' colour, a named colour. */
	const inherited = (element: Element, prop: string): string => {
		for (let at: Element | null = element; at; at = at.parentElement) {
			const value = painted(at, prop);
			if (value) return value;
		}
		return '';
	};
	const themeColour = /--theme-color:\s*(#[0-9a-f]{6})/.exec(theme)?.[1] ?? '';
	/** A colour as `#rrggbb`, as it looks on a ground: names followed, mixes mixed, see-through white laid over it. */
	const asSeen = (value: string, element: Element, ground = '#000000'): string => {
		if (value === 'var(--theme-color)') return themeColour;
		const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
		if (name) return asSeen(inherited(element, name), element, ground);
		const [, top, share, under] = /^color-mix\(in srgb, (\S+) (\d+)%, (\S+)\)$/.exec(value) ?? [];
		if (top && share && under) {
			const below = under === 'transparent' ? ground : asSeen(under, element);
			return over(asSeen(top, element), below, Number(share) / 100);
		}
		const strength = /^rgba\(255, 255, 255, ([\d.]+)\)$/.exec(value)?.[1];
		if (strength) return over('#ffffff', ground, Number(strength));
		return value.replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, '#$1$1$2$2$3$3');
	};
	/** Puts a piece of a screen into the page while `look` reads it: on a page's card, or in a popup beside it. */
	const shown = (
		mode: 'light' | 'dark',
		html: string,
		look: (at: Element) => void,
		place: 'page' | 'popup' = 'page',
	) => {
		const outer = document.createElement('div');
		outer.innerHTML =
			place === 'page'
				? `<div class="page-wrapper"><div class="page-body-wrapper"><div class="page-body"><div class="card">
					<div class="card-body">${html}</div></div></div></div></div>`
				: `<div class="modal"><div class="modal-dialog"><div class="modal-content"><div class="modal-body">${html}</div></div></div></div>`;
		document.body.classList.toggle('dark-only', mode === 'dark');
		document.body.append(outer);
		try {
			look(outer);
		} finally {
			outer.remove();
			document.body.classList.remove('dark-only');
		}
	};
	const inTheDark = (html: string, look: (at: Element) => void, place?: 'page' | 'popup') =>
		shown('dark', html, look, place);
	const HEX = /^#[0-9a-f]{6}$/;

	it('draws the grey note box as a dark surface whose words, help lines and links can be read', () => {
		inTheDark(
			`<div class="alert alert-light border">Words <a href="/">a link</a></div>
			<div class="alert alert-light border-success border">An extra day</div>
			<div class="alert alert-light inverse">Words</div>`,
			(at) => {
				const [box, green, inverse] = [...at.querySelectorAll('.alert-light')] as [Element, Element, Element];
				const ground = painted(box, 'background-color');
				const words = painted(box, 'color');
				// The contrast sum reads whole `#rrggbb` colours only: any other way of writing one must not pass by accident.
				expect([ground, words]).toEqual([1, 2].map(() => expect.stringMatching(HEX)));
				expect(contrast(words, ground), 'words').toBeGreaterThanOrEqual(AA_TEXT);
				expect(contrast(asSeen('var(--admin-muted)', box), ground), 'help').toBeGreaterThanOrEqual(AA_TEXT);
				// The ink of a link is the theme colour itself in dark mode.
				const link = box.querySelector('a') as Element;
				expect(painted(link, 'color')).toBe('var(--theme-ink)');
				expect(declared('body.dark-only', '--theme-ink')).toBe('var(--theme-color)');
				expect(contrast(asSeen('var(--theme-ink)', link), ground), 'links').toBeGreaterThanOrEqual(AA_TEXT);
				// A box marked green (an extra working day in the calendar) keeps a green line on the same ground.
				expect(painted(green, 'background-color')).toBe(ground);
				expect(painted(green, 'border-color')).toBe('rgba(var(--bs-success-rgb), var(--bs-border-opacity))');
				expect(painted(box, 'border-color')).toBe('#1d3436');
				// The theme's inverse kind keeps its own words and no ground.
				expect(painted(inverse, 'background-color')).toBe('transparent');
				expect(painted(inverse, 'color')).toBe('rgba(255, 255, 255, 0.6)');
			},
		);
	});

	it.each(['page', 'popup'] as const)(
		'gives a marked row a dark ground every word on it reads on, on a %s',
		(place) => {
			const row = (kind: string) => `<tr class="table-${kind}"><td>
			<h6 class="mb-0">Tant Saree</h6><small class="text-muted">ST-1</small><small class="text-warning">1 kept</small>
			<a class="theme-color" href="/">PE/26-27/000004</a><strong class="text-danger">-1</strong>
			<strong class="text-success">+1</strong></td><td>101</td></tr>`;
			inTheDark(
				`<table class="theme-table table"><tbody>${['danger', 'warning', 'success'].map(row).join('')}</tbody></table>`,
				(at) => {
					const grounds = [...at.querySelectorAll('tr')].map((line) => {
						const cell = line.querySelector('td') as Element;
						const ground = asSeen(inherited(cell, '--bs-table-bg'), line);
						expect(ground, line.className).toMatch(HEX);
						// The cell is painted with the row's ground, and nothing lies over it, also under the cursor.
						expect(painted(cell, 'background-color')).toBe('var(--bs-table-bg)');
						for (const state of ['striped', 'active', 'hover'])
							expect(inherited(cell, `--bs-table-${state}-bg`)).toBe('transparent');
						for (const word of line.querySelectorAll('td, h6, small, a, strong')) {
							const ink = asSeen(inherited(word, 'color'), word, ground);
							expect(ink, word.outerHTML).toMatch(HEX);
							expect(
								contrast(ink, ground),
								`${line.className}: ${word.outerHTML}`,
							).toBeGreaterThanOrEqual(AA_TEXT);
						}
						return channels(ground);
					});
					// Each ground still says what it means: red, amber (red and green over blue), green.
					const [red, amber, green] = grounds as [number[], number[], number[]];
					expect(Math.max(...red)).toBe(red[0]);
					expect(amber[1]).toBeGreaterThan(2 * (amber[2] as number));
					expect(Math.max(...green)).toBe(green[1]);
				},
				place,
			);
		},
	);

	it('writes the hint of the header’s search box in the light words, not in the colour of the box', () => {
		const header = 'body.dark-only .page-wrapper .page-header .header-wrapper';
		const ground = declared(`${header} .search-full input`, 'background-color') as string;
		const hint = declared(`${header} .search-full input::placeholder`, 'color') as string;
		expect(ground).toMatch(HEX);
		expect(contrast(asSeen(hint, document.body, ground), ground)).toBeGreaterThanOrEqual(AA_TEXT);
		// As the theme's other search box in the header has it.
		expect(hint).toBe(declared(`${header} .left-header ul li .search-form input::placeholder`, 'color'));
	});

	it('writes a marked card of a phone’s list in the light words, not in black on the dark card', () => {
		inTheDark('<div class="h-100 rounded border p-2 table-danger">Invoice address needed</div>', (at) => {
			const card = at.querySelector('.table-danger') as Element;
			const ground = asSeen(painted(at.querySelector('.card') as Element, 'background-color'), card);
			expect(ground).toMatch(HEX);
			expect(contrast(asSeen(inherited(card, 'color'), card, ground), ground)).toBeGreaterThanOrEqual(AA_TEXT);
		});
	});

	it.each(['page', 'popup'] as const)('writes everything in a red box in white, on a %s', (place) => {
		inTheDark(
			`<div class="alert alert-danger"><b>2 days need an answer</b> <a href="/">a link</a>
			<button class="btn btn-link p-0">Go to it</button>
			<table class="mb-0 table"><tbody><tr><th>Day</th><td>Fri, 25 Dec 2026</td>
			<td><button class="btn btn-sm btn-outline">Open the day</button></td></tr></tbody></table></div>`,
			(at) => {
				const box = at.querySelector('.alert') as Element;
				const [, red, strength] =
					/^rgba\((\d+, \d+, \d+), ([\d.]+)\)$/.exec(painted(box, 'background-color')) ?? [];
				const hex = `#${(red ?? '')
					.split(', ')
					.map((one) => Number(one).toString(16).padStart(2, '0'))
					.join('')}`;
				expect(hex).toMatch(HEX);
				// The red is see-through: a page's card or a popup lies under it.
				const under = at.querySelector(place === 'page' ? '.card' : '.modal-content') as Element;
				const ground = over(hex, asSeen(painted(under, 'background-color'), box), Number(strength));
				for (const word of box.querySelectorAll('b, a, button, th, td')) {
					const ink = asSeen(inherited(word, 'color'), word, ground);
					expect(ink, word.outerHTML).toMatch(HEX);
					expect(contrast(ink, ground), word.outerHTML).toBeGreaterThanOrEqual(AA_TEXT);
				}
				const button = box.querySelector('.btn-outline') as Element;
				expect(painted(button, 'border-color')).toBe('#fff');
				// Under the cursor the button is filled with the deep theme colour, and keeps its white words.
				const fill = asSeen('var(--theme-strong)', button);
				expect(fill).toMatch(HEX);
				expect(theme).toMatch(/\.btn-outline:hover \{\s*background-color: var\(--theme-strong\) !important/);
				expect(contrast('#ffffff', fill), 'under the cursor').toBeGreaterThanOrEqual(AA_TEXT);
			},
			place,
		);
	});

	it.each(['light', 'dark'] as const)(
		'keeps the fill and the words of a button reached with the Tab key, and draws a ring round it, in %s mode',
		(mode) => {
			const card = mode === 'light' ? '#ffffff' : '#1c2128';
			shown(
				mode,
				`<a class="btn btn-theme" href="/">Add Tag</a><button class="btn btn-theme">Save Tag</button>
				<button class="btn btn-primary">Apply</button><button class="btn btn-secondary">Archive</button>
				<button class="btn btn-danger">Delete</button><button class="btn btn-outline">Export</button>`,
				(at) => {
					for (const button of at.querySelectorAll('.btn')) {
						// A fill whose colour nobody named is no fill.
						const look = (reached: boolean) =>
							['background-color', 'color'].map(
								(prop) => asSeen(painted(button, prop, reached), button, card) || 'transparent',
							);
						const [fill, words] = look(false);
						expect(words).toMatch(HEX);
						// Every kind here is filled but the outlined one.
						if (button.matches('.btn-outline')) expect(fill).toBe('transparent');
						else expect(fill, button.outerHTML).toMatch(HEX);
						expect(look(true), button.outerHTML).toEqual([fill, words]);
						expect(painted(button, 'outline', true), button.outerHTML).toBe('2px solid var(--theme-ink)');
						expect(painted(button, 'outline'), 'at rest').toBe('');
						const ring = asSeen('var(--theme-ink)', button);
						expect(ring).toMatch(HEX);
						expect(contrast(ring, card), 'the ring').toBeGreaterThanOrEqual(3);
					}
				},
			);
			// Its fill is written as a whole `background`, so only what the Tab key brings is read here.
			shown(mode, '<button class="btn btn-animation">Place Order</button>', (at) => {
				const button = at.querySelector('.btn') as Element;
				expect(painted(button, 'background-color', true)).toBe('var(--theme-color)');
				expect(painted(button, 'color', true)).toBe('#fff');
			});
		},
	);

	it.each([
		['light', '#ffffff'],
		['light', '#f9f9f6'],
		['dark', '#1c2128'],
		['dark', '#0b141d'],
	] as const)(
		'writes a picked button and one whose menu is open so that they can be read, in %s mode on %s',
		(mode, under) => {
			shown(
				mode,
				`<div class="btn-group btn-group-sm"><button class="btn btn-outline active">None</button>
			<button class="btn btn-outline">S</button></div>
			<div class="btn-group ins-seg"><button class="btn btn-outline active">Month</button></div>
			<button class="btn btn-outline dropdown-toggle show">Export</button>`,
				(at) => {
					for (const button of at.querySelectorAll('.active, .show')) {
						// At rest and reached with the Tab key; under the cursor it is filled like every outline button.
						for (const reached of [false, true]) {
							const fill = asSeen(painted(button, 'background-color', reached), button, under);
							const words = asSeen(painted(button, 'color', reached), button, fill);
							expect(fill, button.outerHTML).toMatch(HEX);
							expect(fill, 'picked is seen').not.toBe(under);
							expect(words).toMatch(HEX);
							expect(contrast(words, fill), button.outerHTML).toBeGreaterThanOrEqual(AA_TEXT);
						}
					}
					// Media's two views are icons only: the picked one keeps the full fill, its white icon reaching 3 : 1.
					const view = document.createElement('div');
					view.innerHTML =
						'<div class="fm-view"><button class="btn btn-outline active"><i></i></button></div>';
					at.append(view);
					const picked = view.querySelector('.btn') as Element;
					expect(painted(picked, 'background')).toBe('var(--theme-color)');
					expect(painted(picked.firstElementChild as Element, 'color')).toBe('#fff');
					expect(contrast('#ffffff', themeColour)).toBeGreaterThanOrEqual(3);
				},
			);
		},
	);

	it.each([
		['light', '#ffffff'],
		['dark', '#1c2128'],
	] as const)('keeps the digit of a pressed PIN key readable, in %s mode', (mode, card) => {
		const pad = postcss.parse(compile(resolve('src/app/shared/ui/pin-pad/pin-pad.scss')).css);
		const pressed: Record<string, string> = {};
		pad.walkRules(/\.pin-pad-key\.active$/, (rule) => {
			if (rule.parent?.type === 'root') rule.walkDecls((decl) => void (pressed[decl.prop] = decl.value));
		});
		expect(pressed['background-color']).toBe('rgba(0, 0, 0, 0.06)');
		shown(mode, '<button class="btn">1</button>', (at) => {
			const ground = over('#000000', card, 0.06);
			const digit = asSeen(pressed['color'] ?? '', at.querySelector('.btn') as Element);
			expect(digit).toMatch(HEX);
			expect(contrast(digit, ground)).toBeGreaterThanOrEqual(AA_TEXT);
		});
	});

	it('draws that ring in white in a coloured box of dark mode', () => {
		inTheDark(
			`<div class="alert alert-danger"><button class="btn btn-sm btn-outline">Open the day</button></div>
			<div class="alert alert-success"><button class="btn btn-sm btn-theme">Open the bill</button></div>`,
			(at) => {
				for (const button of at.querySelectorAll('.btn'))
					expect(painted(button, 'outline-color', true)).toBe('#fff');
			},
		);
	});

	it('writes a coloured letter on a white badge in light mode’s colour', () => {
		// Bootstrap's `bg-light`, which is as light in dark mode.
		const white = '#f8f9fa';
		for (const name of ['info', 'danger', 'warning', 'success']) {
			inTheDark(`<span class="badge bg-light text-${name} border">H</span>`, (at) => {
				const badge = at.querySelector('.badge') as Element;
				expect(painted(badge, 'background-color')).toBe('rgba(var(--bs-light-rgb), var(--bs-bg-opacity))');
				const ink = asSeen(painted(badge, 'color'), badge);
				expect(ink, name).toMatch(HEX);
				expect(contrast(ink, white), name).toBeGreaterThanOrEqual(AA_TEXT);
			});
		}
		// Off a white badge the words keep dark mode's pale colours.
		inTheDark('<p class="text-danger">-1</p>', (at) =>
			expect(asSeen('var(--admin-bad)', at.querySelector('p') as Element)).toBe('#ff9b93'),
		);
	});

	it('keeps the colour of a line drawn in a colour, on a plain box, a badge and a field', () => {
		for (const name of ['primary', 'secondary', 'success', 'info', 'warning', 'danger']) {
			inTheDark(
				`<div class="rounded border border-${name} p-2">Packed</div><span class="badge bg-light border border-${name}">H</span>
				<input class="form-control border-${name}" />`,
				(at) => {
					for (const one of at.querySelectorAll(`.border-${name}`))
						expect(painted(one, 'border-color')).toBe(
							`rgba(var(--bs-${name}-rgb), var(--bs-border-opacity))`,
						);
				},
			);
		}
		// A plain line stays the dark grey of every other line.
		inTheDark('<div class="rounded border p-2">Draft</div>', (at) =>
			expect(painted(at.querySelector('.border') as Element, 'border-color')).toBe('#1d3436'),
		);
	});

	it('leaves no dark rule in the main stylesheet', () => {
		const root = postcss.parse(theme);
		withoutDarkRules(root);
		expect(root.toString()).not.toMatch(/\.dark-only(?![\w-])/);
	});
}, 30_000);
