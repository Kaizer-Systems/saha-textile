import { Injectable } from '@angular/core';

/** What a person does on a page: a press, a key, a scroll, a move of the pointer. */
const TOUCHES = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];

/**
 * When a person last touched this page. The console's screens ask the API things by themselves, so each request says how
 * long nobody has been here (`IDLE_HEADER`): only people keep a session open, and 15 idle minutes lock it.
 */
@Injectable({ providedIn: 'root' })
export class Presence {
	private last = Date.now();

	constructor() {
		for (const name of TOUCHES)
			document.addEventListener(name, (e) => this.touched(e), { capture: true, passive: true });
	}

	/** A pointer that did not move is the browser's own (the page changed under it), not a person's. */
	private touched(e: Event): void {
		if (e.type === 'pointermove' && !(e as PointerEvent).movementX && !(e as PointerEvent).movementY) return;
		this.last = Date.now();
	}

	/** Whole seconds since then. */
	idle(): number {
		return Math.max(0, Math.floor((Date.now() - this.last) / 1000));
	}
}
