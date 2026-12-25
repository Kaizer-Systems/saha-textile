import {
	ChangeDetectionStrategy,
	Component,
	computed,
	effect,
	inject,
	signal,
	untracked,
	viewChild,
} from '@angular/core';

import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { AddAnotherDialog } from './add-another';
import { passkeyRefusal } from './passkey-browser';
import { type PushPlace, pushPlace, subscribeHere } from './push-browser';
import { ThisDevice } from './this-device';
import { type MoveButton, MoveButtons } from '../console-move/move-buttons';
import { ConsoleApi } from '../data/console-api';
import { type KitBlock, KitBlocks, type KitButton, type Tone } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { Viewport } from '../kit/viewport';
import { PageHead } from '../pages/page-head';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { CreationTicket, Device, DevicesView, PushMode } from '@saha-textile/release-console-contracts';

/** D2.8's Push column: ON · ALL, CRITICAL ONLY, or OFF, in green, amber or grey. */
export function pushWords(d: Pick<Device, 'push'>): { t: string; tone: Tone } {
	if (!d.push.on || d.push.mode === 'none') return { t: 'OFF', tone: 'm' };
	return d.push.mode === 'all' ? { t: 'ON · ALL', tone: 'g' } : { t: 'CRITICAL ONLY', tone: 'a' };
}

/** The next choice when the Push pill is tapped: all → critical only → none → all. */
const NEXT: Record<PushMode, PushMode> = { all: 'critical', critical: 'none', none: 'all' };
export const nextMode = (mode: PushMode): PushMode => NEXT[mode];

/**
 * What a push choice means, said in the device check's dialog (review R5 F12: it can silence a device). Another
 * device's push is changed only after that device is told; this device's own is not told of.
 */
export function pushModeText(mode: PushMode, name: string, another: boolean): string {
	const told = another ? ' It is told first, with a critical push.' : '';
	if (mode === 'all') return `${name} gets every push: critical ones at once, the rest after quiet hours.${told}`;
	if (mode === 'critical') return `${name} gets critical pushes only.${told}`;
	return `${name} gets no pushes at all, critical ones included.${told}`;
}

/** D2.8's Last used: "10:00 · acknowledged A-1042", "yesterday", "2 days ago", or — when never. */
export function lastUsed(d: Pick<Device, 'lastUsedAt' | 'lastWhat'>, now = Date.now()): string {
	if (!d.lastUsedAt) return '—';
	const at = new Date(d.lastUsedAt);
	const today = new Date(now);
	const days = Math.round(
		(new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
			new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()) /
			86_400_000,
	);
	const when =
		days <= 0
			? at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
			: days === 1
				? 'yesterday'
				: `${days} days ago`;
	return d.lastWhat ? `${when} · ${d.lastWhat}` : when;
}

/** D2.8's Quiet hours line; an empty window is no quiet hours (devices brief 2 · B). */
export const quietWords = (q: DevicesView['push']['quiet']): string =>
	q.from === q.to
		? 'none · every warning comes at once'
		: `${q.from} – ${q.to} · warnings and info wait until morning · critical always comes through`;

/** The time zones the Quiet hours dialog offers: the browser's list, with the one in use always there. */
export function timeZones(
	current: string,
	scope: { supportedValuesOf?: (key: 'timeZone') => string[] } = Intl,
): string[] {
	const all = scope.supportedValuesOf?.('timeZone') ?? [];
	return all.includes(current) ? all : [current, ...all];
}

/**
 * D2.8's "What gets pushed": one line per level (red, amber, cyan dot), from the console's own list of push kinds
 * (the API's push-kinds.ts, which the push service takes each notification's level from), so it says what is sent.
 */
export function pushedLines(pushed: DevicesView['push']['pushed']): { tone: string; t: string }[] {
	const tone = { critical: 'tr', warning: 'ta', info: 'tc' } as const;
	return pushed
		.filter((p) => p.items.length > 0)
		.map((p) => ({
			tone: tone[p.level],
			t: `${p.level.charAt(0).toUpperCase()}${p.level.slice(1)}: ${p.items.join(', ')}`,
		}));
}
const GENERIC = 'Generic: "Production · warning: a container is near its memory limit"';
const ONE =
	'Repeats update the same notification instead of stacking new ones. Resolving it removes it from every device.';

/** Cloudflare's Zero Trust dashboard: its own docs give no deep link to a person's passkeys, so the dashboard opens. */
export const ZERO_TRUST_URL = 'https://one.dash.cloudflare.com/';

/**
 * Settings › Devices and alerts (Servers Anywhere brief D2.8): every device with the way it proves it's you, its push
 * setting and when it was last used; Add this device (its own passkey, or the PIN where it has nothing better);
 * Remove (its passkey, sessions and push end at once); what gets pushed, quiet hours, lock-screen wording and a test.
 * The phone draws the same page the way the approved generator draws every console page.
 */
@Component({
	selector: 'rc-devices-page',
	imports: [AddAnotherDialog, KitBlocks, KitDialog, MoveButtons, PageHead, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<rc-page-head
				title="Devices and alerts"
				icon="tabler/devices"
				[actions]="[]"
			/>
			<rc-k-blocks
				icon="tabler/devices"
				[blocks]="phoneBlocks()"
			/>
		} @else {
			<div
				class="xmain"
				style="padding: 0"
			>
				<div class="xtop">
					<h1
						class="xtitle"
						style="margin: 0"
					>
						Devices and alerts
					</h1>
					<span class="xsp"></span>
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						(click)="another.set(true)"
						(keydown.enter)="another.set(true)"
					>
						Add another device…
					</span>
					<span
						class="xbtn p"
						role="button"
						tabindex="0"
						(click)="openAdd()"
						(keydown.enter)="openAdd()"
					>
						+ Add this device
					</span>
				</div>
				<div class="xp">
					<table class="xtbl">
						<thead>
							<tr>
								<th>Device</th>
								<th>Proves it's you with</th>
								<th>Push</th>
								<th>Last used</th>
								<th></th>
							</tr>
						</thead>
						<tbody>
							@for (d of devices(); track d.id) {
								@let p = pushOf(d);
								<tr [class.sel]="d.current">
									<td class="xm">{{ d.name }}</td>
									<td class="xm">{{ d.proof }}</td>
									<td>
										<span
											role="button"
											tabindex="0"
											style="cursor: pointer"
											[class]="'xpill t' + p.tone"
											[attr.aria-label]="'Push on ' + d.name + ': ' + p.t + '. Change it.'"
											(click)="pushTap(d)"
											(keydown.enter)="pushTap(d)"
										>
											{{ p.t }}
										</span>
									</td>
									<td class="xm">{{ used(d) }}</td>
									<td class="xm tr">
										<span
											role="button"
											tabindex="0"
											style="cursor: pointer"
											[attr.aria-label]="'Remove ' + d.name"
											(click)="removing.set(d)"
											(keydown.enter)="removing.set(d)"
										>
											Remove
										</span>
									</td>
								</tr>
							} @empty {
								<tr>
									<td
										class="xm"
										colspan="5"
									>
										<b>{{ emptyWords }}</b>
									</td>
								</tr>
							}
						</tbody>
					</table>
					@if (note(); as n) {
						<span class="xm tr">{{ n }}</span>
					}
				</div>
				<div class="xrow c3">
					<div class="xp">
						<div class="xh">What gets pushed</div>
						@for (k of pushed(); track k.tone) {
							<span class="xm">
								<span [class]="k.tone">●</span>
								{{ k.t }}
							</span>
						}
					</div>
					<div class="xp">
						<div class="xh">Quiet hours</div>
						<span class="xm">{{ quiet() }}</span>
						<span
							class="xm tc"
							role="button"
							tabindex="0"
							style="cursor: pointer"
							(click)="openQuiet()"
							(keydown.enter)="openQuiet()"
						>
							Change quiet hours…
						</span>
						<div class="xh">Wording on lock screens</div>
						<span class="xm">{{ generic }}</span>
						<span
							class="xm tm"
							role="checkbox"
							tabindex="0"
							style="cursor: pointer"
							[attr.aria-checked]="showNames()"
							(click)="wording.set(!showNames())"
							(keydown.enter)="wording.set(!showNames())"
						>
							{{ showNames() ? '☑' : '☐' }} Show server and container names ({{
								showNames() ? 'on' : 'off'
							}})
						</span>
					</div>
					<div class="xp">
						<div class="xh">One alert, one notification</div>
						<span class="xm">{{ one }}</span>
						<div class="xh">Test</div>
						<span
							class="xbtn"
							role="button"
							tabindex="0"
							style="cursor: pointer; justify-self: start"
							(click)="test()"
							(keydown.enter)="test()"
						>
							{{ testWords() }}
						</span>
					</div>
				</div>
			</div>
		}
		@if (another()) {
			<rc-add-another (closed)="another.set(false)" />
		}
		@if (quietOpen()) {
			<rc-k-dialog
				title="Quiet hours"
				(closed)="quietOpen.set(false)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); saveQuiet()"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						Warnings and info that come in these hours wait until they end. Critical always comes through.
						The same hours for every device with push on.
					</div>
					<div
						class="row"
						style="gap: 10px; align-items: start"
					>
						<div
							class="fld"
							style="flex: 1"
						>
							<label for="rc-quiet-from">From</label>
							<input
								#fromBox
								id="rc-quiet-from"
								class="in mono"
								inputmode="numeric"
								maxlength="5"
								[value]="quietFrom()"
								(input)="quietFrom.set(fromBox.value)"
							/>
						</div>
						<div
							class="fld"
							style="flex: 1"
						>
							<label for="rc-quiet-to">Until</label>
							<input
								#toBox
								id="rc-quiet-to"
								class="in mono"
								inputmode="numeric"
								maxlength="5"
								[value]="quietTo()"
								(input)="quietTo.set(toBox.value)"
							/>
						</div>
					</div>
					<div class="fld">
						<label for="rc-quiet-zone">Time zone</label>
						<select
							#zoneBox
							id="rc-quiet-zone"
							class="in"
							(change)="quietZone.set(zoneBox.value)"
						>
							@for (z of zones(); track z) {
								<option
									[value]="z"
									[selected]="z === quietZone()"
								>
									{{ z }}
								</option>
							}
						</select>
					</div>
					<div
						class="row"
						role="checkbox"
						tabindex="0"
						style="cursor: pointer"
						[attr.aria-checked]="quietOff()"
						(click)="quietOff.set(!quietOff())"
						(keydown.enter)="quietOff.set(!quietOff())"
					>
						<span [class]="quietOff() ? 'chipg c' : 'chipg m'">{{ quietOff() ? 'yes' : 'no' }}</span>
						<span class="t">No quiet hours</span>
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to change quiet hours"
							[autofocus]="false"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<rc-move-buttons [buttons]="quietButtons()" />
				</form>
			</rc-k-dialog>
		}
		@if (adding()) {
			<rc-k-dialog
				title="Add this device"
				(closed)="adding.set(false)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); add()"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ addWords() }}
					</div>
					<div class="fld">
						<label for="rc-device-name">Name</label>
						<input
							#nameBox
							id="rc-device-name"
							class="in"
							maxlength="80"
							[value]="name()"
							(input)="name.set(nameBox.value)"
						/>
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to add this device"
							[autofocus]="false"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="adding.set(false)"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn p"
							[disabled]="pin().length !== pinLength || !name().trim() || busy()"
						>
							{{ busy() ? 'Adding…' : 'Add · ' + addWith() }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
		@if (removing(); as d) {
			<rc-k-dialog
				[title]="'Remove ' + d.name"
				(closed)="removing.set(null)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); remove(d)"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						Its passkey, its sessions and its push end at once. If the device is lost, delete its Cloudflare
						passkey too, so it no longer gets past Cloudflare’s sign-in page: Team & Resources › Users, your
						name, User identity, Passkeys.
						<a
							class="tc"
							target="_blank"
							rel="noopener"
							[href]="zeroTrust"
						>
							Open Zero Trust ↗
						</a>
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to remove this device"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="removing.set(null)"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn d"
							[disabled]="pin().length !== pinLength || busy()"
						>
							{{ busy() ? 'Removing…' : 'Remove' }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
		@if (wording() !== null) {
			@let on = !!wording();
			<rc-k-dialog
				[title]="on ? 'Show names on lock screens' : 'Generic wording on lock screens'"
				(closed)="wording.set(null)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); setWording(on)"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{
							on
								? 'Anyone near a lock screen can read it. Pushes will name the server and container, as in "Memory near limit · worker on app-1".'
								: 'Pushes go back to generic words: the environment, how loud, and what kind of trouble.'
						}}
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to change the lock-screen wording"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="wording.set(null)"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn p"
							[disabled]="pin().length !== pinLength || busy()"
						>
							{{ busy() ? 'Saving…' : on ? 'Show names' : 'Use generic words' }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
		@if (pushing(); as p) {
			<rc-k-dialog
				[title]="'Push for ' + p.device.name"
				(closed)="pushing.set(null)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); setPushMode(p.device, p.mode)"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ pushText(p.mode, p.device.name, !p.device.current) }}
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to change this device’s push"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="pushing.set(null)"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn p"
							[disabled]="pin().length !== pinLength || busy()"
						>
							{{ busy() ? 'Saving…' : 'Set to ' + pushOf({ push: { on: true, mode: p.mode } }).t }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
	`,
})
export class DevicesPage {
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	protected readonly device = inject(ThisDevice);
	protected readonly vp = inject(Viewport);
	protected readonly pinLength = PIN_LENGTH;
	/** Cloudflare One, where a removed device is revoked too (Team & Resources › Devices; brief D4 "Losing a device"). */
	protected readonly zeroTrust = ZERO_TRUST_URL;
	protected readonly pushed = computed(() => pushedLines(this.view.data()?.push.pushed ?? []));
	protected readonly generic = GENERIC;
	protected readonly one = ONE;
	protected readonly emptyWords =
		'No device yet. Add this one: it then signs in with its own face, finger or screen lock.';
	/** Where this browser keeps its push; tests hand in their own. */
	place: PushPlace = pushPlace();
	private readonly pins = viewChild(PinBoxes);

	protected readonly view = injectQuery(() => ({
		queryKey: ['devices'],
		queryFn: () => this.api.devices(),
		refetchInterval: 30_000,
	}));
	protected readonly devices = computed(() => this.view.data()?.devices ?? []);
	protected readonly quiet = computed(() => {
		const q = this.view.data()?.push.quiet;
		return q ? quietWords(q) : '';
	});
	protected readonly showNames = computed(() => !!this.view.data()?.push.showNames);
	protected readonly note = signal('');
	protected readonly testWords = signal('Send a test alert to all devices');
	protected readonly adding = signal(false);
	/** Add another device (devices brief 2 · A). */
	protected readonly another = signal(false);
	/** Change quiet hours (devices brief 2 · B): its fields, set from the hours in use when it opens. */
	protected readonly quietOpen = signal(false);
	protected readonly quietFrom = signal('23:00');
	protected readonly quietTo = signal('07:00');
	protected readonly quietZone = signal('Asia/Kolkata');
	protected readonly quietOff = signal(false);
	protected readonly zones = computed(() => timeZones(this.quietZone()));
	protected readonly quietButtons = computed<MoveButton[]>(() => {
		const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
		const ok = this.quietOff() || (hhmm.test(this.quietFrom()) && hhmm.test(this.quietTo()));
		return [
			{ t: 'Cancel', run: () => this.quietOpen.set(false) },
			{
				t: this.busy() ? 'Saving…' : 'Save · PIN',
				cls: 'p',
				submit: true,
				off: !ok || this.pin().length !== PIN_LENGTH || this.busy(),
			},
		];
	});
	protected readonly removing = signal<Device | null>(null);
	/** The wording dialog: true to show names, false to go back to generic words. */
	protected readonly wording = signal<boolean | null>(null);
	/** A device's next push choice, waiting for the device check (review R5 F12). */
	protected readonly pushing = signal<{ device: Device; mode: PushMode } | null>(null);
	protected readonly pushText = pushModeText;
	protected readonly name = signal('');
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	/** This device's passkey request, fetched when the Add dialog opens (Safari wants the passkey straight from a tap). */
	private addTicket: Promise<CreationTicket | null> | null = null;
	protected readonly addWith = signal('PIN');
	protected readonly addWords = signal('');

	constructor() {
		// A device removed elsewhere forgets itself here. Only a new list counts: the device learning its own id (it was
		// just added) must not be judged against the list read before it.
		effect(() => {
			const v = this.view.data();
			if (v) untracked(() => this.device.sync(v));
		});
	}

	protected readonly pushOf = pushWords;
	protected used(d: Device): string {
		return lastUsed(d);
	}

	/** The phone's page, drawn by the approved generator's rules: cards, a list of rows, full-width buttons. */
	protected readonly phoneBlocks = computed<KitBlock[]>(() => {
		const here = this.devices().find((d) => d.current);
		const buttons: KitButton[] = [
			{ t: '+ Add this device', primary: true, run: () => this.openAdd() },
			{ t: 'Add another device…', run: () => this.another.set(true) },
		];
		if (here) buttons.push({ t: `Push here: ${pushWords(here).t}`, run: () => void this.pushTap(here) });
		return [
			{
				k: 'card',
				title: 'Devices',
				icon: 'tabler/devices',
				items: [
					{
						k: 'table',
						head: ['Device', "Proves it's you with", 'Push', 'Last used', ''],
						rows: this.devices().map((d) => ({
							id: d.id,
							sel: d.current,
							cells: [
								{ t: d.name },
								{ t: d.proof },
								{ t: pushWords(d).t, pill: pushWords(d).tone },
								{ t: lastUsed(d) },
								{ t: 'Remove', act: () => this.removing.set(d), label: `Remove ${d.name}` },
							],
						})),
						empty: this.emptyWords,
					},
					...(this.note() ? [{ k: 'note' as const, t: this.note() }] : []),
				],
				buttons,
			},
			{
				k: 'card',
				title: 'What gets pushed',
				icon: 'tabler/bell',
				items: this.pushed().map((p) => ({ k: 'note' as const, t: p.t })),
			},
			{
				k: 'card',
				title: 'Quiet hours',
				icon: 'tabler/moon',
				items: [
					{ k: 'note', t: this.quiet() },
					{ k: 'note', t: `Wording on lock screens · ${GENERIC}` },
				],
				buttons: [
					{ t: 'Change quiet hours…', run: () => this.openQuiet() },
					{
						t: `${this.showNames() ? '☑' : '☐'} Show server and container names`,
						run: () => this.wording.set(!this.showNames()),
					},
				],
			},
			{
				k: 'card',
				title: 'One alert, one notification',
				icon: 'tabler/bell-ringing',
				items: [{ k: 'note', t: ONE }],
				buttons: [{ t: this.testWords(), run: () => void this.test() }],
			},
		];
	});

	private resetDialog(): void {
		this.pin.set('');
		this.message.set('');
		this.busy.set(false);
	}

	/** Opens Change quiet hours with the hours in use. */
	protected openQuiet(): void {
		this.resetDialog();
		const q = this.view.data()?.push.quiet;
		const off = !!q && q.from === q.to;
		this.quietFrom.set(off ? '23:00' : (q?.from ?? '23:00'));
		this.quietTo.set(off ? '07:00' : (q?.to ?? '07:00'));
		this.quietZone.set(q?.timeZone ?? 'Asia/Kolkata');
		this.quietOff.set(off);
		this.quietOpen.set(true);
	}

	protected async saveQuiet(): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.setQuiet({
				from: this.quietOff() ? '00:00' : this.quietFrom(),
				to: this.quietOff() ? '00:00' : this.quietTo(),
				timeZone: this.quietZone(),
				off: this.quietOff(),
				pin: this.pin(),
			});
			this.quietOpen.set(false);
			await this.queries.invalidateQueries({ queryKey: ['devices'] });
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	/** Opens Add this device, and fetches its passkey request at once, for the tap that follows. */
	protected openAdd(): void {
		this.resetDialog();
		const guess = this.device.guess();
		this.name.set(guess.name);
		this.addTicket = this.device.addTicket(guess.name).catch(() => null);
		this.addWith.set(guess.word);
		this.addWords.set(
			`It gets its own passkey: ${guess.word} checks you each time it signs in or approves a change. The console keeps only the passkey's public half. A device that offers websites no face or finger uses the console PIN, and its sessions last 15 minutes.`,
		);
		this.adding.set(true);
	}

	protected async add(): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			await this.device.add(this.name().trim(), this.pin(), await this.addTicket);
			this.adding.set(false);
			await this.queries.invalidateQueries({ queryKey: ['devices'] });
		} catch (err) {
			this.message.set(passkeyRefusal(err));
			this.pins()?.clear();
			this.addTicket = this.device.addTicket(this.name()).catch(() => null);
		} finally {
			this.busy.set(false);
		}
	}

	protected async remove(d: Device): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.removeDevice(d.id, this.pin());
			if (d.id === this.device.id()) this.device.remember(null);
			this.removing.set(null);
			await this.queries.invalidateQueries({ queryKey: ['devices'] });
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	protected async setWording(on: boolean): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.pushWording(on, this.pin());
			this.wording.set(null);
			await this.queries.invalidateQueries({ queryKey: ['devices'] });
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	/**
	 * The Push pill: on this device while push is off, turns it on (the browser asks for the alerts permission);
	 * otherwise steps through all, critical only and none. Another device's push is turned on from that device.
	 */
	protected async pushTap(d: Device): Promise<void> {
		this.note.set('');
		const push = this.view.data()?.push;
		try {
			if (!d.push.on) {
				if (!d.current) throw new Error(`Turn push on from ${d.name} itself.`);
				if (!push?.publicKey)
					throw new Error('Push has no key pair yet: add CONSOLE_PUSH_* to Infisical /tools.');
				await this.api.pushSubscribe(d.id, await subscribeHere(push.publicKey, this.place), 'all');
				await this.queries.invalidateQueries({ queryKey: ['devices'] });
			} else {
				// Its next choice can silence it, so it takes the device check (review R5 F12).
				this.pin.set('');
				this.message.set('');
				this.pushing.set({ device: d, mode: nextMode(d.push.mode) });
			}
		} catch (err) {
			this.note.set((err as Error).message);
		}
	}

	protected async setPushMode(d: Device, mode: PushMode): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.pushMode(d.id, mode, this.pin());
			this.pushing.set(null);
			await this.queries.invalidateQueries({ queryKey: ['devices'] });
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	protected async test(): Promise<void> {
		try {
			const sent = await this.api.pushTest();
			this.testWords.set(`Sent to ${sent} device${sent === 1 ? '' : 's'}`);
		} catch (err) {
			this.testWords.set((err as Error).message);
		}
		setTimeout(() => this.testWords.set('Send a test alert to all devices'), 4000);
	}
}
