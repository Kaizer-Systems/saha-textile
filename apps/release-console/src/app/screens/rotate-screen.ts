import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';

import { GRACE_DAYS, ROTATE_ROWS, type RotateId, rotateRowsOf } from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { usePageActions } from '../kit/page-action';
import { KitPanel, KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { Loading } from '../shared/loading';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { TitleButton } from './screen-page';

/**
 * Run › Secrets › Rotate (Release Path brief 3.1, approved 23 Nov): pick the values to change, on a
 * schedule (old sign-in, CSRF and mailbox keys kept 30 days, nobody signed out) or after a leak (old
 * keys dropped now). New values are made on the owner's Mac and written into Infisical by the
 * Infisical chat's script; the database, Redis and search values then go to the server with Live
 * deploy's "Deploy and rotate". The console keeps names and dates only.
 */
@Component({
	selector: 'rc-rotate-screen',
	imports: [Loading, PinBoxes, KitBlocks, KitPanel, KitPickDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (view.data(); as v) {
			<rc-k-blocks
				icon="tabler/key"
				[blocks]="notes()"
			/>
			@if (v.tier && !onServer()) {
				<div
					[class]="vp.phone() ? '' : 'g2'"
					[style.display]="vp.phone() ? 'contents' : null"
				>
					<rc-k-panel title="Why">
						<div [style]="grid">
							<button
								type="button"
								role="radio"
								[rcPick]="grace()"
								[attr.aria-checked]="grace()"
								(click)="grace.set(true)"
							>
								<b style="font: 600 13.5px var(--f-body)">On a schedule</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									keep old keys for {{ graceDays }} days, nobody signed out
								</span>
							</button>
							<button
								type="button"
								role="radio"
								[rcPick]="!grace()"
								[attr.aria-checked]="!grace()"
								(click)="grace.set(false)"
							>
								<b style="font: 600 13.5px var(--f-body)">After a leak</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									drop old keys now
								</span>
							</button>
						</div>
					</rc-k-panel>
					<rc-k-blocks [blocks]="lastChanged()" />
				</div>
				<rc-k-panel title="Values to change">
					<div [style]="grid">
						@for (r of rows; track r.key) {
							<button
								type="button"
								role="checkbox"
								[rcPick]="picked().includes(r.key)"
								[attr.aria-label]="r.label"
								[attr.aria-checked]="picked().includes(r.key)"
								(click)="toggle(r.key)"
							>
								<b style="font: 600 13.5px var(--f-body)">{{ r.label }}</b>
								<span
									style="font-size: 11px"
									[class]="'mono ' + toneOf(r)"
								>
									{{ grace() ? r.scheduled : r.leak }}
								</span>
							</button>
						}
					</div>
				</rc-k-panel>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); make()"
				>
					<rc-k-panel
						title="Make new values"
						icon="tabler/key"
					>
						<div
							class="t m"
							style="font-size: 13px"
						>
							New values are made on your Mac and written into Infisical. Copy them into NordPass
							afterwards: Infisical's free plan keeps no history. The old values stay on the server until
							the deploy succeeds.
						</div>
						<div class="fld">
							<label>Type {{ envName() }}</label>
							<input
								class="in"
								type="text"
								autocomplete="off"
								[attr.aria-label]="'Type ' + envName() + ' to confirm'"
								[value]="confirmText()"
								(input)="confirmText.set($any($event.target).value)"
							/>
						</div>
						<div class="fld">
							<label>PIN</label>
							<rc-pin-boxes
								label="Console PIN to rotate secrets"
								[autofocus]="false"
								[disabled]="busy()"
								(changed)="pin.set($event)"
							/>
						</div>
						@if (!vp.phone()) {
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								<button
									type="submit"
									class="btn p"
									[disabled]="!ready()"
								>
									{{ makeLabel() }}
								</button>
							</div>
						}
						@if (message()) {
							<div
								class="t m"
								style="font-size: 13px"
							>
								{{ message() }}
							</div>
						}
					</rc-k-panel>
					@if (vp.phone()) {
						<button
							type="submit"
							class="btn p"
							style="justify-content: center"
							[disabled]="!ready()"
						>
							{{ makeLabel() }}
						</button>
					}
				</form>
			}
		} @else if (view.isError()) {
			<rc-k-blocks
				icon="tabler/key"
				[blocks]="notes()"
			/>
		} @else {
			<rc-loading what="Reading this environment's rotations…" />
		}
	`,
})
export class RotateScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly router = inject(Router);
	private readonly queries = inject(QueryClient);
	private readonly pins = viewChild(PinBoxes);
	protected readonly vp = inject(Viewport);
	protected readonly when = when;
	protected readonly rows = ROTATE_ROWS;
	protected readonly graceDays = GRACE_DAYS;
	protected readonly grid = PICK_GRID;
	protected readonly envName = computed(() => this.state.environment());
	protected readonly envLabel = computed(
		() => this.ctx.repo()?.environments.find((e) => e.name === this.envName())?.label ?? this.envName(),
	);
	protected readonly grace = signal(true);
	protected readonly picked = signal<string[]>([]);
	protected readonly ids = computed(
		() =>
			[
				...new Set(ROTATE_ROWS.filter((r) => this.picked().includes(r.key)).flatMap((r) => [...r.ids])),
			] as RotateId[],
	);
	protected readonly confirmText = signal('');
	protected readonly pin = signal('');
	protected readonly pinReady = computed(() => this.pin().length === PIN_LENGTH);
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	/** Make new values may be sent: something picked, the PIN, and the environment's name typed. */
	protected readonly ready = computed(
		() => !!this.ids().length && this.pinReady() && this.confirmText().trim() === this.envName() && !this.busy(),
	);
	/** The console's mode, read before anything is pressed (round 7 Dec, part E). */
	private readonly mode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => this.api.consoleMode(),
		retry: false,
		staleTime: 60_000,
	}));
	protected readonly onServer = computed(() => this.mode.data()?.mode === 'server');
	protected readonly makeLabel = computed(() => (this.busy() ? 'Making new values…' : 'Make new values'));

	protected readonly view = injectQuery(() => ({
		queryKey: ['rotation', this.ctx.projectId(), this.ctx.repoId(), this.envName()],
		queryFn: () => this.api.rotation(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.envName()),
		enabled: !!this.ctx.projectId() && !!this.ctx.repoId() && !!this.envName(),
	}));

	constructor() {
		// The approved frames repeat the body's main button by the title.
		usePageActions((): TitleButton[] => {
			// On the console's server new values are made on the Mac only: the title's grey chip, the button dimmed (E).
			if (this.onServer())
				return [
					{
						t: 'Make new values',
						primary: true,
						disabled: true,
						mark: 'On the Mac only',
						run: () => undefined,
					},
				];
			return this.view.data()?.tier
				? [{ t: this.makeLabel(), primary: true, disabled: !this.ready(), run: () => void this.make() }]
				: [];
		});
	}

	/**
	 * The banners over the screen, as the approved frame draws them: no tier here (the frame), the
	 * values waiting for a deploy with rotation, and the old keys kept on a schedule.
	 */
	protected readonly notes = computed<KitBlock[]>(() => {
		const v = this.view.data();
		if (!v) {
			const err = this.view.error();
			return err ? [{ k: 'banner', tone: 'r', t: `The rotation record could not be read. ${err.message}` }] : [];
		}
		// On the console's server the helper is not there, so the tier cannot be read: the screen says where to rotate.
		if (this.onServer())
			return [
				{
					k: 'banner',
					t: 'On the Mac only: new values are made on the Mac (pnpm secrets:rotate) and written into Infisical with the Mac’s own sign-in. Open the console on the Mac to rotate them.',
				},
			];
		if (!v.tier)
			return [
				{
					k: 'banner',
					t: `${this.envLabel()} has no server tier in Infisical to rotate. Rotation is for an environment that runs on a server and reads its secrets from one of the name list's tiers (development, staging or production). This computer's values come from the local setup.`,
				},
			];
		const out: KitBlock[] = [];
		if (v.state.pending.length)
			out.push({
				k: 'banner',
				tone: 'a',
				t: `Waiting for a deploy with rotation: ${this.labels(v.state.pending)}. Changed in Infisical ${when(v.state.pendingAt ?? '')}; the server still runs the old values until Live deploy's Deploy and rotate.`,
				act: { t: 'Live deploy', run: () => this.openDeploy() },
			});
		if (v.graceDaysLeft !== null)
			out.push({
				k: 'banner',
				tone: v.graceDaysLeft <= 0 ? 'a' : 'c',
				t: `${
					v.graceDaysLeft <= 0
						? `The old keys have been kept ${this.graceDays} days: remove them now.`
						: `Old keys are kept ${v.graceDaysLeft} more days.`
				} ${v.state.graceNames.join(', ')}, since ${when(v.state.graceAt ?? '')}. Removing them blanks these names; the next deploy then carries it.`,
				act: {
					t: 'Remove the old keys',
					disabled: !this.pinReady() || this.busy(),
					run: () => void this.clearPrevious(),
				},
			});
		return out;
	});
	/** The last change made from this console: how many names and when, then the names (never values). */
	protected readonly lastChanged = computed<KitBlock[]>(() => {
		const s = this.view.data()?.state;
		const at = s?.lastAt ?? null;
		const names = s?.lastChanged ?? [];
		return [
			{
				k: 'card',
				title: 'Last changed',
				items: at
					? [
							{
								k: 'kv',
								pairs: [[`${names.length} ${names.length === 1 ? 'name' : 'names'}`, when(at)]],
							},
							{ k: 'note', t: names.join(', ') },
						]
					: [
							{ k: 'kv', pairs: [['Changed', 'not recorded']] },
							{
								k: 'note',
								t: 'Changes made from this console are listed here, names only; values changed elsewhere show as not recorded.',
							},
						],
			},
		];
	});

	/** What happens for a row, coloured: amber when it pauses something or signs people out. */
	protected toneOf(r: (typeof ROTATE_ROWS)[number]): string {
		if (r.tone === 'amber' || (!this.grace() && r.scheduled !== r.leak)) return 'ta';
		return r.tone === 'ok' && this.grace() ? 'tg' : 'm';
	}
	protected labels(ids: string[]): string {
		return rotateRowsOf(ids)
			.map((r) => r.label)
			.join(', ');
	}
	protected toggle(key: string): void {
		this.picked.update((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));
	}
	protected openDeploy(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'deploy'], {
			queryParams: { tab: this.envName() },
		});
	}

	protected async make(): Promise<void> {
		await this.act(async () => {
			const v = await this.api.rotate(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.envName(), {
				pin: this.pin(),
				confirm: this.confirmText().trim(),
				ids: this.ids(),
				grace: this.grace(),
			});
			this.picked.set([]);
			this.confirmText.set('');
			return v.state.pending.length
				? `Written into Infisical: ${v.state.lastChanged.join(', ')}. Copy them into NordPass now, then use Live deploy's Deploy and rotate.`
				: `Written into Infisical: ${v.state.lastChanged.join(', ')}. Copy them into NordPass now; the next deploy carries them.`;
		});
	}

	protected async clearPrevious(): Promise<void> {
		await this.act(async () => {
			await this.api.clearPreviousKeys(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				this.envName(),
				this.pin(),
			);
			return 'The old keys are blanked in Infisical; the next deploy carries the change.';
		});
	}

	private async act(call: () => Promise<string>): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			this.message.set(await call());
			await this.queries.invalidateQueries({ queryKey: ['rotation'] });
		} catch (err) {
			this.message.set((err as Error).message);
		} finally {
			this.busy.set(false);
			this.pins()?.clear();
		}
	}
}
