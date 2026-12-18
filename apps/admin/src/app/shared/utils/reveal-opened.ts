/** Long enough for what opened to be drawn (the same wait as `focusField` in core/i18n/localized-fields.ts). */
export const REVEAL_DELAY_MS = 200;
/** What opens after a load (a reply under a long conversation) gets a few more tries before giving up. */
export const REVEAL_TRIES = 5;
/** How long the brief outline stays on what opened (the brief's picture ib-07c). */
export const RING_MS = 1600;

/** The first place to type in what opened: an editor, then a field, skipping hidden and switched-off ones. */
const FIELD =
	'[contenteditable="true"], input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])';

/** By id, then as a selector; a key that is not a valid selector finds nothing instead of throwing. */
function find(page: Document, key: string): HTMLElement | null {
	try {
		return page.getElementById(key) ?? page.querySelector<HTMLElement>(key);
	} catch {
		return null;
	}
}

export interface RevealOptions {
	/** Where it lands: `start` puts it at the top of its scroll box (the Inbox reply); `nearest` moves it only as far as needed. */
	block?: ScrollLogicalPosition;
	/** Outline it for a moment in the theme colour, so the eye finds it (the Inbox reply, as drawn). */
	ring?: boolean;
	/** Put the cursor in its first field (default yes). */
	focus?: boolean;
}

/**
 * Something a button opened away from the button (a reply under the conversation, a form below a table): scroll it
 * into view and put the cursor in its first field (owner, 19 Dec 2026, brief "Dropdowns, alerts and screen polish",
 * answers ib-reply and ib-off: one shared helper for every such place). `key` is an element id, or a CSS selector.
 */
export function revealOpened(page: Document, key: string, options: RevealOptions = {}, tries = REVEAL_TRIES): void {
	setTimeout(() => {
		const target = find(page, key);
		if (!target) {
			if (tries > 1) revealOpened(page, key, options, tries - 1);
			return;
		}
		// Test browsers (jsdom) have no scrolling; a real one always does.
		target.scrollIntoView?.({ block: options.block ?? 'nearest' });
		if (options.ring && typeof target.animate === 'function') {
			const ring = '0 0 0 3px color-mix(in srgb, var(--theme-color) 55%, transparent)';
			target.animate(
				[
					{ boxShadow: ring, borderRadius: '10px' },
					{ boxShadow: ring, borderRadius: '10px', offset: 0.7 },
					{ boxShadow: '0 0 0 3px transparent', borderRadius: '10px' },
				],
				{ duration: RING_MS },
			);
		}
		if (options.focus === false) return;
		const field = target.matches(FIELD) ? target : target.querySelector<HTMLElement>(FIELD);
		field?.focus({ preventScroll: true });
	}, REVEAL_DELAY_MS);
}
