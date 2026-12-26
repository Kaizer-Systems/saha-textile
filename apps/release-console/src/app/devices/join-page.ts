import {
	ChangeDetectionStrategy,
	Component,
	type OnDestroy,
	type OnInit,
	computed,
	inject,
	signal,
	viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { JOIN_POLL_MS } from './add-another';
import { createPasskey, hasPlatformPasskey, passkeyRefusal, proofWords } from './passkey-browser';
import { ThisDevice } from './this-device';
import { AccountJoin } from '../accounts/account-join';
import { type MoveButton, MoveButtons } from '../console-move/move-buttons';
import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { KitDialog } from '../kit/dialog';
import { LockPage } from '../pages/lock-page';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { CreationTicket, JoinPublic } from '@saha-textile/release-console-contracts';

const WAIT_MARK = 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';

/** The asking device's short name: "MacBook Pro" of "MacBook Pro · Safari, in the Dock". */
export const shortName = (name: string): string => name.split(' · ')[0] as string;

/**
 * The asking device as each sentence names it: by its listed name ("MacBook Pro"), or, when it is not listed (signed
 * in with the PIN only), as the signed-in device.
 */
export function askerWords(askedBy: string | null): { lead: string; onThe: string; step: string; mid: string } {
	if (!askedBy)
		return {
			lead: 'A signed-in device',
			onThe: 'signed-in device',
			step: 'The signed-in device',
			mid: 'the signed-in device',
		};
	const short = shortName(askedBy);
	return { lead: askedBy, onThe: short, step: short, mid: short };
}

/**
 * Join the console (devices brief 2 · A-P1): the new device opens the one-time link (or types the code on
 * `/join`), over the lock screen. It names itself and makes its own passkey at this address; a device that offers
 * websites no face or finger gives the console PIN instead. Then it waits for the device that asked to approve it,
 * the codes on both screens matching, and opens the console. On its server the address is behind Cloudflare
 * Access, so only someone past its sign-in page gets this far.
 *
 * A person's own joining code (brief "Console Sign-in and Access", 25 Dec 2026) opens here too: its link has `a`, and a
 * typed code says which of the two it is.
 */
@Component({
	selector: 'rc-join-page',
	imports: [AccountJoin, KitDialog, LockPage, MoveButtons, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	// The kit's console tokens and its fixed overlay come from the console's own frame classes; the frame draws no box.
	template: `
		<div
			class="xs rc-app"
			style="display: contents"
		>
			<rc-lock-page
				inert
				[under]="true"
			/>
			@if (account(); as token) {
				<rc-account-join
					[token]="token"
					(closed)="leave()"
				/>
			} @else {
				<rc-k-dialog
					title="Join the console"
					[width]="460"
					(closed)="leave()"
				>
					<form
						style="display: contents"
						(submit)="$event.preventDefault(); go()"
					>
						@if (ended(); as words) {
							<div
								class="t m"
								style="font-size: 13px"
								role="status"
							>
								{{ words }}
							</div>
							<rc-move-buttons [buttons]="leaveButtons" />
						} @else if (join(); as j) {
							@let who = asker(j.askedBy);
							@if (j.state === 'made') {
								<div>
									<div class="step">
										<span class="n">✓</span>
										<span>
											{{ withPasskey() ? 'Its passkey is made' : 'The console PIN is checked' }}
										</span>
										<span class="xm tm"></span>
									</div>
									<div class="step">
										<span
											class="n"
											[style]="waitMark"
										>
											◐
										</span>
										<span>{{ who.step }} approves it</span>
										<span class="xm tm"></span>
									</div>
								</div>
								<div
									class="t m"
									style="font-size: 13px"
								>
									Keep this page open: the console opens here once {{ who.mid }} approves it, with the
									same code on both screens.
								</div>
								<rc-move-buttons [buttons]="leaveButtons" />
							} @else {
								<div
									class="t m"
									style="font-size: 13px"
								>
									{{ who.lead }} asked to add this device. Name it, then
									{{
										withPasskey()
											? 'make its passkey: ' +
												device.word() +
												' checks you each time it signs in or approves a change.'
											: 'give the console PIN: this device offers websites no face or finger, so it uses the PIN.'
									}}
								</div>
								<div class="fld">
									<label for="rc-join-name">Name</label>
									<input
										#nameBox
										id="rc-join-name"
										class="in"
										maxlength="80"
										[value]="name()"
										(input)="name.set(nameBox.value)"
									/>
								</div>
								<dl
									class="xkv"
									style="font-size: 12.5px; gap: 8px 16px"
								>
									<dt>Code</dt>
									<dd>{{ j.code }} · the same as on the {{ who.onThe }}</dd>
								</dl>
								@if (!withPasskey()) {
									<div class="fld">
										<label>PIN</label>
										<rc-pin-boxes
											label="Console PIN to join"
											[autofocus]="false"
											[passkey]="false"
											[disabled]="busy()"
											(changed)="pin.set($event)"
										/>
									</div>
								}
								<div>
									<div class="step">
										<span
											class="n"
											[style]="waitMark"
										>
											1
										</span>
										<span>
											{{ withPasskey() ? 'Make its passkey here' : 'Give the console PIN here' }}
										</span>
										<span class="xm tm"></span>
									</div>
									<div class="step">
										<span
											class="n"
											[style]="waitMark"
										>
											2
										</span>
										<span>{{ who.step }} approves it</span>
										<span class="xm tm"></span>
									</div>
								</div>
								@if (message()) {
									<span class="err">{{ message() }}</span>
								}
								<rc-move-buttons [buttons]="makeButtons()" />
							}
						} @else {
							<div
								class="t m"
								style="font-size: 13px"
							>
								Type the code you were sent, or the one on the device that asked to add this one.
							</div>
							<div class="fld">
								<label for="rc-join-code">Code</label>
								<input
									#codeBox
									id="rc-join-code"
									class="in mono"
									autocomplete="off"
									placeholder="K7Q-2MX"
									[value]="code()"
									(input)="code.set(codeBox.value)"
								/>
								@if (message()) {
									<span class="err">{{ message() }}</span>
								}
							</div>
							<rc-move-buttons [buttons]="codeButtons()" />
						}
					</form>
				</rc-k-dialog>
			}
		</div>
	`,
})
export class JoinPage implements OnInit, OnDestroy {
	private readonly api = inject(ConsoleApi);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly session = inject(ConsoleSession);
	protected readonly device = inject(ThisDevice);
	protected readonly waitMark = WAIT_MARK;
	/** The request this link (or code) opened, with its token: none yet while the code is typed. */
	protected readonly join = signal<(JoinPublic & { token: string }) | null>(null);
	/** A person's joining code: they choose their PIN, instead of this device asking to be added. */
	protected readonly account = signal<string | null>(null);
	protected readonly code = signal('');
	protected readonly name = signal(this.device.guess().name);
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	/** This device can make a passkey (it checks its owner itself); else it joins with the PIN. */
	protected readonly withPasskey = signal(true);
	protected readonly ended = signal<string | null>(null);
	private ticket: Promise<CreationTicket | null> | null = null;
	private timer?: ReturnType<typeof setInterval>;
	private readonly pins = viewChild(PinBoxes);

	protected readonly asker = askerWords;
	protected readonly leaveButtons: MoveButton[] = [{ t: 'Back to the lock screen', run: () => this.leave() }];
	protected readonly codeButtons = computed<MoveButton[]>(() => [
		{ t: 'Cancel', run: () => this.leave() },
		{ t: 'Continue', cls: 'p', submit: true, off: this.code().trim().length < 6 || this.busy() },
	]);
	protected readonly makeButtons = computed<MoveButton[]>(() => [
		{ t: 'Cancel', run: () => this.leave() },
		{
			t: this.busy()
				? 'Waiting…'
				: this.withPasskey()
					? `Make its passkey · ${this.device.word()}`
					: 'Join · PIN',
			cls: 'p',
			submit: true,
			off: this.busy() || !this.name().trim() || (!this.withPasskey() && this.pin().length !== PIN_LENGTH),
		},
	]);

	ngOnInit(): void {
		const asked = this.route.snapshot.queryParamMap;
		const token = asked.get('t');
		this.account.set(asked.get('a'));
		if (token) void this.open(token);
		this.timer = setInterval(() => void this.follow(), JOIN_POLL_MS);
	}

	ngOnDestroy(): void {
		clearInterval(this.timer);
	}

	/** Opens the link: what the request says, and this device's passkey request, fetched before the tap. */
	async open(token: string): Promise<void> {
		try {
			this.join.set({ ...(await this.api.joinVisit(token)), token });
			this.withPasskey.set(await hasPlatformPasskey());
			this.ticket = this.withPasskey()
				? this.api.joinOptions(token, this.name().trim()).catch(() => null)
				: Promise.resolve(null);
		} catch (err) {
			this.ended.set((err as Error).message);
		}
	}

	/** Every 2 seconds while it waits: approved (the console opens), refused, or ended. */
	async follow(): Promise<void> {
		const now = this.join();
		if (now?.state !== 'made') return;
		try {
			const j = await this.api.joinVisit(now.token);
			this.join.set({ ...j, token: now.token });
			if (j.session && j.device) {
				this.session.set(j.session);
				this.device.remember({ id: j.device, passkey: this.withPasskey(), word: this.device.word() });
				void this.router.navigateByUrl('/console/devices');
			} else if (j.state === 'refused') this.ended.set('The device that asked refused this one.');
			else if (j.state === 'expired') this.ended.set('This request has ended. Ask for a new code.');
		} catch (err) {
			this.ended.set((err as Error).message);
		}
	}

	/** The form's main button: the code first, then the passkey (or the PIN). */
	protected async go(): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		this.message.set('');
		try {
			const j = this.join();
			if (!j) {
				const { token, kind } = await this.api.joinByCode(this.code());
				if (kind === 'account') this.account.set(token);
				else await this.open(token);
				return;
			}
			const guess = this.device.guess();
			const ticket = await this.ticket;
			if (this.withPasskey() && !ticket)
				throw new Error('The passkey request did not come. Open the link again.');
			const passkey = ticket ? { ticket: ticket.ticket, credential: await createPasskey(ticket.options) } : null;
			const made = await this.api.joinMade(j.token, {
				name: this.name().trim(),
				proof: proofWords(guess, !!passkey),
				platform: guess.platform,
				passkey,
				pin: passkey ? null : this.pin(),
			});
			this.join.set({ ...made, token: j.token });
		} catch (err) {
			this.message.set(passkeyRefusal(err));
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	protected leave(): void {
		void this.router.navigateByUrl('/lock');
	}
}
