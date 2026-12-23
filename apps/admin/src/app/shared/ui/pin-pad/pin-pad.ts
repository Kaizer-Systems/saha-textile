import {
	Component,
	DestroyRef,
	ElementRef,
	HostListener,
	computed,
	inject,
	input,
	model,
	output,
	signal,
} from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

/** Digits laid out as a phone keypad: 1-9, then clear / 0 / delete. */
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

/** How long a key stays visually pressed. Long enough to see, short enough not to lag typing. */
const PRESS_FEEDBACK_MS = 140;

/**
 * Every keypad on screen, and the one last used. A screen can show two (Set a PIN and Confirm PIN), and a pop-up can
 * show one over a page that has its own; the keyboard reaches one of them only (owner, 19 Dec 2026: typing the PIN
 * also typed it into Confirm PIN).
 */
const LIVE: PinPad[] = [];
let current: PinPad | null = null;
/**
 * The keypad picked for the key being handled. Every keypad hears the same key, one after another, and the first may
 * fill up on it; the pick is made once per key, so the next keypad never takes that same key as well.
 */
let picked: { event: KeyboardEvent; pad: PinPad | undefined } | null = null;

/**
 * On-screen numeric keypad for entering a PIN.
 *
 * ## Why there is no `<input>` behind this
 *
 * The PIN is entered on the keypad and nowhere else. There is no focusable text field, so no
 * device keyboard — native or third-party, browser or installed PWA — can be summoned for it
 * on any platform. That is stronger than `inputmode="numeric"`, which only *asks* for a
 * numeric layout and is routinely ignored by third-party keyboards, and stronger than
 * `readonly`, which suppresses the keyboard on some platforms and not others.
 *
 * It also means the entered digits never sit in a DOM input's `value`, so they cannot be
 * autofilled, autocompleted, spell-checked, or restored by a browser's form-restoration on
 * back-navigation.
 *
 * ## Both pointer and physical keyboard
 *
 * Desktop operators should not have to reach for the mouse, so digits, Backspace and Escape
 * are handled from the physical keyboard too, and produce the SAME visual press as a click.
 * The listener ignores events originating in a text field, so typing an email address in the
 * identifier box never registers as PIN entry.
 *
 * ## Why no key is ever `disabled`
 *
 * This theme paints `.btn:disabled` as a solid filled block with white text — for every
 * variant, plain `.btn` included. On a keypad that reads as the primary action, the exact
 * opposite of what an unavailable key should look like. Keys that cannot do anything are
 * therefore marked `aria-disabled` and dimmed, and every handler guards itself instead.
 */
@Component({
	selector: 'app-pin-pad',
	templateUrl: './pin-pad.html',
	styleUrls: ['./pin-pad.scss'],
	imports: [TranslocoModule],
})
export class PinPad {
	/** How many digits a complete PIN has. The owner lock is six. */
	readonly length = input<number>(6);

	/** Two-way bound so a parent form control stays the single source of truth. */
	readonly value = model<string>('');

	/** Emitted when the last digit lands, so a parent may submit without a second click. */
	readonly completed = output<string>();

	readonly keys = KEYS;

	/** The key currently showing a press, from either pointer or keyboard. */
	private readonly pressed = signal<string | null>(null);

	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

	constructor() {
		LIVE.push(this);
		inject(DestroyRef).onDestroy(() => {
			LIVE.splice(LIVE.indexOf(this), 1);
			if (current === this) current = null;
		});
	}

	/** One cell per digit; filled cells render a dot rather than the digit itself. */
	readonly cells = computed(() => Array.from({ length: this.length() }, (_, index) => index < this.value().length));

	readonly isComplete = computed(() => this.value().length >= this.length());

	isPressed(key: string): boolean {
		return this.pressed() === key;
	}

	append(digit: string): void {
		current = this;
		this.flash(digit);
		if (this.isComplete()) return;

		const next = this.value() + digit;
		this.value.set(next);
		if (next.length === this.length()) this.completed.emit(next);
	}

	backspace(): void {
		current = this;
		this.flash('Backspace');
		this.value.set(this.value().slice(0, -1));
	}

	/** Wipes the whole entry, for an operator who has lost track rather than mistyped once. */
	clear(): void {
		current = this;
		this.flash('Escape');
		this.value.set('');
	}

	/**
	 * Physical keyboard support.
	 *
	 * Bound to the document rather than to the component, because the keypad is not focusable
	 * and an operator should be able to start typing digits the moment the PIN step appears.
	 * Anything typed into a real field is left alone — otherwise entering an identifier would
	 * silently fill the PIN as well. With more than one keypad on screen, only the one
	 * {@link keyboardTarget} picks takes the key.
	 */
	@HostListener('document:keydown', ['$event'])
	handleKeydown(event: KeyboardEvent): void {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (isTextEntry(event.target)) return;
		const kind = /^[0-9]$/.test(event.key)
			? 'digit'
			: event.key === 'Backspace'
				? 'back'
				: event.key === 'Escape'
					? 'clear'
					: null;
		if (!kind) return;
		if (picked?.event !== event) picked = { event, pad: keyboardTarget(kind) };
		if (picked.pad !== this) return;

		event.preventDefault();
		if (kind === 'digit') this.append(event.key);
		else if (kind === 'back') this.backspace();
		else this.clear();
	}

	/** True inside an open pop-up, whose keypad takes the keys ahead of the page behind it. */
	inPopup(): boolean {
		return this.host.closest('ngb-modal-window') !== null;
	}

	/** Below zero when this keypad comes before the other on the page, as a person reads it; above zero after. */
	order(other: PinPad): number {
		const position = this.host.compareDocumentPosition(other.host);
		return (position & Node.DOCUMENT_POSITION_PRECEDING) - (position & Node.DOCUMENT_POSITION_FOLLOWING);
	}

	/** Shows the pressed state briefly, so a keyboard press looks like a tap. */
	private flash(key: string): void {
		this.pressed.set(key);
		setTimeout(() => {
			if (this.pressed() === key) this.pressed.set(null);
		}, PRESS_FEEDBACK_MS);
	}
}

/**
 * The one keypad a key typed on the keyboard goes to. A keypad in an open pop-up comes before the page's own. A digit
 * goes to the keypad last used until it is full, then to the first one still waiting, in page order: six digits fill
 * Set a PIN, the next six Confirm PIN. Backspace takes a digit off the keypad last used, or else off the last one
 * holding digits; Escape clears the keypad last used, or else the first.
 */
function keyboardTarget(kind: 'digit' | 'back' | 'clear'): PinPad | undefined {
	const popup = LIVE.filter((pad) => pad.inPopup());
	const pads = (popup.length ? popup : LIVE).slice().sort((a, b) => a.order(b));
	const last = current && pads.includes(current) ? current : null;
	if (kind === 'digit') return last && !last.isComplete() ? last : (pads.find((pad) => !pad.isComplete()) ?? pads[0]);
	if (kind === 'back') return last?.value() ? last : ([...pads].reverse().find((pad) => pad.value()) ?? pads[0]);
	return last ?? pads[0];
}

/** True when the event came from somewhere the operator is genuinely typing. */
function isTextEntry(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	if (target.isContentEditable) return true;

	const tag = target.tagName;
	return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
