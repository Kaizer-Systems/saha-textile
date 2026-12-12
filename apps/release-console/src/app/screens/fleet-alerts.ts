import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { RULE_TROUBLE, rulesBlock } from './alerts-screen';
import { thin } from './fleet-figures';
import { ownLimit, serviceName, upFor } from './fleet-pages';
import { FleetRestart, checkWord } from './fleet-restart';
import { type Restartable, restartHost } from './server-restart';
import { TROUBLE_STEPS } from './trouble';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { ThisDevice } from '../devices/this-device';
import { type AreaLimit, type AreaMark, KitArea } from '../kit/area';
import { KitBlocks } from '../kit/blocks';
import { KIT_COLOURS } from '../kit/ring';
import { Viewport } from '../kit/viewport';

import type { Alert } from '@saha-textile/release-console-contracts';

const EVERY_MS = 5000;

/** Where an alert stands (D2.6): still open, seen (acknowledged or snoozed), or closed (ended). */
export type AlertState = 'open' | 'seen' | 'closed';
export function alertState(a: Alert, now: number): AlertState {
	if (a.resolvedAt) return 'closed';
	if (a.acknowledgedAt || (a.snoozedUntil && Date.parse(a.snoozedUntil) > now)) return 'seen';
	return 'open';
}

/**
 * Where an alert is: a server agent's alerts name `<environment>/<server>[/<container>]`, this computer's
 * name a container, a key or the Mac itself.
 */
export function alertPlace(a: Alert): { environment: string; server: string; container: string | null } | null {
	// Read as words: every alert of the open environment passes through here (the list follows the top switch).
	const [environment, server, container] = String(a.subject).split('/');
	return server ? { environment: environment as string, server, container: container ?? null } : null;
}

/**
 * Whether an alert shows under an environment (D2.6: the list follows the top switch): a server's alert under the
 * environment it names; an alert about no server (a key expiring, the Mac helper silent, a local run, this Mac's
 * own stack) under every environment, since it is about the console itself (review R3 #2).
 */
export function alertIn(a: Alert, environment: string): boolean {
	const at = alertPlace(a);
	return at ? at.environment === environment : true;
}

/** The rules about the console itself, wherever it runs: their cards say so ("console-wide"). */
const CONSOLE_RULES = new Set<string>(['key-expiring', 'helper-down', 'run-failed']);

/** An alert's card in D2.6's list: its stripe, its words, its state's pill. */
export function alertCard(
	a: Alert,
	now: number,
): { stripe: string; tone: string; pill: string; state: AlertState; sub: string } {
	const state = alertState(a, now);
	const tone = a.level === 'red' ? 'r' : 'a';
	const at = alertPlace(a);
	// Read as words, as alertPlace does: every alert about no server is drawn under every environment now.
	const subject = at ? (at.container ?? at.server) : String(a.subject);
	const what = subject.startsWith('saha-textile-') ? serviceName(subject) : subject;
	// A server's alert names its server (its environment for the server itself); one about the console itself says it
	// is console-wide; this computer's stack, this Mac.
	const where = at
		? at.container
			? at.server
			: at.environment
		: CONSOLE_RULES.has(a.rule)
			? 'console-wide'
			: 'this Mac';
	return {
		state,
		stripe: state === 'open' ? tone : state === 'seen' ? 'g' : 'm',
		tone: state === 'open' ? `t${tone}` : '',
		pill: state === 'open' ? `t${tone}` : state === 'seen' ? 'tg' : 'tm',
		sub:
			state === 'closed'
				? `${what} · ended ${upFor(a.resolvedAt, now)} ago`
				: `${what} · ${where} · ${upFor(a.firedAt, now)}`,
	};
}

/** The figure an alert's chart draws, and the line it fires at: the disk, a container's memory, the errors. */
export function alertMetric(
	a: Alert,
): { kind: 'disk' | 'container' | 'errors'; limit: AreaLimit | null; words: string } | null {
	if (a.rule === 'disk')
		return { kind: 'disk', limit: { at: 85, label: 'alert at 85%' }, words: '% of the start-up disk used' };
	if (a.rule === 'errors-rising')
		return { kind: 'errors', limit: { at: 5, label: 'alert at 5%' }, words: '% of requests answered 5xx' };
	if (a.rule === 'container-down') return { kind: 'container', limit: null, words: '% of its memory limit' };
	// A server's own rules (its agent's history draws them).
	if (a.rule === 'server-disk')
		return { kind: 'disk', limit: { at: 85, label: 'alert at 85%' }, words: '% of its disk used' };
	if (a.rule === 'container-memory')
		return { kind: 'container', limit: { at: 90, label: 'alert at 90%' }, words: '% of its memory limit' };
	if (a.rule === 'container-restarting' || a.rule === 'container-unhealthy')
		return { kind: 'container', limit: null, words: '% of its memory limit' };
	return null;
}

/** How many minutes an alert's chart covers: from half an hour before it was raised until now or its end. */
export function alertSpan(a: Alert, now: number): number {
	const end = a.resolvedAt ? Date.parse(a.resolvedAt) + 10 * 60_000 : now;
	const minutes = Math.ceil((end - (Date.parse(a.firedAt) - 30 * 60_000)) / 60_000);
	return Math.max(30, Math.min(1440, minutes));
}

/** Flags on an alert's chart: raised, seen and ended, each at the reading nearest to it. */
export function alertMarks(a: Alert, times: number[]): AreaMark[] {
	const near = (iso: string) => {
		const t = Date.parse(iso);
		let best = -1;
		times.forEach((x, i) => {
			if (best < 0 || Math.abs(x - t) < Math.abs((times[best] as number) - t)) best = i;
		});
		return best;
	};
	const moments: [string | null, string][] = [
		[a.firedAt, 'raised'],
		[a.acknowledgedAt, 'seen'],
		[a.resolvedAt, 'ended'],
	];
	return moments
		.filter((m): m is [string, string] => !!m[0] && times.length > 1)
		.map(([iso, label]) => ({ at: near(iso), label }))
		.filter((m) => m.at >= 0);
}

/**
 * An alert's timeline (D2.6): raised, pushed, acknowledged, snoozed until, ended. Newest last. The desktop and the
 * phone read the same lines (round-7 brief G-06, G-P2: "pushed to iPhone 16 Pro, MacBook Pro · 2 devices told").
 */
export function alertTimeline(a: Alert): { at: string; tone: string; text: string }[] {
	// Which devices were told.
	const told = (a.deliveries ?? []).filter((d) => d.sentAt !== null);
	const first = told.map((d) => d.sentAt as string).sort()[0];
	const count = `${told.length} device${told.length === 1 ? '' : 's'} told`;
	const out = [{ at: a.firedAt, tone: a.level === 'red' ? 'r' : 'a', text: `raised · ${a.detail || a.title}` }];
	if (first) out.push({ at: first, tone: 'c', text: `pushed to ${told.map((d) => d.device).join(', ')} · ${count}` });
	// Where it was acknowledged and how (D2.6 "acknowledged on iPhone · Face ID"), when the console knows.
	const on = (a.deliveries ?? []).find((d) => d.acknowledgedAt !== null);
	const where = on
		? `acknowledged on ${on.device}${on.method ? ` · ${on.method}` : ''}`
		: 'acknowledged in the console';
	if (a.acknowledgedAt) out.push({ at: a.acknowledgedAt, tone: 'v', text: where });
	if (a.snoozedUntil) out.push({ at: a.snoozedUntil, tone: 'c', text: 'snoozed until this time' });
	if (a.resolvedAt) out.push({ at: a.resolvedAt, tone: 'g', text: 'ended' });
	return out.sort((x, y) => x.at.localeCompare(y.at));
}

/** One device's line in Told (G-06's chip, G-P2's row): what happened there, and its chip's tone and word. */
export interface ToldRow {
	device: string;
	/** G-06's chip: "iPhone 16 Pro · shown · acknowledged". */
	chip: string;
	/** G-P2's row: "acknowledged 08:41 · Face ID", "shown 08:39", "critical only, not sent". */
	meta: string;
	/** G-P2's chip at the row's right. */
	word: string;
	tone: 'g' | 'c' | 'm';
}

/**
 * Told (round-7 brief G-06, G-P2): one line per device the alert concerned, from its deliveries: shown there (and
 * acknowledged there, with how), set to critical alerts only so not sent, or waiting for quiet hours to end.
 */
export function toldRows(a: Alert, clock: (iso: string) => string): ToldRow[] {
	return (a.deliveries ?? []).flatMap((d): ToldRow[] => {
		const shown = d.sentAt !== null ? 'shown' : null;
		if (d.acknowledgedAt !== null) {
			const how = d.method ? ` · ${d.method}` : '';
			return [
				{
					device: d.device,
					chip: [d.device, shown, 'acknowledged'].filter(Boolean).join(' · '),
					meta: `acknowledged ${clock(d.acknowledgedAt)}${how}`,
					word: 'acknowledged',
					tone: 'g',
				},
			];
		}
		if (d.sentAt !== null)
			return [
				{
					device: d.device,
					chip: `${d.device} · shown`,
					meta: `shown ${clock(d.sentAt)}`,
					word: 'shown',
					tone: 'c',
				},
			];
		// Ended or acknowledged before it went out: it never will (review R7 L3), so it no longer waits.
		const over = a.resolvedAt !== null ? 'ended' : a.acknowledgedAt !== null ? 'acknowledged' : null;
		if (d.held !== null && over !== null) {
			const words = `not sent: ${d.held === 'critical-only' ? 'critical only' : 'quiet hours'}, ${over} first`;
			return [{ device: d.device, chip: `${d.device} · ${words}`, meta: words, word: 'not sent', tone: 'm' }];
		}
		if (d.held === 'critical-only')
			return [
				{
					device: d.device,
					chip: `${d.device} · critical only, not sent`,
					meta: 'critical only, not sent',
					word: 'not sent',
					tone: 'm',
				},
			];
		if (d.held === 'quiet-hours')
			return [
				{
					device: d.device,
					chip: `${d.device} · quiet hours, waits`,
					meta: 'quiet hours, waits',
					word: 'waits',
					tone: 'm',
				},
			];
		return [];
	});
}

/** A container's life as Docker tells it: when it last started and stopped, whether out of memory, how often again. */
export interface ContainerLife {
	started: string | null;
	finished: string | null;
	oomKilled: boolean;
	restarts: number;
}

/** The container an alert is about: a server's container alert names it; this computer's, when it is a container. */
export function alertContainer(a: Alert): string | null {
	const at = alertPlace(a);
	if (at) return at.container;
	const name = String(a.subject);
	return a.rule === 'container-down' && name.startsWith('saha-textile-') ? name : null;
}

/** "3 s", "2 min": how long a container was down. */
const downFor = (ms: number) =>
	ms < 120_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`;

/**
 * The container's own life on its alert's timeline (D2.6 "container killed · out of memory · back in 3 s", P8 "killed
 * · back in 3 s"), from a minute before the alert was raised until it ended: its stop, and how soon it was back; or,
 * where Docker gives only its start (a server's agent), that it started again.
 */
export function lifeLines(
	a: Alert,
	life: ContainerLife | null | undefined,
	now: number,
	phone: boolean,
): { at: string; tone: string; text: string }[] {
	if (!life) return [];
	const from = Date.parse(a.firedAt) - 60_000;
	const to = a.resolvedAt ? Date.parse(a.resolvedAt) : now;
	const inside = (iso: string | null): iso is string => !!iso && Date.parse(iso) >= from && Date.parse(iso) <= to;
	const head = phone ? '' : 'container ';
	if (inside(life.finished)) {
		const what = life.oomKilled ? (phone ? 'killed' : 'killed · out of memory') : 'stopped';
		const back =
			life.started && life.started > life.finished
				? ` · back in ${downFor(Date.parse(life.started) - Date.parse(life.finished))}`
				: '';
		return [{ at: life.finished, tone: life.oomKilled ? 'r' : 'a', text: `${head}${what}${back}` }];
	}
	if (life.finished === null && life.restarts && inside(life.started))
		return [
			{
				at: life.started,
				tone: life.oomKilled ? 'r' : 'a',
				text: `${head}started again${life.oomKilled && !phone ? ' · out of memory' : ''}`,
			},
		];
	return [];
}

/**
 * `<rc-alert-line [alert]>`: an alert's own figure over its time (D2.6, P7, P8): the start-up disk,
 * the container's memory against its limit, or the share of requests answered 5xx, with the line it
 * fires at in red and violet flags where it was raised, seen and ended.
 */
@Component({
	selector: 'rc-alert-line',
	imports: [KitArea],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (metric()) {
			<rc-k-area
				[series]="[{ colour: colour(), values: values() }]"
				[height]="height()"
				[max]="100"
				[bare]="bare()"
				[limit]="bare() ? null : (metric()?.limit ?? null)"
				[marks]="bare() ? [] : marks()"
			/>
		}
	`,
})
export class AlertLine {
	private readonly api = inject(ConsoleApi);
	readonly alert = input.required<Alert>();
	readonly height = input(120);
	readonly bare = input(false);
	protected readonly metric = computed(() => alertMetric(this.alert()));
	private readonly minutes = computed(() => alertSpan(this.alert(), Date.now()));
	private readonly read = injectQuery(() => ({
		queryKey: ['alert-line', this.alert().id, this.minutes()],
		queryFn: async (): Promise<[number, number][]> => {
			const m = this.metric() as NonNullable<ReturnType<typeof alertMetric>>;
			const a = this.alert();
			const at = alertPlace(a);
			if (at) return this.fromAgent(m.kind, at);
			if (m.kind === 'errors')
				return (await this.api.requests(this.minutes())).series.map((p) => [p[0], p[2] * 100]);
			if (m.kind === 'disk') {
				const [used, total] = await this.api.history('mac', ['disk_used', 'disk_total'], this.minutes());
				const whole = total?.points.at(-1)?.[1] ?? 0;
				return (used?.points ?? []).map(([t, v]) => [t, whole ? (v / whole) * 100 : 0]);
			}
			const [line] = await this.api.history(`container:${a.subject}`, ['mem'], this.minutes());
			// Its own limit, else the machine's memory (a container with no limit can use all of it).
			const d = await this.api.docker();
			const own = ownLimit(d.stats.find((s) => s.name === a.subject)?.memoryLimitBytes, d.memoryTotal);
			const limit = own ?? d.memoryTotal ?? 0;
			return (line?.points ?? []).map(([t, v]) => [t, limit ? (v / limit) * 100 : 0]);
		},
		refetchInterval: EVERY_MS * 6,
		enabled: this.metric() !== null,
	}));
	/** A server's alert from its agent's history: the disk used of its size, or memory of its limit. */
	private async fromAgent(
		kind: 'disk' | 'container' | 'errors',
		at: { environment: string; server: string; container: string | null },
	): Promise<[number, number][]> {
		const [part, whole] = await this.api.agentHistory(
			at.environment,
			at.server,
			kind === 'disk' ? null : at.container,
			kind === 'disk' ? ['disk_used', 'disk_total'] : ['mem', 'mem_limit'],
			this.minutes(),
		);
		const of = whole?.points.at(-1)?.[1] ?? 0;
		return (part?.points ?? []).map(([t, v]) => [t, of ? (v / of) * 100 : 0]);
	}
	private readonly points = computed(() => this.read.data() ?? []);
	protected readonly values = computed(() =>
		thin(
			this.points().map((p) => p[1]),
			60,
		),
	);
	protected readonly marks = computed(() => {
		const times = this.points().map((p) => p[0]);
		const per = Math.max(1, times.length / 60);
		// Thinned to at most 60 points: a flag's place shrinks with them.
		return alertMarks(this.alert(), times).map((m) => ({ ...m, at: Math.min(59, Math.floor(m.at / per)) }));
	});
	protected readonly colour = computed(() => KIT_COLOURS[this.alert().level === 'red' ? 'r' : 'a'] as string);
}

/**
 * Watch › Alerts (Servers Anywhere brief D2.6; phone P7, P8) for the environment on this computer: the
 * alerts with their severity stripe and state (open, seen, closed), the chosen one's page (its figure
 * with the line it fires at and the moments it was raised and acted on, its timeline, and what the
 * console suggests, linking to the fix), Acknowledge and Snooze 1 h; the rules under them. A server's
 * own alerts come with its agent (C2).
 */
@Component({
	selector: 'rc-fleet-alerts',
	imports: [NgTemplateOutlet, AlertLine, KitBlocks, FleetRestart],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<div style="margin: -6px -18px 0">
				<div
					class="xpb"
					style="zoom: 1.41305"
				>
					@if (chosen(); as a) {
						<span
							class="xback"
							role="link"
							tabindex="0"
							(click)="close()"
							(keydown.enter)="close()"
						>
							‹ Alerts
						</span>
						<h1
							class="xlt"
							style="margin: 0; font-size: 22px"
						>
							{{ a.title }}
						</h1>
						@if (hasLine(a)) {
							<div [class]="panelClass(a)">
								<rc-alert-line
									[alert]="a"
									[height]="90"
								/>
							</div>
						}
						@for (e of timeline(a); track $index) {
							<div class="xev">
								<time>{{ clock(e.at) }}</time>
								<span
									[class]="e.tone === 'a' || e.tone === 'r' ? 'xdot ' + e.tone : 'xdot'"
									[style]="dotStyle(e.tone)"
								></span>
								<span>{{ e.text }}</span>
							</div>
						}
						@if (told(a); as rows) {
							@if (rows.length) {
								<div class="pgh">Told</div>
								<div class="plist">
									@for (t of rows; track $index) {
										<div
											class="li"
											style="grid-template-columns: minmax(0, 1fr) auto"
										>
											<span>
												<span
													class="clamp"
													style="-webkit-line-clamp: 2"
												>
													{{ t.device }}
												</span>
												<small
													class="clamp"
													style="-webkit-line-clamp: 1"
												>
													{{ t.meta }}
												</small>
											</span>
											<span [class]="'chipg ' + t.tone">{{ t.word }}</span>
										</div>
									}
								</div>
							}
						}
						@if (state(a) !== 'closed') {
							<div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">
								<span
									class="xbtn"
									role="button"
									tabindex="0"
									style="justify-content: center; cursor: pointer"
									(click)="snooze(a)"
									(keydown.enter)="snooze(a)"
								>
									{{ snoozeWords(a) }}
								</span>
								<span
									role="button"
									tabindex="0"
									style="justify-content: center; cursor: pointer"
									[class]="a.acknowledgedAt ? 'xbtn' : 'xbtn p'"
									(click)="acknowledge(a)"
									(keydown.enter)="acknowledge(a)"
								>
									{{ a.acknowledgedAt ? 'Seen' : 'Acknowledge' }}
								</span>
							</div>
							@if (restartable(a); as r) {
								<span
									class="xbtn w"
									role="button"
									tabindex="0"
									style="justify-content: center; cursor: pointer"
									(click)="restarting.set(r)"
									(keydown.enter)="restarting.set(r)"
								>
									↻ Restart {{ short(r.name) }} · {{ checkWord() }}
								</span>
							}
						}
					} @else {
						<h1
							class="xlt"
							style="margin: 0"
						>
							Alerts
						</h1>
						<div
							class="xseg"
							role="tablist"
							aria-label="Which alerts"
							style="display: grid; grid-template-columns: repeat(3, 1fr); text-align: center"
						>
							@for (f of filters(); track f.key) {
								<span
									role="tab"
									tabindex="0"
									[class.on]="filter() === f.key"
									[attr.aria-selected]="filter() === f.key"
									(click)="filter.set(f.key)"
									(keydown.enter)="filter.set(f.key)"
								>
									{{ f.label }}
								</span>
							}
						</div>
						@for (a of filtered(); track a.id) {
							<ng-container *ngTemplateOutlet="card; context: { $implicit: a, phone: true }" />
						}
						<!-- P7: the console's news beside the open alerts, each an INFO row. -->
						@for (n of shownNews(); track n.id) {
							<div
								class="xcard"
								role="link"
								tabindex="0"
								style="grid-template-columns: 4px minmax(0, 1fr) auto; cursor: pointer"
								(click)="openNews(n.url)"
								(keydown.enter)="openNews(n.url)"
							>
								<span style="align-self: stretch; border-radius: 2px; background: var(--c)"></span>
								<div>
									<div class="nm">{{ n.title }}</div>
									<div class="sub">{{ n.sub }}</div>
								</div>
								<span class="xpill tc">INFO</span>
							</div>
						}
						@if (!filtered().length && !shownNews().length) {
							<span class="xm tm">{{ emptyWords() }}</span>
						}
					}
				</div>
			</div>
			@if (!chosen() && view.data(); as v) {
				<rc-k-blocks
					icon="tabler/alert-triangle"
					[blocks]="[rules(v)]"
				/>
			}
		} @else {
			<div
				class="xmain"
				style="padding: 0"
			>
				<div class="xrow c12">
					<div class="xp">
						<div class="xh">
							Alerts
							<small>{{ where() }}</small>
						</div>
						@for (a of list(); track a.id) {
							<ng-container *ngTemplateOutlet="card; context: { $implicit: a, phone: false }" />
						} @empty {
							<span class="xm tm">{{ emptyWords() }}</span>
						}
					</div>
					@if (chosen(); as a) {
						<div [class]="panelClass(a)">
							<div class="xh">
								A-{{ a.id }} · {{ a.title }}
								<span class="xsp"></span>
								@if (state(a) !== 'closed') {
									<span
										class="xbtn"
										role="button"
										tabindex="0"
										style="cursor: pointer"
										(click)="snooze(a)"
										(keydown.enter)="snooze(a)"
									>
										{{ snoozeWords(a) }}
									</span>
									@if (!a.acknowledgedAt) {
										<span
											class="xbtn p"
											role="button"
											tabindex="0"
											style="cursor: pointer"
											(click)="acknowledge(a)"
											(keydown.enter)="acknowledge(a)"
										>
											Acknowledge
										</span>
									} @else {
										<span class="xpill tg">SEEN</span>
									}
								} @else {
									<span class="xpill tm">CLOSED</span>
								}
							</div>
							@if (hasLine(a)) {
								<rc-alert-line [alert]="a" />
							}
							<div class="xrow c11">
								<div>
									<div class="xh">Timeline</div>
									@for (e of timeline(a); track $index) {
										<div class="xev">
											<time>{{ clock(e.at) }}</time>
											<span
												[class]="e.tone === 'a' || e.tone === 'r' ? 'xdot ' + e.tone : 'xdot'"
												[style]="dotStyle(e.tone)"
											></span>
											<span>{{ e.text }}</span>
										</div>
									}
									@if (told(a); as rows) {
										@if (rows.length) {
											<div class="xh">Told</div>
											<div
												class="row"
												style="flex-wrap: wrap; gap: 6px"
											>
												@for (t of rows; track $index) {
													<span [class]="'chipg ' + t.tone">{{ t.chip }}</span>
												}
											</div>
										}
									}
								</div>
								<div>
									<div class="xh">What the console suggests</div>
									@for (s of suggestion(a); track $index) {
										<div class="xm">{{ s }}</div>
									}
									<div style="display: flex; gap: 8px; flex-wrap: wrap">
										@for (l of links(a); track l.t) {
											<span
												class="xbtn"
												role="button"
												tabindex="0"
												style="cursor: pointer"
												(click)="go(l.to, l.query)"
												(keydown.enter)="go(l.to, l.query)"
											>
												{{ l.t }}
											</span>
										}
									</div>
								</div>
							</div>
						</div>
					} @else {
						<div class="xp">
							<div class="xh">Nothing to show</div>
							<span class="xm tm">
								Nothing has fired in the last 7 days. The rules below say what the console watches.
							</span>
						</div>
					}
				</div>
			</div>
			@if (view.data(); as v) {
				<rc-k-blocks
					icon="tabler/alert-triangle"
					[blocks]="[rules(v)]"
				/>
			}
		}
		<ng-template
			#card
			let-a
			let-phone="phone"
		>
			@let c = cardOf(a);
			<div
				role="button"
				tabindex="0"
				[class]="c.state === 'open' ? 'xcard hot' : 'xcard'"
				[style]="
					'grid-template-columns: 4px minmax(0, 1fr) auto; cursor: pointer' +
					(phone ? '' : '; padding: 8px') +
					(c.state === 'closed' ? '; opacity: .6' : '')
				"
				[attr.aria-current]="chosen()?.id === a.id ? 'true' : null"
				(click)="pick(a.id)"
				(keydown.enter)="pick(a.id)"
			>
				<span [style]="'align-self: stretch; border-radius: 2px; background: var(--' + c.stripe + ')'"></span>
				<div>
					<div [class]="c.tone ? 'nm ' + c.tone : 'nm'">{{ a.title }}</div>
					<div class="sub">{{ c.sub }}</div>
					@if (phone && c.state === 'open' && hasLine(a)) {
						<div style="margin-top: 4px">
							<rc-alert-line
								[alert]="a"
								[height]="26"
								[bare]="true"
							/>
						</div>
					}
				</div>
				<span [class]="'xpill ' + c.pill">{{ pillWord(c.state, phone) }}</span>
			</div>
		</ng-template>
		@if (restarting(); as r) {
			<rc-fleet-restart
				[name]="r.name"
				[server]="r.server"
				[host]="r.host"
				(closed)="restarting.set(null)"
			/>
		}
	`,
})
export class FleetAlerts {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly env = inject(ConsoleState);
	private readonly router = inject(Router);
	private readonly queries = inject(QueryClient);
	protected readonly vp = inject(Viewport);
	readonly tab = input('firing');
	protected readonly rules = rulesBlock;
	protected readonly short = serviceName;
	protected readonly filter = signal<'open' | 'seen' | 'closed'>('open');
	protected readonly restarting = signal<Restartable | null>(null);
	private readonly device = inject(ThisDevice);
	/** P8's Restart names this device's own check ("↻ Restart worker · Face ID"). */
	protected readonly checkWord = computed(() => checkWord(this.device));
	private readonly params = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.get('alert'))), {
		initialValue: null,
	});
	protected readonly view = injectQuery(() => ({
		queryKey: ['local-alerts'],
		queryFn: () => this.api.alerts(),
		refetchInterval: EVERY_MS,
	}));
	private readonly now = computed(() => Date.parse(this.view.data()?.checkedAt ?? '') || Date.now());
	/** The environment the top switch picks. */
	private readonly here = computed(() => ({ name: this.env.environment() }));
	/** Every alert read: firing, then the week's ended ones. */
	private readonly all = computed(() => {
		const v = this.view.data();
		return v ? [...v.firing, ...v.recent] : [];
	});
	/** The alert the address names (a push's link names no environment), found whatever the top switch says. */
	private readonly wanted = computed(() => {
		const want = Number(this.params());
		return this.all().find((a) => a.id === want) ?? null;
	});
	/** The alert whose environment the switch was last moved to: once per alert, so a later choice of the owner stands. */
	private followed: number | null = null;
	/** The environment's alerts, open first, then seen, then the week's ended ones (newest first). */
	protected readonly list = computed(() => {
		const v = this.view.data();
		if (!v) return [];
		const now = this.now();
		const here = this.here();
		const mine = (a: Alert) => alertIn(a, here.name);
		const rank = (a: Alert) => ['open', 'seen', 'closed'].indexOf(alertState(a, now));
		return [...v.firing.filter(mine), ...v.recent.filter(mine).slice(0, 8)].sort((a, b) => rank(a) - rank(b));
	});
	protected readonly filters = computed(() => {
		const now = this.now();
		const open = this.list().filter((a) => alertState(a, now) === 'open').length;
		return [
			{ key: 'open' as const, label: open ? `Open ${open}` : 'Open' },
			{ key: 'seen' as const, label: 'Seen' },
			{ key: 'closed' as const, label: 'Closed' },
		];
	});
	protected readonly filtered = computed(() =>
		this.list().filter((a) => alertState(a, this.now()) === this.filter()),
	);
	/**
	 * The alert whose page shows: the address's (`?alert=`, a tapped push's), whatever the top switch says, else on a
	 * desktop the first in the list.
	 */
	protected readonly chosen = computed(() => {
		const hit = this.wanted();
		if (hit) return hit;
		return this.vp.phone() ? null : (this.list()[0] ?? null);
	});

	constructor() {
		// A tapped push opens its alert under its own environment: the switch moves there once (when this repository has
		// that environment), and the list then holds it.
		effect(() => {
			const a = this.wanted();
			const at = a ? alertPlace(a) : null;
			if (!a || !at || this.followed === a.id) return;
			this.followed = a.id;
			const has = this.ctx.environments().some((e) => e.name === at.environment);
			if (has && untracked(() => this.env.environment()) !== at.environment)
				untracked(() => this.env.setEnvironment(at.environment));
		});
	}
	/** D2.6's heading names the environment the top switch picks ("Alerts production"). */
	protected readonly where = computed(() => this.here().name);
	/**
	 * The chosen alert's container's life: this Mac's Docker (its last start and stop), or the server's agent (its last
	 * start only).
	 */
	private readonly life = injectQuery(() => ({
		queryKey: ['alert-life', this.chosen()?.id],
		queryFn: async (): Promise<{ id: number; life: ContainerLife | null }> => {
			const a = this.chosen() as Alert;
			const name = alertContainer(a) as string;
			const at = alertPlace(a);
			if (!at) {
				const f = (await this.api.container(name)).facts;
				return {
					id: a.id,
					life: { started: f.started, finished: f.finished, oomKilled: f.oomKilled, restarts: f.restarts },
				};
			}
			const frame = (await this.api.agents(at.environment)).agents.find((x) => x.server === at.server)?.frame;
			const c = frame?.containers.find((x) => x.name === name);
			return {
				id: a.id,
				life: c ? { started: c.startedAt, finished: null, oomKilled: c.oomKilled, restarts: c.restarts } : null,
			};
		},
		refetchInterval: EVERY_MS * 6,
		enabled: !!this.chosen() && alertContainer(this.chosen() as Alert) !== null,
	}));
	/** The console's news (P7's INFO rows), read on the phone only. */
	private readonly inbox = injectQuery(() => ({
		queryKey: ['push-inbox'],
		queryFn: () => this.api.pushInbox(),
		refetchInterval: EVERY_MS * 6,
		enabled: this.vp.phone(),
	}));
	/**
	 * The open environment's news ("Staging deploy finished", "08:14 · A deploy finished"), with news about no one
	 * environment (the weekly accepted warnings), on the Open tab under the open alerts, as P7 draws them.
	 */
	protected readonly shownNews = computed(() => {
		if (this.filter() !== 'open') return [];
		const labels = this.ctx.environments().map((e) => e.label);
		const mine = this.ctx.environments().find((e) => e.name === this.here().name)?.label;
		return (this.inbox.data()?.items ?? [])
			.filter((n) => n.where === mine || !labels.includes(n.where))
			.map((n) => ({
				id: n.id,
				url: n.url,
				title: `${n.where} ${n.what}`,
				sub: `${this.clock(n.at)} · ${n.body.replace(/\.$/, '')}`,
			}));
	});
	protected readonly emptyWords = computed(() =>
		this.view.isError() ? 'The console API is not answering.' : 'Nothing here.',
	);

	/** A card's pill: OPEN, SEEN, and CLOSED (the phone's P7 says DONE). */
	protected pillWord(state: AlertState, phone: boolean): string {
		return state === 'closed' ? (phone ? 'DONE' : 'CLOSED') : state.toUpperCase();
	}
	/** A news row opens where its push would. */
	protected openNews(url: string): void {
		void this.router.navigateByUrl(url);
	}
	protected state(a: Alert): AlertState {
		return alertState(a, this.now());
	}
	protected cardOf(a: Alert) {
		return alertCard(a, this.now());
	}
	/** Its timeline, with the container's own life where the alert is about one (D2.6, P8). */
	protected timeline(a: Alert) {
		const life = this.life.data();
		const lines = life?.id === a.id ? lifeLines(a, life.life, this.now(), this.vp.phone()) : [];
		return [...alertTimeline(a), ...lines].sort((x, y) => x.at.localeCompare(y.at));
	}
	/** Told: what happened on each device (round-7 brief G-06, G-P2). */
	protected told(a: Alert): ToldRow[] {
		return toldRows(a, (iso) => this.clock(iso));
	}
	protected hasLine(a: Alert): boolean {
		return alertMetric(a) !== null;
	}
	/** The page's panel: amber while an amber alert is open, red while a red one is, plain otherwise. */
	protected panelClass(a: Alert): string {
		if (this.state(a) === 'closed') return 'xp';
		return a.level === 'red' ? 'xp crit' : 'xp hot';
	}
	/** What the console suggests: the rule's first two steps from the shared troubleshooting list. */
	protected suggestion(a: Alert): string[] {
		return TROUBLE_STEPS[RULE_TROUBLE[a.rule]].slice(0, 2).map((s) => s.replace(/`/g, ''));
	}
	/** The rule's ways to the fix (D2.6 "links to the fix"). */
	protected links(a: Alert): { t: string; to: string; query: Record<string, string> }[] {
		const c = a.subject;
		const at = alertPlace(a);
		// A server's alert opens its server or container (the list holds the open environment's alerts only).
		if (at)
			return at.container
				? [{ t: 'Open container', to: 'fleet', query: { server: at.server, container: at.container } }]
				: [{ t: `Open ${at.server}`, to: 'fleet', query: { server: at.server } }];
		switch (a.rule) {
			case 'disk':
				return [{ t: 'Open this Mac', to: 'fleet', query: { server: 'mac' } }];
			case 'container-down':
				return [
					{ t: 'Open container', to: 'fleet', query: { server: 'mac', container: c } },
					{ t: 'Open logs', to: 'tail', query: { tab: 'errors', container: c } },
				];
			case 'errors-rising':
				return [
					{ t: 'Open logs', to: 'tail', query: { tab: 'errors' } },
					{ t: 'Open traces', to: 'traces', query: {} },
				];
			case 'run-failed':
				return [{ t: 'Open Live deploy', to: 'deploy', query: { tab: 'local' } }];
			case 'key-expiring':
				return [{ t: 'Open Connections', to: '', query: { tab: 'connections' } }];
			default:
				return [];
		}
	}
	/**
	 * The container P8 can restart: this computer's stopped container, or the container a server's alert names, on its
	 * server through the Deploy workflow (owner, 7 Dec 2026).
	 */
	protected restartable(a: Alert): Restartable | null {
		const at = alertPlace(a);
		if (at)
			return at.container
				? { name: at.container, server: at.server, host: restartHost(at.environment, at.server) }
				: null;
		return a.rule === 'container-down' && /^saha-textile-[a-z0-9-]+$/.test(a.subject)
			? { name: a.subject, server: 'this Mac', host: null }
			: null;
	}
	protected snoozeWords(a: Alert): string {
		return a.snoozedUntil && Date.parse(a.snoozedUntil) > this.now()
			? `Snoozed until ${this.clock(a.snoozedUntil)}`
			: 'Snooze 1 h';
	}

	protected pick(id: number): void {
		void this.router.navigate([], { queryParams: { alert: id }, queryParamsHandling: 'merge' });
	}
	protected close(): void {
		void this.router.navigate([], { queryParams: { alert: null }, queryParamsHandling: 'merge' });
	}
	protected go(to: string, query: Record<string, string>): void {
		const p = this.ctx.projectId();
		const path = to ? ['/p', p, 'r', this.ctx.repoId(), to] : ['/p', p, 'settings'];
		void this.router.navigate(path, { queryParams: query });
	}
	protected async acknowledge(a: Alert): Promise<void> {
		if (a.acknowledgedAt) return;
		await this.api.acknowledgeAlert(a.id);
		await this.queries.invalidateQueries({ queryKey: ['local-alerts'] });
	}
	protected async snooze(a: Alert): Promise<void> {
		await this.api.snoozeAlert(a.id, 60);
		await this.queries.invalidateQueries({ queryKey: ['local-alerts'] });
	}
	protected dotStyle(tone: string): string | null {
		return tone === 'v' || tone === 'c' ? `background:var(--${tone});box-shadow:0 0 10px var(--${tone})` : null;
	}
	protected clock(iso: string): string {
		return new Date(iso).toTimeString().slice(0, 5);
	}
}
