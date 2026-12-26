import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	Injector,
	afterNextRender,
	computed,
	effect,
	inject,
	input,
	output,
	signal,
	viewChildren,
} from '@angular/core';

import { passkeyRefusal } from '../devices/passkey-browser';
import { ThisDevice } from '../devices/this-device';
import { Viewport } from '../kit/viewport';

import type { RequestTicket } from '@saha-textile/release-console-contracts';

export const PIN_LENGTH = 6;

/** A wrong PIN's shake (R2, G-21): three quick moves in 0.3 seconds, back where it started. */
export const SHAKE: Keyframe[] = [
	{ transform: 'translateX(0)' },
	{ transform: 'translateX(-8px)' },
	{ transform: 'translateX(8px)' },
	{ transform: 'translateX(-6px)' },
	{ transform: 'translateX(0)' },
];
/** How long a wrong PIN's red boxes show (the shake, then a moment) before they empty. */
export const WRONG_MS = 700;

/** Spreads typed or pasted digits over the boxes from `start`; returns the new digits and the box to focus. */
export function fillDigits(digits: string[], start: number, typed: string): { digits: string[]; focus: number } {
	const next = [...digits];
	const incoming = typed.replace(/\D/g, '').split('');
	let at = start;
	for (const d of incoming) {
		if (at >= PIN_LENGTH) break;
		next[at] = d;
		at += 1;
	}
	if (!incoming.length) next[start] = '';
	return { digits: next, focus: Math.min(incoming.length ? at : start, PIN_LENGTH - 1) };
}

/**
 * The console's six PIN boxes (the lock screen's, shared with every dialog that asks for the PIN):
 * the PIN is typed straight into the boxes, each digit moves to the next box, Backspace and the
 * arrows move between them, a pasted PIN fills all six, and the sixth digit sends `complete`.
 *
 * The device check (Servers Anywhere brief D4, P10): on a device with its own passkey, a dialog's boxes become its
 * Face ID (Touch ID, Windows Hello, fingerprint) sheet instead. The passkey's answer comes back as a one-time code
 * that fills the boxes like a typed PIN, so every change sends it as its `pin`, and the dialog's main button is
 * pressed for the owner. "Use the PIN instead" brings the boxes back.
 */
@Component({
	selector: 'rc-pin-boxes',
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		@if (usesPasskey()) {
			<div
				class="xauth"
				role="button"
				style="margin: 4px 0; cursor: pointer"
				[attr.tabindex]="disabled() ? -1 : 0"
				[attr.aria-label]="label() + ': ' + device.word()"
				[attr.aria-disabled]="disabled() || asking()"
				(click)="ask()"
				(keydown.enter)="ask()"
			>
				@if (device.word() === 'Face ID') {
					<svg
						viewBox="0 0 60 60"
						width="54"
						height="54"
						fill="none"
						stroke="#5ed6ff"
						stroke-width="3"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<path
							d="M6 18V10a4 4 0 0 1 4-4h8M42 6h8a4 4 0 0 1 4 4v8M54 42v8a4 4 0 0 1-4 4h-8M18 54h-8a4 4 0 0 1-4-4v-8"
						/>
						<path d="M21 22v4M39 22v4M30 24v10h-3M22 41c5 4 11 4 16 0" />
					</svg>
				} @else {
					<svg
						viewBox="0 0 64 64"
						width="54"
						height="54"
						fill="none"
						stroke="#5ed6ff"
						stroke-width="2.6"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<path
							d="M32 10c-10 0-18 8-18 18v6M50 30c0-10-8-18-18-18M22 52c3-6 4-12 4-18a6 6 0 0 1 12 0c0 8-2 14-5 20M44 50c2-5 2-10 2-16M32 34c0 9-2 15-6 21"
						/>
					</svg>
				}
				<span>{{ checked() ? device.word() + ' · checked' : device.word() }}</span>
			</div>
			@if (refusal(); as r) {
				<span class="err">{{ r }}</span>
			}
			<span
				class="t c"
				role="button"
				tabindex="0"
				style="display: block; text-align: center; color: var(--c); cursor: pointer"
				(click)="usePin()"
				(keydown.enter)="usePin()"
			>
				Use the PIN instead
			</span>
		} @else if (phoneAsking()) {
			<!-- A phone's passkey over the browser's own QR code (devices brief 2 · C, C-D2). -->
			<div>
				<div class="step">
					<span
						class="n"
						[style]="waitMark"
					>
						◐
					</span>
					<span>Your browser shows a QR code: scan it with your phone’s camera</span>
					<span class="xm tm"></span>
				</div>
				<div class="step">
					<span
						class="n"
						[style]="waitMark"
					>
						2
					</span>
					<span>
						Confirm on the phone with Face ID or your fingerprint. It must be near this computer: the
						browser uses Bluetooth to check.
					</span>
					<span class="xm tm"></span>
				</div>
				<div class="step">
					<span
						class="n"
						[style]="waitMark"
					>
						3
					</span>
					<span>The change goes ahead by itself once the phone has confirmed.</span>
					<span class="xm tm"></span>
				</div>
			</div>
			<div
				class="t m"
				style="font-size: 13px"
			>
				The QR window is your browser’s own (Chrome or Firefox on Linux), drawn over this page; the console
				never sees the phone’s face or finger, only its passkey’s signature.
			</div>
			@if (refusal(); as r) {
				<span class="err">{{ r }}</span>
			}
			<span
				class="t c"
				role="button"
				tabindex="0"
				style="display: block; text-align: center; color: var(--c); cursor: pointer"
				(click)="leavePhone()"
				(keydown.enter)="leavePhone()"
			>
				Use the PIN instead
			</span>
		} @else {
			<div
				class="pinbox"
				role="group"
				[attr.aria-label]="label()"
			>
				@for (i of slots; track i) {
					<!-- R2 (G-21, G-P3): a filled box glows, the newest pulses; a wrong PIN turns them red. -->
					<i
						[class.f]="!!digits()[i]"
						[class.xpulse]="i === newest()"
						[style]="wrongShown() ? redBox() : null"
					>
						<input
							#box
							type="password"
							inputmode="numeric"
							maxlength="6"
							[attr.autocomplete]="i === 0 ? 'one-time-code' : 'off'"
							[attr.aria-label]="'PIN digit ' + (i + 1) + ' of 6'"
							[value]="digits()[i]"
							[disabled]="disabled()"
							(input)="type(i, box)"
							(keydown)="key(i, $event)"
							(focus)="box.select()"
						/>
					</i>
				}
			</div>
			@if (phoneOffered()) {
				<span
					class="t c"
					role="button"
					tabindex="0"
					style="display: block; text-align: center; color: var(--c); cursor: pointer"
					(click)="askPhone()"
					(keydown.enter)="askPhone()"
				>
					Use a passkey on my phone instead (QR code)
				</span>
			}
		}
	`,
})
export class PinBoxes {
	private readonly injector = inject(Injector);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	protected readonly device = inject(ThisDevice);
	private readonly boxes = viewChildren<ElementRef<HTMLInputElement>>('box');
	readonly label = input('Console PIN');
	readonly disabled = input(false);
	/** Takes the keyboard when the boxes appear (lock screen, dialogs); off for a form inside a page. */
	readonly autofocus = input(true);
	/** A change's device check may use this device's passkey; the lock screen has its own passkey button instead. */
	readonly passkey = input(true);
	/** The passkey may ask as soon as the boxes appear; off where the form has boxes to fill first. */
	readonly auto = input(true);
	private readonly pinChosen = signal(false);
	/** The phone's passkey is being asked for (the browser's QR window is open). */
	protected readonly phoneAsking = signal(false);
	protected readonly waitMark =
		'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';
	/**
	 * A change's PIN boxes on a device without its own passkey (Linux, or a computer that offers none) offer a listed
	 * phone's passkey instead, over the browser's own QR code (devices brief 2 · C).
	 */
	protected readonly phoneOffered = computed(
		() => this.computer && this.passkey() && !this.device.hasPasskey() && !!this.device.phone()?.available,
	);
	/** A computer, not a phone or tablet: those make a passkey of their own instead (the brief draws nothing there). */
	private readonly computer = !['iphone', 'ipad', 'android'].includes(this.device.guess().platform);
	/** The boxes are this device's passkey sheet: a change, on a device with its own passkey, until the PIN is chosen. */
	readonly usesPasskey = computed(() => this.passkey() && this.device.hasPasskey() && !this.pinChosen());
	protected readonly asking = signal(false);
	protected readonly checked = signal(false);
	protected readonly refusal = signal('');
	/** The passkey request, fetched before the tap (Safari asks for Face ID only straight from a tap). */
	private ticket: Promise<RequestTicket> | null = null;
	/** The full PIN, once the sixth digit is typed. */
	readonly complete = output<string>();
	/** The digits typed so far, joined. */
	readonly changed = output<string>();
	protected readonly slots = [0, 1, 2, 3, 4, 5];
	protected readonly digits = signal<string[]>(Array<string>(PIN_LENGTH).fill(''));
	readonly value = computed(() => this.digits().join(''));
	protected readonly vp = inject(Viewport);
	/** A wrong PIN is showing: the boxes are red (the kit's filled-box recipe in its red). */
	protected readonly wrongShown = signal(false);
	/**
	 * The red boxes as the approved pictures draw them: the border and glow in red, and on a desktop the dots too
	 * (G-21); the phone keeps its cyan dots (G-P3).
	 */
	protected readonly redBox = computed(
		() =>
			`border-color: var(--r); box-shadow: 0 0 0 3px rgba(255, 79, 109, 0.15), 0 0 22px -6px var(--r)${this.vp.phone() ? '' : '; color: var(--r)'}`,
	);
	/** The box typed last pulses while the PIN is typed (R2: a pulse per digit); none when empty or wrong. */
	protected readonly newest = computed(() =>
		this.wrongShown()
			? -1
			: this.digits()
					.map((d) => d !== '')
					.lastIndexOf(true),
	);

	/** Set once the boxes are gone (their dialog closed): nothing is emptied or focused after that. */
	private destroyed = false;
	/** Ends a wrong PIN's red boxes after WRONG_MS. */
	private wrongTimer: ReturnType<typeof setTimeout> | undefined;

	constructor() {
		inject(DestroyRef).onDestroy(() => {
			this.destroyed = true;
			clearTimeout(this.wrongTimer);
		});
		// The first box takes the keyboard as soon as the boxes appear, unless the page asks otherwise.
		let focused = false;
		effect(() => {
			if (!focused && this.boxes().length && this.autofocus()) {
				focused = true;
				this.focus(0);
			}
		});
		// A device without its own passkey learns, once, whether a listed phone can check it instead.
		effect(() => {
			if (this.computer && this.passkey() && !this.device.hasPasskey()) this.device.loadPhone();
		});
		// As the passkey sheet (or while a phone is asked): the dialog's "PIN" label goes, and the request is fetched; a
		// tap that opened the dialog a moment ago still counts as the owner's, so the check starts at once where the
		// browser allows it.
		effect(() => {
			const passkey = this.usesPasskey();
			const label = this.host.nativeElement.parentElement?.querySelector(':scope > label');
			if (label instanceof HTMLElement) label.hidden = passkey || this.phoneAsking();
			if (!passkey) return;
			void this.prefetch();
			const tapped = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation
				?.isActive;
			if (tapped && this.auto()) void this.ask();
		});
	}

	private prefetch(): Promise<RequestTicket> {
		this.ticket ??= this.device.checkTicket();
		// A request that failed is fetched again on the next tap.
		this.ticket.catch(() => (this.ticket = null));
		return this.ticket;
	}

	/** The device check with this device's passkey; its one-time code fills the boxes and presses the main button. */
	async ask(): Promise<void> {
		if (this.asking() || this.disabled() || this.checked()) return;
		this.asking.set(true);
		this.refusal.set('');
		try {
			const ticket = await this.prefetch();
			this.ticket = null;
			const code = await this.device.check(ticket);
			this.digits.set(code.split(''));
			this.checked.set(true);
			this.changed.emit(code);
			this.complete.emit(code);
			afterNextRender(() => this.pressMain(), { injector: this.injector });
		} catch (err) {
			this.refusal.set(passkeyRefusal(err));
			void this.prefetch();
		} finally {
			this.asking.set(false);
		}
	}

	/** Presses the dialog's main button once the check filled the boxes, unless something else still keeps it off. */
	private pressMain(): void {
		const form = this.host.nativeElement.closest('form');
		const main = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
		if (form && main && !main.disabled) form.requestSubmit(main);
	}

	/** The device check with the phone's passkey: its one-time code fills the boxes and presses the main button. */
	protected async askPhone(): Promise<void> {
		if (this.disabled()) return;
		this.phoneAsking.set(true);
		this.refusal.set('');
		try {
			const code = await this.device.phoneCheck();
			this.phoneAsking.set(false);
			this.digits.set(code.split(''));
			this.changed.emit(code);
			this.complete.emit(code);
			afterNextRender(() => this.pressMain(), { injector: this.injector });
		} catch (err) {
			this.refusal.set(passkeyRefusal(err));
		}
	}

	protected leavePhone(): void {
		this.phoneAsking.set(false);
		this.refusal.set('');
	}

	protected usePin(): void {
		this.pinChosen.set(true);
		this.refusal.set('');
	}

	protected type(i: number, box: HTMLInputElement): void {
		if (this.wrongShown()) {
			// A new try while the red boxes show: they end at once, and what was typed starts again in the first box.
			clearTimeout(this.wrongTimer);
			this.wrongShown.set(false);
			const old = this.digits()[i] as string;
			const fresh = old && box.value.startsWith(old) ? box.value.slice(old.length) : box.value;
			box.value = '';
			this.retype(fresh);
			return;
		}
		const { digits, focus } = fillDigits(this.digits(), i, box.value);
		// fillDigits always answers all six slots.
		box.value = digits[i] as string;
		this.digits.set(digits);
		this.changed.emit(this.value());
		this.focus(focus);
		if (this.value().length === PIN_LENGTH && !this.disabled()) this.complete.emit(this.value());
	}

	/** Fills the boxes afresh from the first with what was typed. */
	private retype(typed: string): void {
		const { digits, focus } = fillDigits(Array<string>(PIN_LENGTH).fill(''), 0, typed);
		this.digits.set(digits);
		this.changed.emit(this.value());
		this.focus(focus);
		// A whole PIN pasted over the red boxes is a try of its own.
		if (this.value().length === PIN_LENGTH && !this.disabled()) this.complete.emit(this.value());
	}

	protected key(i: number, e: KeyboardEvent): void {
		if (e.key === 'Backspace' && !this.digits()[i] && i > 0) {
			e.preventDefault();
			this.digits.update((d) => d.map((x, n) => (n === i - 1 ? '' : x)));
			this.changed.emit(this.value());
			this.focus(i - 1);
		} else if (e.key === 'ArrowLeft' && i > 0) this.focus(i - 1);
		else if (e.key === 'ArrowRight' && i < PIN_LENGTH - 1) this.focus(i + 1);
	}

	/** Moves the keyboard to box `i` at once, so fast typing and pasting land in the right box. */
	private focus(i: number): void {
		queueMicrotask(() => this.boxes()[i]?.nativeElement.focus());
	}

	/**
	 * A wrong PIN (R2, G-21 and G-P3): the boxes turn red and shake once (three quick moves, 0.3 s; not with reduced
	 * motion), then empty and take the keyboard again.
	 */
	wrong(): void {
		if (this.destroyed) return;
		this.wrongShown.set(true);
		const row = this.host.nativeElement.querySelector<HTMLElement>('.pinbox');
		const still = !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
		if (row && !still && typeof row.animate === 'function')
			row.animate(SHAKE, { duration: 300, easing: 'ease-in-out' });
		// The boxes were disabled while the PIN was checked, which took the keyboard away: the first box takes it back
		// at once, so a new try typed over the red boxes lands (and ends them).
		afterNextRender(() => this.boxes()[0]?.nativeElement.focus(), { injector: this.injector });
		this.wrongTimer = setTimeout(() => {
			this.wrongShown.set(false);
			this.clear();
		}, WRONG_MS);
	}

	/**
	 * Empties the boxes and puts the keyboard in the first one. The boxes are disabled while a PIN is
	 * checked, and a disabled box cannot take the focus, so this waits for the render that enables them.
	 */
	clear(): void {
		// A check answered after its dialog closed has no boxes left to empty (a render after destroy throws NG0911).
		if (this.destroyed) return;
		this.digits.set(Array<string>(PIN_LENGTH).fill(''));
		// A used check is spent: the next try asks the passkey again, with its request fetched now, before the tap
		// (a second check, such as a restart's approval, review R3 #7: Safari asks for Face ID only straight from a tap).
		this.checked.set(false);
		if (this.usesPasskey()) void this.prefetch();
		this.changed.emit('');
		afterNextRender(() => this.boxes()[0]?.nativeElement.focus(), { injector: this.injector });
	}
}
