import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	ElementRef,
	Injector,
	afterNextRender,
	computed,
	effect,
	inject,
	input,
	signal,
	viewChild,
} from '@angular/core';
import { Router } from '@angular/router';

import {
	indiaWords,
	type RequestTicket,
	type SignInView,
	type UnlockAnswer,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { when } from './format-time';
import { calm, enterSecondStep, leaveFirstStep } from './lock-morph';
import { DetailFields } from '../accounts/detail-fields';
import { type DetailErrors, type DetailsTyped, checkDetails } from '../accounts/details';
import { ApiError, ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { passkeyRefusal } from '../devices/passkey-browser';
import { ThisDevice } from '../devices/this-device';
import { KitIconDirective } from '../kit/ic';
import { Viewport } from '../kit/viewport';
import { Picture } from '../shared/picture';
import { PIN_LENGTH, PinBoxes, SHAKE } from '../shared/pin-boxes';
import { VersionBanner } from '../shared/version-banner';

import type { NamelessSession } from '../data/session';

const LENGTH = PIN_LENGTH;

export { fillDigits } from '../shared/pin-boxes';

/**
 * The sign-in (brief "Console Sign-in and Access", 25 Dec 2026), in one card. First the email or login ID; when an
 * account has it, the card turns into that person's picture and PIN (or password). Five wrong tries lock that account
 * for 15 minutes; the others can still sign in. A device with its own passkey signs in with it first, and the passkey
 * says whose it is. A session that ended in the middle of the work (15 idle minutes, a restart) opens at the second
 * step, with the person's picture; a new tab and "Lock now" ask for the ID again, the last one filled in.
 *
 * On a console nobody has set up, the card asks for a first PIN; and once, after today's shared PIN or that first one,
 * for the name, email and login ID the first account gets.
 */
@Component({
	selector: 'rc-lock-page',
	imports: [NgTemplateOutlet, DetailFields, KitIconDirective, Picture, PinBoxes, VersionBanner],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (full()) {
			<div
				class="xs papp rc-app"
				style="grid-template-rows: auto minmax(0, 1fr)"
			>
				<div><rc-version-banner /></div>
				<form
					#card
					style="position: relative; display: grid; align-content: center; justify-items: center; gap: 22px; padding: 0 28px 60px; text-align: center"
					(submit)="submit($event)"
				>
					<span
						class="gem"
						data-keep
						style="width: 30px; height: 30px; border-width: 3px"
					></span>
					<div
						data-keep
						style="font: 600 24px var(--f-hud); letter-spacing: 0.14em"
					>
						RELEASE CONSOLE
					</div>
					<ng-container [ngTemplateOutlet]="body" />
				</form>
			</div>
		} @else {
			<div
				class="xs rc-app"
				style="display: grid; place-items: center; align-content: center; gap: 20px"
			>
				<rc-version-banner />
				<form
					#card
					style="position: relative; box-sizing: content-box; width: 460px; display: grid; gap: 20px; justify-items: center; text-align: center; padding: 36px 34px; border-radius: 26px; background: linear-gradient(180deg, rgba(22, 46, 72, 0.7), rgba(7, 16, 27, 0.85)); border: 1px solid rgba(94, 214, 255, 0.35); box-shadow: 0 40px 100px -40px rgba(155, 123, 255, 0.7), 0 0 0 1px rgba(0, 0, 0, 0.6)"
					(submit)="submit($event)"
				>
					<div
						class="brand"
						data-keep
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
			@switch (step()) {
				@case ('down') {
					<div class="t m">
						The console API is not answering. Start it with
						<span class="mono">pnpm console</span>
						.
					</div>
				}
				@case ('name') {
					<ng-container [ngTemplateOutlet]="nameStep" />
				}
				@case ('touch') {
					<!-- The phone with its own passkey: its Face ID (or fingerprint) first; it says whose it is. -->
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
					<ng-container [ngTemplateOutlet]="touchButton" />
					<span
						class="t c"
						role="button"
						tabindex="0"
						style="color: var(--c); cursor: pointer"
						(click)="chooseId()"
						(keydown.enter)="chooseId()"
					>
						Use your email or login ID instead
					</span>
					<div
						class="m"
						style="font: 500 12px/1.5 var(--f-body)"
					>
						{{ where() }}
					</div>
				}
				@case ('id') {
					@if (passkeyHere() && !full()) {
						<ng-container [ngTemplateOutlet]="touchButton" />
						<ng-container
							[ngTemplateOutlet]="rule"
							[ngTemplateOutletContext]="{ $implicit: 'or your email or login ID' }"
						/>
					} @else {
						<div class="t m">Enter your email or login ID.</div>
					}
					<div
						#idField
						class="fld"
						style="width: 100%; text-align: left"
					>
						<input
							#idBox
							type="text"
							autocomplete="username"
							autocapitalize="none"
							autocorrect="off"
							spellcheck="false"
							enterkeyhint="go"
							aria-label="Email or login ID"
							placeholder="Email or login ID"
							[class]="idError() ? 'in e' : 'in'"
							[style.font-size.px]="full() ? 16 : null"
							[value]="typed()"
							[attr.aria-invalid]="!!idError()"
							[attr.aria-describedby]="idError() ? 'id-error' : null"
							(input)="typed.set(idBox.value); idError.set('')"
						/>
						@if (idError(); as e) {
							<span
								id="id-error"
								class="err"
								role="alert"
							>
								{{ e }}
							</span>
						}
					</div>
					<button
						type="submit"
						[class]="passkeyHere() && !full() ? 'btn' : 'btn p'"
						[style]="wide()"
						[disabled]="busy()"
					>
						{{ busy() ? 'Looking…' : 'Continue' }}
					</button>
					<ng-container [ngTemplateOutlet]="foot" />
				}
				@case ('open') {
					@if (who(); as w) {
						<rc-picture
							#picture
							[person]="w.account"
							[size]="full() ? 104 : 96"
							[ring]="true"
							style="margin-top: 4px"
						/>
						<div
							data-rise
							style="display: grid; gap: 3px; justify-items: center"
						>
							<span style="font: 600 17px var(--f-body); color: var(--t); overflow-wrap: anywhere">
								{{ w.account.name }}
							</span>
							<span
								class="m"
								style="font: 500 12.5px var(--f-body); overflow-wrap: anywhere"
							>
								@if (typed()) {
									{{ typed() }} ·
								}
								<span
									role="button"
									tabindex="0"
									style="color: var(--c); cursor: pointer"
									(click)="notYou()"
									(keydown.enter)="notYou()"
								>
									Not you?
								</span>
							</span>
						</div>
					}
					@if (lockedUntil(); as until) {
						<div
							class="t m"
							data-rise
						>
							Too many wrong tries. {{ who() ? 'This account' : 'The console' }} opens again at
							{{ until }}.
						</div>
					} @else if (who()?.pinSet === false) {
						<div
							class="t m"
							data-rise
						>
							No PIN is set for this account on this console yet. Ask another account for a code (Console
							settings, Accounts, Reset PIN), or run
							<span class="mono">pnpm console:reset-pin</span>
							on the computer that runs the console.
						</div>
					} @else {
						@if (touchFirst()) {
							<ng-container [ngTemplateOutlet]="touchButton" />
							<ng-container
								[ngTemplateOutlet]="rule"
								[ngTemplateOutletContext]="{ $implicit: 'or your PIN' }"
							/>
						}
						<div
							id="pin-help"
							data-rise
							[class]="wrongPin() ? 't tr' : 't m'"
							[hidden]="touchFirst() && !wrongPin()"
						>
							{{ help() }}
						</div>
						@if (lock()?.passwordSet) {
							<span
								class="tabsr"
								data-rise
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
								data-rise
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
									[style.font-size.px]="full() ? 16 : null"
									[disabled]="busy()"
									(input)="password.set(passwordBox.value)"
								/>
								@if (message() && !touchFirst()) {
									<span
										class="err"
										role="alert"
									>
										{{ message() }}
									</span>
								}
							</div>
							<button
								type="submit"
								class="btn p"
								data-rise
								[style]="wide()"
								[disabled]="!password() || busy()"
							>
								{{ busy() ? 'Unlocking…' : 'Unlock' }}
							</button>
						} @else {
							<rc-pin-boxes
								label="Console PIN"
								[passkey]="false"
								[autofocus]="!under() && !(touchFirst() && full())"
								[disabled]="busy()"
								(changed)="typedPin($event)"
								(complete)="submit()"
							/>
							@if (message() && !touchFirst()) {
								<div
									class="t tr"
									role="alert"
								>
									{{ message() }}
								</div>
							}
						}
					}
					<ng-container [ngTemplateOutlet]="foot" />
				}
			}
		</ng-template>
		<ng-template #touchButton>
			<button
				type="button"
				class="btn p"
				[style]="wide()"
				[disabled]="busy()"
				(click)="passkeySignIn()"
			>
				@if (!full()) {
					<i
						class="ic dk"
						rcIc="tabler/fingerprint"
					></i>
				}
				{{ busy() ? 'Checking…' : (full() ? 'Unlock with ' : 'Sign in with ') + device.word() }}
			</button>
			@if (message(); as m) {
				<div
					class="t tr"
					role="alert"
				>
					{{ m }}
				</div>
			}
		</ng-template>
		<ng-template
			#rule
			let-words
		>
			<div
				class="row"
				style="width: 100%; gap: 12px"
			>
				<span style="flex: 1; height: 1px; background: var(--ln)"></span>
				<span class="lbl">{{ words }}</span>
				<span style="flex: 1; height: 1px; background: var(--ln)"></span>
			</div>
		</ng-template>
		<ng-template #foot>
			<div
				class="m"
				data-rise
				style="font: 500 12px/1.5 var(--f-body)"
			>
				Keys stay in Infisical. {{ tries() }}
				<br />
				{{ where() }}
			</div>
		</ng-template>
		<ng-template #nameStep>
			@if (session.nameless(); as n) {
				<rc-picture
					style="margin-top: 4px"
					[person]="{ id: n.account, name: '', photo: null }"
					[size]="84"
					[ring]="true"
				/>
				<div class="t m">One more step: make this PIN yours.</div>
				<div style="width: 100%; display: grid; gap: 12px">
					<rc-detail-fields
						prefix="rc-first-"
						nameLabel="Your name"
						[own]="true"
						[large]="full()"
						[(typed)]="details"
						[(errors)]="nameErrors"
					/>
				</div>
				<button
					type="submit"
					class="btn p"
					[style]="wide()"
					[disabled]="busy()"
				>
					{{ busy() ? 'Saving…' : 'Save and open' }}
				</button>
				@if (message(); as m) {
					<div
						class="t tr"
						role="alert"
					>
						{{ m }}
					</div>
				}
				<div
					class="m"
					style="font: 500 12px/1.5 var(--f-body)"
				>
					Your PIN, password and devices stay as they are.
				</div>
			}
		</ng-template>
	`,
})
export class LockPage {
	private readonly api = inject(ConsoleApi);
	private readonly injector = inject(Injector);
	protected readonly session = inject(ConsoleSession);
	private readonly router = inject(Router);
	private readonly vp = inject(Viewport);
	/** The phone's own full-screen layout; a tablet has room for the card. */
	protected readonly full = computed(() => this.vp.phone() && !this.vp.tablet());
	protected readonly device = inject(ThisDevice);
	/** Drawn under a dialog (the join page): the dialog keeps the keyboard. */
	readonly under = input(false);
	private readonly pins = viewChild(PinBoxes);
	private readonly card = viewChild.required<ElementRef<HTMLElement>>('card');
	private readonly idField = viewChild.required<ElementRef<HTMLElement>>('idField');
	private readonly idBox = viewChild<ElementRef<HTMLInputElement>>('idBox');
	private readonly picture = viewChild.required('picture', { read: ElementRef });
	private readonly passwordBox = viewChild<ElementRef<HTMLInputElement>>('passwordBox');
	private readonly fields = viewChild(DetailFields, { read: ElementRef });

	/** The email or login ID as it was typed; it stays when nobody has it, and shows under the person's name. */
	protected readonly typed = signal(this.session.lastId());
	protected readonly idError = signal('');
	/** Whose PIN step this is: the ID's owner, or whose session this tab had. */
	protected readonly who = signal<SignInView | null>(null);
	/** The person came back from this tab's own session, not from a typed ID. */
	private readonly back = signal(false);
	/** That session's person is still being read. */
	private readonly returning = signal(this.session.person() !== null);
	/** On the phone, the ID was chosen over this device's passkey. */
	protected readonly idChosen = signal(false);

	/** What the console knows of this device: its passkey and its last sign-in. */
	protected readonly hint = injectQuery(() => ({
		queryKey: ['device-hint', this.device.id()],
		queryFn: () => this.api.deviceHint(this.device.id() as string),
		enabled: !!this.device.id(),
	}));
	protected readonly status = injectQuery(() => ({
		queryKey: ['lock-status'],
		queryFn: () => this.api.lockStatus(),
	}));
	/** This device signs in with its own passkey: the console lists it with one. */
	protected readonly passkeyHere = computed(() => !!this.hint.data()?.passkey && !!this.status.data()?.pinSet);
	/** The PIN step offers this device's passkey first: a session that ended, or before accounts, when it is theirs. */
	protected readonly touchFirst = computed(() => {
		const w = this.who();
		return this.passkeyHere() && (!w || (this.back() && this.hint.data()?.account === w.account.id));
	});

	/** What the card shows. */
	protected readonly step = computed<'wait' | 'down' | 'name' | 'touch' | 'id' | 'open'>(() => {
		if (this.session.nameless()) return 'name';
		const s = this.status.data();
		if (!s) return this.status.isError() ? 'down' : 'wait';
		// Whose session it was, and this device's passkey, come before the first drawing: the card never jumps.
		if (this.returning() || (this.device.id() && this.hint.isPending())) return 'wait';
		if (this.who() || !s.pinSet || !s.named) return 'open';
		return this.passkeyHere() && this.full() && !this.idChosen() ? 'touch' : 'id';
	});
	/** The tries and the lock of whose PIN is asked; before accounts, the console's one PIN's. */
	protected readonly lock = computed(() => this.who() ?? this.status.data());
	protected readonly lockedUntil = computed(() => {
		const until = this.lock()?.lockedUntil;
		return until
			? indiaWords(until, { hour: 'numeric', minute: '2-digit' }, 'en-IN').replace(
					/\s/g,
					String.fromCharCode(160),
				)
			: null;
	});
	protected readonly tries = computed(() => {
		if (this.step() === 'id') return `5 wrong PINs lock an account for 15${String.fromCharCode(160)}minutes.`;
		if (this.lockedUntil()) return this.who() ? 'Other accounts can still sign in.' : '';
		if (this.who()?.pinSet === false) return '';
		if (!this.status.data()?.pinSet) return '5 wrong tries lock the console for 15 minutes.';
		const left = this.lock()?.triesLeft;
		return `${left} ${left === 1 ? 'try' : 'tries'} left before a 15-minute lock.`;
	});
	/** This device by its listed name with its last sign-in, else where the console is. */
	protected readonly where = computed(() => {
		const h = this.hint.data();
		if (!h?.name) return 'On this computer only.';
		return h.lastSignIn ? `${h.name} · last sign-in ${when(h.lastSignIn)}` : h.name;
	});
	protected readonly help = computed(() => {
		if (this.wrongPin()) return 'Wrong PIN. Try again.';
		if (!this.status.data()?.pinSet)
			return this.confirming() ? 'Type the same 6 digits again.' : 'First time: choose a 6-digit console PIN.';
		return this.method() === 'password' ? 'Enter your console password.' : 'Enter your 6-digit console PIN.';
	});
	protected readonly wide = computed(() =>
		this.full()
			? 'width: 100%; justify-content: center; padding: 16px; font-size: 15px'
			: 'width: 100%; justify-content: center; padding: 15px',
	);

	/** The passkey request, fetched before the tap: Safari asks for Face ID only straight from a tap. */
	private ticket: Promise<RequestTicket> | null = null;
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

	protected readonly details = signal<DetailsTyped>({ name: '', email: '', login: '' });
	protected readonly nameErrors = signal<DetailErrors>({});

	constructor() {
		void this.api.lockStatus().then(
			(s) => {
				if (s.unlocked) void this.router.navigateByUrl(this.session.take());
			},
			() => undefined,
		);
		void this.comeBack();
		// Open with the way chosen in the person's Profile, until they pick the other one here.
		effect(() => {
			const l = this.lock();
			if (l && !this.methodChosen) this.method.set(l.passwordSet ? l.preferred : 'pin');
		});
		// The box the card asks with takes the keyboard whenever it appears.
		effect(() => {
			const box = this.passwordBox() ?? this.idBox();
			if (box && !this.under()) queueMicrotask(() => box.nativeElement.focus());
		});
		effect(() => {
			const fields = this.fields()?.nativeElement as HTMLElement | undefined;
			if (fields && !this.under()) queueMicrotask(() => fields.querySelector('input')?.focus());
		});
		effect(() => {
			if (this.passkeyHere()) void this.prefetch();
		});
		// When an account's 15 minutes are over, its PIN boxes come back by themselves.
		effect((done) => {
			const until = this.lock()?.lockedUntil;
			if (!until) return;
			const timer = setTimeout(() => void this.readAgain(), Math.max(1000, Date.parse(until) - Date.now() + 500));
			done(() => clearTimeout(timer));
		});
	}

	/** This tab had a session: its person's picture and PIN, unless the account is gone. */
	private async comeBack(): Promise<void> {
		const person = this.session.person();
		if (!person) return;
		try {
			this.who.set(await this.api.signInView(person.id));
			this.back.set(true);
			this.typed.set(person.typed);
		} catch (err) {
			if (err instanceof ApiError && err.status === 404) this.session.leave();
		} finally {
			this.returning.set(false);
		}
	}

	/** Reads the tries and the lock again: the person's, or the one PIN's before accounts. */
	private async readAgain(): Promise<void> {
		const w = this.who();
		if (!w) return void (await this.status.refetch());
		const view = await this.api.signInView(w.account.id).catch(() => null);
		if (this.who() === w && view) this.who.set(view);
	}

	private prefetch(): Promise<RequestTicket> {
		this.ticket ??= this.device.signInTicket();
		this.ticket.catch(() => (this.ticket = null));
		return this.ticket;
	}

	protected chooseId(): void {
		this.idChosen.set(true);
		this.message.set('');
	}

	/** Back to the first step, with an empty box. */
	protected notYou(): void {
		this.session.leave();
		this.who.set(null);
		this.back.set(false);
		this.idChosen.set(true);
		this.typed.set('');
		this.idError.set('');
		this.message.set('');
		this.wrongPin.set(false);
		this.password.set('');
		this.pin.set('');
		this.methodChosen = false;
	}

	/** Signs in with this device's passkey: a session of 12 hours, and the passkey says whose. */
	protected async passkeySignIn(): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		this.message.set('');
		try {
			const ticket = await this.prefetch();
			this.ticket = null;
			this.enter(await this.device.signIn(ticket), '');
		} catch (err) {
			this.message.set(passkeyRefusal(err));
			void this.prefetch();
			void this.readAgain();
		} finally {
			this.busy.set(false);
		}
	}

	/** A digit typed (or the boxes emptied): a new try ends the wrong PIN's line. */
	protected typedPin(value: string): void {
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

	/** The card's main action: the ID, the PIN or password, or the first account's details. */
	protected async submit(e?: Event): Promise<void> {
		e?.preventDefault();
		if (this.busy()) return;
		const step = this.step();
		if (step === 'name') return this.saveName();
		if (step === 'id') return this.find();
		if (step !== 'open') return;
		if (!this.status.data()?.pinSet) return this.firstPin();
		if (this.method() === 'password') {
			if (this.password()) await this.send({ password: this.password() });
		} else if (this.pin().length === LENGTH) await this.send({ pin: this.pin() });
	}

	/* ----- the first step ----- */

	private async find(): Promise<void> {
		const typed = this.typed().trim();
		if (!typed) return this.refuseId('Type your email or login ID.');
		this.busy.set(true);
		try {
			const found = await this.api.findAccount(typed);
			await this.turn(found, typed);
		} catch (err) {
			this.refuseId((err as Error).message);
		} finally {
			this.busy.set(false);
		}
	}

	/** Said under the box, which turns red, shakes once and keeps what was typed. */
	private refuseId(words: string): void {
		this.idError.set(words);
		const field = this.idField().nativeElement;
		if (!calm(field)) field.animate(SHAKE, { duration: 300, easing: 'ease-in-out' });
		this.box().focus();
	}

	/** The first step's box, while that step is drawn. */
	private box(): HTMLInputElement {
		return (this.idBox() as ElementRef<HTMLInputElement>).nativeElement;
	}

	/** The card turns into the person's picture and PIN. */
	private async turn(found: SignInView, typed: string): Promise<void> {
		const card = this.card().nativeElement;
		const start = await leaveFirstStep(card, this.box());
		this.typed.set(typed);
		this.idError.set('');
		this.message.set('');
		// The PIN boxes take the keyboard as they appear, which a disabled box cannot.
		this.busy.set(false);
		this.who.set(found);
		if (!start) return;
		await new Promise<void>((drawn) => afterNextRender(() => drawn(), { injector: this.injector }));
		void enterSecondStep(card, this.picture().nativeElement, start);
	}

	/* ----- the second step ----- */

	private async firstPin(): Promise<void> {
		if (this.pin().length !== LENGTH) return;
		if (this.first() === null) {
			this.first.set(this.pin());
			this.message.set('');
			this.clear();
			return;
		}
		if (this.first() !== this.pin()) {
			this.first.set(null);
			this.message.set('The two PINs differ. Start again.');
			this.clear();
			return;
		}
		this.busy.set(true);
		try {
			this.enter(await this.api.setupPin(this.pin()), '');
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
		this.message.set('');
		try {
			const account = this.who()?.account.id ?? null;
			this.enter(await this.api.unlock({ account, ...given }), account ? this.typed() : '');
			// A listed device that used the PIN says which it is, for its row in Devices and alerts, with the same check.
			if (this.session.token()) void this.device.seen('pin' in given ? given.pin : given.password);
		} catch (err) {
			// A wrong PIN: the boxes turn red and shake, then empty; the tries left are read again (G-21).
			if ('pin' in given && err instanceof ApiError && err.status === 401 && !/locked/i.test(err.message)) {
				this.wrongPin.set(true);
				this.pins()?.wrong();
			} else this.message.set((err as Error).message);
			this.password.set('');
			void this.readAgain();
		} finally {
			this.busy.set(false);
			if (this.message() && 'pin' in given) this.clear();
		}
	}

	/** Signed in: opens the console where the tab was, or asks first for the name an account has not got yet. */
	private enter(answer: UnlockAnswer, typed: string): void {
		if (!answer.named) {
			this.message.set('');
			this.session.nameless.set({ session: answer.session, account: answer.account });
			return;
		}
		this.session.set(answer.session);
		this.session.belongsTo({ id: answer.account, typed });
		if (typed) this.session.keepId(typed);
		void this.router.navigateByUrl(this.session.take());
	}

	/* ----- the first account's name, email and login ID, once ----- */

	private async saveName(): Promise<void> {
		const checked = checkDetails(this.details());
		if ('errors' in checked) return this.nameErrors.set(checked.errors);
		const { session, account } = this.session.nameless() as NamelessSession;
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.nameFirst(session, checked.details);
			this.session.nameless.set(null);
			this.enter({ session, account, named: true }, checked.details.login);
		} catch (err) {
			// Left open for 15 minutes: the session is over, so the PIN is asked again.
			const over = err instanceof ApiError && err.status === 401;
			if (over) this.session.nameless.set(null);
			this.message.set(over ? 'That took too long. Enter your PIN again.' : (err as Error).message);
		} finally {
			this.busy.set(false);
		}
	}
}
