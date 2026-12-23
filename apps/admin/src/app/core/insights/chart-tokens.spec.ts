import { DOCUMENT, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DARK_CLASS } from '@core/brand/theme-mode';
import { AuthStore } from '@core/state/auth.store';

import { ChartTokensStore, inkOn, PATTERNS_KEY, patternsKey, readChartTokens, withAlpha } from './chart-tokens';

/** Business Insights draws every chart in the admin's own named colours (brief "Colours"). */

/** A page whose stylesheet sets exactly these properties on the body. */
function styledPage(values: Record<string, string>): Document {
	const style = { getPropertyValue: (name: string) => values[name] ?? '' };
	return { body: document.body, defaultView: { getComputedStyle: () => style } } as unknown as Document;
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
	vi.restoreAllMocks();
	document.body.classList.remove(DARK_CLASS, 'sidebar-open');
	localStorage.clear();
	TestBed.resetTestingModule();
});

describe('readChartTokens', () => {
	it('falls back to the light set when the page has no window to read', () => {
		const tokens = readChartTokens({ body: document.body, defaultView: null } as unknown as Document);
		expect(tokens.font).toBe('"Public Sans", "Noto Sans Bengali", sans-serif');
		expect(tokens.ink).toBe('#1f2933');
		expect(tokens.s).toHaveLength(8);
		expect(tokens.q).toHaveLength(7);
		expect(tokens.s[0]).toBe('#2a78d6');
		expect(tokens.patterns).toBe(false);
	});

	it('falls back to the light set where the stylesheet sets nothing', () => {
		const tokens = readChartTokens(styledPage({}), true);
		expect(tokens.font).toBe('"Public Sans", "Noto Sans Bengali", sans-serif');
		expect(tokens.critical).toBe('#d03b3b');
		expect(tokens.patterns).toBe(true);
	});

	it('reads the admin font and every named colour the stylesheet sets', () => {
		const tokens = readChartTokens(
			styledPage({
				'font-family': ' "Public Sans" ',
				'--theme-strong-text': '#000001',
				'--admin-ink-2': '#000002',
				'--admin-muted': '#000003',
				'--ins-axis': '#000004',
				'--ins-grid': '#000005',
				'--ins-surface': '#000006',
				'--ins-ghost': '#000007',
				'--ins-band': '#000008',
				'--admin-ok': '#000009',
				'--admin-bad': '#00000a',
				'--ins-s1': '#100000',
				'--ins-s8': '#800000',
				'--ins-q1': '#010000',
				'--ins-q7': '#070000',
				'--ins-good': '#00000b',
				'--ins-warn': '#00000c',
				'--ins-serious': '#00000d',
				'--ins-critical': '#00000e',
			}),
		);
		expect(tokens).toMatchObject({
			font: '"Public Sans"',
			ink: '#000001',
			ink2: '#000002',
			muted: '#000003',
			axis: '#000004',
			grid: '#000005',
			surface: '#000006',
			ghost: '#000007',
			band: '#000008',
			ok: '#000009',
			bad: '#00000a',
			good: '#00000b',
			warn: '#00000c',
			serious: '#00000d',
			critical: '#00000e',
		});
		expect(tokens.s[0]).toBe('#100000');
		expect(tokens.s[1]).toBe('#eb6834');
		expect(tokens.s[7]).toBe('#800000');
		expect(tokens.q[0]).toBe('#010000');
		expect(tokens.q[6]).toBe('#070000');
	});

	it('takes the admin ink when the theme sets no strong text colour', () => {
		expect(readChartTokens(styledPage({ '--admin-ink': '#222222' })).ink).toBe('#222222');
	});
});

describe('withAlpha', () => {
	it('turns #rrggbb into rgba with the alpha', () => {
		expect(withAlpha(' #2A78d6 ', 0.14)).toBe('rgba(42, 120, 214, 0.14)');
	});

	it('returns any other colour as it is', () => {
		expect(withAlpha('rgba(1, 2, 3, 0.5)', 0.2)).toBe('rgba(1, 2, 3, 0.5)');
		expect(withAlpha('#fff', 0.2)).toBe('#fff');
	});
});

describe('inkOn', () => {
	it('writes dark text on a light fill and light text on a dark one', () => {
		expect(inkOn('#ffffff')).toBe('#10181b');
		expect(inkOn('#cde2fb')).toBe('#10181b');
		expect(inkOn('#000000')).toBe('#ffffff');
		expect(inkOn('#0d366b')).toBe('#ffffff');
	});

	it('writes light text on a fill it cannot read', () => {
		expect(inkOn('transparent')).toBe('#ffffff');
	});
});

describe('ChartTokensStore', () => {
	it('starts from the page colours with the patterns switch kept on this browser', () => {
		localStorage.setItem(PATTERNS_KEY, 'off');
		const store = TestBed.inject(ChartTokensStore);
		expect(store.tokens().patterns).toBe(false);
		expect(store.tokens().s).toHaveLength(8);
	});

	it('starts with patterns on when nothing is kept (brief ins-switch: on unless turned off)', () => {
		expect(TestBed.inject(ChartTokensStore).tokens().patterns).toBe(true);
	});

	it('starts with patterns on when storage is refused (a private window)', () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('SecurityError');
		});
		expect(TestBed.inject(ChartTokensStore).tokens().patterns).toBe(true);
	});

	it('reads the colours again only when the dark class itself changes, keeping the patterns choice', async () => {
		localStorage.setItem(PATTERNS_KEY, 'off');
		const store = TestBed.inject(ChartTokensStore);
		const first = store.tokens();

		document.body.classList.add('sidebar-open');
		await settle();
		expect(store.tokens()).toBe(first);

		document.body.classList.add(DARK_CLASS);
		await settle();
		const dark = store.tokens();
		expect(dark).not.toBe(first);
		expect(dark.patterns).toBe(false);

		document.body.classList.remove(DARK_CLASS);
		await settle();
		expect(store.tokens()).not.toBe(dark);
	});

	it('starts dark on a dark page and stops watching when the admin closes', async () => {
		document.body.classList.add(DARK_CLASS);
		const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
		const store = TestBed.inject(ChartTokensStore);
		const first = store.tokens();
		document.body.classList.add('sidebar-open');
		await settle();
		expect(store.tokens()).toBe(first);
		TestBed.resetTestingModule();
		expect(disconnect).toHaveBeenCalled();
	});

	it('keeps the patterns switch on this browser and redraws with it', () => {
		const store = TestBed.inject(ChartTokensStore);
		store.setPatterns(false);
		expect(localStorage.getItem(PATTERNS_KEY)).toBe('off');
		expect(store.tokens().patterns).toBe(false);
		store.setPatterns(true);
		expect(localStorage.getItem(PATTERNS_KEY)).toBe('on');
		expect(store.tokens().patterns).toBe(true);
	});

	it('still switches patterns for this visit when storage is refused', () => {
		const store = TestBed.inject(ChartTokensStore);
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('QuotaExceededError');
		});
		store.setPatterns(false);
		expect(store.tokens().patterns).toBe(false);
	});

	it('works on a page with no window: nothing kept, on, and the switch still applies', () => {
		TestBed.configureTestingModule({
			providers: [{ provide: DOCUMENT, useValue: { body: document.body, defaultView: null } }],
		});
		const store = TestBed.inject(ChartTokensStore);
		expect(store.tokens().patterns).toBe(true);
		expect(store.tokens().ink).toBe('#1f2933');
		store.setPatterns(false);
		expect(store.tokens().patterns).toBe(false);
		expect(localStorage.getItem(PATTERNS_KEY)).toBeNull();
	});

	it("keeps each signed-in person's own choice: one turning it off leaves it on for the next", () => {
		const user = signal<{ id: string } | null>({ id: 'adm_a' });
		TestBed.configureTestingModule({ providers: [{ provide: AuthStore, useValue: { user } }] });
		const store = TestBed.inject(ChartTokensStore);
		expect(store.tokens().patterns).toBe(true);
		store.setPatterns(false);
		expect(localStorage.getItem(patternsKey('adm_a'))).toBe('off');
		expect(localStorage.getItem(PATTERNS_KEY)).toBeNull();

		user.set({ id: 'adm_b' });
		TestBed.tick();
		expect(store.tokens().patterns).toBe(true);

		user.set({ id: 'adm_a' });
		TestBed.tick();
		expect(store.tokens().patterns).toBe(false);

		// Signed out: the browser's own entry, on by default.
		user.set(null);
		TestBed.tick();
		expect(store.tokens().patterns).toBe(true);
		TestBed.tick();
		expect(store.tokens().patterns).toBe(true);
	});
});
