import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';

import {
	type AgentFrame,
	type LayoutFile,
	resolveScaling,
	serverTargetOf,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { ScaleDialog, type ScaleAsk } from './scale-dialog';
import { type CopiesCard, copiesCards, modeWords, roomOf, roomWords } from './scaling-model';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';

/** The layout to read when the environment's own cannot be read: its one server, the defaults (no copies written). */
export function layoutOr(
	environment: string,
	answer: LayoutFile | null,
): Pick<LayoutFile, 'environment' | 'copies' | 'scaling'> {
	return (
		answer ?? { environment: serverTargetOf(environment) ?? 'production', copies: undefined, scaling: undefined }
	);
}

/**
 * The Copies panel on Fleet › the server (droplet brief round 2, picture 2; SC3–SC5): every long-running part on this
 * server, each with its standing count from the layout, what one copy takes, the copies picker, the room check and
 * "Scale shop to 3 · PIN", which starts the GitHub Scale workflow and follows and approves it like Restart. The parts
 * the workflow cannot change (MongoDB, Redis, Meilisearch, the edge) show why. Dimmed while the agent is silent.
 */
@Component({
	selector: 'rc-fleet-copies',
	imports: [ScaleDialog],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="xp"
			[style.opacity]="silent() ? '.45' : null"
		>
			<div class="xh">
				Copies
				<small>every part on {{ server() }} · standing count from copies: in {{ file() }}</small>
				<span class="xsp"></span>
				<span
					class="xpill"
					style="color: var(--a)"
				>
					{{ mode() }}
				</span>
				<span
					class="xbtn"
					role="button"
					tabindex="0"
					(click)="openScaling('settings')"
					(keydown.enter)="openScaling('settings')"
				>
					Scaling settings
				</span>
				<span
					class="xbtn"
					role="button"
					tabindex="0"
					(click)="openScaling('activity')"
					(keydown.enter)="openScaling('activity')"
				>
					Activity
				</span>
			</div>
			<div class="xrow c3">
				@for (c of cards(); track c.part) {
					@let pick = picked()[c.part] ?? c.running;
					@let w = room(c, pick);
					<div [class]="c.pill.tone === 'a' ? 'xp hot' : 'xp'">
						<div class="xh">
							{{ c.name }}
							<small>{{ c.sub }}</small>
							<span class="xsp"></span>
							<span
								class="xpill"
								[style.color]="'var(--' + c.pill.tone + ')'"
							>
								{{ c.pill.text }}
							</span>
						</div>
						<dl
							class="xkv"
							style="font-size: 12px; gap: 6px 14px"
						>
							<dt>Running</dt>
							<dd>{{ c.runningWords }}</dd>
							<dt>Standing</dt>
							<dd>{{ c.standingWords }}</dd>
							<dt>{{ c.eachLabel }}</dt>
							<dd>{{ c.eachWords }}</dd>
						</dl>
						<div
							class="row"
							style="gap: 12px; flex-wrap: wrap"
						>
							<span class="lbl">{{ c.label }}</span>
							<span
								class="xseg"
								role="radiogroup"
								[attr.aria-label]="c.name + ' copies'"
							>
								@for (o of c.options; track o.n) {
									<span
										role="radio"
										[attr.tabindex]="o.refusal ? null : 0"
										[class.on]="o.n === pick"
										[attr.aria-checked]="o.n === pick"
										[attr.aria-disabled]="!!o.refusal"
										[style.opacity]="o.refusal ? '.38' : null"
										[attr.title]="o.refusal"
										(click)="choose(c, o.n, o.refusal)"
										(keydown.enter)="choose(c, o.n, o.refusal)"
									>
										{{ o.label }}
									</span>
								}
							</span>
							<span class="xm tm">{{ c.reason }}</span>
						</div>
						<div
							style="display: grid; grid-template-columns: 120px minmax(0, 1fr) auto; gap: 6px 10px; align-items: center"
						>
							<span class="xm tm">Idle cores</span>
							<div class="xmeter"><i [style.width.%]="coresPct()"></i></div>
							<span class="xm">
								{{ w.cores }}
								@if (w.coresOk !== null) {
									<span [class]="w.coresOk ? 'tg' : 'tr'">{{ w.coresOk ? '✓' : '✗' }}</span>
								}
							</span>
							<span class="xm tm">Free memory</span>
							<div class="xmeter"><i [style.width.%]="memPct()"></i></div>
							<span class="xm">
								{{ w.free }}
								@if (w.memOk !== null) {
									<span [class]="w.memOk ? 'tg' : 'tr'">{{ w.memOk ? '✓' : '✗' }}</span>
								}
							</span>
						</div>
						<div class="row">
							@if (c.scalable && pick !== c.running && !silent() && !busy()) {
								<span
									class="xbtn p"
									role="button"
									tabindex="0"
									(click)="scale(c, pick)"
									(keydown.enter)="scale(c, pick)"
								>
									Scale {{ c.name }} to {{ pick }} · PIN
								</span>
								<span class="xm tm">GitHub › Scale on {{ branch() }} · {{ approval() }}</span>
							} @else {
								<span
									class="xbtn"
									role="button"
									style="opacity: 0.45"
									aria-disabled="true"
								>
									{{
										silent()
											? 'Agent silent'
											: busy() && pick !== c.running
												? 'Waiting for the server'
												: 'No change'
									}}
								</span>
								<span class="xm tm">
									{{
										busy() && pick !== c.running
											? 'A deploy, a move or a restart holds the server'
											: c.hint
									}}
								</span>
							}
						</div>
					</div>
				}
				<span
					class="xm tm"
					style="align-self: end"
				>
					A change starts beside the running copies and waits for each new one to pass its health check before
					Nginx sends it visitors; scaling down lets each copy finish its requests (30 s) first. The server
					refuses a change while a deploy, a move or a restart runs there. Every change is in Governance ›
					Audit and Scaling › Activity.
				</span>
			</div>
		</div>
		@if (asking(); as a) {
			<rc-scale-dialog
				[ask]="a"
				(closed)="asking.set(null)"
			/>
		}
	`,
})
export class FleetCopies {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	/** The environment on a server, the server, and its agent's latest frame. */
	readonly environment = input.required<string>();
	readonly server = input.required<string>();
	readonly frame = input.required<AgentFrame>();
	readonly silent = input(false);
	protected readonly picked = signal<Record<string, number>>({});
	protected readonly asking = signal<ScaleAsk | null>(null);
	private readonly view = injectQuery(() => ({
		queryKey: ['scaling', this.ctx.projectId(), this.ctx.repoId(), this.environment()],
		queryFn: () =>
			this.api.scaling(this.ctx.projectId() as string, this.ctx.repoId() as string, this.environment()),
		staleTime: 60_000,
	}));
	private readonly answer = computed(() => {
		const a = this.view.data();
		return a?.state === 'ok' ? a.data : null;
	});
	protected readonly layout = computed(() => layoutOr(this.environment(), this.answer()?.layout ?? null));
	protected readonly file = computed(
		() => this.answer()?.file ?? `docker/production/layouts/${this.layout().environment}.yaml`,
	);
	protected readonly branch = computed(() => this.answer()?.branch ?? 'its branch');
	protected readonly cards = computed(() => copiesCards(this.frame(), this.layout()));
	protected readonly mode = computed(() => modeWords(this.layout()));
	private readonly roomNow = computed(() => roomOf(this.frame()));
	protected readonly busy = computed(() => this.frame().scaler?.busy === true);
	protected readonly coresPct = computed(() => {
		const r = this.roomNow();
		return r.idle === null || !r.cores ? 0 : Math.round((r.idle / r.cores) * 100);
	});
	protected readonly memPct = computed(() => {
		const r = this.roomNow();
		return r.freeMb === null || !r.totalMb ? 0 : Math.round((r.freeMb / r.totalMb) * 100);
	});
	protected readonly approval = computed(() =>
		/prod/i.test(this.environment()) ? 'production waits for your approval' : 'it goes ahead after your check',
	);

	protected room(c: CopiesCard, pick: number) {
		return roomWords(c, pick, this.roomNow(), resolveScaling(this.layout()).guards);
	}
	protected choose(c: CopiesCard, n: number, refusal: string | null): void {
		if (refusal) return;
		this.picked.update((p) => ({ ...p, [c.part]: n }));
	}
	protected scale(c: CopiesCard, copies: number): void {
		const others = this.cards()
			.filter((x) => x.scalable && x.part !== c.part)
			.map((x) => `${x.name} ${x.running}`);
		this.asking.set({
			environment: this.environment(),
			server: this.server(),
			part: c.part as ScaleAsk['part'],
			from: c.running,
			copies,
			branch: this.branch(),
			room: this.roomNow(),
			eachMb: c.eachMb,
			others,
			guards: resolveScaling(this.layout()).guards,
		});
	}
	protected openScaling(tab: 'settings' | 'activity'): void {
		void this.router.navigate(['/p', this.ctx.projectId() as string, 'r', this.ctx.repoId() as string, 'scaling'], {
			queryParams: { tab },
		});
	}
}
