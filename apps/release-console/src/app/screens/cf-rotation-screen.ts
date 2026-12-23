import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';

import { serverTargetOf } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { linesOf, onlyLeftWords, readingOf } from './balancing-screen';
import { type LbChange, LbChangeDialog } from './lb-change-dialog';
import { rotationFigures } from './lb-figures-of';
import { type LbModel, type LbServer, balancingModel } from './lb-model';
import { LbRotation } from './lb-rotation';
import { injectAgents } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { usePageActions } from '../kit/page-action';
import { Viewport } from '../kit/viewport';

const OPEN = 'Open in Run › Load balancing ›';

/**
 * Edge › Cloudflare › Domain › Server rotation (droplet brief R5-B, Part 6 picture 4 and Part 7's layout (d) picture):
 * the same component as Run › Load balancing › Servers, at its own address in the Cloudflare section, for the
 * environment whose names the zone holds (production, else the first that runs on a server). ScreenPage draws its crumb,
 * icon and title; the title row's button opens the same view in Run › Load balancing.
 */
@Component({
	selector: 'rc-cf-rotation-screen',
	imports: [NgTemplateOutlet, LbRotation, LbChangeDialog],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<button
				type="button"
				class="btn"
				style="justify-content: center"
				(click)="openRun()"
			>
				{{ open }}
			</button>
			<div style="margin: 0 -18px">
				<div
					class="xpb"
					style="zoom: 1.41305"
				>
					<ng-container *ngTemplateOutlet="body; context: { $implicit: true }" />
				</div>
			</div>
		} @else {
			<ng-container *ngTemplateOutlet="body; context: { $implicit: false }" />
		}
		<ng-template
			#body
			let-phone
		>
			@if (model(); as m) {
				<rc-lb-rotation
					[model]="m"
					[figures]="figures()"
					[phone]="phone"
					[now]="now()"
					(out)="change($event, 'out')"
					(back)="change($event, 'in')"
					(openServer)="openFleet($event)"
					(openLogs)="openLogs()"
				/>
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
export class CfRotationScreen {
	private readonly api = inject(ConsoleApi);
	private readonly router = inject(Router);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	protected readonly vp = inject(Viewport);
	protected readonly open = OPEN;
	protected readonly dialog = signal<LbChange | null>(null);
	protected readonly now = signal(Date.now());
	/** The environment the zone's names belong to: production, else the first that runs on a server. */
	protected readonly env = computed(() => {
		const onServer = this.ctx.environments().filter((e) => e.cloudId !== null);
		return (onServer.find((e) => serverTargetOf(e.name) === 'production') ?? onServer[0])?.name ?? null;
	});
	private readonly agents = injectAgents(() => this.env());
	private readonly view = injectQuery(() => ({
		queryKey: ['balancing', this.ctx.projectId(), this.ctx.repoId(), this.env()],
		queryFn: () =>
			this.api.balancing(this.ctx.projectId() as string, this.ctx.repoId() as string, this.env() as string),
		refetchInterval: 30_000,
		enabled: this.env() !== null && !!this.ctx.projectId(),
	}));
	private readonly requests = injectQuery(() => ({
		queryKey: ['fleet-requests', this.env(), 60],
		queryFn: () => this.api.agentRequests(this.env() as string, 60),
		refetchInterval: 5000,
		enabled: this.env() !== null,
	}));
	protected readonly model = computed<LbModel | null>(() => {
		const answer = this.view.data();
		if (answer?.state !== 'ok') return null;
		const seen = (this.agents.data()?.agents ?? []).filter((a) => a.environment === this.env());
		return balancingModel(
			answer.data,
			seen.map((a) => ({ name: a.server, frame: a.frame, silent: a.silent })),
		);
	});
	protected readonly waitingWords = computed(() => {
		if (this.env() === null) return 'No environment of this repository runs on a server yet.';
		const answer = this.view.data();
		return answer && answer.state !== 'ok'
			? answer.message
			: 'Reading the layout, the servers and Cloudflare’s records…';
	});
	private readonly readings = signal<boolean[]>([]);
	protected readonly figures = computed(() =>
		rotationFigures(this.model() as LbModel, linesOf(this.requests.data()), { rotation: this.readings() }),
	);

	constructor() {
		usePageActions(() => (this.vp.phone() ? [] : [{ t: OPEN, run: () => this.openRun() }]));
		effect(() => {
			const m = this.model();
			if (!m) return;
			const r = readingOf(m).rotation;
			untracked(() => this.readings.update((x) => [...x, r].slice(-40)));
			this.now.set(Date.now());
		});
	}

	private go(screen: string, queryParams: Record<string, string>): void {
		void this.router.navigate(['/p', this.ctx.projectId() as string, 'r', this.ctx.repoId() as string, screen], {
			queryParams,
		});
	}
	/** Run › Load balancing › Servers, on this environment. */
	protected openRun(): void {
		const env = this.env();
		if (env) this.state.setEnvironment(env);
		this.go('balancing', { tab: 'servers' });
	}
	protected openFleet(server: string): void {
		this.go('fleet', { server });
	}
	protected openLogs(): void {
		this.go('tail', {});
	}
	protected change(s: LbServer, direction: 'out' | 'in'): void {
		this.dialog.set({
			kind: 'server',
			direction,
			environment: this.env() as string,
			server: s.name,
			warn: direction === 'out' ? onlyLeftWords(this.model() as LbModel, s.name) : null,
		});
	}
}
