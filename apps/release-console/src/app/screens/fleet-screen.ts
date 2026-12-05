import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

import { injectQuery } from '@tanstack/angular-query-experimental';

import {
	type FleetFigure,
	alertBeats,
	alertFigure,
	containerFigure,
	fleetEvents,
	hexLabel,
	containerLoad,
	macCard,
	orbSvg,
	requestFigures,
} from './fleet-figures';
import { ConsoleApi } from '../data/console-api';
import { KitArea } from '../kit/area';
import { type Beat, KitBeats } from '../kit/beats';
import { type HexGroup, KitHex } from '../kit/hex';
import { usePageNote } from '../kit/page-action';
import { KIT_COLOURS, KitRing } from '../kit/ring';
import { Viewport } from '../kit/viewport';

import type { Alert } from '@saha-textile/release-console-contracts';

const EVERY_MS = 5000;
const CONTAINER_RULES = new Set<Alert['rule']>(['container-down']);

/**
 * Run › Servers › Fleet: Fleet Command (Servers Anywhere brief D2.1; phone P1) for the environment on
 * this computer. Five live figures, every container on the honeycomb, this Mac as a server card with
 * its ring and checks, its CPU over the hour. Servers join once their agent sends the same figures (C2).
 */
@Component({
	selector: 'rc-fleet-screen',
	imports: [NgTemplateOutlet, KitArea, KitBeats, KitHex, KitRing],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<div
				class="xp"
				style="justify-items: center; padding: 14px"
			>
				<span [innerHTML]="orb()"></span>
				<div
					style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; width: 100%; text-align: center"
				>
					@for (f of phoneFigures(); track f[0]) {
						<div class="xk">
							<span class="l">{{ f[0] }}</span>
							<span
								style="font-size: 18px"
								[class]="'n t' + f[2]"
							>
								{{ f[1] }}
							</span>
						</div>
					}
				</div>
			</div>
			<ng-container [ngTemplateOutlet]="macCardView" />
		} @else {
			<div class="xrow c5">
				@for (f of figures(); track f.label) {
					<div [class]="f.tone === 'a' || f.tone === 'r' ? 'xp hot' : 'xp'">
						<div class="xk">
							<span class="l">{{ f.label }}</span>
							<span [class]="'n t' + f.tone">
								{{ f.value }}
								@if (f.unit) {
									<small>{{ f.unit }}</small>
								}
							</span>
							<span [class]="'d t' + f.subTone">{{ f.sub }}</span>
						</div>
						@if (!f.beats) {
							<rc-k-area
								[series]="[{ colour: colour(f.tone), values: f.line }]"
								[height]="34"
								[max]="top(f.line)"
								[bare]="true"
							/>
						} @else {
							<rc-k-beats
								[beats]="f.label === 'Containers' ? containerBeats() : allBeats()"
								[seed]="f.label === 'Containers' ? 21 : 22"
							/>
						}
					</div>
				}
			</div>
			<div class="xrow c2">
				<div class="xp">
					<div class="xh">
						Container map
						<small>every container on this Mac · colour = load</small>
						<span class="xsp"></span>
						<span class="xseg js">
							@for (m of modes; track m[0]) {
								<span
									role="button"
									tabindex="0"
									[class.on]="mode() === m[0]"
									(click)="mode.set(m[0])"
									(keydown.enter)="mode.set(m[0])"
								>
									{{ m[1] }}
								</span>
							}
						</span>
					</div>
					<rc-k-hex
						[groups]="hex()"
						[size]="23"
					/>
					<div
						class="legend"
						style="color: var(--m)"
					>
						<span>low</span>
						<span
							style="width: 120px; height: 6px; border-radius: 3px; background: linear-gradient(90deg, #0f3b52, #5ed6ff, #9b7bff, #ffb547, #ff4f6d)"
						></span>
						<span>high</span>
						<span>· hover a cell for its figures</span>
					</div>
				</div>
				<div class="xp">
					<div class="xh">
						Servers
						<span class="xsp"></span>
						<small>this computer · every 5 s</small>
					</div>
					<ng-container [ngTemplateOutlet]="macCardView" />
				</div>
			</div>
			<div class="xrow c2">
				<div class="xp">
					<div class="xh">
						CPU
						<small>% · this Mac, the last hour</small>
					</div>
					<rc-k-area
						[series]="[{ colour: colour('c'), values: cpu() }]"
						[height]="150"
						[max]="100"
					/>
				</div>
				<div class="xp">
					<div class="xh">
						Events
						<small>alerts and runs</small>
					</div>
					@for (e of events(); track $index) {
						<div class="xev">
							<time>{{ clock(e.at) }}</time>
							<span
								[class]="e.tone === 'a' || e.tone === 'r' ? 'xdot ' + e.tone : 'xdot'"
								[style]="dotStyle(e.tone)"
							></span>
							<span>{{ e.text }}</span>
						</div>
					} @empty {
						<div
							class="t m"
							style="font-size: 13px"
						>
							Nothing has happened yet.
						</div>
					}
				</div>
			</div>
		}
		<ng-template #macCardView>
			<div [class]="hot() ? 'xcard hot' : 'xcard'">
				<rc-k-ring
					[pct]="card().ram"
					[tone]="hot() ? 'a' : 'c'"
					label="RAM"
				/>
				<div>
					<div class="nm">
						this Mac
						<span [class]="hot() ? 'xdot a' : 'xdot'"></span>
					</div>
					<div [class]="hot() ? 'sub ta' : 'sub'">{{ card().sub }}</div>
					<rc-k-beats
						style="height: 10px; margin-top: 5px"
						[beats]="allBeats()"
						[seed]="31"
					/>
				</div>
				<rc-k-area
					style="width: 60px"
					[series]="[{ colour: colour(hot() ? 'a' : 'c'), values: cpu() }]"
					[height]="30"
					[max]="100"
					[bare]="true"
				/>
			</div>
		</ng-template>
	`,
})
export class FleetScreen {
	private readonly api = inject(ConsoleApi);
	private readonly sanitizer = inject(DomSanitizer);
	protected readonly vp = inject(Viewport);
	protected readonly modes: ['cpu' | 'memory', string][] = [
		['cpu', 'CPU'],
		['memory', 'Memory'],
	];
	protected readonly mode = signal<'cpu' | 'memory'>('cpu');

	private readonly requests = injectQuery(() => ({
		queryKey: ['local-requests', 60],
		queryFn: () => this.api.requests(60),
		refetchInterval: EVERY_MS,
	}));
	private readonly docker = injectQuery(() => ({
		queryKey: ['local-docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: EVERY_MS,
	}));
	private readonly mac = injectQuery(() => ({
		queryKey: ['local-mac'],
		queryFn: () => this.api.mac(),
		refetchInterval: EVERY_MS,
	}));
	private readonly alerts = injectQuery(() => ({
		queryKey: ['local-alerts'],
		queryFn: () => this.api.alerts(),
		refetchInterval: EVERY_MS,
	}));
	private readonly jobs = injectQuery(() => ({
		queryKey: ['local-jobs'],
		queryFn: () => this.api.jobs(),
		refetchInterval: EVERY_MS,
	}));
	private readonly history = injectQuery(() => ({
		queryKey: ['local-history', 'mac', 'cpu', 60],
		queryFn: () => this.api.history('mac', ['cpu'], 60),
		refetchInterval: EVERY_MS,
	}));

	protected readonly figures = computed<FleetFigure[]>(() => [
		...requestFigures(this.requests.data()),
		containerFigure(this.docker.data()),
		alertFigure(this.alerts.data()?.firing ?? []),
	]);
	/** The phone's three small figures (P1): requests a second, p95 and errors. */
	protected readonly phoneFigures = computed(() =>
		this.figures()
			.slice(0, 3)
			.map((f, i) => [['req/s', 'p95 ms', 'errors'][i], `${f.value}${i === 2 && f.unit ? f.unit : ''}`, f.tone]),
	);
	protected readonly card = computed(() => macCard(this.mac.data()));
	protected readonly hot = computed(() => this.card().ram >= 85);
	private readonly points = computed(() => this.history.data()?.[0]?.points ?? []);
	protected readonly cpu = computed(() => this.points().map((p) => p[1]));
	private readonly alertList = computed(() => {
		const a = this.alerts.data();
		return [...(a?.firing ?? []), ...(a?.recent ?? [])];
	});
	private readonly now = computed(() => this.points().at(-1)?.[0] ?? 0);
	protected readonly allBeats = computed<Beat[]>(() =>
		alertBeats(
			this.alertList(),
			this.points().map((p) => p[0]),
			this.now(),
		),
	);
	protected readonly containerBeats = computed<Beat[]>(() =>
		alertBeats(
			this.alertList(),
			this.points().map((p) => p[0]),
			this.now(),
			(a) => CONTAINER_RULES.has(a.rule),
		),
	);
	protected readonly events = computed(() => fleetEvents(this.alertList(), this.jobs.data() ?? []));
	protected readonly orb = computed(() => {
		const d = this.docker.data();
		const all = d?.containers ?? [];
		const up = all.filter((c) => c.state === 'running').length;
		const warn = all.filter((c) => c.state !== 'running' || /unhealthy/i.test(c.status)).length;
		// Drawn from three counts only.
		return this.sanitizer.bypassSecurityTrustHtml(orbSvg(up, all.length, warn));
	});
	protected readonly hex = computed<HexGroup[]>(() => {
		const d = this.docker.data();
		if (!d) return [];
		return [
			{
				name: 'this Mac',
				cells: d.stats.map((s) => {
					const value = containerLoad(s, this.mode(), d.cpus);
					return { label: hexLabel(s.name), value, title: `${s.name} · ${value}%` };
				}),
			},
		];
	});

	constructor() {
		usePageNote(() => 'LIVE · every 5 s');
	}

	/** The Events dots as D2.1 draws them: green by default, violet (and cyan) by an inline colour. */
	protected dotStyle(tone: string): string | null {
		return tone === 'v' || tone === 'c' ? `background:var(--${tone});box-shadow:0 0 10px var(--${tone})` : null;
	}
	/** An event's local time, hours and minutes. */
	protected clock(iso: string): string {
		return new Date(iso).toTimeString().slice(0, 5);
	}
	protected colour(tone: string): string {
		return KIT_COLOURS[tone] ?? (KIT_COLOURS['c'] as string);
	}
	protected top(values: number[]): number {
		return Math.max(1, ...values) * 1.15;
	}
}
