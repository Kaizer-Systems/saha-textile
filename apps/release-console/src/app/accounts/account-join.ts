import {
	ChangeDetectionStrategy,
	Component,
	type OnInit,
	computed,
	inject,
	input,
	output,
	signal,
	viewChild,
} from '@angular/core';
import { Router } from '@angular/router';

import { type MoveButton, MoveButtons } from '../console-move/move-buttons';
import { ConsoleApi } from '../data/console-api';
import { ConsoleSession } from '../data/session';
import { hasPlatformPasskey, passkeyRefusal } from '../devices/passkey-browser';
import { ThisDevice } from '../devices/this-device';
import { KitDialog } from '../kit/dialog';
import { Picture } from '../shared/picture';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { AccountInvite, CreationTicket } from '@saha-textile/release-console-contracts';

/**
 * The page a joining code opens (brief "Console Sign-in and Access", 25 Dec 2026): the person it is for chooses their PIN,
 * typed twice, and is signed in. Someone new, on a device with Face ID, a fingerprint or Windows Hello, is then offered
 * its passkey. A person whose PIN is given again keeps their devices, so nothing more is asked.
 */
@Component({
	selector: 'rc-account-join',
	imports: [KitDialog, MoveButtons, Picture, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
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
				} @else if (invite(); as who) {
					<div style="display: grid; justify-items: center; gap: 12px; text-align: center; padding-top: 8px">
						<rc-picture
							[person]="who.person"
							[size]="84"
							[ring]="true"
						/>
						<div style="display: grid; gap: 3px; justify-items: center">
							<span style="font: 600 17px var(--f-body); color: var(--t); overflow-wrap: anywhere">
								{{ who.person.name }}
							</span>
							@if (who.login) {
								<span
									class="m"
									style="font: 500 12.5px var(--f-body)"
								>
									{{ who.login }}
								</span>
							}
						</div>
					</div>
					@if (ticket()) {
						<div
							class="t m"
							style="font-size: 13px"
						>
							You are in. This device can sign you in with {{ device.word() }} from now on, and ask for it
							when you change something.
						</div>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					} @else {
						<div class="fld">
							<label>{{ first() ? 'The same 6 digits again' : 'Choose your 6-digit PIN' }}</label>
							<rc-pin-boxes
								[label]="first() ? 'Your new PIN again' : 'Your new PIN'"
								[passkey]="false"
								[disabled]="busy()"
								(changed)="pin.set($event)"
								(complete)="go()"
							/>
							@if (message()) {
								<span
									class="err"
									role="alert"
								>
									{{ message() }}
								</span>
							}
						</div>
						<div
							class="t m"
							style="font-size: 13px"
						>
							{{
								who.kind === 'join'
									? 'Only you know it. You sign in with your email or login ID and this PIN.'
									: 'Only you know it. Your old PIN stops working, and a password you had is removed.'
							}}
						</div>
					}
				} @else {
					<div
						class="t m"
						style="font-size: 13px"
						role="status"
					>
						Opening the code…
					</div>
				}
				<rc-move-buttons [buttons]="buttons()" />
			</form>
		</rc-k-dialog>
	`,
})
export class AccountJoin implements OnInit {
	private readonly api = inject(ConsoleApi);
	private readonly router = inject(Router);
	private readonly session = inject(ConsoleSession);
	protected readonly device = inject(ThisDevice);
	readonly token = input.required<string>();
	readonly closed = output<void>();
	protected readonly invite = signal<AccountInvite | null>(null);
	protected readonly ended = signal('');
	protected readonly pin = signal('');
	/** The PIN as it was chosen, while it is typed again. */
	protected readonly first = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	/** The person is in, and this device can make a passkey: its request, fetched before the tap. */
	protected readonly ticket = signal<CreationTicket | null>(null);
	private readonly pins = viewChild(PinBoxes);

	protected readonly buttons = computed<MoveButton[]>(() => {
		if (this.ended()) return [{ t: 'Go to the sign-in', run: () => this.leave() }];
		if (this.ticket())
			return [
				{ t: 'Not now', off: this.busy(), run: () => this.open() },
				{
					t: this.busy() ? 'Waiting…' : `Make its passkey · ${this.device.word()}`,
					cls: 'p',
					submit: true,
					off: this.busy(),
				},
			];
		return [
			{ t: 'Cancel', run: () => this.leave() },
			{
				t: this.first() ? 'Join' : 'Continue',
				cls: 'p',
				submit: true,
				off: this.busy() || this.pin().length !== PIN_LENGTH,
			},
		];
	});

	ngOnInit(): void {
		void this.read();
	}

	private async read(): Promise<void> {
		try {
			this.invite.set(await this.api.accountInvite(this.token()));
		} catch (err) {
			this.ended.set((err as Error).message);
		}
	}

	/** The form's main button: the PIN, the PIN again, then this device's passkey. */
	protected async go(): Promise<void> {
		if (this.busy()) return;
		const ticket = this.ticket();
		if (ticket) return this.makePasskey(ticket);
		if (this.pin().length !== PIN_LENGTH) return;
		this.message.set('');
		if (!this.first()) {
			this.first.set(this.pin());
			return this.pins()?.clear();
		}
		if (this.first() !== this.pin()) {
			this.first.set('');
			this.message.set('The two PINs differ. Start again.');
			return this.pins()?.clear();
		}
		await this.join(this.invite() as AccountInvite);
	}

	private async join(who: AccountInvite): Promise<void> {
		this.busy.set(true);
		try {
			const { session, account, named } = await this.api.joinAccount(this.token(), this.pin());
			if (!named) {
				// The console's first account, given a new PIN before it had a name: the sign-in asks for the name.
				this.session.nameless.set({ session, account });
				return this.leave();
			}
			this.session.set(session);
			this.session.belongsTo({ id: account, typed: who.login });
			this.session.keepId(who.login);
			const passkey =
				who.kind === 'join' && (await hasPlatformPasskey())
					? await this.device.addTicket(this.device.guess().name).catch(() => null)
					: null;
			if (passkey) this.ticket.set(passkey);
			else this.open();
		} catch (err) {
			this.first.set('');
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	private async makePasskey(ticket: CreationTicket): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			await this.device.add(this.device.guess().name, this.first(), ticket);
			this.open();
		} catch (err) {
			this.message.set(passkeyRefusal(err));
		} finally {
			this.busy.set(false);
		}
	}

	private open(): void {
		void this.router.navigateByUrl('/');
	}
	protected leave(): void {
		this.closed.emit();
	}
}
