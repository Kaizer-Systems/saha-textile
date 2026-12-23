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

import { QueryClient } from '@tanstack/angular-query-experimental';

import { type MoveButton, MoveButtons } from './move-buttons';
import { type Progress, TransferStopped, copyFileName, saveCopy, sendCopy } from './move-transfer';
import {
	clock,
	consoleOn,
	count,
	holdsWords,
	hostOf,
	many,
	mb,
	minute,
	reachOf,
	sidesOf,
	stampUtc,
	versionWords,
} from './move-words';
import { ConsoleApi } from '../data/console-api';
import { KitDialog } from '../kit/dialog';
import { KitBanner, KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { WAIT_MARK } from '../screens/agent-link';
import { save } from '../screens/code/code-home';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type {
	ConsoleMoveAddress,
	ConsoleMoveStatus,
	MoveCopy,
	MoveCopyFacts,
	MoveInDone,
} from '@saha-textile/release-console-contracts';

/** What every move dialog refreshes once it changed something: the card and its address. */
async function refresh(queries: QueryClient): Promise<void> {
	await queries.invalidateQueries({ queryKey: ['console-move'] });
	await queries.invalidateQueries({ queryKey: ['console-move-address'] });
}

/**
 * Move the console (D2), then Handing the console over (D3): the three steps in plain words, how the copy travels
 * (M1 A: through the device you use; sending it straight there is drawn dimmed), the PIN; then the agents held, the
 * copy made, and the copy saved on this device part by part. Opened with `again`, it saves that copy once more.
 */
@Component({
	selector: 'rc-move-out',
	imports: [KitDialog, KitPickDirective, MoveButtons, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		<rc-k-dialog
			[title]="copy() ? 'Handing the console over' : sides().moveTitle"
			[width]="560"
			(closed)="close()"
		>
			<form
				style="display: contents"
				(submit)="$event.preventDefault(); handOver()"
			>
				@if (copy(); as c) {
					<div>
						<div class="step">
							<span class="n">✓</span>
							<span>This console takes no frames now. The agents keep theirs.</span>
							<span class="xm tm">{{ clock(heldAt()) }}</span>
						</div>
						<div class="step">
							<span class="n">✓</span>
							<span>Copy made: {{ mb(c.bytes) }} in {{ many(c.parts, 'part') }}.</span>
							<span class="xm tm">{{ clock(c.at) }}</span>
						</div>
						@if (savedAt(); as at) {
							<div class="step">
								<span class="n">✓</span>
								<span>
									Saved it on this device:
									<span class="mono">{{ fileName(c) }}</span>
								</span>
								<span class="xm tm">{{ clock(at) }}</span>
							</div>
						} @else {
							<div class="step">
								<span
									class="n"
									[style]="waitMark"
								>
									◐
								</span>
								<span>{{ saveWords() }}</span>
								<span class="xm tm">{{ progress().percent }}%</span>
							</div>
						}
					</div>
					<div class="xmeter"><i [style.width.%]="progress().percent"></i></div>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ nextWords() }}
					</div>
					<rc-move-buttons [buttons]="movingButtons" />
				} @else {
					<div
						class="t m"
						style="font-size: 13px"
					>
						This console stops taking the agents’ frames and hands a copy of its data over. Nothing is lost:
						each agent keeps its frames until the other console takes them.
					</div>
					<div>
						<div class="step">
							<span
								class="n"
								[style]="waitMark"
							>
								1
							</span>
							<span>The agents stop sending here and keep their frames on their own disks (7 days).</span>
							<span class="xm tm"></span>
						</div>
						<div class="step">
							<span
								class="n"
								[style]="waitMark"
							>
								2
							</span>
							<span>
								A copy is made: history, alerts, the agents’ keys, projects and settings. Never the PIN,
								the password or a key.
							</span>
							<span class="xm tm">about {{ mb(status().bytes) }}</span>
						</div>
						<div class="step">
							<span
								class="n"
								[style]="waitMark"
							>
								3
							</span>
							<span>{{ thirdStep() }}</span>
							<span class="xm tm"></span>
						</div>
					</div>
					<div class="fld">
						<label>How the copy travels</label>
						<div [style]="vp.phone() ? 'display:grid;gap:10px' : pickGrid">
							<button
								type="button"
								[rcPick]="true"
							>
								<b style="font: 600 13.5px var(--f-body)">Save it on this device</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									then bring it in there · or pnpm console:move
								</span>
								<span
									class="chipg c"
									style="justify-self: start"
								>
									recommended
								</span>
							</button>
							<button
								type="button"
								disabled
								[rcPick]="false"
								[off]="true"
							>
								<b style="font: 600 13.5px var(--f-body)">Send it straight there</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ host() }} · asks that console’s PIN here
								</span>
							</button>
						</div>
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to hand the console over"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<rc-move-buttons [buttons]="askButtons()" />
				}
			</form>
		</rc-k-dialog>
	`,
})
export class MoveOutDialog implements OnInit, OnDestroy {
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	protected readonly vp = inject(Viewport);
	readonly status = input.required<ConsoleMoveStatus>();
	readonly address = input<ConsoleMoveAddress | null>(null);
	/** A copy already made (Save the copy again): the dialog starts at saving it. */
	readonly again = input<MoveCopy | null>(null);
	readonly closed = output<void>();
	readonly takeBack = output<void>();
	/** Where the copy is saved: the browser's download (tests hand in their own). */
	saveFile: (file: Blob, name: string) => void = save;
	protected readonly waitMark = WAIT_MARK;
	protected readonly pickGrid = PICK_GRID;
	protected readonly clock = clock;
	protected readonly mb = mb;
	protected readonly many = many;
	protected readonly fileName = copyFileName;
	protected readonly sides = computed(() => sidesOf(this.status().runsOn));
	protected readonly host = computed(() => hostOf(this.address()?.url ?? null));
	protected readonly thirdStep = computed(
		() =>
			`${this.sides().other.charAt(0).toUpperCase()}${this.sides().other.slice(1)} brings it in with its own PIN; then the address moves there.`,
	);
	protected readonly nextWords = computed(
		() =>
			`Next, on ${this.sides().other}: Bring a copy in, then start it there (${sidesOf(this.status().runsOn === 'mac' ? 'server' : 'mac').start}). Until then nothing is lost; ${this.host()} answers nobody.`,
	);
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly copy = signal<MoveCopy | null>(null);
	protected readonly heldAt = signal('');
	protected readonly progress = signal<Progress>({ part: 1, parts: 1, percent: 0 });
	protected readonly savedAt = signal<string | null>(null);
	protected readonly saveError = signal('');
	protected readonly saveWords = computed(
		() => this.saveError() || `Saving it on this device: part ${this.progress().part} of ${this.progress().parts}`,
	);
	private stopped = false;
	private readonly pins = viewChild(PinBoxes);

	protected readonly askButtons = computed<MoveButton[]>(() => [
		{ t: 'Cancel', run: () => this.close() },
		{
			t: this.busy() ? 'Handing over…' : 'Hand over · PIN',
			cls: 'p',
			submit: true,
			off: this.pin().length !== PIN_LENGTH || this.busy(),
		},
	]);
	protected readonly movingButtons: MoveButton[] = [
		{ t: 'Take it back · PIN', run: () => this.takeBack.emit() },
		{ t: 'Done', cls: 'p', run: () => this.close() },
	];

	ngOnInit(): void {
		const again = this.again();
		if (again) {
			this.heldAt.set(this.status().since ?? again.at);
			this.copy.set(again);
			void this.saveIt(again);
		}
	}

	ngOnDestroy(): void {
		this.stopped = true;
	}

	protected close(): void {
		this.stopped = true;
		this.closed.emit();
	}

	protected async handOver(): Promise<void> {
		if (this.copy() || this.busy()) return;
		this.busy.set(true);
		this.message.set('');
		try {
			const copy = await this.api.moveOut(this.pin());
			await refresh(this.queries);
			this.heldAt.set(this.queries.getQueryData<ConsoleMoveStatus>(['console-move'])?.since ?? copy.at);
			this.copy.set(copy);
			void this.saveIt(copy);
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	private async saveIt(copy: MoveCopy): Promise<void> {
		this.saveError.set('');
		try {
			await saveCopy(
				this.api,
				copy,
				(p) => this.progress.set(p),
				this.saveFile,
				() => this.stopped,
			);
			this.savedAt.set(new Date().toISOString());
		} catch (err) {
			if (!(err instanceof TransferStopped))
				this.saveError.set(`Saving stopped: ${(err as Error).message} Save the copy again from the card.`);
		}
	}
}

/**
 * Bring a copy in (D5), then Copy brought in (D6): the copy this device saved is chosen and sent here in parts (no PIN
 * yet: nothing changes), read (who made it, what it holds, its version), and the agents this console holds newer
 * figures for are named; with the PIN (and the tick, when it holds newer figures) it is brought in.
 */
@Component({
	selector: 'rc-bring-in',
	imports: [KitBanner, KitDialog, MoveButtons, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		<rc-k-dialog
			[title]="done() ? 'Copy brought in' : 'Bring a copy in'"
			[width]="560"
			(closed)="closed.emit()"
		>
			<form
				style="display: contents"
				(submit)="$event.preventDefault(); bringIn()"
			>
				@if (done(); as d) {
					<div>
						<div class="step">
							<span class="n">✓</span>
							<span>Copy checked: whole, the same version, from {{ madeBy() }}.</span>
							<span class="xm tm"></span>
						</div>
						<div class="step">
							<span class="n">✓</span>
							<span>
								This console’s own data saved first:
								<span class="mono">{{ d.before }}</span>
								<span>. Undo puts it back.</span>
							</span>
							<span class="xm tm"></span>
						</div>
						<div class="step">
							<span class="n">✓</span>
							<span>Brought in: {{ rows(d.tables) }} rows.</span>
							<span class="xm tm"></span>
						</div>
						<div class="step">
							<span class="n">✓</span>
							<span>This console takes the agents’ frames now.</span>
							<span class="xm tm"></span>
						</div>
						@if (reached()) {
							<div class="step">
								<span class="n">✓</span>
								<span>{{ host() }} reaches {{ sides().here }}.</span>
								<span class="xm tm"></span>
							</div>
						} @else {
							<div class="step">
								<span
									class="n"
									[style]="waitMark"
								>
									◐
								</span>
								<span>
									Waiting for {{ host() }} to reach {{ sides().here }}:
									<span class="mono">{{ sides().start }}</span>
								</span>
								<span class="xm tm"></span>
							</div>
						}
					</div>
					<div
						class="t m"
						style="font-size: 13px"
					>
						Once the address reaches this console, each agent sends what it kept, oldest first, then goes
						live. Its figures fill in without a gap.
					</div>
					<rc-move-buttons [buttons]="doneButtons" />
				} @else {
					<div class="fld">
						<label for="rc-move-copy">The copy</label>
						<input
							id="rc-move-copy"
							class="in"
							readonly
							placeholder="Choose the copy this device saved (.db.gz)"
							[value]="fileWords()"
							(click)="picker.click()"
							(keydown.enter)="$event.preventDefault(); picker.click()"
						/>
						<input
							#picker
							type="file"
							accept=".gz,application/gzip"
							hidden
							aria-label="The copy to bring in"
							(change)="chosen(picker.files?.[0] ?? null)"
						/>
					</div>
					@if (facts(); as f) {
						<dl
							class="xkv"
							style="font-size: 12.5px; gap: 8px 16px"
						>
							<dt>Made by</dt>
							<dd>{{ madeBy() }} · {{ stampUtc(f.madeAt) }}</dd>
							<dt>Holds</dt>
							<dd>{{ holds(f.tables) }}</dd>
							<dt>Same version</dt>
							<dd>{{ version(f) }}</dd>
						</dl>
						@if (f.newer.length) {
							<rc-k-banner tone="a">
								This console holds newer figures than the copy for
								@for (n of f.newer; track n.agent; let last = $last) {
									<span class="mono">{{ n.agent }}</span>
									<span>
										(here {{ minute(n.here) }}, in the copy
										{{ n.copy ? minute(n.copy) : 'none' }}){{ last ? '.' : ',' }}
									</span>
								}
							</rc-k-banner>
							<div
								class="row"
								role="checkbox"
								tabindex="0"
								style="cursor: pointer"
								[attr.aria-checked]="replace()"
								(click)="replace.set(!replace())"
								(keydown.enter)="replace.set(!replace())"
							>
								<span [class]="replace() ? 'chipg c' : 'chipg m'">{{ replace() ? 'yes' : 'no' }}</span>
								<span class="t">Replace them anyway</span>
							</div>
						}
					} @else if (sending(); as s) {
						<div
							class="t m"
							style="font-size: 13px"
							role="status"
						>
							Sending the copy here: part {{ s.part }} of {{ s.parts }} · {{ s.percent }}%
						</div>
					}
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to bring the copy in"
							[autofocus]="false"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<rc-move-buttons [buttons]="askButtons()" />
				}
			</form>
		</rc-k-dialog>
	`,
})
export class BringInDialog implements OnDestroy {
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	readonly status = input.required<ConsoleMoveStatus>();
	readonly address = input<ConsoleMoveAddress | null>(null);
	/** The page's own address: a console opened at its public address is reached there. */
	readonly page = input('');
	readonly closed = output<void>();
	readonly undo = output<void>();
	protected readonly waitMark = WAIT_MARK;
	protected readonly stampUtc = stampUtc;
	protected readonly minute = minute;
	protected readonly holds = holdsWords;
	protected readonly version = versionWords;
	protected readonly sides = computed(() => sidesOf(this.status().runsOn));
	protected readonly host = computed(() => hostOf(this.address()?.url ?? null));
	protected readonly reached = computed(() => reachOf(this.address(), this.page()) === 'here');
	protected readonly file = signal<File | null>(null);
	protected readonly fileWords = computed(() => {
		const f = this.file();
		return f ? `${f.name} · ${mb(f.size)}` : '';
	});
	protected readonly sending = signal<Progress | null>(null);
	protected readonly facts = signal<MoveCopyFacts | null>(null);
	protected readonly madeBy = computed(() => consoleOn(this.facts()?.runsOn ?? null));
	protected readonly replace = signal(false);
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly done = signal<MoveInDone | null>(null);
	private upload: string | null = null;
	private stopped = false;
	private readonly pins = viewChild(PinBoxes);

	/** Bring it in: once the copy is read, of the same version, ticked when it holds older figures, and the PIN typed. */
	protected readonly ready = computed(() => {
		const f = this.facts();
		return (
			!!f &&
			f.version === f.here &&
			(f.newer.length === 0 || this.replace()) &&
			this.pin().length === PIN_LENGTH &&
			!this.busy()
		);
	});
	protected readonly askButtons = computed<MoveButton[]>(() => [
		{ t: 'Cancel', run: () => this.closed.emit() },
		{ t: this.busy() ? 'Bringing it in…' : 'Bring it in · PIN', cls: 'p', submit: true, off: !this.ready() },
	]);
	protected readonly doneButtons: MoveButton[] = [
		{ t: 'Undo · PIN', run: () => this.undo.emit() },
		{ t: 'Done', cls: 'p', run: () => this.closed.emit() },
	];

	ngOnDestroy(): void {
		this.stopped = true;
	}

	protected rows(tables: Record<string, number>): string {
		return count(Object.values(tables).reduce((a, b) => a + b, 0));
	}

	/** A copy chosen: sent here in parts, then read. */
	async chosen(file: File | null): Promise<void> {
		if (!file) return;
		this.file.set(file);
		this.facts.set(null);
		this.replace.set(false);
		this.message.set('');
		this.upload = null;
		try {
			const id = await sendCopy(
				this.api,
				file,
				(p) => this.sending.set(p),
				() => this.stopped,
			);
			this.facts.set(await this.api.moveInCheck(id));
			this.upload = id;
		} catch (err) {
			if (!(err instanceof TransferStopped)) this.message.set((err as Error).message);
		} finally {
			this.sending.set(null);
		}
	}

	protected async bringIn(): Promise<void> {
		if (!this.ready() || this.upload === null) return;
		this.busy.set(true);
		this.message.set('');
		try {
			this.done.set(await this.api.moveInFinish(this.upload, this.pin(), this.replace()));
			await refresh(this.queries);
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}
}

/**
 * Take it back (a move called off) and Undo the last copy: the PIN, in the kit's dialog, as every change that needs
 * only the PIN asks it (agent linking brief D6's revoke).
 */
@Component({
	selector: 'rc-move-pin',
	imports: [KitDialog, MoveButtons, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		<rc-k-dialog
			[title]="kind() === 'take-back' ? 'Take the console back' : 'Undo the last copy'"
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
					{{ words() }}
				</div>
				<div class="fld">
					<label>PIN</label>
					<rc-pin-boxes
						[label]="
							kind() === 'take-back'
								? 'Console PIN to take the console back'
								: 'Console PIN to undo the last copy'
						"
						[disabled]="busy()"
						(changed)="pin.set($event)"
					/>
					@if (message()) {
						<span class="err">{{ message() }}</span>
					}
				</div>
				<rc-move-buttons [buttons]="buttons()" />
			</form>
		</rc-k-dialog>
	`,
})
export class MovePinDialog {
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	readonly kind = input.required<'take-back' | 'undo'>();
	readonly status = input.required<ConsoleMoveStatus>();
	readonly closed = output<void>();
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	private readonly pins = viewChild(PinBoxes);
	protected readonly words = computed(() => {
		if (this.kind() === 'take-back')
			return `This console takes the agents’ frames again and its copy goes. Do not bring that copy in on ${sidesOf(this.status().runsOn).other} afterwards: it would hold older figures.`;
		const before = this.status().lastIn?.before ?? 'the saved file';
		return `Puts back the data this console held before the last copy came in, saved as ${before}. The data it holds now is saved first.`;
	});
	protected readonly buttons = computed<MoveButton[]>(() => {
		const main = this.kind() === 'take-back' ? 'Take it back · PIN' : 'Undo · PIN';
		return [
			{ t: 'Cancel', run: () => this.closed.emit() },
			{
				t: this.busy() ? 'Working…' : main,
				cls: 'p',
				submit: true,
				off: this.pin().length !== PIN_LENGTH || this.busy(),
			},
		];
	});

	protected async confirm(): Promise<void> {
		if (this.pin().length !== PIN_LENGTH || this.busy()) return;
		this.busy.set(true);
		this.message.set('');
		try {
			if (this.kind() === 'take-back') await this.api.moveTakeBack(this.pin());
			else await this.api.moveUndo(this.pin());
			await refresh(this.queries);
			this.closed.emit();
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}
}
