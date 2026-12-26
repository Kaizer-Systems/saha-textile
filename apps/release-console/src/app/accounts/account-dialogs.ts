import {
	ChangeDetectionStrategy,
	Component,
	type OnDestroy,
	type OnInit,
	computed,
	inject,
	input,
	output,
	signal,
	viewChild,
} from '@angular/core';

import { DetailFields } from './detail-fields';
import { type DetailErrors, type DetailsTyped, checkDetails } from './details';
import { type MoveButton, MoveButtons } from '../console-move/move-buttons';
import { ConsoleApi } from '../data/console-api';
import { injectMe } from '../data/me';
import { JOIN_POLL_MS, leftWords, qrImage } from '../devices/add-another';
import { ThisDevice } from '../devices/this-device';
import { KitDialog } from '../kit/dialog';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { AccountCode, AccountCodeState, AccountRow } from '@saha-textile/release-console-contracts';

const WAIT_MARK = 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';

/** "Rohan" of "Rohan Sen". */
export const firstName = (name: string): string => name.split(' ')[0] as string;

/**
 * A joining code (brief "Console Sign-in and Access", picture 14): the same QR code, address and short code as "Add
 * another device", for 5 minutes and one use. The person opens it and chooses their own PIN; "Cancel" ends the code.
 */
@Component({
	selector: 'rc-account-code',
	imports: [KitDialog, MoveButtons],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		<rc-k-dialog
			[title]="code().name + (code().kind === 'join' ? ' can join' : ' can choose a new PIN')"
			[width]="520"
			(closed)="closed.emit()"
		>
			<div
				class="t m"
				style="font-size: 13px"
			>
				Point {{ first() }}'s camera at this code, or send {{ first() }} the address and the code below.
			</div>
			<div style="display: grid; justify-items: center">
				<div
					role="img"
					style="width: 184px; padding: 10px; border-radius: 12px; background: #fff; line-height: 0"
					[attr.aria-label]="'QR code for ' + code().url"
				>
					<img
						alt=""
						style="width: 100%; height: auto"
						[src]="qr()"
					/>
				</div>
			</div>
			<dl
				class="xkv"
				style="font-size: 12.5px; gap: 8px 16px"
			>
				<dt>No camera</dt>
				<dd>
					open
					<span class="mono">{{ host() }}/join</span>
					and type
					<span class="mono">{{ code().code }}</span>
				</dd>
				<dt>Works</dt>
				<dd>
					{{
						state() === 'joined'
							? 'used: it opens nothing any more'
							: state() === 'expired'
								? 'ended: make a new one'
								: 'once, for 5 minutes · ' + left() + ' left'
					}}
				</dd>
			</dl>
			<div>
				<div class="step">
					<span
						class="n"
						[style]="seen() ? null : waitMark"
					>
						{{ seen() ? '✓' : '◐' }}
					</span>
					<span>{{ seen() ? first() + ' opened it' : 'Waiting for ' + first() + ' to open it' }}</span>
					<span class="xm tm">{{ seen() ? '' : left() }}</span>
				</div>
				<div class="step">
					<span
						class="n"
						[style]="state() === 'joined' ? null : waitMark"
					>
						{{ state() === 'joined' ? '✓' : seen() ? '◐' : '2' }}
					</span>
					<span>
						@if (state() === 'joined') {
							{{ first() }} chose a PIN and is signed in.
						} @else if (code().kind === 'join') {
							{{ first() }} chooses a PIN. A device with Face ID, a fingerprint or Windows Hello can also
							make its passkey.
						} @else {
							{{ first() }} chooses a new PIN.
						}
					</span>
					<span class="xm tm"></span>
				</div>
			</div>
			<rc-move-buttons [buttons]="buttons()" />
		</rc-k-dialog>
	`,
})
export class AccountCodeDialog implements OnInit, OnDestroy {
	private readonly api = inject(ConsoleApi);
	private readonly mine = injectMe();
	protected readonly waitMark = WAIT_MARK;
	readonly code = input.required<AccountCode>();
	readonly closed = output<void>();
	/** The code ended unused: back to the form that makes one. */
	readonly again = output<void>();
	protected readonly state = signal<AccountCodeState>('waiting');
	private readonly now = signal(Date.now());
	private timer?: ReturnType<typeof setInterval>;

	protected readonly first = computed(() => firstName(this.code().name));
	protected readonly host = computed(() => new URL(this.code().url).host);
	protected readonly qr = computed(() => qrImage(this.code().url));
	protected readonly left = computed(() => leftWords(Date.parse(this.code().expiresAt) - this.now()));
	protected readonly seen = computed(() => this.state() === 'opened' || this.state() === 'joined');
	protected readonly buttons = computed<MoveButton[]>(() => {
		const done: MoveButton = { t: 'Done', cls: 'p', run: () => this.closed.emit() };
		if (this.state() === 'joined') return [done];
		if (this.state() === 'expired')
			return [
				{ t: 'Close', run: () => this.closed.emit() },
				{ t: 'New code', cls: 'p', run: () => this.again.emit() },
			];
		return [{ t: 'Cancel', run: () => this.cancel() }, done];
	});

	ngOnInit(): void {
		this.timer = setInterval(() => {
			this.now.set(Date.now());
			void this.follow();
		}, JOIN_POLL_MS / 2);
	}
	ngOnDestroy(): void {
		clearInterval(this.timer);
	}

	/** How far the person has got; once they are in, Accounts lists them. */
	async follow(): Promise<void> {
		if (this.state() === 'joined' || this.state() === 'expired') return;
		try {
			const { state } = await this.api.accountCode(this.code().id);
			if (this.state() === state) return;
			this.state.set(state);
			if (state === 'joined') await this.mine.changed();
		} catch {
			// Asked again on the next tick.
		}
	}

	/** Ends the code at once: whoever holds it gets in no more. "Done" leaves it to its five minutes. */
	private cancel(): void {
		void this.api.endAccountCode(this.code().id).catch(() => undefined);
		this.closed.emit();
	}
}

/** Add an account (picture 13): who they are, and your own PIN; then their joining code. */
@Component({
	selector: 'rc-add-account',
	imports: [AccountCodeDialog, DetailFields, KitDialog, MoveButtons, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		@if (code(); as c) {
			<rc-account-code
				[code]="c"
				(closed)="closed.emit()"
				(again)="again()"
			/>
		} @else {
			<rc-k-dialog
				title="Add an account"
				[width]="520"
				(closed)="closed.emit()"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); make()"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						They choose their own PIN when they join. You never see it.
					</div>
					<rc-detail-fields
						prefix="rc-new-"
						[(typed)]="details"
						[(errors)]="errors"
					/>
					<div class="fld">
						<label>Your PIN</label>
						<rc-pin-boxes
							label="Your PIN to add the account"
							[autofocus]="false"
							[auto]="false"
							[disabled]="busy() || (device.hasPasskey() && !filled())"
							(changed)="pin.set($event)"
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
					<rc-move-buttons [buttons]="buttons()" />
				</form>
			</rc-k-dialog>
		}
	`,
})
export class AddAccountDialog {
	private readonly api = inject(ConsoleApi);
	protected readonly device = inject(ThisDevice);
	readonly closed = output<void>();
	protected readonly details = signal<DetailsTyped>({ name: '', email: '', login: '' });
	protected readonly errors = signal<DetailErrors>({});
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly code = signal<AccountCode | null>(null);
	private readonly pins = viewChild(PinBoxes);

	/** Every box has something: a passkey is asked for only then, as its check is good for one try. */
	protected readonly filled = computed(() => Object.values(this.details()).every((v) => !!v.trim()));
	protected readonly buttons = computed<MoveButton[]>(() => [
		{ t: 'Cancel', run: () => this.closed.emit() },
		{
			t: this.busy() ? 'Making…' : 'Make the code',
			cls: 'p',
			submit: true,
			off: this.busy() || !this.filled() || this.pin().length !== PIN_LENGTH,
		},
	]);

	/** The code ended unused: the same person again, with your PIN again. */
	protected again(): void {
		this.pin.set('');
		this.code.set(null);
	}

	protected async make(): Promise<void> {
		if (this.busy() || this.pin().length !== PIN_LENGTH) return;
		const checked = checkDetails(this.details());
		if ('errors' in checked) {
			this.errors.set(checked.errors);
			return this.pins()?.clear();
		}
		this.busy.set(true);
		this.message.set('');
		try {
			this.code.set(await this.api.addAccount({ ...checked.details, pin: this.pin() }));
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}
}

/**
 * Someone else's account, with your PIN: a code to choose a new PIN, or the end of the account. On a phone or tablet the
 * person's row opens the two choices first, which a desktop's row shows itself.
 */
@Component({
	selector: 'rc-account-act',
	imports: [AccountCodeDialog, KitDialog, MoveButtons, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		@if (code(); as c) {
			<rc-account-code
				[code]="c"
				(closed)="closed.emit()"
				(again)="code.set(null)"
			/>
		} @else {
			<rc-k-dialog
				[title]="title()"
				[width]="460"
				(closed)="closed.emit()"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); go()"
				>
					@if (act() === 'choose') {
						<dl
							class="xkv"
							style="font-size: 12.5px; gap: 8px 16px"
						>
							<dt>Login ID</dt>
							<dd>{{ row().login }}</dd>
							<dt>Email</dt>
							<dd>{{ row().email }}</dd>
						</dl>
					} @else {
						<div
							class="t m"
							style="font-size: 13px"
						>
							@if (act() === 'reset') {
								This makes a code for {{ first() }} to choose a new PIN. Until {{ first() }} uses it,
								the old PIN still works; then a password is removed too, and every open session of
								{{ first() }} ends.
							} @else {
								{{ first() }}'s sessions, devices and picture end at once, and cannot be brought back.
								Audit keeps the name.
							}
						</div>
						<div class="fld">
							<label>Your PIN</label>
							<rc-pin-boxes
								[label]="
									act() === 'reset' ? 'Your PIN to make the code' : 'Your PIN to remove the account'
								"
								[disabled]="busy()"
								(changed)="pin.set($event)"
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
					}
					<rc-move-buttons [buttons]="buttons()" />
				</form>
			</rc-k-dialog>
		}
	`,
})
export class AccountActDialog implements OnInit {
	private readonly api = inject(ConsoleApi);
	private readonly mine = injectMe();
	readonly row = input.required<AccountRow>();
	readonly start = input.required<'choose' | 'reset' | 'remove'>();
	readonly closed = output<void>();
	protected readonly act = signal<'choose' | 'reset' | 'remove'>('choose');
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly code = signal<AccountCode | null>(null);
	private readonly pins = viewChild(PinBoxes);

	protected readonly first = computed(() => firstName(this.row().name));
	protected readonly title = computed(() =>
		this.act() === 'choose'
			? this.row().name
			: this.act() === 'reset'
				? `Reset ${this.first()}'s PIN`
				: `Remove ${this.row().name}`,
	);
	protected readonly buttons = computed<MoveButton[]>(() => {
		const cancel: MoveButton = { t: 'Cancel', run: () => this.closed.emit() };
		if (this.act() === 'choose')
			return [
				{ t: 'Reset PIN…', run: () => this.act.set('reset') },
				{ t: 'Remove…', run: () => this.act.set('remove') },
				cancel,
			];
		const off = this.busy() || this.pin().length !== PIN_LENGTH;
		return this.act() === 'reset'
			? [cancel, { t: this.busy() ? 'Making…' : 'Make the code', cls: 'p', submit: true, off }]
			: [cancel, { t: this.busy() ? 'Removing…' : 'Remove', cls: 'd', submit: true, off }];
	});

	ngOnInit(): void {
		this.act.set(this.start());
	}

	protected async go(): Promise<void> {
		if (this.busy() || this.act() === 'choose' || this.pin().length !== PIN_LENGTH) return;
		this.busy.set(true);
		this.message.set('');
		try {
			if (this.act() === 'reset') this.code.set(await this.api.resetAccount(this.row().id, this.pin()));
			else {
				await this.api.removeAccount(this.row().id, this.pin());
				await this.mine.changed();
				this.closed.emit();
			}
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}
}
