import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	type ElementRef,
	computed,
	effect,
	inject,
	signal,
	viewChild,
} from '@angular/core';
import { Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { when } from './format-time';
import { ApiError, ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { passkeyRefusal } from '../devices/passkey-browser';
import { ThisDevice } from '../devices/this-device';
import { KitIconDirective } from '../kit/ic';
import { Viewport } from '../kit/viewport';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';
import { VersionBanner } from '../shared/version-banner';

import type { RequestTicket } from '@saha-textile/release-console-contracts';

const LENGTH = PIN_LENGTH;

export { fillDigits } from '../shared/pin-boxes';

/**
 * The lock screen (round 1's d-lock and p-lock): set the PIN on first run, then unlock with the PIN or, once one is
 * set, the password. The PIN is typed straight into the six boxes; the sixth digit submits. Five wrong tries lock
 * the console for 15 minutes. A device with its own passkey (brief D4) signs in with it first: "Sign in with Touch
 * ID" over "or your PIN" on a desktop, the Face ID tile and "Use the PIN instead" on the phone.
 */
@Component({
	selector: 'rc-lock-page',
	imports: [NgTemplateOutlet, KitIconDirective, PinBoxes, VersionBanner],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<!-- Round 1's phone lock (p-lock): Face ID first on a device with its own passkey, else the PIN. -->
			<div
				class="xs papp rc-app"
				style="grid-template-rows: auto minmax(0, 1fr)"
			>
				<div><rc-version-banner /></div>
				<form
					style="display: grid; align-content: center; justify-items: center; gap: 22px; padding: 0 28px 60px; text-align: center"
					(submit)="submit($event)"
				>
					<span
						class="gem"
						style="width: 30px; height: 30px; border-width: 3px"
					></span>
					<div style="font: 600 24px var(--f-hud); letter-spacing: 0.14em">RELEASE CONSOLE</div>
					<ng-container [ngTemplateOutlet]="body" />
				</form>
			</div>
		} @else {
			<!-- Round 1's desktop lock (d-lock): the passkey first on a device with its own, the PIN as the fallback. -->
			<div
				class="xs rc-app"
				style="display: grid; place-items: center; align-content: center; gap: 20px"
			>
				<rc-version-banner />
				<form
					style="box-sizing: content-box; width: 460px; display: grid; gap: 20px; justify-items: center; text-align: center; padding: 36px 34px; border-radius: 26px; background: linear-gradient(180deg, rgba(22, 46, 72, 0.7), rgba(7, 16, 27, 0.85)); border: 1px solid rgba(94, 214, 255, 0.35); box-shadow: 0 40px 100px -40px rgba(155, 123, 255, 0.7), 0 0 0 1px rgba(0, 0, 0, 0.6)"
					(submit)="submit($event)"
				>
					<div
						class="brand"
						style="font-size: 22px"
					>
						<span
							class="gem"
							style="width: 22px; height: 22px"
						></span>
						<b>RELEASE CONSOLE</b>
					</div>
					<ng-container [ngTemplateOutlet]="body" />
				</form>
			</div>
		}
		<ng-template #body>
			@if (status.isError()) {
				<div class="t m">
					The console API is not answering. Start it with
					<span class="mono">pnpm console</span>
					.
				</div>
			} @else if (status.data(); as s) {
				@if (lockedUntil(); as until) {
					<div class="t m">Too many wrong tries. The console opens again at {{ until }}.</div>
				} @else if (passkeyHere() && vp.phone() && !pinChosen()) {
					<div
						style="width: 110px; height: 110px; border-radius: 30px; display: grid; place-items: center; background: linear-gradient(135deg, rgba(94, 214, 255, 0.16), rgba(155, 123, 255, 0.16)); box-shadow: inset 0 0 0 1px rgba(94, 214, 255, 0.4), 0 0 40px -8px #9b7bff"
					>
						@if (device.word() === 'Face ID') {
							<svg
								viewBox="0 0 60 60"
								width="64"
								height="64"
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
								width="64"
								height="64"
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
					</div>
					<button
						type="button"
						class="btn p"
						style="width: 100%; justify-content: center; padding: 16px; font-size: 15px"
						[disabled]="busy()"
						(click)="passkeySignIn()"
					>
						{{ busy() ? 'Checking…' : 'Unlock with ' + device.word() }}
					</button>
					@if (message(); as m) {
						<div
							class="t tr"
							role="alert"
						>
							{{ m }}
						</div>
					}
					<span
						class="t c"
						role="button"
						tabindex="0"
						style="color: var(--c); cursor: pointer"
						(click)="usePin()"
						(keydown.enter)="usePin()"
					>
						Use the PIN instead
					</span>
				} @else {
					@if (passkeyHere() && !vp.phone()) {
						<button
							type="button"
							class="btn p"
							style="width: 100%; justify-content: center; padding: 15px"
							[disabled]="busy()"
							(click)="passkeySignIn()"
						>
							<i
								class="ic dk"
								rcIc="tabler/fingerprint"
							></i>
							{{ busy() ? 'Checking…' : 'Sign in with ' + device.word() }}
						</button>
						<div
							class="row"
							style="width: 100%; gap: 12px"
						>
							<span style="flex: 1; height: 1px; background: var(--ln)"></span>
							<span class="lbl">or your PIN</span>
							<span style="flex: 1; height: 1px; background: var(--ln)"></span>
						</div>
					}
					<div
						id="pin-help"
						[class]="wrongPin() ? 't tr' : 't m'"
						[hidden]="passkeyHere() && !vp.phone() && !wrongPin()"
					>
						@if (wrongPin()) {
							Wrong PIN. Try again.
						} @else if (!s.pinSet) {
							{{
								confirming()
									? 'Type the same 6 digits again.'
									: 'First time: choose a 6-digit console PIN.'
							}}
						} @else {
							{{
								method() === 'password'
									? 'Enter your console password.'
									: 'Enter your 6-digit console PIN.'
							}}
						}
					</div>
					@if (s.passwordSet) {
						<span
							class="tabsr"
							role="tablist"
							aria-label="Sign in with"
						>
							<span
								role="tab"
								tabindex="0"
								[class.on]="method() === 'pin'"
								[attr.aria-selected]="method() === 'pin'"
								(click)="useMethod('pin')"
								(keydown.enter)="useMethod('pin')"
							>
								PIN
							</span>
							<span
								role="tab"
								tabindex="0"
								[class.on]="method() === 'password'"
								[attr.aria-selected]="method() === 'password'"
								(click)="useMethod('password')"
								(keydown.enter)="useMethod('password')"
							>
								Password
							</span>
						</span>
					}
					@if (method() === 'password') {
						<div
							class="fld"
							style="width: 100%; text-align: left"
						>
							<input
								#passwordBox
								class="in"
								type="password"
								autocomplete="current-password"
								aria-label="Console password"
								aria-describedby="pin-help"
								placeholder="Console password"
								[disabled]="busy()"
								(input)="password.set(passwordBox.value)"
							/>
							@if (message(); as m) {
								<span class="err">{{ m }}</span>
							}
						</div>
						<button
							type="submit"
							class="btn p"
							[style]="
								vp.phone()
									? 'width: 100%; justify-content: center; padding: 16px; font-size: 15px'
									: 'width: 100%; justify-content: center; padding: 15px'
							"
							[disabled]="!password() || busy()"
						>
							{{ busy() ? 'Unlocking…' : 'Unlock' }}
						</button>
					} @else {
						<rc-pin-boxes
							label="Console PIN"
							[passkey]="false"
							[autofocus]="!passkeyHere() || vp.phone()"
							[disabled]="busy()"
							(changed)="typed($event)"
							(complete)="submit()"
						/>
						@if (message(); as m) {
							<div
								class="t tr"
								role="alert"
							>
								{{ m }}
							</div>
						}
					}
					<div
						class="m"
						style="font: 500 12px/1.5 var(--f-body)"
					>
						Keys stay in Infisical.
						{{
							s.pinSet
								? s.triesLeft + ' tries left before a 15-minute lock.'
								: '5 wrong tries lock the console for 15 minutes.'
						}}
						<br />
						@if (hint.data()?.name; as name) {
							{{ name }}{{ lastSignIn() }}
						} @else {
							On this computer only.
						}
					</div>
				}
			}
		</ng-template>
	`,
})
export class LockPage {
	private readonly api = inject(ConsoleApi);
	private readonly session = inject(ConsoleSession);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	protected readonly device = inject(ThisDevice);
	private readonly pins = viewChild(PinBoxes);
	/** On the phone, the owner chose the PIN over this device's passkey. */
	protected readonly pinChosen = signal(false);
	/** What the console knows of this device: its passkey and its last sign-in. */
	protected readonly hint = injectQuery(() => ({
		queryKey: ['device-hint', this.device.id()],
		queryFn: () => this.api.deviceHint(this.device.id() as string),
		enabled: !!this.device.id(),
	}));
	/** This device signs in with its own passkey: the console lists it with one, and a PIN is set. */
	protected readonly passkeyHere = computed(() => !!this.hint.data()?.passkey && !!this.status.data()?.pinSet);
	protected readonly lastSignIn = computed(() => {
		const at = this.hint.data()?.lastSignIn;
		return at ? ` · last sign-in ${when(at)}` : '';
	});
	/** The passkey request, fetched before the tap: Safari asks for Face ID only straight from a tap. */
	private ticket: Promise<RequestTicket> | null = null;
	private readonly passwordBox = viewChild<ElementRef<HTMLInputElement>>('passwordBox');
	protected readonly pin = signal('');
	/** The last PIN was wrong (R2, G-21): the line over the boxes says so in red until a digit is typed again. */
	protected readonly wrongPin = signal(false);
	protected readonly first = signal<string | null>(null);
	protected readonly confirming = computed(() => this.first() !== null);
	protected readonly message = signal('');
	protected readonly busy = signal(false);
	protected readonly method = signal<'pin' | 'password'>('pin');
	protected readonly password = signal('');
	private methodChosen = false;
	protected readonly status = injectQuery(() => ({
		queryKey: ['lock-status'],
		queryFn: () => this.api.lockStatus(),
	}));
	protected readonly lockedUntil = computed(() => {
		const until = this.status.data()?.lockedUntil;
		return until ? new Date(until).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : null;
	});

	constructor() {
		void this.api.lockStatus().then(
			(s) => {
				if (s.unlocked) void this.router.navigateByUrl(this.session.take());
			},
			() => undefined,
		);
		// Open with the method chosen in Console settings, until the owner picks the other one here.
		effect(() => {
			const s = this.status.data();
			if (s && !this.methodChosen) this.method.set(s.passwordSet ? s.preferred : 'pin');
		});
		// The password box takes the keyboard whenever it appears.
		effect(() => {
			const box = this.passwordBox();
			if (box) queueMicrotask(() => box.nativeElement.focus());
		});
		effect(() => {
			if (this.passkeyHere()) void this.prefetch();
		});
	}

	private prefetch(): Promise<RequestTicket> {
		this.ticket ??= this.device.signInTicket();
		this.ticket.catch(() => (this.ticket = null));
		return this.ticket;
	}

	protected usePin(): void {
		this.pinChosen.set(true);
		this.message.set('');
	}

	/** Signs in with this device's passkey: a session of 12 hours. */
	protected async passkeySignIn(): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		this.message.set('');
		try {
			const ticket = await this.prefetch();
			this.ticket = null;
			this.session.set(await this.device.signIn(ticket));
			void this.router.navigateByUrl(this.session.take());
		} catch (err) {
			this.message.set(passkeyRefusal(err));
			void this.prefetch();
			void this.status.refetch();
		} finally {
			this.busy.set(false);
		}
	}

	/** A digit typed (or the boxes emptied): a new try ends the wrong PIN's line. */
	protected typed(value: string): void {
		this.pin.set(value);
		if (value) this.wrongPin.set(false);
	}

	/** Empties the PIN boxes and puts the keyboard back in the first one. */
	private clear(): void {
		this.pins()?.clear();
	}

	protected useMethod(m: 'pin' | 'password'): void {
		this.methodChosen = true;
		this.method.set(m);
		this.message.set('');
		if (m === 'pin') this.clear();
	}

	protected async submit(e?: Event): Promise<void> {
		e?.preventDefault();
		if (this.busy()) return;
		const s = this.status.data();
		if (s?.pinSet && this.method() === 'password') {
			if (!this.password()) return;
			await this.send({ password: this.password() });
			return;
		}
		if (!s || this.pin().length !== LENGTH) return;
		if (!s.pinSet && this.first() === null) {
			this.first.set(this.pin());
			this.message.set('');
			this.clear();
			return;
		}
		if (!s.pinSet && this.first() !== this.pin()) {
			this.first.set(null);
			this.message.set('The two PINs differ. Start again.');
			this.clear();
			return;
		}
		if (s.pinSet) await this.send({ pin: this.pin() });
		else await this.setup();
	}

	private async setup(): Promise<void> {
		this.busy.set(true);
		try {
			this.session.set((await this.api.setupPin(this.pin())).session);
			void this.router.navigateByUrl(this.session.take());
		} catch (err) {
			this.message.set((err as Error).message);
			void this.status.refetch();
		} finally {
			this.busy.set(false);
			if (this.message()) this.clear();
		}
	}

	private async send(given: { pin: string } | { password: string }): Promise<void> {
		this.busy.set(true);
		try {
			this.session.set((await this.api.unlock(given)).session);
			// A listed device that used the PIN says which it is, for its row in Devices and alerts, with the same check.
			void this.device.seen('pin' in given ? given.pin : given.password);
			void this.router.navigateByUrl(this.session.take());
		} catch (err) {
			// A wrong PIN: the boxes turn red and shake, then empty; the tries left are re-read (G-21).
			if ('pin' in given && err instanceof ApiError && err.status === 401 && !/locked/i.test(err.message)) {
				this.wrongPin.set(true);
				this.pins()?.wrong();
			} else this.message.set((err as Error).message);
			this.password.set('');
			void this.status.refetch();
		} finally {
			this.busy.set(false);
			if (this.message() && 'pin' in given) this.clear();
		}
	}
}
