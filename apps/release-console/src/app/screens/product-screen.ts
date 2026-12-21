import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { ProductFormPart, ProductJobsPart, ProductMonitorPart, ProductViewPart } from './product-parts';
import { VendorState } from './vendor-screens';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitButton } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { usePageActions, usePagePick } from '../kit/page-action';

import type { ProductAction, ProductRow } from '@saha-textile/release-console-contracts';

/** Which product screens the console API draws from live reads; read once per session. */
export function injectProductScreens() {
	const api = inject(ConsoleApi);
	return injectQuery(() => ({
		queryKey: ['product-screens'],
		queryFn: () => api.productScreens(),
		staleTime: Number.POSITIVE_INFINITY,
	}));
}

/**
 * Which paid plans and add-ons the repository's Cloudflare domain and account have, read live (API
 * cfplan › status): a plan lock's badge shows until this says the feature is on. Null while unknown.
 */
export function injectPlanFeatures(project: () => string | null, repo: () => string | null) {
	const api = inject(ConsoleApi);
	const q = injectQuery(() => ({
		queryKey: ['plan-status', project(), repo()],
		// Runs only when both are set (enabled below).
		queryFn: () => api.productTab(project() as string, repo() as string, 'cfplan', 'status', null, '24h'),
		enabled: !!project() && !!repo(),
		staleTime: 5 * 60_000,
	}));
	return computed<Record<string, boolean> | null>(() => {
		const a = q.data();
		if (!a || a.state !== 'ok' || a.data.type !== 'view') return null;
		return Object.fromEntries(a.data.view.facts.map(([k, v]) => [k, v === 'on']));
	});
}

/**
 * One tab of a DigitalOcean or Cloudflare product screen, drawn from its live read: the brief's
 * lifecycle (list, create, creating, use, edit, monitor, back up, operate, destroy, history).
 * While it reads, the console's loading banner holds the tab's place; switching the product or the
 * range keeps the last answer on screen with "Refreshing…" until the new one lands.
 */
@Component({
	selector: 'rc-product',
	imports: [VendorState, ProductViewPart, ProductMonitorPart, ProductFormPart, ProductJobsPart, KitDialog],
	host: { style: 'display: contents' },
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		@if (kind() === 'jobs') {
			<rc-product-jobs [screen]="screen()" />
		} @else {
			<rc-vendor-state
				[vendor]="vendorName()"
				[answer]="q.data()"
				[pending]="q.isPending()"
				[failed]="q.isError()"
			>
				@if (data(); as t) {
					@switch (t.type) {
						@case ('view') {
							<rc-product-view
								[view]="t.view"
								[noun]="noun()"
								[selected]="id()"
								[buttons]="viewButtons()"
								(act)="act($event)"
								(open)="open($event)"
							/>
						}
						@case ('monitor') {
							<rc-product-monitor
								[monitor]="t.monitor"
								[range]="range()"
								(pickRange)="setRange($event)"
							/>
						}
						@case ('form') {
							<rc-product-form
								[screen]="screen()"
								[form]="t.form"
								[id]="t.picker?.value ?? id()"
								(sent)="followUp()"
							/>
						}
					}
				}
			</rc-vendor-state>
		}
		@if (modal(); as m) {
			<rc-k-dialog
				[title]="m.label"
				[width]="620"
				(closed)="modal.set(null)"
			>
				<rc-vendor-state
					[vendor]="vendorName()"
					[answer]="mq.data()"
					[pending]="mq.isPending()"
					[failed]="mq.isError()"
				>
					@if (modalForm(); as f) {
						<rc-product-form
							[screen]="screen()"
							[form]="f"
							[id]="id()"
							[inPage]="false"
						/>
					}
				</rc-vendor-state>
			</rc-k-dialog>
		}
	`,
})
export class ProductScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly router = inject(Router);
	private readonly route = inject(ActivatedRoute);
	private readonly screens = injectProductScreens();
	readonly screen = input.required<string>();
	readonly tab = input.required<string>();
	readonly vendor = input<'digitalocean' | 'cloudflare' | 'github' | 'local' | 'shop'>('digitalocean');
	readonly noun = input('');

	private readonly query = toSignal(
		this.route.queryParamMap.pipe(map((q) => ({ id: q.get('id'), range: q.get('range') }))),
		{
			initialValue: { id: null, range: null },
		},
	);
	protected readonly id = computed(() => this.query().id);
	protected readonly range = computed(() => this.query().range ?? '24h');
	protected readonly vendorName = computed(
		() =>
			({
				cloudflare: 'Cloudflare',
				github: 'GitHub',
				digitalocean: 'DigitalOcean',
				local: 'this Mac’s stack',
				shop: 'the shop',
			})[this.vendor()],
	);
	protected readonly kind = computed(() =>
		this.tab() === 'creating' || this.tab() === 'restoring' ? 'jobs' : 'tab',
	);

	private readonly live = computed(() => this.screens.data()?.[this.screen()]);
	/** The switch's environment, for a screen that is about one (Schedules); null for the others. */
	private readonly environment = computed(() => (this.live()?.byEnvironment ? this.state.environment() : null));

	protected readonly q = injectQuery(() => ({
		queryKey: [
			'product',
			this.ctx.projectId(),
			this.ctx.repoId(),
			this.screen(),
			this.tab(),
			this.id(),
			this.tab() === 'monitor' ? this.range() : '',
			this.environment(),
		],
		queryFn: () =>
			this.api.productTab(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				this.screen(),
				this.tab(),
				this.id(),
				this.range(),
				this.environment(),
			),
		enabled: !!this.ctx.repoId() && this.kind() === 'tab',
		staleTime: 20_000,
		// A running job's steps and a waiting approval keep moving; read them again every few seconds.
		refetchInterval:
			this.tab() === 'running' || this.screen() === 'approvals' ? 5000 : (this.live()?.refreshMs ?? false),
		// Another product or range of the same tab keeps the last answer on screen while it reads.
		placeholderData: (prev: unknown, prevQuery?: { queryKey: readonly unknown[] }) =>
			prevQuery?.queryKey[3] === this.screen() &&
			prevQuery?.queryKey[4] === this.tab() &&
			// Never one environment's answer under another's name.
			prevQuery?.queryKey[7] === this.environment()
				? (prev as never)
				: undefined,
	}));
	protected readonly data = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	protected readonly refreshing = computed(() => this.q.isFetching() && !this.q.isPending());

	protected readonly modal = signal<ProductAction | null>(null);
	protected readonly mq = injectQuery(() => ({
		queryKey: [
			'product-form',
			this.ctx.projectId(),
			this.ctx.repoId(),
			this.screen(),
			this.modal()?.form,
			this.id(),
		],
		queryFn: () =>
			this.api.productForm(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				this.screen(),
				this.modal()?.form ?? '',
				this.id(),
			),
		enabled: !!this.modal(),
	}));
	protected readonly modalForm = computed(() => {
		const a = this.mq.data();
		return a?.state === 'ok' && a.data.type === 'form' ? a.data.form : null;
	});

	private readonly tabs = computed(() => this.live()?.tabs ?? []);

	constructor() {
		// The tab's actions that are not already tabs, and its links, sit at the right of the title.
		// A tab about one item names it by the title (the top bar's pick); the palette lists the others.
		usePagePick(() => {
			const t = this.data();
			const p = t && t.type !== 'jobs' ? t.picker : null;
			return p ? { label: p.label, value: p.value, options: p.options, set: (v) => this.choose(v) } : null;
		});
		// As in the approved frames, the title row repeats the card's main button.
		usePageActions(() =>
			this.viewButtons()
				.filter((b) => b.primary)
				.slice(0, 1),
		);
	}

	/** A view's actions that are not tabs, and its links: buttons at the end of its first card. */
	protected readonly viewButtons = computed<KitButton[]>(() => {
		const t = this.data();
		if (!t || t.type !== 'view') return [];
		return [
			...t.view.actions
				.filter((a) => !this.tabs().includes(a.form))
				.map((a) => ({
					t: a.label,
					primary: a.tone === 'primary',
					tone: a.tone === 'danger' ? ('d' as const) : undefined,
					run: () => this.act(a),
				})),
			...t.view.links.map((l) => ({
				t: `${l.label} ↗`,
				run: () => window.open(l.url, '_blank', 'noopener'),
			})),
		];
	});

	protected choose(id: string): void {
		void this.router.navigate([], { queryParams: { id }, queryParamsHandling: 'merge', replaceUrl: true });
	}
	protected setRange(range: string): void {
		void this.router.navigate([], { queryParams: { range }, queryParamsHandling: 'merge', replaceUrl: true });
	}
	/** A row opens the product's Use tab. */
	protected open(r: ProductRow): void {
		const use = ['detail', 'bucket'].find((t) => this.tabs().includes(t));
		if (use) void this.router.navigate([], { queryParams: { tab: use, id: r.id }, queryParamsHandling: 'merge' });
	}
	/** A button opens its tab when the screen has one, else its form over the tab. */
	protected act(a: ProductAction): void {
		if (this.tabs().includes(a.form) && a.form !== this.tab())
			void this.router.navigate([], { queryParams: { tab: a.form }, queryParamsHandling: 'merge' });
		else this.modal.set(a);
	}
	/** After a create, the Creating tab follows it when the screen has one. */
	protected followUp(): void {
		const follow = ['creating', 'restoring'].find(
			(t) => this.tabs().includes(t) || this.ctx.repoMenu()?.screens[this.screen()]?.states[t],
		);
		if (follow && (this.tab() === 'create' || this.tab() === 'restore' || this.tab() === 'take'))
			void this.router.navigate([], { queryParams: { tab: follow }, queryParamsHandling: 'merge' });
	}
}
