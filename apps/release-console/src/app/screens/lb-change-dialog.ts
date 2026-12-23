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

import { QueryClient } from '@tanstack/angular-query-experimental';

import { ServerActionFlow } from './server-action-flow';
import { ConsoleApi, type ServerChange } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ThisDevice } from '../devices/this-device';
import { KitDialog } from '../kit/dialog';
import { Viewport } from '../kit/viewport';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { ServerRestartRun } from '@saha-textile/release-console-contracts';

/** What the dialog changes: a copy (shop, API, admin, worker) out of traffic or back, or a server out of the rotation. */
export interface LbChange {
	kind: 'copy' | 'server';
	direction: 'out' | 'in';
	environment: string;
	server: string;
	/** The copy as Docker names it (`saha-textile-storefront-2`), for a copy. */
	copy?: string;
	/** The amber line under the rows: "Afterwards only … takes visitors". */
	warn?: string | null;
}

const PREFIX = 'saha-textile-';

/**
 * Dialogs 1 and 2 of the droplet brief's Part 6, built from the Restart dialog's pieces: take a copy out of traffic or
 * put it back, take a server out of Cloudflare's rotation or put it back. The 5-second "what changes" wait on the
 * console's server (the Now / After rows, the phone's shorter ones), the device check (Face ID on a phone with its
 * passkey, else the PIN), then for production "Waiting for you · APPROVAL" and a second check, as Restart. Desktop: the
 * kit's dialog; tablet and phone: the sheet at the pictures' scale, its height kept inside the screen.
 */
@Component({
	selector: 'rc-lb-change-dialog',
	imports: [NgTemplateOutlet, KitDialog, PinBoxes, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { '(document:keydown.escape)': 'escape()' },
	template: `
		@if (vp.phone()) {
			<div
				class="xov"
				(click)="closed.emit()"
			>
				<form
					class="xsheet"
					role="dialog"
					aria-modal="true"
					style="zoom: 1.41305; max-height: calc(88dvh / 1.41305); overflow-y: auto"
					[attr.aria-label]="question()"
					(click)="$event.stopPropagation()"
					(submit)="$event.preventDefault(); confirm()"
				>
					<div class="xgrab"></div>
					<b style="font: 600 17px var(--f-hud)">{{ question() }}</b>
					<span class="xm tm">{{ text() }}</span>
					<ng-container [ngTemplateOutlet]="waitingCard" />
					<rc-cloud-wait [wait]="wait">
						<ng-container [ngTemplateOutlet]="warning" />
					</rc-cloud-wait>
					@if (!wait.applies()) {
						<ng-container [ngTemplateOutlet]="warning" />
					}
					<rc-pin-boxes
						[label]="pinLabel()"
						[disabled]="working() || !wait.ready()"
						(changed)="pin.set($event)"
						(complete)="confirm()"
					/>
					<span class="xm tm">{{ note() }}</span>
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
						{{ working() ? 'Working…' : 'Cancel' }}
					</span>
				</form>
			</div>
		} @else {
			<rc-k-dialog
				[title]="title()"
				[width]="560"
				(closed)="closed.emit()"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); confirm()"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ text() }}
					</div>
					<ng-container [ngTemplateOutlet]="waitingCard" />
					<rc-cloud-wait [wait]="wait">
						<ng-container [ngTemplateOutlet]="warning" />
					</rc-cloud-wait>
					@if (!wait.applies()) {
						<ng-container [ngTemplateOutlet]="warning" />
					}
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							[label]="pinLabel()"
							[disabled]="working()"
							(changed)="pin.set($event)"
						/>
						<span class="xm tm">{{ note() }}</span>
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
							{{ working() ? 'Working…' : wait.label(flow.waiting() ? 'Approve' : verb()) }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
		<ng-template #warning>
			@if (change().warn; as w) {
				<div class="xm ta">{{ w }}</div>
			}
		</ng-template>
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
					<span class="xm">{{ change().environment }} · {{ what() }}</span>
				</div>
			}
		</ng-template>
	`,
})
export class LbChangeDialog {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly queries = inject(QueryClient);
	protected readonly device = inject(ThisDevice);
	protected readonly vp = inject(Viewport);
	readonly change = input.required<LbChange>();
	readonly closed = output<void>();
	protected readonly pinLength = PIN_LENGTH;
	protected readonly pin = signal('');
	protected readonly pins = viewChild(PinBoxes);
	private readonly route = computed<ServerChange>(() =>
		this.change().kind === 'copy' ? 'balancing/traffic' : 'balancing/rotation',
	);
	/** The change's own fields, as the API and its 5-second wait take them. */
	private readonly fields = computed<Record<string, string>>(() => {
		const c = this.change();
		const own: Record<string, string> = { server: c.server, direction: c.direction };
		if (c.kind === 'copy') own['copy'] = c.copy as string;
		return own;
	});
	protected readonly flow = new ServerActionFlow(
		this.api,
		() => ({
			projectId: this.ctx.projectId() as string,
			repoId: this.ctx.repoId() as string,
			environment: this.change().environment,
			change: this.route(),
			fields: this.fields(),
		}),
		() => {
			void this.queries.invalidateQueries({ queryKey: ['agents'] });
			void this.queries.invalidateQueries({ queryKey: ['balancing'] });
			this.closed.emit();
		},
		'The change',
	);
	protected readonly working = computed(
		() => this.flow.busy() || this.flow.state() === 'starting' || this.flow.state() === 'restarting',
	);
	protected readonly said = computed(() => this.flow.message());
	/** The start, or its approval once it waits: what changes, then 5 seconds (on the console's server only). */
	protected readonly wait = injectCloudWait(() => {
		const state = this.flow.state();
		if (state !== null && state !== 'waiting' && state !== 'failed') return null;
		const at = `/api/projects/${this.ctx.projectId() as string}/repos/${this.ctx.repoId() as string}/${this.route().replace('/', `/${this.change().environment}/`)}`;
		if (state === 'waiting')
			return {
				method: 'POST',
				path: `${at}/review`,
				body: {
					...this.fields(),
					runId: (this.flow.run() as ServerRestartRun).id,
					approve: true,
					request: this.flow.request(),
				},
			};
		return { method: 'POST', path: at, body: this.fields() };
	});
	/** The copy's short name (`storefront-2`). */
	protected readonly short = computed(() => (this.change().copy ?? '').replace(PREFIX, ''));
	private readonly worker = computed(() => /^saha-textile-worker-/.test(this.change().copy ?? ''));
	protected readonly verb = computed(() => (this.change().direction === 'out' ? 'Take out' : 'Put back'));
	protected readonly what = computed(() => {
		const c = this.change();
		if (c.kind === 'server') return `${c.server} ${c.direction === 'out' ? 'out of' : 'back in'} the rotation`;
		return `${this.short()} ${c.direction === 'out' ? 'out of' : 'back in'} ${this.worker() ? 'jobs' : 'traffic'}`;
	});
	protected readonly title = computed(() => {
		const c = this.change();
		if (c.kind === 'server')
			return `${c.direction === 'out' ? 'Take' : 'Put'} ${c.server} ${c.direction === 'out' ? 'out of' : 'back in'} the rotation`;
		const noun = this.worker() ? 'jobs' : 'traffic';
		return c.direction === 'out'
			? `Take ${this.short()} out of ${noun} on ${c.server}`
			: `Put ${this.short()} back in ${noun} on ${c.server}`;
	});
	/** The sheet's shorter question ("Take storefront-2 out of traffic?"). */
	protected readonly question = computed(() => {
		const c = this.change();
		const name = c.kind === 'server' ? c.server.replace(PREFIX, '') : this.short();
		const where = c.kind === 'server' ? 'the rotation' : this.worker() ? 'jobs' : 'traffic';
		return `${c.direction === 'out' ? 'Take' : 'Put'} ${name} ${c.direction === 'out' ? 'out of' : 'back in'} ${where}?`;
	});
	protected readonly text = computed(() => {
		const c = this.change();
		if (c.kind === 'server')
			return c.direction === 'out'
				? `Cloudflare stops sending ${c.server} new visitors within seconds. The server keeps running, and the watchers leave it out until you put it back. Recorded in the audit trail.`
				: `Cloudflare sends ${c.server} visitors again within seconds, taking turns with the other servers. Recorded in the audit trail.`;
		if (this.worker())
			return c.direction === 'out'
				? `${this.short()} stops taking new jobs and finishes the one it has. It keeps running and is still checked. Recorded in the audit trail.`
				: `${this.short()} takes new jobs again. Recorded in the audit trail.`;
		return c.direction === 'out'
			? `${this.short()} gets no new requests. Its open requests finish first (up to 30 s). It keeps running and is still checked, so Put back is quick. Recorded in the audit trail.`
			: `${this.short()} takes requests again once it passes 2 checks in a row. Nothing restarts. Recorded in the audit trail.`;
	});
	protected readonly note = computed(() => {
		const c = this.change();
		if (!/prod/i.test(c.environment)) return `${c.environment}: it goes ahead after your device check.`;
		return c.kind === 'copy'
			? 'Production: after your PIN it waits for your approval on GitHub, like a restart.'
			: 'Production: after your PIN it waits for your approval on GitHub.';
	});
	protected readonly pinLabel = computed(() =>
		this.flow.waiting() ? 'Console PIN to approve the change' : `Console PIN to ${this.verb().toLowerCase()}`,
	);
	private gone = false;

	constructor() {
		inject(DestroyRef).onDestroy(() => {
			this.gone = true;
			this.flow.stop();
		});
		// "Waiting for you" may come after the first check: the boxes empty for the second one.
		effect(() => {
			if (this.flow.waiting()) untracked(() => this.pins()?.clear());
		});
	}

	/** Escape closes the sheet (the kit's dialog closes itself). */
	protected escape(): void {
		if (this.vp.phone()) this.closed.emit();
	}

	protected async confirm(): Promise<void> {
		if (this.working() || this.pin().length !== PIN_LENGTH || !this.wait.ready()) return;
		const pin = this.pin();
		this.pin.set('');
		await (this.flow.waiting() ? this.flow.approve(pin) : this.flow.start(pin));
		if (this.gone) return;
		this.pins()?.clear();
	}
}
