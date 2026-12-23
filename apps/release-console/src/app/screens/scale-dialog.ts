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

import { ordinal, type Room } from './scaling-model';
import { ServerActionFlow } from './server-action-flow';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { KitDialog } from '../kit/dialog';
import { Viewport } from '../kit/viewport';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { ResolvedScaling, ScaledPart, ServerRestartRun } from '@saha-textile/release-console-contracts';

/** What the Copies panel asks to scale: where, which part, from and to, and what the dialog's words need. */
export interface ScaleAsk {
	environment: string;
	server: string;
	part: ScaledPart;
	from: number;
	copies: number;
	branch: string;
	room: Room;
	eachMb: number | null;
	/** The other parts that scale, with their counts ("api 2"). */
	others: string[];
	guards: ResolvedScaling['guards'];
}
const NOUN: Record<ScaledPart, string> = { shop: 'the shop', api: 'the API', admin: 'the admin', worker: 'the worker' };

/**
 * The Scale dialog (droplet brief Part 1, picture 3; on a tablet and a phone Part 8, picture 3, the Take out sheet's
 * frame at the pictures' scale, which starts when the sixth number is in): the Restart dialog's own frame. How it runs, the approval, the
 * room and the result; why (kept in the activity log); the device check; Scale. Then it follows the run exactly as
 * Restart does: "Waiting for you · APPROVAL" with a second check for production, then done, or the server's own words
 * when it refused.
 */
@Component({
	selector: 'rc-scale-dialog',
	imports: [KitDialog, PinBoxes, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents', '(document:keydown.escape)': 'escape()' },
	template: `
		@let a = ask();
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
					<span class="xm tm">{{ phoneText() }}</span>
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
							<span class="xm">{{ a.environment }} · {{ a.part }} {{ a.from }} → {{ a.copies }}</span>
						</div>
					}
					<dl
						class="xkv"
						style="font-size: 11px; gap: 5px 10px"
					>
						<dt>Runs through</dt>
						<dd>
							GitHub › Scale on {{ a.branch }}{{ flow.request() ? ' · request ' + flow.request() : '' }}
						</dd>
						<dt>Approval</dt>
						<dd>{{ approval() }}</dd>
						<dt>Room</dt>
						<dd>{{ phoneRoom() }}</dd>
						<dt>After</dt>
						<dd>{{ after() }}</dd>
					</dl>
					<rc-cloud-wait [wait]="wait" />
					<div class="fld">
						<label for="rc-scale-why">Why (kept in the activity log)</label>
						<input
							id="rc-scale-why"
							class="in"
							maxlength="200"
							[value]="why()"
							[disabled]="working() || flow.waiting()"
							(input)="why.set($any($event.target).value)"
						/>
					</div>
					<rc-pin-boxes
						[label]="flow.waiting() ? 'Console PIN to approve the scale' : 'Console PIN to scale'"
						[disabled]="working() || !wait.ready() || (!flow.waiting() && why().trim().length < 3)"
						(changed)="pin.set($event)"
						(complete)="confirm()"
					/>
					<span class="xm tm">
						{{
							flow.waiting()
								? 'The approval goes ahead when the sixth number is in.'
								: 'The scale starts when the sixth number is in.'
						}}
					</span>
					@if (flow.message(); as m) {
						<span class="err">{{ m }}</span>
					}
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
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						style="justify-content: center"
						(click)="closed.emit()"
						(keydown.enter)="closed.emit()"
					>
						{{ working() ? 'Scaling…' : 'Cancel' }}
					</span>
				</form>
			</div>
		} @else {
			<rc-k-dialog
				[title]="'Scale ' + a.part + ' on ' + a.server + ': ' + a.from + ' → ' + a.copies"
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
							<span class="xm">
								{{ a.environment }} · {{ a.part }} {{ a.from }} → {{ a.copies }} on {{ a.server }}
							</span>
						</div>
					}
					<dl
						class="xkv"
						style="font-size: 12px; gap: 6px 14px"
					>
						<dt>Runs through</dt>
						<dd>
							GitHub › Scale on {{ a.branch }}{{ flow.request() ? ' · request ' + flow.request() : '' }}
						</dd>
						<dt>Approval</dt>
						<dd>{{ approval() }}</dd>
						<dt>Room</dt>
						<dd>{{ roomWords() }}</dd>
						<dt>After</dt>
						<dd>{{ after() }}</dd>
					</dl>
					<rc-cloud-wait [wait]="wait" />
					<div class="fld">
						<label for="rc-scale-why">Why (kept in the activity log)</label>
						<input
							id="rc-scale-why"
							class="in"
							maxlength="200"
							[value]="why()"
							[disabled]="working() || flow.waiting()"
							(input)="why.set($any($event.target).value)"
						/>
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							[label]="flow.waiting() ? 'Console PIN to approve the scale' : 'Console PIN to scale'"
							[disabled]="working()"
							(changed)="pin.set($event)"
						/>
						@if (flow.message(); as m) {
							<span class="err">{{ m }}</span>
						}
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
							class="btn p"
							[disabled]="!ready()"
						>
							{{ working() ? 'Scaling…' : wait.label(flow.waiting() ? 'Approve' : 'Scale') }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
	`,
})
export class ScaleDialog {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly queries = inject(QueryClient);
	protected readonly vp = inject(Viewport);
	readonly ask = input.required<ScaleAsk>();
	readonly closed = output<void>();
	protected readonly pin = signal('');
	protected readonly why = signal('');
	protected readonly pins = viewChild(PinBoxes);
	private readonly fields = computed(() => {
		const a = this.ask();
		return { server: a.server, part: a.part, copies: a.copies, why: this.why().trim() };
	});
	protected readonly flow = new ServerActionFlow(
		this.api,
		() => ({
			projectId: this.ctx.projectId() as string,
			repoId: this.ctx.repoId() as string,
			environment: this.ask().environment,
			change: 'scaling/scale',
			fields: this.fields(),
		}),
		() => {
			void this.queries.invalidateQueries({ queryKey: ['agents'] });
			this.closed.emit();
		},
		'The scale',
	);
	protected readonly working = computed(
		() => this.flow.busy() || this.flow.state() === 'starting' || this.flow.state() === 'restarting',
	);
	/** On the console's server, what the scale (or its approval) changes, then 5 seconds. */
	protected readonly wait = injectCloudWait(() => {
		const state = this.flow.state();
		if (state !== null && state !== 'waiting' && state !== 'failed') return null;
		const at = `/api/projects/${this.ctx.projectId() as string}/repos/${this.ctx.repoId() as string}/scaling/${this.ask().environment}/scale`;
		// The approval's body is exactly what the flow sends (its why too), so the wait's token matches it.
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
	protected readonly ready = computed(
		() =>
			this.pin().length === PIN_LENGTH &&
			!this.working() &&
			this.wait.ready() &&
			(this.flow.waiting() || this.why().trim().length >= 3),
	);
	/** What the scale does: the desktop's words, and the phone's, which leave out how long the copy keeps running. */
	private readonly words = computed(() => {
		const a = this.ask();
		const noun = NOUN[a.part];
		if (a.copies <= a.from) {
			const down = `The highest-numbered copies of ${noun} leave Nginx's list first, finish their requests (up to 30 s) and stop; nothing else restarts. The next deploy keeps ${a.copies}, never fewer than the layout's own count.`;
			return { desk: down, phone: down };
		}
		const added = a.copies - a.from;
		const which =
			added === 1 ? `A ${ordinal(a.copies)} copy of ${noun} starts` : `${added} more copies of ${noun} start`;
		const start = `${which} beside the ${a.from === 1 ? 'one' : a.from === 2 ? 'two' : a.from} that run${a.from === 1 ? 's' : ''}. Nginx sends ${added === 1 ? 'it' : 'them'} visitors once ${added === 1 ? 'it passes its' : 'each passes its'} health check, about 20 seconds later; nothing stops and no page fails.`;
		return {
			desk: `${start} It keeps running until someone scales down, or auto-scaling does; the next deploy keeps ${a.copies}.`,
			phone: `${start} The next deploy keeps ${a.copies}.`,
		};
	});
	protected readonly text = computed(() => this.words().desk);
	protected readonly phoneText = computed(() => this.words().phone);
	/** The sheet's question ("Scale shop: 2 → 3?"). */
	protected readonly question = computed(() => {
		const a = this.ask();
		return `Scale ${a.part}: ${a.from} → ${a.copies}?`;
	});
	protected readonly approval = computed(() =>
		/prod/i.test(this.ask().environment)
			? 'production waits for you: a second check here approves it'
			: `${this.ask().environment} goes ahead after the check`,
	);
	protected readonly roomWords = computed(() => {
		const a = this.ask();
		const r = a.room;
		const free = r.freeMb === null ? '—' : `${(r.freeMb / 1024).toFixed(1)} GB`;
		return `${r.idle === null ? '—' : r.idle} idle cores and ${free} free; a ${a.part} copy needs ${a.guards.idleCores} core and up to ${a.eachMb === null ? '—' : `${a.eachMb} MB`}`;
	});
	/** The sheet's shorter room line. */
	protected readonly phoneRoom = computed(() => {
		const a = this.ask();
		const r = a.room;
		const free = r.freeMb === null ? '—' : `${(r.freeMb / 1024).toFixed(1)} GB`;
		return `${r.idle === null ? '—' : r.idle} idle cores · ${free} free; a copy needs ${a.guards.idleCores} core and up to ${a.eachMb === null ? '—' : `${a.eachMb} MB`}`;
	});
	protected readonly after = computed(() => {
		const a = this.ask();
		const added = a.copies - a.from;
		const left = a.room.freeMb === null || a.eachMb === null ? null : a.room.freeMb - Math.max(0, added) * a.eachMb;
		return `${[`${a.part} ${a.copies}`, ...a.others].join(' · ')}${left === null ? '' : ` · about ${(left / 1024).toFixed(1)} GB free at worst`}`;
	});
	private gone = false;

	constructor() {
		inject(DestroyRef).onDestroy(() => {
			this.gone = true;
			this.flow.stop();
		});
		effect(() => {
			if (this.flow.waiting()) untracked(() => this.pins()?.clear());
		});
	}

	/** Escape closes the sheet (the kit's dialog closes itself). */
	protected escape(): void {
		if (this.vp.phone()) this.closed.emit();
	}
	protected async confirm(): Promise<void> {
		if (!this.ready()) return;
		const pin = this.pin();
		this.pin.set('');
		await (this.flow.waiting() ? this.flow.approve(pin) : this.flow.start(pin));
		if (this.gone) return;
		this.pins()?.clear();
	}
}
