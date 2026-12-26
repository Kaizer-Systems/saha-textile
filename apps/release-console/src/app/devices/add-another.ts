import {
	ChangeDetectionStrategy,
	Component,
	type OnDestroy,
	type OnInit,
	computed,
	inject,
	output,
	signal,
	viewChild,
} from '@angular/core';

import { indiaClock, type JoinStarted, type JoinView } from '@saha-textile/release-console-contracts';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { renderSVG } from 'uqr';

import { ThisDevice } from './this-device';
import { type MoveButton, MoveButtons } from '../console-move/move-buttons';
import { ConsoleApi } from '../data/console-api';
import { KitDialog } from '../kit/dialog';
import { Viewport } from '../kit/viewport';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

/** How often the dialog asks how far the new device is. */
export const JOIN_POLL_MS = 2000;
const WAIT_MARK = 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';

/** A link as a QR code: an SVG image (black on white, as a camera needs), as a data address for an `<img>`. */
export const qrImage = (text: string): string =>
	`data:image/svg+xml;base64,${btoa(renderSVG(text, { pixelSize: 4, border: 1 }))}`;

/** Time left as m:ss ("4:52"). */
export function leftWords(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** India's clock at a moment, to the second. */
const clock = (iso: string) => indiaClock(iso, true);

/**
 * Add another device (devices brief 2 · A-D1, A-D2; phone A-P2): a one-time link as a QR code and its short code for a
 * device without a camera, 5 minutes; the new device opens it and makes its own passkey; then this device approves it
 * with its own check, the code on both screens matching, or refuses it. At 0:00 the code is dead and a new one is offered.
 */
@Component({
	selector: 'rc-add-another',
	imports: [KitDialog, MoveButtons, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		<rc-k-dialog
			[title]="made() ? 'Approve the new device' : 'Add another device'"
			[width]="520"
			(closed)="close()"
		>
			<form
				style="display: contents"
				(submit)="$event.preventDefault(); approve()"
			>
				@if (made(); as d) {
					<div>
						<div class="step">
							<span class="n">✓</span>
							<span>Opened on the new device</span>
							<span class="xm tm">{{ when(view()?.openedAt) }}</span>
						</div>
						<div class="step">
							<span class="n">✓</span>
							<span>{{ madeWords(d.proof) }}</span>
							<span class="xm tm">{{ when(view()?.madeAt) }}</span>
						</div>
						<div class="step">
							<span
								class="n"
								[style]="waitMark"
							>
								◐
							</span>
							<span>Approve it here</span>
							<span class="xm tm"></span>
						</div>
					</div>
					<dl
						class="xkv"
						style="font-size: 12.5px; gap: 8px 16px"
					>
						<dt>Device</dt>
						<dd>{{ d.name }}</dd>
						<dt>Proves it's you with</dt>
						<dd>{{ d.proof }}</dd>
						<dt>Its code</dt>
						<dd>{{ started()?.code }} · the same on its screen</dd>
					</dl>
					<div
						class="t m"
						style="font-size: 13px"
					>
						Approve only a device you are holding. It gets its own sign-in and push at once; Remove ends
						both.
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to add the new device"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<rc-move-buttons [buttons]="approveButtons()" />
				} @else {
					<div
						class="t m"
						style="font-size: 13px"
					>
						@if (vp.phone()) {
							Scan this code with the new device's camera, or open
							<span class="mono">{{ host() }}/join</span>
							on it and type the code. It makes its own passkey; you approve it here with {{ check() }}.
						} @else {
							Point the new device's camera at this code. The console opens there; the new device makes
							its own passkey, and you approve it here with {{ check() }}.
						}
					</div>
					@if (started(); as s) {
						<div style="display: grid; justify-items: center">
							<div
								role="img"
								style="width: 184px; padding: 10px; border-radius: 12px; background: #fff; line-height: 0"
								[attr.aria-label]="'QR code for ' + s.url"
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
							<dt>No camera on it</dt>
							<dd>
								open
								<span class="mono">{{ host() }}/join</span>
								and type
								<span class="mono">{{ s.code }}</span>
							</dd>
							<dt>Works</dt>
							<dd>
								{{
									expired()
										? 'ended: ask for a new code'
										: 'once, for 5 minutes · ' + left() + ' left'
								}}
							</dd>
						</dl>
					} @else {
						<div
							class="t m"
							style="font-size: 13px"
							role="status"
						>
							{{ message() || 'Making a code…' }}
						</div>
					}
					<div>
						@if (view()?.openedAt; as at) {
							<div class="step">
								<span class="n">✓</span>
								<span>Opened on the new device</span>
								<span class="xm tm">{{ when(at) }}</span>
							</div>
						} @else {
							<div class="step">
								<span
									class="n"
									[style]="waitMark"
								>
									◐
								</span>
								<span>Waiting for the new device to open it</span>
								<span class="xm tm">{{ left() }}</span>
							</div>
						}
						<div class="step">
							<span
								class="n"
								[style]="waitMark"
							>
								{{ view()?.openedAt ? '◐' : '2' }}
							</span>
							<span>
								It makes its own passkey: Face ID, a fingerprint or Windows Hello. A device with none
								uses the console PIN.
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
							<span>
								You approve it here with {{ check() }}. Every other device gets a critical push.
							</span>
							<span class="xm tm"></span>
						</div>
					</div>
					<rc-move-buttons [buttons]="waitButtons()" />
				}
			</form>
		</rc-k-dialog>
	`,
})
export class AddAnotherDialog implements OnInit, OnDestroy {
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	private readonly device = inject(ThisDevice);
	protected readonly vp = inject(Viewport);
	readonly closed = output<void>();
	protected readonly waitMark = WAIT_MARK;
	protected readonly started = signal<JoinStarted | null>(null);
	protected readonly view = signal<JoinView | null>(null);
	protected readonly now = signal(Date.now());
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	private timer?: ReturnType<typeof setInterval>;
	private readonly pins = viewChild(PinBoxes);

	/** This device's own check, as the words say it: its passkey's word, or the PIN. */
	protected readonly check = computed(() => (this.device.hasPasskey() ? this.device.word() : 'the PIN'));
	protected readonly host = computed(() => {
		const s = this.started();
		return s ? new URL(s.url).host : '';
	});
	/** The QR code of the link, drawn once when the request comes. */
	protected readonly qr = signal('');
	protected readonly left = computed(() => {
		const s = this.started();
		return s ? leftWords(Date.parse(s.expiresAt) - this.now()) : '5:00';
	});
	protected readonly expired = computed(() => this.view()?.state === 'expired');
	protected readonly made = computed(() => {
		const v = this.view();
		return v?.state === 'made' ? v.device : null;
	});
	protected readonly waitButtons = computed<MoveButton[]>(() => [
		{ t: 'Cancel', run: () => this.close() },
		this.expired()
			? { t: 'New code', cls: 'p', run: () => void this.begin() }
			: { t: `Approve · ${this.device.hasPasskey() ? this.device.word() : 'PIN'}`, cls: 'p', off: true },
	]);
	protected readonly approveButtons = computed<MoveButton[]>(() => [
		{ t: 'Refuse', run: () => void this.refuse() },
		{
			t: this.busy() ? 'Approving…' : 'Approve · PIN',
			cls: 'p',
			submit: true,
			off: this.pin().length !== PIN_LENGTH || this.busy(),
		},
	]);

	ngOnInit(): void {
		void this.begin();
		this.timer = setInterval(() => {
			this.now.set(Date.now());
			void this.follow();
		}, JOIN_POLL_MS / 2);
	}

	ngOnDestroy(): void {
		clearInterval(this.timer);
	}

	/** The second step's words once the new device is made: its passkey, or the PIN it gave. */
	protected madeWords(proof: string): string {
		return proof.endsWith('passkey')
			? `Its passkey is made: ${proof.split(' · ')[0]}`
			: 'It has no passkey: it gave the console PIN';
	}

	protected when(iso: string | null | undefined): string {
		return iso ? clock(iso) : '';
	}

	/** Asks for a join: its link (the QR code) and code. */
	async begin(): Promise<void> {
		this.message.set('');
		this.view.set(null);
		try {
			const started = await this.api.joinStart();
			this.qr.set(qrImage(started.url));
			this.started.set(started);
		} catch (err) {
			this.message.set((err as Error).message);
		}
	}

	/** How far the new device is: opened, made, or the code ended. */
	async follow(): Promise<void> {
		const s = this.started();
		if (!s || this.busy() || this.view()?.state === 'made') return;
		try {
			this.view.set(await this.api.joinView(s.id));
		} catch {
			// Asked again on the next tick.
		}
	}

	protected async approve(): Promise<void> {
		const s = this.started();
		if (!s || !this.made() || this.pin().length !== PIN_LENGTH || this.busy()) return;
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.joinApprove(s.id, this.pin());
			await this.queries.invalidateQueries({ queryKey: ['devices'] });
			this.closed.emit();
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	protected async refuse(): Promise<void> {
		const s = this.started();
		if (s) await this.api.joinRefuse(s.id).catch(() => undefined);
		this.closed.emit();
	}

	/** Closing ends the request at once (a device waiting for approval is refused, never left waiting). */
	protected close(): void {
		const s = this.started();
		if (s) void this.api.joinRefuse(s.id).catch(() => undefined);
		this.closed.emit();
	}
}
