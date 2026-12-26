import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	type Signal,
	computed,
	inject,
	input,
	output,
	signal,
	viewChild,
} from '@angular/core';

import { todayInIndia } from '@saha-textile/release-console-contracts';

import { PART_WORDS, acceptedLayout, understand } from './layout-model';
import { KitDialog } from '../kit/dialog';
import { KitIconDirective } from '../kit/ic';
import { KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { CloudRequest, LayoutFile, LayoutFinding } from '@saha-textile/release-console-contracts';

/** The device check's answer to a dialog: what it asked for, sent; a refusal comes back as words. */
export type CheckRun = (pin: string) => Promise<void>;

/** Runs a dialog's change with the device check, keeping its refusal for the dialog to show. */
abstract class Checked {
	protected readonly pinLength = PIN_LENGTH;
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly error = signal('');
	protected abstract readonly pins: Signal<PinBoxes | undefined>;

	protected async send(run: CheckRun): Promise<void> {
		if (this.busy() || this.pin().length !== PIN_LENGTH) return;
		this.busy.set(true);
		this.error.set('');
		try {
			await run(this.pin());
		} catch (err) {
			this.error.set((err as Error).message);
			this.pins()?.clear();
			this.pin.set('');
		} finally {
			this.busy.set(false);
		}
	}
}

/**
 * Save layout with a warning (D4, brief A10): the warning's exact words, why it matters, the owner's reason, the
 * tick, and the device check. "Change the layout" is the first choice. With several warnings each is accepted in
 * turn; the device check comes with the last.
 */
@Component({
	selector: 'rc-layout-accept',
	imports: [NgTemplateOutlet, KitDialog, KitIconDirective, KitPickDirective, PinBoxes, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let w = warning();
		<rc-k-dialog
			[title]="title()"
			[width]="600"
			(closed)="closed.emit()"
		>
			<form
				style="display: contents"
				(submit)="$event.preventDefault(); accept()"
			>
				<div
					class="card"
					style="grid-template-columns: auto minmax(0, 1fr); align-items: center; padding: 12px 16px; border-color: rgba(255, 181, 71, 0.5)"
				>
					<i
						class="ic a"
						rcIc="tabler/alert-triangle"
					></i>
					<span class="t">{{ w.wording }}</span>
				</div>
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ w.why }} Accepting keeps your name, the date, your reason and these exact words with the layout;
					it ends on its own when the layout no longer breaks the guideline.
				</div>
				<div class="fld">
					<label for="layout-accept-reason">Why are you doing this? (kept with the release)</label>
					<input
						id="layout-accept-reason"
						class="in"
						maxlength="500"
						[value]="reason()"
						(input)="reason.set($any($event.target).value)"
					/>
				</div>
				<div style="display: grid">
					<button
						type="button"
						[rcPick]="ticked()"
						(click)="ticked.set(!ticked())"
					>
						<b style="font: 600 13.5px var(--f-body)">{{ tick() }}</b>
						<span
							class="mono m"
							style="font-size: 11px"
						>
							needed before the device check
						</span>
					</button>
				</div>
				@if (last()) {
					<!-- On the console's server, what Save changes and the 5-second wait (owner, msg 64). -->
					<rc-cloud-wait [wait]="wait" />
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to accept the warning and save the layout"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (error()) {
							<span class="err">{{ error() }}</span>
						}
					</div>
				}
				<!-- The phone's sheet stacks its buttons full width while a cloud change waits (A-P1). -->
				@if (vp.phone() && wait.applies()) {
					<ng-container [ngTemplateOutlet]="acceptButtons" />
				} @else {
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<ng-container [ngTemplateOutlet]="acceptButtons" />
					</div>
				}
				<ng-template #acceptButtons>
					<button
						type="button"
						class="btn p"
						style="justify-content: center"
						(click)="closed.emit()"
					>
						Change the layout
					</button>
					<button
						type="submit"
						class="btn"
						style="justify-content: center"
						[disabled]="!ready() || busy() || !wait.ready()"
					>
						{{
							busy()
								? 'Saving…'
								: !last()
									? 'Accept · next warning'
									: wait.applies()
										? wait.label('Accept and save')
										: 'Accept and save · PIN'
						}}
					</button>
				</ng-template>
			</form>
		</rc-k-dialog>
	`,
})
export class LayoutAccept extends Checked {
	protected readonly pins = viewChild(PinBoxes);
	readonly label = input.required<string>();
	readonly warnings = input.required<LayoutFinding[]>();
	readonly layout = input.required<LayoutFile | null>();
	/** Saves the layout with every acceptance written here, after the device check. */
	/** Saves the layout as sent here, with every acceptance written in, after the device check. */
	readonly save = input.required<(layout: LayoutFile, pin: string) => Promise<void>>();
	/** The layout's routes (`/api/projects/<p>/repos/<r>/layout/<env>`), for the wait on the console's server. */
	readonly base = input('');
	readonly closed = output<void>();
	protected readonly vp = inject(Viewport);
	protected readonly at = signal(0);
	protected readonly reason = signal('');
	protected readonly ticked = signal(false);
	private readonly given: { finding: LayoutFinding; reason: string }[] = [];
	protected readonly warning = computed(() => this.warnings()[this.at()] as LayoutFinding);
	protected readonly last = computed(() => this.at() === this.warnings().length - 1);
	protected readonly title = computed(() => {
		const n = this.warnings().length;
		return `Save layout · ${this.label()} · ${n} ${n > 1 ? 'warnings' : 'warning'}`;
	});
	protected readonly tick = computed(() => understand(this.warning(), this.layout()));
	protected readonly ready = computed(
		() => this.reason().trim().length >= 3 && this.ticked() && (!this.last() || this.pin().length === PIN_LENGTH),
	);
	/** The day the acceptances are written with, fixed while the sheet is open. */
	private readonly today = todayInIndia();
	/** The layout Save sends: once the last warning has its reason and tick, with every acceptance written in. */
	protected readonly sent = computed(() =>
		this.last() && this.reason().trim().length >= 3 && this.ticked()
			? acceptedLayout(
					this.layout() as LayoutFile,
					[...this.given, { finding: this.warning(), reason: this.reason().trim() }],
					this.today,
				)
			: null,
	);
	/** On the console's server, Save shows what it changes and waits 5 seconds (owner, msg 64). */
	protected readonly wait = injectCloudWait(() => {
		const layout = this.sent();
		return layout ? { method: 'POST', path: `${this.base()}/save`, body: { layout } } : null;
	});

	protected async accept(): Promise<void> {
		if (!this.ready()) return;
		if (!this.last()) {
			this.given.push({ finding: this.warning(), reason: this.reason().trim() });
			this.at.set(this.at() + 1);
			this.reason.set('');
			this.ticked.set(false);
			return;
		}
		const layout = this.sent() as LayoutFile;
		if (!this.wait.ready()) return;
		await this.send((pin) => this.save()(layout, pin));
	}
}

/** One server Move… may move a part to: its words, and whether it can be chosen. */
export interface MoveTarget {
	name: string;
	sub: string;
	/** Why it cannot be chosen (greyed), or null. */
	off: string | null;
}

/**
 * Move a part… (D5; on the phone P2, "Move search to…"): which data part, to which of the layout's servers, and when
 * (now, or the quietest hour from last week for Redis). The device check starts the Deploy workflow's move.
 */
@Component({
	selector: 'rc-layout-move',
	imports: [NgTemplateOutlet, KitDialog, KitPickDirective, PinBoxes, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-dialog
			[title]="phone() ? 'Move ' + part() + ' to…' : 'Move a part · ' + server()"
			[width]="640"
			(closed)="closed.emit()"
		>
			<form
				style="display: contents"
				(submit)="$event.preventDefault(); move()"
			>
				<div
					class="t m"
					style="font-size: 13px"
				>
					Moves the part's data to another server while the shop keeps running, then points
					{{ part() }}.{{ environment() }}.internal at it. Never part of an ordinary deploy.
				</div>
				@if (!phone()) {
					<div class="fld">
						<label>Part</label>
						<div [style]="grid">
							@for (p of parts(); track p) {
								<button
									type="button"
									[rcPick]="p === part()"
									(click)="choosePart(p)"
								>
									<b style="font: 600 13.5px var(--f-body)">{{ p }}</b>
									<span
										class="mono m"
										style="font-size: 11px"
									>
										{{ sizeOf(p) }}{{ words[p]?.cost }}
									</span>
									@if (p === part()) {
										<span
											class="chipg c"
											style="justify-self: start"
										>
											selected
										</span>
									}
								</button>
							}
						</div>
					</div>
				}
				<div class="fld">
					<label>To</label>
					<div [style]="phone() ? column : grid">
						@for (t of targets(); track t.name) {
							<button
								type="button"
								[rcPick]="t.name === to()"
								[off]="!!t.off"
								[attr.title]="t.off"
								(click)="!t.off && picked.set(t.name)"
							>
								<b style="font: 600 13.5px var(--f-body)">{{ t.name }}</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ t.sub }}{{ t.off ? ' · ' + t.off : '' }}
								</span>
								@if (t.name === to() && !refusal()) {
									<span
										class="chipg g"
										style="justify-self: start"
									>
										checks pass
									</span>
								}
							</button>
						}
					</div>
					@if (refusal()) {
						<span class="err">{{ refusal() }}</span>
					}
				</div>
				<div class="fld">
					<label>When</label>
					<div [style]="phone() ? column : grid">
						<button
							type="button"
							[rcPick]="when() === 'now'"
							(click)="when.set('now')"
						>
							<b style="font: 600 13.5px var(--f-body)">Now</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ words[part()]?.now }}
							</span>
						</button>
						<button
							type="button"
							[rcPick]="when() === 'quiet'"
							[off]="!quietOk()"
							(click)="quietOk() && when.set('quiet')"
						>
							<b style="font: 600 13.5px var(--f-body)">Quietest hour</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ quietWords() }}
							</span>
						</button>
					</div>
				</div>
				<div
					class="t m"
					style="font-size: 13px"
				>
					Check · back up · copy · verify · switch · watch 30 minutes (a failure puts it back on its own) ·
					keep the old copy on {{ server() }}, stopped, for 7 days.
				</div>
				<!-- On the console's server, what the move changes and the 5-second wait (round-7 brief part A). -->
				<rc-cloud-wait [wait]="wait" />
				<div class="fld">
					<label>PIN</label>
					<rc-pin-boxes
						label="Console PIN to move this part"
						[disabled]="busy()"
						(changed)="pin.set($event)"
					/>
					@if (error()) {
						<span class="err">{{ error() }}</span>
					}
				</div>
				<!-- The phone's sheet stacks its buttons full width while a cloud change waits (A-P1). -->
				@if (vp.phone() && wait.applies()) {
					<ng-container [ngTemplateOutlet]="moveButtons" />
				} @else {
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<ng-container [ngTemplateOutlet]="moveButtons" />
					</div>
				}
				<ng-template #moveButtons>
					<button
						type="button"
						class="btn"
						style="justify-content: center"
						(click)="closed.emit()"
					>
						Cancel
					</button>
					<button
						type="submit"
						class="btn p"
						style="justify-content: center"
						[disabled]="!!refusal() || !to() || pin().length !== pinLength || busy() || !wait.ready()"
					>
						{{ busy() ? 'Starting…' : wait.applies() ? wait.label('Move') : 'Move · PIN' }}
					</button>
				</ng-template>
			</form>
		</rc-k-dialog>
	`,
})
export class LayoutMove extends Checked {
	protected readonly pins = viewChild(PinBoxes);
	readonly phone = input(false);
	readonly server = input.required<string>();
	readonly environment = input.required<string>();
	readonly parts = input.required<string[]>();
	/** Each server the part may move to, for the chosen part. */
	readonly targetsOf = input.required<(part: string) => MoveTarget[]>();
	/** Why the move cannot start to that server (A-9, the branch's layout), or null. */
	readonly refusalOf = input.required<(part: string, to: string) => string | null>();
	readonly sizes = input<Record<string, number>>({});
	readonly quiet = input<{ label: string } | null>(null);
	readonly run = input.required<(part: string, to: string, when: 'now' | 'quiet', pin: string) => Promise<void>>();
	readonly first = input<string | null>(null);
	/** The layout's routes (`/api/projects/<p>/repos/<r>/layout/<env>`), for the wait on the console's server. */
	readonly base = input('');
	readonly closed = output<void>();
	protected readonly vp = inject(Viewport);
	protected readonly grid = PICK_GRID;
	protected readonly column = 'display:grid;gap:10px';
	protected readonly words = PART_WORDS;
	private readonly chosen = signal<string | null>(null);
	protected readonly picked = signal<string | null>(null);
	/** The part chosen, or the one the dialog was opened for, or the server's first. */
	protected readonly part = computed(() => this.chosen() ?? this.first() ?? this.parts()[0] ?? '');
	protected readonly targets = computed(() => this.targetsOf()(this.part()));
	/** The server chosen, or the first the move can go to, or the first that can be chosen at all. */
	protected readonly to = computed(() => {
		const open = this.targets().filter((t) => !t.off);
		return this.picked() ?? open.find((t) => !this.refusalOf()(this.part(), t.name))?.name ?? open[0]?.name ?? '';
	});
	protected readonly when = signal<'now' | 'quiet'>('now');
	protected readonly quietOk = computed(() => this.part() === 'redis' && !!this.quiet());
	protected readonly quietWords = computed(() => {
		const q = this.quiet();
		if (!q) return 'no traffic figures from last week yet';
		return this.part() === 'redis' ? `${q.label} · from last week` : `${q.label} · for Redis only`;
	});
	protected readonly refusal = computed(() => (this.to() ? this.refusalOf()(this.part(), this.to()) : null));
	/** When it runs, as sent: the quietest hour only for Redis. */
	private readonly sentWhen = computed(() => (this.quietOk() ? this.when() : 'now'));
	/** On the console's server, the move as the API will take it (part, server, when), and its 5-second wait. */
	protected readonly wait = injectCloudWait(() =>
		this.to() && !this.refusal()
			? {
					method: 'POST',
					path: `${this.base()}/move`,
					body: { part: this.part(), to: this.to(), when: this.sentWhen() },
				}
			: null,
	);

	protected choosePart(part: string): void {
		this.chosen.set(part);
		this.picked.set(null);
	}

	protected sizeOf(part: string): string {
		const gb = this.sizes()[part];
		return gb === undefined ? '' : `${gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(gb * 1024)} MB`} · `;
	}

	protected async move(): Promise<void> {
		if (this.refusal() || !this.to() || !this.wait.ready()) return;
		const when = this.sentWhen();
		await this.send((pin) => this.run()(this.part(), this.to(), when, pin));
	}
}

/**
 * The device check for one of Run › Layout's changes, in the Move… dialog's shape (D5): what happens, the PIN,
 * Cancel and the change's own button (Save layout, Undo move, Remove old copy, Stop and put back).
 */
@Component({
	selector: 'rc-layout-check',
	imports: [NgTemplateOutlet, KitDialog, PinBoxes, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-dialog
			[title]="title()"
			[width]="560"
			(closed)="closed.emit()"
		>
			<form
				style="display: contents"
				(submit)="$event.preventDefault(); wait.ready() && send(run())"
			>
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ text() }}
				</div>
				<!-- On the console's server, a change of servers shows what changes and waits 5 seconds (part A). -->
				<rc-cloud-wait [wait]="wait" />
				<div class="fld">
					<label>PIN</label>
					<rc-pin-boxes
						[label]="'Console PIN to ' + confirm().toLowerCase()"
						[disabled]="busy()"
						(changed)="pin.set($event)"
					/>
					@if (error()) {
						<span class="err">{{ error() }}</span>
					}
				</div>
				<!-- The phone's sheet stacks its buttons full width while a cloud change waits (A-P1). -->
				@if (vp.phone() && wait.applies()) {
					<ng-container [ngTemplateOutlet]="checkButtons" />
				} @else {
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<ng-container [ngTemplateOutlet]="checkButtons" />
					</div>
				}
				<ng-template #checkButtons>
					<button
						type="button"
						class="btn"
						style="justify-content: center"
						(click)="closed.emit()"
					>
						Cancel
					</button>
					<button
						type="submit"
						style="justify-content: center"
						[class]="danger() ? 'btn d' : 'btn p'"
						[disabled]="pin().length !== pinLength || busy() || !wait.ready()"
					>
						{{ busy() ? 'Working…' : wait.applies() ? wait.label(confirm()) : confirm() + ' · PIN' }}
					</button>
				</ng-template>
			</form>
		</rc-k-dialog>
	`,
})
export class LayoutCheck extends Checked {
	protected readonly pins = viewChild(PinBoxes);
	readonly title = input.required<string>();
	readonly text = input.required<string>();
	readonly confirm = input.required<string>();
	readonly danger = input(false);
	readonly run = input.required<CheckRun>();
	/** The change's request when it changes servers (Undo move, Remove old copy): it waits 5 s on the console's server. */
	readonly cloud = input<CloudRequest | null>(null);
	readonly closed = output<void>();
	protected readonly vp = inject(Viewport);
	protected readonly wait = injectCloudWait(() => this.cloud());
}

/**
 * Move to… for a shop, admin, API or worker part on the phone (P1: tap a part): the same choice as dragging its chip
 * onto another server card on a desktop. It changes the draft only; Save layout asks for the device check.
 */
@Component({
	selector: 'rc-layout-move-to',
	imports: [KitDialog, KitPickDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-dialog
			[title]="'Move ' + part() + ' to…'"
			(closed)="closed.emit()"
		>
			<div class="fld">
				<label>To</label>
				<div style="display: grid; gap: 10px">
					@for (s of servers(); track s.name) {
						<button
							type="button"
							[rcPick]="s.name === to()"
							[off]="s.name === from()"
							(click)="s.name !== from() && to.set(s.name)"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ s.name }}</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ s.sub }}
							</span>
						</button>
					}
				</div>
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
					type="button"
					class="btn p"
					[disabled]="!to()"
					(click)="moved.emit(to())"
				>
					Move
				</button>
			</div>
		</rc-k-dialog>
	`,
})
export class LayoutMoveTo {
	readonly part = input.required<string>();
	readonly from = input.required<string>();
	readonly servers = input.required<{ name: string; sub: string }[]>();
	readonly moved = output<string>();
	readonly closed = output<void>();
	protected readonly to = signal('');
}
