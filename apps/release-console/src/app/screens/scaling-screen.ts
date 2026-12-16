import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Router } from '@angular/router';

import {
	type LayoutFile,
	type ResolvedScaling,
	type ScalingActivityRow,
	layoutScalingSchema,
	resolveScaling,
	scalingBlockOf,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { layoutOr } from './fleet-copies';
import { injectServerSource } from './fleet-source';
import { type LbFigure, LbFigures } from './lb-figures';
import { copiesSteps, flagsOf, scalingChartSvg } from './scaling-chart';
import { clockOf, copiesCards, copiesTag, mbWords, moreFits, roomOf, spanWords, whenWords } from './scaling-model';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { KitDialog } from '../kit/dialog';
import { Viewport } from '../kit/viewport';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

export type ScalingTab = 'settings' | 'activity';
const FILTERS = ['All', 'Changes', 'Watch only', 'Refused'] as const;
type Filter = (typeof FILTERS)[number];
const KIND_OF: Record<Filter, ScalingActivityRow['kind'] | null> = {
	All: null,
	Changes: 'change',
	'Watch only': 'watch',
	Refused: 'refused',
};
const WINDOW_MS = 5 * 3_600_000;
const MODES = [
	['off', 'Off'],
	['watch', 'Watch only'],
	['on', 'On'],
] as const;
const WEEK_MS = 7 * 86_400_000;

/** A setting of the draft by its dotted path (`parts.shop.up.p95Ms`). */
export function readPath(s: ResolvedScaling, path: string): string | number {
	return path.split('.').reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], s) as string | number;
}
/** The draft with one setting changed: a whole number where the setting is one, else the words given. */
export function writePath(s: ResolvedScaling, path: string, value: string): ResolvedScaling {
	const next = structuredClone(s);
	const keys = path.split('.');
	const last = keys.pop() as string;
	const at = keys.reduce<Record<string, unknown>>((o, key) => o[key] as Record<string, unknown>, next as never);
	at[last] = typeof at[last] === 'number' ? (/^\d+$/.test(value.trim()) ? Number(value) : Number.NaN) : value;
	return next;
}

/**
 * Run › Servers › Scaling (droplet brief Part 1, pictures 4 and 5): Settings, the layout file's `scaling:` block as a
 * form (Off / Watch only / On, copies per part and their lines, signals, timing, quiet hours, sale events, alerts),
 * saved as a pull request like Save layout; and Activity, the shop's p95 and copies over the evening with a flag for
 * each change and decision, and every change and decision, newest first, kept 90 days.
 */
@Component({
	selector: 'rc-scaling-screen',
	imports: [NgTemplateOutlet, KitDialog, PinBoxes, CloudWaitView, LbFigures],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	templateUrl: './scaling-screen.html',
})
export class ScalingScreen {
	private readonly api = inject(ConsoleApi);
	private readonly router = inject(Router);
	private readonly sanitizer = inject(DomSanitizer);
	protected readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	protected readonly state = inject(ConsoleState);
	/** The phone's environment switch (Part 8, picture 4), as Load balancing's. */
	protected readonly envs = computed(() => this.ctx.environments());
	protected readonly modes = MODES;
	readonly tab = input<string>('settings');
	protected readonly filters = FILTERS;
	protected readonly filter = signal<Filter>('All');
	protected readonly tabKey = computed<ScalingTab>(() => (this.tab() === 'activity' ? 'activity' : 'settings'));
	private readonly source = injectServerSource();
	protected readonly env = this.source.server;
	protected readonly frame = this.source.agent;
	private readonly view = injectQuery(() => ({
		queryKey: ['scaling', this.ctx.projectId(), this.ctx.repoId(), this.env()],
		queryFn: () =>
			this.api.scaling(this.ctx.projectId() as string, this.ctx.repoId() as string, this.env() as string),
		enabled: this.env() !== null,
		staleTime: 60_000,
	}));
	private readonly activity = injectQuery(() => ({
		queryKey: ['scaling-activity', this.ctx.projectId(), this.ctx.repoId(), this.env()],
		queryFn: () =>
			this.api.scalingActivity(this.ctx.projectId() as string, this.ctx.repoId() as string, this.env() as string),
		enabled: this.env() !== null && this.tabKey() === 'activity',
		refetchInterval: 30_000,
	}));
	private readonly requests = injectQuery(() => ({
		queryKey: ['fleet-requests', this.env(), 300],
		queryFn: () => this.api.agentRequests(this.env() as string, 300),
		enabled: this.env() !== null && this.tabKey() === 'activity',
		refetchInterval: 30_000,
	}));
	protected readonly answer = computed(() => {
		const a = this.view.data();
		return a?.state === 'ok' ? a.data : null;
	});
	protected readonly message = computed(() => {
		if (this.env() === null) return 'Scaling runs on an environment on a server: pick Staging or Production.';
		const a = this.view.data();
		return a && a.state !== 'ok' ? a.message : null;
	});
	protected readonly layout = computed(() => layoutOr(this.env() ?? 'production', this.answer()?.layout ?? null));
	private readonly resolved = computed(() => resolveScaling(this.layout()));
	/** The form's settings: the layout's until changed here. */
	protected readonly draft = signal<ResolvedScaling | null>(null);
	protected readonly current = computed(() => this.draft() ?? this.resolved());
	/** The block the file would write, and whether the deploy's own rules take it. */
	protected readonly block = computed(() => scalingBlockOf(this.current(), this.layout()));
	protected readonly valid = computed(() => layoutScalingSchema.safeParse(this.block() ?? {}).success);
	protected readonly changed = computed(() => JSON.stringify(this.current()) !== JSON.stringify(this.resolved()));
	protected readonly saving = signal(false);
	protected readonly pin = signal('');
	protected readonly said = signal('');
	protected readonly done = signal<{ message: string; url: string | null } | null>(null);
	protected readonly wait = injectCloudWait(() =>
		this.saving()
			? {
					method: 'POST',
					path: `/api/projects/${this.ctx.projectId() as string}/repos/${this.ctx.repoId() as string}/layout/${this.env() as string}/save`,
					body: { layout: this.saved() },
				}
			: null,
	);
	protected readonly cards = computed(() => {
		const f = this.frame();
		return f ? copiesCards(f, this.layout()) : [];
	});
	protected readonly room = computed(() => {
		const f = this.frame();
		return f ? roomOf(f) : null;
	});
	/** The Room tile: idle cores, free memory and how many more shop copies fit now. */
	protected readonly roomTile = computed(() => {
		const r = this.room();
		if (r === null) return { idle: '—', free: '—', line: 'its agent has not sent yet' };
		const shop = this.cards().find((c) => c.part === 'shop');
		const more = shop ? moreFits(shop, r, this.current().guards) : null;
		return {
			idle: r.idle === null ? '—' : String(r.idle),
			free: r.freeMb === null ? '—' : `${(r.freeMb / 1024).toFixed(1)} GB`,
			line:
				more === null
					? 'no shop on this server'
					: more
						? `room for ${more} more cop${more === 1 ? 'y' : 'ies'}`
						: 'no room for another copy',
		};
	});
	/** The server, its cores and its memory ("saha-textile-production · 4 cores · 7.8 GB"), once its agent has sent. */
	protected readonly machineTag = computed(() => {
		const f = this.frame();
		const r = this.room();
		return f && r
			? `${f.server} · ${r.cores} cores · ${r.totalMb === null ? '—' : `${(r.totalMb / 1024).toFixed(1)} GB`}`
			: null;
	});
	protected readonly tags = computed(() => {
		const machine = this.machineTag();
		const tag = copiesTag(this.cards());
		return [this.env() ?? '', ...(machine ? [machine] : []), ...(tag ? [tag] : [])].filter(Boolean);
	});
	/** The phone's three figures over the copies (Part 8, picture 4): the shop's and the API's minimum, idle cores. */
	protected readonly settingsFigures = computed<LbFigure[]>(() => {
		const p = this.current().parts;
		return [
			{ label: 'shop', value: String(p.shop.min), sub: '', tone: 'c' },
			{ label: 'api', value: String(p.api.min), sub: '', tone: 'c' },
			{ label: 'idle cores', value: this.roomTile().idle, sub: '', tone: 'c' },
		];
	});
	/** The line under them: the ranges, free memory and how many more copies fit. */
	protected readonly rangeLine = computed(() => {
		const { shop, api } = this.current().parts;
		const range =
			shop.min === api.min && shop.max === api.max
				? `range ${shop.min} to ${shop.max} each`
				: `shop ${shop.min} to ${shop.max} · api ${api.min} to ${api.max}`;
		const t = this.roomTile();
		return `${range} · ${t.free} free · ${t.line}`;
	});
	/** The phone's week: changes, decisions watch only made and refusals; the line under them. */
	protected readonly weekFigures = computed<LbFigure[]>(() => {
		const wk = this.week();
		return [
			{ label: 'changes', value: String(wk.changes), sub: '', tone: 'c' },
			{ label: 'would have', value: String(wk.watch), sub: '', tone: 'c' },
			{ label: 'refused', value: String(wk.refused), sub: '', tone: wk.refused ? 'a' : 'c' },
		];
	});
	protected readonly weekLine = computed(() => {
		const wk = this.week();
		return [
			'the last 7 days',
			wk.who,
			...(wk.refused ? [`refused ${wk.lastRefused}`] : []),
			`now shop ${this.countOf('shop')} · api ${this.countOf('api')}`,
		].join(' · ');
	});
	/** Save opens its dialog once something changed, every number is one the file takes, and the file was read. */
	protected readonly canSave = computed(() => this.changed() && this.valid() && !!this.answer()?.layout);
	protected readonly mode = computed(() => {
		const p = this.current().parts;
		return p.shop.mode === p.api.mode ? p.shop.mode : 'on';
	});
	protected readonly modeWords = computed(() => ({ off: 'OFF', watch: 'WATCH ONLY', on: 'ON' })[this.mode()]);
	protected readonly zone = computed(() =>
		this.current().quiet.zone === 'Asia/Kolkata' ? 'IST' : this.current().quiet.zone,
	);
	protected readonly rows = computed(() => {
		const kind = KIND_OF[this.filter()];
		return (this.activity.data()?.rows ?? []).filter((r) => kind === null || r.kind === kind);
	});
	protected readonly week = computed(() => {
		const since = Date.now() - WEEK_MS;
		const rows = (this.activity.data()?.rows ?? []).filter((r) => Date.parse(r.at) >= since);
		const changes = rows.filter((r) => r.kind === 'change');
		const refused = rows.filter((r) => r.kind === 'refused');
		const auto = changes.filter((r) => r.by === 'scaler').length;
		const deploys = changes.filter((r) => /^deploy/i.test(r.by)).length;
		const manual = changes.length - auto - deploys;
		return {
			changes: changes.length,
			who: [`${manual} manual`, `${deploys} by deploys`, ...(auto ? [`${auto} automatic`] : [])].join(' · '),
			watch: rows.filter((r) => r.kind === 'watch').length,
			refused: refused.length,
			lastRefused: refused[0] ? this.when(refused[0].at).replace(/^Today/, 'today') : 'none this week',
		};
	});
	private readonly chartInput = computed(() => {
		const now = Date.now();
		const from = now - WINDOW_MS;
		const rows = this.activity.data()?.rows ?? [];
		const shop = this.cards().find((c) => c.part === 'shop')?.running ?? 0;
		return {
			p95: (this.requests.data()?.series ?? []).flatMap((m) =>
				m[1] === null ? [] : [[m[0], m[1]] as [number, number]],
			),
			copies: copiesSteps(rows, from, now, shop),
			from,
			to: now,
			upLine: this.current().parts.shop.up.p95Ms as number,
			flags: flagsOf(rows, from),
			clock: (t: number) => clockOf(t, this.current().quiet.zone),
		};
	});
	protected readonly chart = computed(() =>
		this.sanitizer.bypassSecurityTrustHtml(scalingChartSvg(this.chartInput())),
	);
	protected readonly chartPhone = computed(() =>
		this.sanitizer.bypassSecurityTrustHtml(scalingChartSvg(this.chartInput(), true)),
	);
	/** The phone's legend names the up line ("1,000 ms"). */
	protected readonly upLineWords = computed(
		() => `${(this.current().parts.shop.up.p95Ms as number).toLocaleString('en-IN')} ms`,
	);
	/** The chart's window in words: "today 18:00 to 23:00". */
	protected readonly span = computed(() => {
		const now = Date.now();
		return spanWords(now - WINDOW_MS, now, this.current().quiet.zone);
	});
	/** The live figures the Signals table shows in its Now column. */
	protected readonly now = computed(() => {
		const f = this.frame();
		const r = this.room();
		const p = f?.upstreamP95Ms ?? null;
		const ms = (v: number | null | undefined) =>
			v === null || v === undefined ? '—' : `${Math.round(v).toLocaleString('en-IN')} ms`;
		const req = f?.requests;
		const api = f?.containers.filter((c) => c.service === 'api' && c.state === 'running') ?? [];
		return {
			shop: `shop ${ms(p?.shop)}`,
			api: `api ${ms(p?.api)}`,
			shopHot: (p?.shop ?? 0) > (this.current().parts.shop.up.p95Ms as number),
			errors: req && req.count ? `${((req.e5 / req.count) * 100).toFixed(2)} %` : '—',
			cpu:
				f && f.host.cpu !== null
					? `${Math.round(f.host.cpu)} % · busiest core ${Math.round(Math.max(...f.host.cores, 0))} %`
					: '—',
			free: r?.freeMb === null || r === null ? '—' : `${(r.freeMb / 1024).toFixed(1)} GB`,
			cpuShort: f && f.host.cpu !== null ? `${Math.round(f.host.cpu)} %` : '—',
			copyCpu: api.length ? `api ${api.map((c) => `${Math.round(c.cpu ?? 0)} %`).join(' · ')} of a core` : '—',
			copyCpuShort: api.length ? `api ${api.map((c) => Math.round(c.cpu ?? 0)).join(' · ')} %` : '—',
			queue:
				f?.scaler?.queueWaiting === null || f?.scaler?.queueWaiting === undefined
					? '—'
					: `${f.scaler.queueWaiting} waiting`,
			pressure: f?.cpuPressurePct === null || f?.cpuPressurePct === undefined ? null : `${f.cpuPressurePct} %`,
		};
	});

	constructor() {
		// A new reading of the layout starts the form over.
		effect(() => {
			this.resolved();
			untracked(() => this.draft.set(null));
		});
	}

	protected readonly pinLength = PIN_LENGTH;
	/** One copy's memory limit of a part on this server, as its card has it. */
	protected eachMb(part: string): string {
		return mbWords(this.cards().find((c) => c.part === part)?.eachMb ?? null);
	}
	/** The copies of a part running on this server now, or "—". */
	protected countOf(part: string): string {
		const c = this.cards().find((x) => x.part === part);
		return c ? String(c.running) : '—';
	}
	/** A row's time on the scaling zone's clock. */
	protected when(at: string): string {
		return whenWords(at, Date.now(), this.current().quiet.zone);
	}
	protected openSave(): void {
		if (this.canSave()) this.saving.set(true);
	}
	protected field(path: string): string | number {
		const v = readPath(this.current(), path);
		return typeof v === 'number' && Number.isNaN(v) ? '' : v;
	}
	protected set(path: string, value: string): void {
		this.draft.set(writePath(this.current(), path, value));
	}
	protected setMode(mode: 'off' | 'watch' | 'on'): void {
		const next = structuredClone(this.current());
		next.parts.shop.mode = mode;
		next.parts.api.mode = mode;
		this.draft.set(next);
	}
	protected openTab(tab: ScalingTab): void {
		void this.router.navigate([], { queryParams: { tab }, queryParamsHandling: 'merge' });
	}
	protected openFleet(): void {
		void this.router.navigate(['/p', this.ctx.projectId() as string, 'r', this.ctx.repoId() as string, 'fleet']);
	}
	/** The layout as Save sends it: the file's own (its servers, `neverLeads` and acceptances kept) with the new block. */
	protected saved(): LayoutFile {
		const next: LayoutFile = { ...(this.answer()?.layout as LayoutFile), scaling: this.block() };
		if (!next.scaling) delete next.scaling;
		return next;
	}
	protected async save(): Promise<void> {
		if (this.pin().length !== PIN_LENGTH || !this.wait.ready()) return;
		this.said.set('');
		try {
			const done = await this.api.saveLayout(
				this.ctx.projectId() as string,
				this.ctx.repoId() as string,
				this.env() as string,
				this.pin(),
				this.saved(),
			);
			this.done.set(done);
			this.saving.set(false);
		} catch (err) {
			this.said.set((err as Error).message);
		}
	}
}
