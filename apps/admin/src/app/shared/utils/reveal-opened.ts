/** What opens after a load (a reply under a long conversation) is looked for this long before the helper gives up. */
export const REVEAL_WAIT_MS = 1000;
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

/**
 * The person has moved on since the button was pressed: the cursor is somewhere other than where it was then. A cursor
 * back on the page itself (the button that opened it went away, or a click on nothing) has not gone anywhere.
 */
function movedOn(page: Document, before: Element | null): boolean {
	const now = page.activeElement;
	return now !== before && now !== null && now !== page.body;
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
 *
 * It acts as soon as what opened is drawn, never on a timer: from the frame after the button's own (the admin draws
 * a click's changes in the next frame at the latest), and on every frame after that, for up to `REVEAL_WAIT_MS`, for
 * something drawn after a load. The cursor moves only if it is still where it was when the button was pressed, so
 * someone who has already clicked or started typing somewhere else keeps their place.
 */
export function revealOpened(page: Document, key: string, options: RevealOptions = {}): void {
	const view = page.defaultView;
	if (!view) return;
	const before = page.activeElement;
	let firstFrame: number | undefined;
	const look = (frame: number): void => {
		firstFrame ??= frame;
		const target = find(page, key);
		if (!target) {
			if (frame - firstFrame < REVEAL_WAIT_MS) view.requestAnimationFrame(look);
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
		if (options.focus === false || movedOn(page, before)) return;
		const field = target.matches(FIELD) ? target : target.querySelector<HTMLElement>(FIELD);
		field?.focus({ preventScroll: true });
	};
	view.requestAnimationFrame(() => view.requestAnimationFrame(look));
}
