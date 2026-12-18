import { DestroyRef, DOCUMENT, effect, inject, Injectable, Injector, signal, untracked } from '@angular/core';

import { DARK_CLASS } from '@core/brand/theme-mode';
import { AuthStore } from '@core/state/auth.store';

/** The colours and type every Insights chart draws with, read from the admin's named colours. */
export interface ChartTokens {
	font: string;
	ink: string;
	ink2: string;
	muted: string;
	axis: string;
	grid: string;
	surface: string;
	ghost: string;
	band: string;
	ok: string;
	bad: string;
	/** Eight series colours, fixed per kind (slot 1 is the first kind, and so on). */
	s: string[];
	/** The one-hue ramp, faint to strong. */
	q: string[];
	good: string;
	warn: string;
	serious: string;
	critical: string;
	/** Stripes and dots on every mark, so nothing depends on colour alone (X13, each person's own switch). */
	patterns: boolean;
}

const LIGHT: ChartTokens = {
	font: '"Public Sans", "Noto Sans Bengali", sans-serif',
	ink: '#1f2933',
	ink2: '#4a5568',
	muted: '#5f6b7a',
	axis: '#b9c6c3',
	grid: '#e7eeec',
	surface: '#ffffff',
	ghost: '#9aa9ad',
	band: 'rgba(237, 161, 0, 0.12)',
	ok: '#15803d',
	bad: '#b42318',
	s: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
	q: ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'],
	good: '#0ca30c',
	warn: '#fab219',
	serious: '#ec835a',
	critical: '#d03b3b',
	patterns: false,
};

/** The tokens as the page's stylesheet sets them now (light or dark), falling back to the light set. */
export function readChartTokens(page: Document, patterns = false): ChartTokens {
	const css = page.defaultView?.getComputedStyle(page.body);
	const read = (name: string, fallback: string) => css?.getPropertyValue(name).trim() || fallback;
	return {
		// The admin's own self-hosted font, so chart text matches the page and is measured as drawn.
		font: css?.getPropertyValue('font-family').trim() || LIGHT.font,
		ink: read('--theme-strong-text', read('--admin-ink', LIGHT.ink)),
		ink2: read('--admin-ink-2', LIGHT.ink2),
		muted: read('--admin-muted', LIGHT.muted),
		axis: read('--ins-axis', LIGHT.axis),
		grid: read('--ins-grid', LIGHT.grid),
		surface: read('--ins-surface', LIGHT.surface),
		ghost: read('--ins-ghost', LIGHT.ghost),
		band: read('--ins-band', LIGHT.band),
		ok: read('--admin-ok', LIGHT.ok),
		bad: read('--admin-bad', LIGHT.bad),
		s: LIGHT.s.map((fallback, index) => read(`--ins-s${index + 1}`, fallback)),
		q: LIGHT.q.map((fallback, index) => read(`--ins-q${index + 1}`, fallback)),
		good: read('--ins-good', LIGHT.good),
		warn: read('--ins-warn', LIGHT.warn),
		serious: read('--ins-serious', LIGHT.serious),
		critical: read('--ins-critical', LIGHT.critical),
		patterns,
	};
}

/** A colour with an alpha, from `#rrggbb`; anything else is returned as it is. */
export function withAlpha(colour: string, alpha: number): string {
	const hex = /^#([0-9a-f]{6})$/i.exec(colour.trim());
	if (!hex) return colour;
	const value = Number.parseInt(hex[1] as string, 16);
	return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** Dark or light text for a fill, by its brightness. */
export function inkOn(fill: string): string {
	const hex = /^#([0-9a-f]{6})$/i.exec(fill.trim());
	if (!hex) return '#ffffff';
	const value = Number.parseInt(hex[1] as string, 16);
	const channel = (shift: number) => {
		const c = ((value >> shift) & 255) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
	return luminance > 0.36 ? '#10181b' : '#ffffff';
}

/**
 * The chart colours of the page as they are drawn now. The theme sets its dark flag before the dark
 * stylesheet has loaded, so the colours are read again only when the body's dark class itself changes.
 */
@Injectable({ providedIn: 'root' })
export class ChartTokensStore {
	private readonly page = inject(DOCUMENT);
	private readonly injector = inject(Injector);
	private dark = this.page.body.classList.contains(DARK_CLASS);
	readonly tokens = signal<ChartTokens>(readChartTokens(this.page, readPatterns(this.page, this.viewer())));

	constructor() {
		const observer = new MutationObserver(() => {
			const dark = this.page.body.classList.contains(DARK_CLASS);
			if (dark === this.dark) return;
			this.dark = dark;
			this.tokens.set(readChartTokens(this.page, this.tokens().patterns));
		});
		observer.observe(this.page.body, { attributes: true, attributeFilter: ['class'] });
		inject(DestroyRef).onDestroy(() => observer.disconnect());
		// Someone else signing in on this browser gets their own choice, not the last person's.
		effect(() => {
			const patterns = readPatterns(this.page, this.viewer());
			untracked(() => {
				if (patterns !== this.tokens().patterns) this.tokens.set({ ...this.tokens(), patterns });
			});
		});
	}

	/**
	 * The person signed in, whose own choice the switch keeps; null without a session (a test with no sign-in at
	 * all), when the choice is kept for the browser.
	 */
	private viewer(): string | null {
		try {
			return this.injector.get(AuthStore).user()?.id ?? null;
		} catch {
			return null;
		}
	}

	/**
	 * Colours + patterns (X13): every chart redraws with stripes and dots. On unless the person turns it off; the
	 * choice is kept for that person on this browser (brief "Dropdowns, alerts and screen polish", ins-switch).
	 */
	setPatterns(on: boolean): void {
		try {
			this.page.defaultView?.localStorage.setItem(patternsKey(this.viewer()), on ? 'on' : 'off');
		} catch {
			// A private window keeps the switch for this visit only.
		}
		this.tokens.set({ ...this.tokens(), patterns: on });
	}
}

/** Where the patterns switch is kept on this browser: one entry per person, `<key>:<their id>`. */
export const PATTERNS_KEY = 'saha-textile-insights-patterns';

export function patternsKey(viewer: string | null): string {
	return viewer ? `${PATTERNS_KEY}:${viewer}` : PATTERNS_KEY;
}

/** On unless this person turned it off. */
function readPatterns(page: Document, viewer: string | null): boolean {
	try {
		return page.defaultView?.localStorage.getItem(patternsKey(viewer)) !== 'off';
	} catch {
		return true;
	}
}
