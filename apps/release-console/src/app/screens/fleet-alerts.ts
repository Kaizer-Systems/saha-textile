import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { RULE_TROUBLE, rulesBlock } from './alerts-screen';
import { thin } from './fleet-figures';
import { serviceName, upFor } from './fleet-pages';
import { FleetRestart } from './fleet-restart';
import { TROUBLE_STEPS } from './trouble';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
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
	const [environment, server, container] = a.subject.split('/');
	return server ? { environment: environment as string, server, container: container ?? null } : null;
}

/** An alert's card in D2.6's list: its stripe, its words, its state's pill. */
export function alertCard(
	a: Alert,
	now: number,
): { stripe: string; tone: string; pill: string; state: AlertState; sub: string } {
	const state = alertState(a, now);
	const tone = a.level === 'red' ? 'r' : 'a';
	const at = alertPlace(a);
	const subject = at ? (at.container ?? at.server) : a.subject;
	const what = subject.startsWith('saha-textile-') ? serviceName(subject) : subject;
	// A server's alert names its server (its environment for the server itself); this computer's, this Mac.
	const where = at ? (at.container ? at.server : at.environment) : 'this Mac';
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

/** An alert's timeline (D2.6): raised, acknowledged, snoozed until, ended. Newest last. */
export function alertTimeline(a: Alert): { at: string; tone: string; text: string }[] {
	const out = [{ at: a.firedAt, tone: a.level === 'red' ? 'r' : 'a', text: `raised · ${a.detail || a.title}` }];
	if (a.acknowledgedAt) out.push({ at: a.acknowledgedAt, tone: 'v', text: 'acknowledged in the console' });
	if (a.snoozedUntil) out.push({ at: a.snoozedUntil, tone: 'c', text: 'snoozed until this time' });
	if (a.resolvedAt) out.push({ at: a.resolvedAt, tone: 'g', text: 'ended' });
	return out.sort((x, y) => x.at.localeCompare(y.at));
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
			const limit = (await this.api.docker()).stats.find((s) => s.name === a.subject)?.memoryLimitBytes ?? 0;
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
							@if (restartable(a); as name) {
								<span
									class="xbtn w"
									role="button"
									tabindex="0"
									style="justify-content: center; cursor: pointer"
									(click)="restarting.set(name)"
									(keydown.enter)="restarting.set(name)"
								>
									↻ Restart {{ short(name) }} · device check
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
						} @empty {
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
				<span [class]="'xpill ' + c.pill">{{ c.state === 'seen' ? 'SEEN' : c.state.toUpperCase() }}</span>
			</div>
		</ng-template>
		@if (restarting(); as name) {
			<rc-fleet-restart
				[name]="name"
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
	protected readonly restarting = signal<string | null>(null);
	private readonly params = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.get('alert'))), {
		initialValue: null,
	});
	protected readonly view = injectQuery(() => ({
		queryKey: ['local-alerts'],
		queryFn: () => this.api.alerts(),
		refetchInterval: EVERY_MS,
	}));
	private readonly now = computed(() => Date.parse(this.view.data()?.checkedAt ?? '') || Date.now());
	/** Open first, then seen, then the week's ended ones (newest first). */
	protected readonly list = computed(() => {
		const v = this.view.data();
		if (!v) return [];
		const now = this.now();
		const rank = (a: Alert) => ['open', 'seen', 'closed'].indexOf(alertState(a, now));
		return [...v.firing, ...v.recent.slice(0, 8)].sort((a, b) => rank(a) - rank(b));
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
	/** The alert whose page shows: the address's (`?alert=`), else on a desktop the first in the list. */
	protected readonly chosen = computed(() => {
		const want = Number(this.params());
		const hit = this.list().find((a) => a.id === want);
		if (hit) return hit;
		return this.vp.phone() ? null : (this.list()[0] ?? null);
	});
	protected readonly where = computed(() => {
		const env = this.ctx.environments().find((e) => e.cloudId === null);
		return env ? `${env.label} · this Mac` : 'this Mac';
	});
	protected readonly emptyWords = computed(() =>
		this.view.isError() ? 'The console API is not answering.' : 'Nothing here.',
	);

	protected state(a: Alert): AlertState {
		return alertState(a, this.now());
	}
	protected cardOf(a: Alert) {
		return alertCard(a, this.now());
	}
	protected timeline(a: Alert) {
		return alertTimeline(a);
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
		// A server's alert opens its server or container while that server's environment is the one open.
		if (at)
			return at.environment !== this.env.environment()
				? []
				: at.container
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
	/** A container alert's container, which the phone's page can restart (P8). */
	protected restartable(a: Alert): string | null {
		return a.rule === 'container-down' && /^saha-textile-[a-z0-9-]+$/.test(a.subject) ? a.subject : null;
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
