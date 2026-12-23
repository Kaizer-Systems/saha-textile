import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';

import {
	type AgentFrame,
	type LayoutFile,
	resolveScaling,
	serverTargetOf,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { injectServerSource } from './fleet-source';
import { type LbFigure, LbFigures } from './lb-figures';
import { ScaleDialog, type ScaleAsk } from './scale-dialog';
import { type CopiesCard, copiesCards, copiesTag, modeWords, roomOf, roomWords } from './scaling-model';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { Viewport } from '../kit/viewport';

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
 * the workflow cannot change (MongoDB, Redis, Meilisearch, the edge) show why. Dimmed while the agent is silent. On a
 * tablet and a phone (Part 8, picture 2) the cards stand one under another and Scale opens the sheet, which the page
 * draws outside the phone frame (it has the frame's scale of its own).
 */
@Component({
	selector: 'rc-fleet-copies',
	imports: [ScaleDialog, LbFigures],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<!-- Tablet and phone (droplet brief Part 8, picture 2): the same cards, one under another, at the frame's scale. -->
			<div
				style="display: grid; gap: 10px; min-width: 0"
				[style.opacity]="silent() ? '.45' : null"
			>
				<div
					class="row"
					style="justify-content: space-between; align-items: center"
				>
					<span
						class="xpill"
						style="color: var(--a)"
					>
						{{ mode() }}
					</span>
				</div>
				<div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						style="justify-content: center"
						(click)="openScaling('settings')"
						(keydown.enter)="openScaling('settings')"
					>
						Scaling settings
					</span>
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						style="justify-content: center"
						(click)="openScaling('activity')"
						(keydown.enter)="openScaling('activity')"
					>
						Activity
					</span>
				</div>
				<rc-lb-figures
					[phone]="true"
					[figures]="figures()"
				/>
				@for (c of cards(); track c.part) {
					@let pick = picked()[c.part] ?? c.running;
					@let w = room(c, pick);
					<div [class]="c.pill.tone === 'a' ? 'xp hot' : 'xp'">
						<div class="xh">
							{{ c.name }}
							<span class="xsp"></span>
							<span
								class="xpill"
								[style.color]="'var(--' + c.pill.tone + ')'"
							>
								{{ c.pill.text }}
							</span>
						</div>
						<span class="xm tm">{{ c.phone.sub }}</span>
						<dl
							class="xkv"
							style="font-size: 11px; gap: 5px 10px"
						>
							<dt>Running</dt>
							<dd>{{ c.phone.running }}</dd>
							<dt>Standing</dt>
							<dd>{{ c.phone.standing }}</dd>
							@if (c.phone.each; as each) {
								<dt>{{ c.eachLabel }}</dt>
								<dd>{{ each }}</dd>
							}
						</dl>
						<span class="lbl">{{ c.label }} · now {{ c.running }}</span>
						<div
							role="radiogroup"
							class="xseg"
							[attr.aria-label]="c.name + ' copies'"
							[style]="
								'display: grid; grid-template-columns: repeat(' +
								c.options.length +
								', 1fr); text-align: center'
							"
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
									{{ o.phone }}
								</span>
							}
						</div>
						<span class="xm tm">{{ c.reason }}</span>
						@if (c.scalable && (c.part === 'shop' || c.part === 'api' || pick !== c.running)) {
							<div style="display: grid; gap: 6px">
								<div
									style="display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 8px; align-items: center"
								>
									<span class="xm tm">Idle cores</span>
									<span class="xm">
										{{ w.cores }}
										@if (w.coresOk !== null) {
											<span [class]="w.coresOk ? 'tg' : 'tr'">{{ w.coresOk ? '✓' : '✗' }}</span>
										}
									</span>
									<div
										class="xmeter"
										style="grid-column: 1 / -1"
									>
										<i [style.width.%]="coresPct()"></i>
									</div>
								</div>
								<div
									style="display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 8px; align-items: center"
								>
									<span class="xm tm">Free memory</span>
									<span class="xm">
										{{ w.free }}
										@if (w.memOk !== null) {
											<span [class]="w.memOk ? 'tg' : 'tr'">{{ w.memOk ? '✓' : '✗' }}</span>
										}
									</span>
									<div
										class="xmeter"
										style="grid-column: 1 / -1"
									>
										<i [style.width.%]="memPct()"></i>
									</div>
								</div>
							</div>
						}
						@if (c.scalable) {
							@if (pick !== c.running && !silent() && !busy()) {
								<span
									class="xbtn p"
									role="button"
									tabindex="0"
									style="justify-content: center"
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
									style="justify-content: center; opacity: 0.45"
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
						} @else {
							<span class="xm tm">{{ c.hint }}</span>
						}
					</div>
				}
				<span class="xm tm">
					A change starts beside the running copies and waits for each new one to pass its health check before
					Nginx sends it visitors; scaling down lets each copy finish its requests (30 s) first. The server
					refuses a change while a deploy, a move or a restart runs there. Every change is in Governance ›
					Audit and Scaling › Activity.
				</span>
			</div>
		} @else {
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
						A change starts beside the running copies and waits for each new one to pass its health check
						before Nginx sends it visitors; scaling down lets each copy finish its requests (30 s) first.
						The server refuses a change while a deploy, a move or a restart runs there. Every change is in
						Governance › Audit and Scaling › Activity.
					</span>
				</div>
			</div>
			@if (asking(); as a) {
				<rc-scale-dialog
					[ask]="a"
					(closed)="asking.set(null)"
				/>
			}
		}
	`,
})
export class FleetCopies {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	/** The environment on a server, the server, and its agent's latest frame. */
	readonly environment = input.required<string>();
	readonly server = input.required<string>();
	readonly frame = input.required<AgentFrame>();
	readonly silent = input(false);
	/** On a tablet and a phone: the scale asked for, for the page to open its sheet. */
	readonly asked = output<ScaleAsk>();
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
	/** The phone's three figures: idle cores, free memory and the parts on the server. */
	protected readonly figures = computed<LbFigure[]>(() => {
		const r = this.roomNow();
		return [
			{ label: 'idle cores', value: r.idle === null ? '—' : String(r.idle), sub: '', tone: 'c' },
			{ label: 'free GB', value: r.freeMb === null ? '—' : (r.freeMb / 1024).toFixed(1), sub: '', tone: 'c' },
			{ label: 'parts', value: String(this.cards().length), sub: '', tone: 'v' },
		];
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
		const ask: ScaleAsk = {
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
		};
		if (this.vp.phone()) this.asked.emit(ask);
		else this.asking.set(ask);
	}
	protected openScaling(tab: 'settings' | 'activity'): void {
		void this.router.navigate(['/p', this.ctx.projectId() as string, 'r', this.ctx.repoId() as string, 'scaling'], {
			queryParams: { tab },
		});
	}
}

/**
 * The Copies page on a tablet and a phone (Part 8, picture 2), opened from the Copies card on the server's page
 * (`?server=…&list=copies`): the way back to the server, its title and tags, the panel's cards, and the Scale sheet over
 * them. Copies come with the server's agent; before it sends the page says so.
 */
@Component({
	selector: 'rc-fleet-copies-page',
	imports: [FleetCopies, ScaleDialog],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<!-- The approved pictures draw a 276-pixel phone at 1.41305 times: so does the page (as Fleet). -->
		<div style="margin: -6px -18px 0">
			<div
				class="xpb"
				style="zoom: 1.41305"
			>
				<span
					class="xback"
					role="link"
					tabindex="0"
					(click)="back.emit()"
					(keydown.enter)="back.emit()"
				>
					‹ {{ agent()?.name ?? server() }}
				</span>
				<h1
					class="xlt"
					style="margin: 0"
				>
					Copies
				</h1>
				@if (environment(); as env) {
					<div class="xtags">
						<span class="xtag c">{{ env }}</span>
						@if (tag(); as t) {
							<span class="xtag">{{ t }}</span>
						}
					</div>
					@if (agent(); as a) {
						<rc-fleet-copies
							[environment]="env"
							[server]="a.name"
							[frame]="a.frame"
							[silent]="a.silent"
							(asked)="asking.set($event)"
						/>
					} @else {
						<div class="xp">
							<span class="xm tm">
								The copies on {{ server() }} come with its agent: it has not sent yet.
							</span>
						</div>
					}
				} @else {
					<div class="xp">
						<span class="xm tm">Copies run on an environment on a server: pick Staging or Production.</span>
					</div>
				}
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
export class FleetCopiesPage {
	readonly server = input.required<string>();
	readonly back = output();
	private readonly source = injectServerSource();
	protected readonly environment = this.source.server;
	/** The server the address names (`mac`: the environment's first that has sent). */
	protected readonly agent = computed(() => this.source.lookup(this.server()) ?? this.source.servers()[0] ?? null);
	protected readonly tag = computed(() => {
		const a = this.agent();
		return a ? copiesTag(copiesCards(a.frame, layoutOr(this.environment() as string, null))) : null;
	});
	protected readonly asking = signal<ScaleAsk | null>(null);
}
