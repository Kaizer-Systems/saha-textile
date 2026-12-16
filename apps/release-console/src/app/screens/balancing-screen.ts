import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { type FleetFigure, requestFigures } from './fleet-figures';
import { environmentNamed, injectServerSource } from './fleet-source';
import { FleetWatch, injectWatchMode } from './fleet-watch';
import { type LbChange, LbChangeDialog } from './lb-change-dialog';
import { LbCopies } from './lb-copies';
import { type LbLines, copiesFigures, overviewFigures, rotationFigures } from './lb-figures-of';
import { type LbBehind, type LbCopy, type LbModel, type LbServer, balancingModel, localModel } from './lb-model';
import { LbOverview } from './lb-overview';
import { LbRotation } from './lb-rotation';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { Viewport } from '../kit/viewport';

import type { RequestsView } from '@saha-textile/release-console-contracts';

export type BalancingTab = 'overview' | 'servers' | 'copies';
const TABS: { key: BalancingTab; label: string }[] = [
	{ key: 'overview', label: 'Overview' },
	{ key: 'servers', label: 'Servers' },
	{ key: 'copies', label: 'Copies' },
];
const EVERY_MS = 5000;
/** How many readings the heartbeat bars keep. */
const BEATS = 40;

/** The last hour's lines of the edge's figures (Fleet's own requests reading). */
export function linesOf(view: RequestsView | null | undefined): LbLines {
	const [requests, p95, errors] = requestFigures(view) as [FleetFigure, FleetFigure, FleetFigure];
	return { requests: requests.line, p95: p95.line, errors: errors.line };
}

/** The model's server-out and copies-out readings for the heartbeat bars: all in rotation, all copies in, all behind ok. */
export function readingOf(m: LbModel): { rotation: boolean; copies: boolean; behind: boolean } {
	const pub = m.servers.filter((s) => s.names.length);
	return {
		rotation: pub.every((s) => s.rotation === 'in' || s.rotation === null),
		copies: m.copies.every((c) => c.state === 'in'),
		behind: m.behind.every((b) => b.healthy !== false),
	};
}

/** The amber line of dialog 2: which server would be the only one left taking visitors, and who else is out. */
export function onlyLeftWords(m: LbModel, server: string): string | null {
	const s = m.servers.find((x) => x.name === server);
	if (!s) return null;
	const left = new Set<string>();
	for (const p of s.names) for (const h of m.holders[p]) if (h !== server) left.add(h);
	if (left.size !== 1) return null;
	const only = [...left][0] as string;
	const others = m.servers.filter(
		(x) => x.name !== server && x.name !== only && (x.rotation === 'out-auto' || x.rotation === 'out-you'),
	);
	return `Afterwards only ${only} takes visitors${others.length ? `: ${others.map((o) => o.name).join(', ')} ${others.length === 1 ? 'is' : 'are'} out too` : ''}.`;
}

/**
 * Run › Load balancing (droplet brief Part 6 and Part 7, R5-A): the Release Console's own load balancing section, drawn
 * with Fleet's pieces. Overview (both steps on one map), Servers (Cloudflare's part, the same component as Edge ›
 * Cloudflare › Server rotation) and Copies (Nginx's part, and what sits behind it), on every environment: a server's
 * from its layout, Cloudflare's records and its agents' frames, Local from this Mac's Docker (Q7). Take out and Put back
 * open dialogs 1 and 2.
 */
@Component({
	selector: 'rc-balancing-screen',
	imports: [NgTemplateOutlet, FleetWatch, LbOverview, LbRotation, LbCopies, LbChangeDialog],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<!-- The approved pictures draw a 276-pixel phone at 1.41305 times: so does the page (as Fleet). -->
			<div style="margin: -6px -18px 0">
				<div
					class="xpb"
					style="zoom: 1.41305"
				>
					<h1
						class="xlt"
						style="margin: 0"
					>
						Load balancing
					</h1>
					<div
						role="tablist"
						aria-label="Environment"
						class="xseg"
						[style]="
							'display: grid; grid-template-columns: repeat(' +
							envs().length +
							', 1fr); text-align: center'
						"
					>
						@for (e of envs(); track e.name) {
							<span
								role="tab"
								tabindex="0"
								[class.on]="state.environment() === e.name"
								[attr.aria-selected]="state.environment() === e.name"
								(click)="state.setEnvironment(e.name)"
								(keydown.enter)="state.setEnvironment(e.name)"
							>
								{{ e.label === 'Production' ? 'Prod' : e.label }}
							</span>
						}
					</div>
					<ng-container *ngTemplateOutlet="tabsSeg; context: { $implicit: true }" />
					<div
						class="row"
						style="justify-content: space-between; align-items: center"
					>
						<rc-fleet-watch [mode]="watch" />
						<span [class]="pill() === 'live' ? 'xlive' : pill() === 'silent' ? 'xpill tr' : 'xpill tm'">
							{{ pill() === 'live' ? 'LIVE' : pill() === 'silent' ? 'SILENT' : '—' }}
						</span>
					</div>
					<ng-container *ngTemplateOutlet="body; context: { $implicit: true }" />
				</div>
			</div>
		} @else {
			<div
				class="xmain"
				style="padding: 0"
			>
				<div class="xtop">
					<h1
						class="xtitle"
						style="margin: 0"
					>
						Load balancing
						<small>{{ where() }}</small>
					</h1>
					<span class="xsp"></span>
					<ng-container *ngTemplateOutlet="tabsSeg; context: { $implicit: false }" />
					<rc-fleet-watch [mode]="watch" />
					<span [class]="pill() === 'live' ? 'xlive' : pill() === 'silent' ? 'xpill tr' : 'xpill tm'">
						{{ pill() === 'live' ? 'LIVE · ' + every() : pill() === 'silent' ? 'SILENT' : '—' }}
					</span>
				</div>
				<ng-container *ngTemplateOutlet="body; context: { $implicit: false }" />
			</div>
		}
		<ng-template
			#tabsSeg
			let-phone
		>
			<span
				role="tablist"
				aria-label="Load balancing"
				[class]="phone ? 'xseg' : 'xseg js'"
				[style]="phone ? 'display: grid; grid-template-columns: repeat(3, 1fr); text-align: center' : null"
			>
				@for (t of tabs; track t.key) {
					<span
						role="tab"
						tabindex="0"
						[class.on]="t.key === tabKey()"
						[attr.aria-selected]="t.key === tabKey()"
						(click)="openTab(t.key)"
						(keydown.enter)="openTab(t.key)"
					>
						{{ t.label }}
					</span>
				}
			</span>
		</ng-template>
		<ng-template
			#body
			let-phone
		>
			@if (phone) {
				<span class="xm tm">{{ model()?.placement ?? '' }}</span>
			}
			@if (model(); as m) {
				@switch (tabKey()) {
					@case ('servers') {
						<rc-lb-rotation
							[model]="m"
							[figures]="serverFigures()"
							[phone]="phone"
							[now]="now()"
							(out)="serverChange($event, 'out')"
							(back)="serverChange($event, 'in')"
							(openServer)="openServer($event)"
							(openLogs)="openLogs($event)"
							(openCopies)="openTab('copies')"
						/>
					}
					@case ('copies') {
						<rc-lb-copies
							[model]="m"
							[figures]="copyFigures()"
							[server]="serverFilter()"
							[phone]="phone"
							[now]="now()"
							(pick)="pickServer($event)"
							(more)="openTab('copies')"
							(out)="copyChange($event, 'out')"
							(back)="copyChange($event, 'in')"
							(behindTake)="copyChange($event, 'out')"
							(behindBack)="copyChange($event, 'in')"
						/>
					}
					@default {
						<rc-lb-overview
							[model]="m"
							[figures]="overviewFigures()"
							[phone]="phone"
							[now]="now()"
							(openTab)="openTab($event)"
						/>
					}
				}
			} @else {
				<div class="xp">
					<span class="xm tm">{{ waitingWords() }}</span>
				</div>
			}
		</ng-template>
		@if (dialog(); as d) {
			<rc-lb-change-dialog
				[change]="d"
				(closed)="dialog.set(null)"
			/>
		}
	`,
})
export class BalancingScreen {
	private readonly api = inject(ConsoleApi);
	private readonly router = inject(Router);
	protected readonly ctx = inject(ConsoleContext);
	protected readonly state = inject(ConsoleState);
	protected readonly vp = inject(Viewport);
	readonly tab = input<string>('overview');
	protected readonly tabs = TABS;
	protected readonly watch = injectWatchMode();
	protected readonly dialog = signal<LbChange | null>(null);
	protected readonly now = signal(Date.now());
	private readonly source = injectServerSource();
	protected readonly onServer = this.source.server;
	protected readonly tabKey = computed<BalancingTab>(() => TABS.find((t) => t.key === this.tab())?.key ?? 'overview');
	private readonly query = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.get('server'))), {
		initialValue: null,
	});
	/** The Copies tab's server filter (`&server=`), when it names a server of the environment. */
	protected readonly serverFilter = computed(() => {
		const s = this.query();
		return s && this.model()?.servers.some((x) => x.name === s) ? s : null;
	});
	protected readonly envs = computed(() => this.ctx.environments());

	private readonly view = injectQuery(() => ({
		queryKey: ['balancing', this.ctx.projectId(), this.ctx.repoId(), this.onServer()],
		queryFn: () =>
			this.api.balancing(this.ctx.projectId() as string, this.ctx.repoId() as string, this.onServer() as string),
		refetchInterval: 30_000,
		enabled: this.onServer() !== null && !!this.ctx.projectId(),
	}));
	private readonly localDocker = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null,
	}));
	private readonly requests = injectQuery(() => ({
		queryKey: ['fleet-requests', this.onServer(), 60],
		queryFn: () => {
			const env = this.onServer();
			return env === null ? this.api.requests(60) : this.api.agentRequests(env, 60);
		},
		refetchInterval: EVERY_MS,
		enabled: this.onServer() === null || this.source.seen().length > 0,
	}));

	protected readonly model = computed<LbModel | null>(() => {
		if (this.onServer() === null) return localModel(this.localDocker.data() ?? null);
		const answer = this.view.data();
		if (answer?.state !== 'ok') return null;
		return balancingModel(
			answer.data,
			this.source.seen().map((a) => ({ name: a.server, frame: a.frame, silent: a.silent })),
		);
	});
	protected readonly waitingWords = computed(() => {
		const answer = this.view.data();
		if (answer && answer.state !== 'ok') return answer.message;
		return 'Reading the layout, the servers and Cloudflare’s records…';
	});
	private readonly lines = computed<LbLines>(() => linesOf(this.requests.data()));
	/** The heartbeat bars' readings, one per new model, the newest last. */
	private readonly readings = signal<{ rotation: boolean[]; copies: boolean[]; behind: boolean[] }>({
		rotation: [],
		copies: [],
		behind: [],
	});
	protected readonly overviewFigures = computed(() => {
		const m = this.model() as LbModel;
		return overviewFigures(m, this.lines(), this.readings());
	});
	protected readonly serverFigures = computed(() =>
		rotationFigures(this.model() as LbModel, this.lines(), this.readings()),
	);
	protected readonly copyFigures = computed(() =>
		copiesFigures(this.model() as LbModel, this.lines(), this.readings()),
	);
	protected readonly pill = computed(() => {
		if (this.onServer() === null) return this.localDocker.isError() ? 'off' : 'live';
		const seen = this.source.seen();
		if (seen.some((a) => a.lastAt !== null && !a.silent)) return 'live';
		return seen.some((a) => a.silent) ? 'silent' : 'off';
	});
	protected readonly every = computed(() =>
		this.onServer() === null ? '5 s' : `${(this.source.everyMs() as number) / 1000} s`,
	);
	/** "Saha Textile · Production · one server, several copies" under the title. */
	protected readonly where = computed(() => {
		const env = environmentNamed(this.ctx.environments(), this.state.environment());
		return [this.ctx.project()?.name, env?.label, this.model()?.placement].filter(Boolean).join(' · ');
	});

	constructor() {
		effect(() => {
			const m = this.model();
			if (!m) return;
			const r = readingOf(m);
			untracked(() =>
				this.readings.update((x) => ({
					rotation: [...x.rotation, r.rotation].slice(-BEATS),
					copies: [...x.copies, r.copies].slice(-BEATS),
					behind: [...x.behind, r.behind].slice(-BEATS),
				})),
			);
			this.now.set(Date.now());
		});
	}

	protected openTab(key: BalancingTab): void {
		void this.router.navigate([], { queryParams: { tab: key }, queryParamsHandling: 'merge' });
	}
	protected pickServer(server: string | null): void {
		void this.router.navigate([], { queryParams: { server }, queryParamsHandling: 'merge' });
	}
	/** Opens another screen of this repository (Fleet's server page, Live logs). */
	private open(screen: string, queryParams: Record<string, string>): void {
		void this.router.navigate(['/p', this.ctx.projectId() as string, 'r', this.ctx.repoId() as string, screen], {
			queryParams,
		});
	}
	protected openServer(server: string): void {
		this.open('fleet', { server });
	}
	protected openLogs(server: string): void {
		this.open('tail', { server });
	}
	// Local's buttons are dimmed (Only on an environment that runs on a server): these run on a server's environment.
	protected copyChange(c: LbCopy | LbBehind, direction: 'out' | 'in'): void {
		this.dialog.set({
			kind: 'copy',
			direction,
			environment: this.onServer() as string,
			server: c.server,
			copy: c.full,
		});
	}
	protected serverChange(s: LbServer, direction: 'out' | 'in'): void {
		const env = this.onServer() as string;
		const m = this.model() as LbModel;
		this.dialog.set({
			kind: 'server',
			direction,
			environment: env,
			server: s.name,
			warn: direction === 'out' ? onlyLeftWords(m, s.name) : null,
		});
	}
}
