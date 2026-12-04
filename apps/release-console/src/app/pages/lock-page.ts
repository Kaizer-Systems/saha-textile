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

import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { Viewport } from '../kit/viewport';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';
import { VersionBanner } from '../shared/version-banner';

const LENGTH = PIN_LENGTH;

export { fillDigits } from '../shared/pin-boxes';

/**
 * The lock screen (round 1's d-lock and p-lock): set the PIN on first run, then unlock with the PIN or, once one is
 * set, the password. The PIN is typed straight into the six boxes; the sixth digit submits. Five wrong tries lock
 * the console for 15 minutes. The passkey button of the approved drawing comes with the passkeys step.
 */
@Component({
	selector: 'rc-lock-page',
	imports: [NgTemplateOutlet, PinBoxes, VersionBanner],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<!-- Round 1's phone lock (p-lock), with the PIN in place of Face ID until passkeys are built. -->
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
			<!-- Round 1's desktop lock (d-lock), the PIN its way in until passkeys are built. -->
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
				} @else {
					<div
						class="t m"
						id="pin-help"
					>
						@if (!s.pinSet) {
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
							[disabled]="busy()"
							(changed)="pin.set($event)"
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
						On this computer only.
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
	private readonly pins = viewChild(PinBoxes);
	private readonly passwordBox = viewChild<ElementRef<HTMLInputElement>>('passwordBox');
	protected readonly pin = signal('');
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
			void this.router.navigateByUrl(this.session.take());
		} catch (err) {
			this.message.set((err as Error).message);
			this.password.set('');
			void this.status.refetch();
		} finally {
			this.busy.set(false);
			if (this.message() && 'pin' in given) this.clear();
		}
	}
}
