import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	computed,
	effect,
	inject,
	input,
	output,
	signal,
	untracked,
	viewChild,
} from '@angular/core';

import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { partOf, serviceName } from './fleet-pages';
import { type RestartHost, ServerRestartFlow } from './server-restart';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ThisDevice } from '../devices/this-device';
import { KitDialog } from '../kit/dialog';
import { Viewport } from '../kit/viewport';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { ServerRestartRun } from '@saha-textile/release-console-contracts';

/**
 * How this device makes the check, as the tablet's and P8's Restart buttons name it: its own passkey's word ("Face ID",
 * "Touch ID", "Windows Hello", "Fingerprint") or the console PIN.
 */
export function checkWord(device: ThisDevice): string {
	return device.hasPasskey() ? device.word() : 'PIN';
}

/**
 * Restarting a container (D2.4 "↻ Restart · device check", P4's swipe Restart). On a phone with its own passkey this
 * is P10, drawn as the approved picture: "Restart worker?", what happens, the Face ID sheet and Cancel; the check
 * restarts it at once ("Use the PIN instead" takes six digits, the sixth restarts it). On a desktop with a passkey the
 * kit's dialog holds the same check; elsewhere the console PIN is the device check (brief D4). Requests to the
 * container fail for a few seconds while it starts again. On an environment on a server (`host`) the check starts the
 * Deploy workflow's restart on that server (owner, 7 Dec 2026); where its GitHub environment waits for the owner
 * (production), the sheet says "Waiting for you · APPROVAL" and a second check approves it.
 */
@Component({
	selector: 'rc-fleet-restart',
	imports: [NgTemplateOutlet, KitDialog, PinBoxes, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { '(document:keydown.escape)': 'escape()' },
	template: `
		@if (sheet()) {
			<!-- P10 at the approved pictures' scale (a 276-pixel D3 phone drawn 1.41305 times). -->
			<div
				class="xov"
				(click)="closed.emit()"
			>
				<form
					class="xsheet"
					role="dialog"
					aria-modal="true"
					style="zoom: 1.41305; max-height: calc(88dvh / 1.41305); overflow-y: auto"
					[attr.aria-label]="'Restart ' + short() + ' on ' + server() + '?'"
					(click)="$event.stopPropagation()"
					(submit)="$event.preventDefault(); restart()"
				>
					<div class="xgrab"></div>
					<b style="font: 600 17px var(--f-hud)">Restart {{ short() }} on {{ server() }}?</b>
					<span class="xm tm">
						{{ name() }} stops and starts again. {{ meanwhile() }} Recorded in the audit trail.
					</span>
					<ng-container [ngTemplateOutlet]="waitingCard" />
					<!-- On the console's server: what the restart (or its approval) changes, then 5 seconds (msg 62). -->
					<rc-cloud-wait [wait]="wait" />
					<rc-pin-boxes
						[label]="pinLabel()"
						[disabled]="working() || !wait.ready()"
						(changed)="pin.set($event)"
						(complete)="restart()"
					/>
					@if (said()) {
						<span class="err">{{ said() }}</span>
					}
					<ng-container [ngTemplateOutlet]="runLink" />
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						style="justify-content: center"
						(click)="closed.emit()"
						(keydown.enter)="closed.emit()"
					>
						{{ working() ? 'Restarting…' : 'Cancel' }}
					</span>
				</form>
			</div>
		} @else {
			<rc-k-dialog
				[title]="'Restart ' + short() + ' on ' + server()"
				(closed)="closed.emit()"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); restart()"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ name() }} stops and starts again. {{ meanwhile() }}
					</div>
					<ng-container [ngTemplateOutlet]="waitingCard" />
					<rc-cloud-wait [wait]="wait" />
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							[label]="pinLabel()"
							[disabled]="working()"
							(changed)="pin.set($event)"
						/>
						@if (said()) {
							<span class="err">{{ said() }}</span>
						}
						<ng-container [ngTemplateOutlet]="runLink" />
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="closed.emit()"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn d"
							[disabled]="pin().length !== pinLength || working() || !wait.ready()"
						>
							{{ working() ? 'Restarting…' : wait.label(flow.waiting() ? 'Approve' : 'Restart') }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
		<!-- A restart the sheet could no longer follow, or that failed: its run on GitHub says how it went (R3 #4). -->
		<ng-template #runLink>
			@if (flow.state() === 'failed' && flow.runUrl(); as url) {
				<a
					class="tc"
					target="_blank"
					rel="noopener"
					[href]="url"
				>
					Open the run on GitHub
				</a>
			}
		</ng-template>
		<!-- A restart that waits for the owner on its GitHub environment, in P9's words ("Waiting for you · APPROVAL"). -->
		<ng-template #waitingCard>
			@if (flow.waiting()) {
				<div
					class="xp"
					style="border-color: rgba(155, 123, 255, 0.6)"
				>
					<div class="xh">
						Waiting for you
						<span class="xsp"></span>
						<span class="xpill tv">APPROVAL</span>
					</div>
					<span class="xm">{{ host()?.environment }} · {{ short() }} on {{ server() }}</span>
				</div>
			}
		</ng-template>
	`,
})
export class FleetRestart {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly queries = inject(QueryClient);
	protected readonly device = inject(ThisDevice);
	protected readonly vp = inject(Viewport);
	readonly name = input.required<string>();
	/** The machine it runs on, as P10 names it ("Restart worker on app-1?"). */
	readonly server = input('this Mac');
	/** An environment on a server: the restart goes through the Deploy workflow to this server (restartHost). */
	readonly host = input<RestartHost | null>(null);
	readonly closed = output<void>();
	protected readonly pinLength = PIN_LENGTH;
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly pins = viewChild(PinBoxes);
	/** The restart on a server, started, followed and approved here. */
	protected readonly flow = new ServerRestartFlow(
		this.api,
		() => {
			const h = this.host() as RestartHost;
			return {
				projectId: this.ctx.projectId() ?? '',
				repoId: this.ctx.repoId() ?? '',
				environment: h.environment,
				server: h.server,
				part: this.short(),
			};
		},
		() => this.closed.emit(),
	);
	/** Busy with the check, or a restart on a server still under way. */
	protected readonly working = computed(
		() => this.busy() || this.flow.busy() || this.flow.state() === 'starting' || this.flow.state() === 'restarting',
	);
	protected readonly said = computed(() => this.message() || this.flow.message());
	protected readonly pinLabel = computed(() =>
		this.flow.waiting() ? 'Console PIN to approve the restart' : 'Console PIN to restart this container',
	);
	/**
	 * On the console's server, starting a restart and approving it each show what they change and wait 5 seconds
	 * (owner msg 62, part A's safeguard): bound to the very request ConsoleApi sends, without the PIN. On the Mac, and
	 * for this Mac's own containers, nothing waits.
	 */
	protected readonly wait = injectCloudWait(() => {
		const h = this.host();
		const state = this.flow.state();
		if (!h || (state !== null && state !== 'waiting' && state !== 'failed')) return null;
		const at = `/api/projects/${this.ctx.projectId() ?? ''}/repos/${this.ctx.repoId() ?? ''}/server-restart/${h.environment}`;
		// Waiting for approval means its run is listed.
		if (state === 'waiting')
			return {
				method: 'POST',
				path: `${at}/review`,
				body: {
					runId: (this.flow.run() as ServerRestartRun).id,
					approve: true,
					server: h.server,
					part: this.short(),
					request: this.flow.request(),
				},
			};
		return { method: 'POST', path: at, body: { server: h.server, part: this.short() } };
	});
	/** Set once the sheet or dialog is closed. */
	private gone = false;
	/** P10: a phone with its own passkey. */
	protected readonly sheet = computed(() => this.vp.phone() && this.device.hasPasskey());
	protected short(): string {
		return serviceName(this.name());
	}

	/** Escape closes P10 (the kit's dialog closes itself). */
	protected escape(): void {
		if (this.sheet()) this.closed.emit();
	}

	/** The server's agents, as Fleet read them (shared), for the container's last restart time. */
	private readonly agents = injectQuery(() => {
		const env = this.host()?.environment ?? null;
		return {
			queryKey: ['agents', env],
			queryFn: () => this.api.agents(env as string),
			enabled: env !== null,
			staleTime: 30_000,
		};
	});
	/**
	 * How long the container's last restart took, in seconds, as its server's agent measured it from Docker's own start
	 * and health-check times (round-7 brief Q12 A); none on this Mac, or before the agent measured one.
	 */
	protected readonly readyS = computed(() => {
		const h = this.host();
		if (!h) return null;
		const frame = (this.agents.data()?.agents ?? []).find(
			(a) => a.environment === h.environment && a.server === h.server,
		)?.frame;
		return frame?.containers.find((c) => c.name === this.name())?.readyS ?? null;
	});
	/**
	 * What happens meanwhile. A data service (the database, Redis, search) pauses the whole shop while it restarts (Q12
	 * A: "The shop pauses while mongo restarts (about N s)", N from its last restart, or without it while unmeasured).
	 */
	protected readonly meanwhile = computed(() => {
		if (partOf(this.name()) !== 'data') return 'Requests to it fail for a few seconds meanwhile.';
		const n = this.readyS();
		return `The shop pauses while ${this.short()} restarts${n === null ? '' : ` (about ${n} s)`}.`;
	});

	constructor() {
		inject(DestroyRef).onDestroy(() => {
			this.gone = true;
			this.flow.stop();
		});
		// "Waiting for you" may come after the first check (GitHub lists the run late): the boxes then empty and take
		// the keyboard (or this device's passkey sheet) by themselves for the second check.
		effect(() => {
			if (this.flow.waiting()) untracked(() => this.pins()?.clear());
		});
	}

	protected async restart(): Promise<void> {
		if (this.working() || this.pin().length !== PIN_LENGTH || !this.wait.ready()) return;
		if (this.host()) return this.onServer();
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.restartContainer(this.name(), this.pin());
			await this.queries.invalidateQueries({ queryKey: ['local-docker'] });
			this.closed.emit();
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	/** Starts the restart on its server, or approves it while it waits; the boxes empty for the next check. */
	private async onServer(): Promise<void> {
		const pin = this.pin();
		this.message.set('');
		// A second check approves: the first one's digits never count for it.
		this.pin.set('');
		await (this.flow.waiting() ? this.flow.approve(pin) : this.flow.start(pin));
		// Emptied once the boxes take the keyboard again, for the approval or another try; nothing once it is closed.
		if (this.gone) return;
		this.pins()?.clear();
	}
}
