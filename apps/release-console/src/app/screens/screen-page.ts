import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';

import { VENDOR_NAMES } from '@saha-textile/release-console-contracts';

import { AgentsScreen } from './agents-screen';
import { ApmScreen } from './apm-screen';
import { BalancingScreen } from './balancing-screen';
import { CfRotationScreen } from './cf-rotation-screen';
import { ChangesScreen } from './changes-screen';
import { ClientsScreen } from './clients-screen';
import { CodeScreen } from './code/code-screen';
import { CostsScreen } from './costs-screen';
import { CoverageScreen } from './coverage-screen';
import { DbMonitorScreen } from './db-monitor';
import { DepsScreen } from './deps-screen';
import { CREATE_TABS, DoCreateScreen } from './do-create';
import { DoJobsScreen } from './do-jobs';
import { DomainsScreen } from './domains-screen';
import { AnalyticsFamily } from './families/analytics-family';
import { NetworkFamily } from './families/network-family';
import { OverviewOrb } from './families/overview-family';
import { ProductFamilies } from './families/product-families';
import { ProductFigures } from './families/product-figures';
import { FleetAlerts } from './fleet-alerts';
import { FleetLogs } from './fleet-logs';
import { FleetMap } from './fleet-map';
import { FleetScreen } from './fleet-screen';
import { PhoneTop } from './layout-phone-top';
import { LayoutScreen } from './layout-screen';
import { DeployScreen, HealthScreen, InfraScreen, ServerScreen } from './local-screens';
import { JobsScreen, MessagesScreen } from './ops-screens';
import { OverviewScreen } from './overview-screen';
import { PlannedScreen } from './planned-screen';
import { ProductScreen, injectPlanFeatures, injectProductScreens } from './product-screen';
import { PullsScreen } from './pulls/pulls-screen';
import { RotateScreen } from './rotate-screen';
import { ScalingScreen } from './scaling-screen';
import { SecretsScreen } from './secrets-screen';
import { SeoScreen } from './seo-screen';
import { ServerDeployScreen } from './server-deploy-screen';
import { ServerStateScreen } from './server-state';
import { ServicesScreen } from './services-screen';
import { TracesScreen } from './traces-screen';
import { CfDomainsScreen, DnsScreen, DoAccountScreen, DropletsScreen, PipelinesScreen } from './vendor-screens';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { type KitBlock, KitBlocks, type KitButton } from '../kit/blocks';
import { drawsOwnTop, usesEnvironment } from '../kit/env';
import { KitIconDirective } from '../kit/ic';
import { type KitChoice, PageAction } from '../kit/page-action';
import { Viewport } from '../kit/viewport';
import { placeOf } from '../menu/menu-search';
import { FreezeWarning } from '../shared/freeze-warning';
import { screenIcon } from '../shared/icons';
import { Loading } from '../shared/loading';
import { VENDOR_LOGOS, iconUrl } from '../shared/vendor-logo';

import type { PlanLock } from '../menu/menu.types';
import type { Vendor } from '@saha-textile/release-console-contracts';

const SCREEN_LATER = /^later-/;

/** Screens with live data, and the tab that shows it. Every other tab stays the planned screen. */
export const LIVE_TABS: Record<string, string | string[] | null> = {
	overview: null,
	services: null,
	layout: null,
	deploy: 'local',
	fleet: null,
	scaling: null,
	livemap: null,
	balancing: null,
	cfrotation: null,
	agents: null,
	server: 'normal',
	infra: 'map',
	tail: ['follow', 'errors', 'request'],
	health: 'normal',
	alerts: ['rules', 'firing'],
	apm: ['services', 'endpoint'],
	secrets: ['matrix', 'problem', 'rotate'],
	pulls: 'list',
	code: null,
	pipeline: 'list',
	coverage: ['tree', 'map'],
	droplets: [
		'list',
		'region',
		'confirm',
		'creating',
		'done',
		'destroy',
		'environment',
		'imageOpen',
		'creating1',
		'creating2',
		'creating3',
	],
	doaccount: 'overview',
	cfdomains: 'list',
	dns: 'records',
	costs: 'month',
	domains: 'list',
	deps: 'list',
	changes: 'diff',
	seo: 'health',
	clients: 'versions',
	queues: 'list',
	messages: 'delivery',
};

/**
 * A title-row button: a screen's action, with the kit's icon in front where its frame draws one, and marked
 * `title` when the frame draws it by the title beside others (Run › Layout's Plan only and Save layout).
 */
export interface TitleButton extends KitButton {
	icon?: string;
	title?: boolean;
	/** A grey chip drawn just before the button (round-7 brief part E: "On the Mac only" by a dimmed button). */
	mark?: string;
}

/** One repository screen: its place in that repository's menu, its tabs and its body. */
/** The verbs whose buttons the approved frames repeat by the title (the generator's rule). */
const TITLE_VERB =
	/^(create|new|add|start|deploy|save|run|request|import|take|restore|approve|roll|write|check|connect|open|purge|upload)/i;

@Component({
	selector: 'rc-screen-page',
	imports: [
		FleetScreen,
		FleetMap,
		AgentsScreen,
		FleetLogs,
		FleetAlerts,
		ClientsScreen,
		CostsScreen,
		JobsScreen,
		MessagesScreen,
		SeoScreen,
		DomainsScreen,
		DepsScreen,
		ChangesScreen,
		OverviewScreen,
		ServicesScreen,
		LayoutScreen,
		PlannedScreen,
		ProductScreen,
		Loading,
		PullsScreen,
		CodeScreen,
		PipelinesScreen,
		DropletsScreen,
		DoCreateScreen,
		DoJobsScreen,
		DoAccountScreen,
		CfDomainsScreen,
		DnsScreen,
		KitIconDirective,
		KitBlocks,
		DeployScreen,
		FreezeWarning,
		ServerDeployScreen,
		ServerScreen,
		InfraScreen,
		HealthScreen,
		ApmScreen,
		SecretsScreen,
		RotateScreen,
		ServerStateScreen,
		DbMonitorScreen,
		TracesScreen,
		CoverageScreen,
		AnalyticsFamily,
		NetworkFamily,
		ProductFamilies,
		OverviewOrb,
		ProductFigures,
		BalancingScreen,
		CfRotationScreen,
		ScalingScreen,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	providers: [PageAction, PhoneTop],
	host: { style: 'display: contents', '(document:keydown.escape)': 'closeLists()' },
	template: `
		@let s = info();
		@if (ownTop()) {
			<!-- The Fleet pages draw their own title row, as the approved D2 and D3 pictures do. -->
		} @else if (vp.phone()) {
			<h1
				class="plt"
				[style.font-size.px]="title().length > 18 ? 26 : 30"
			>
				{{ title() }}
			</h1>
			@if (screen() === 'overview') {
				<!-- G-P1 (round 7 Dec, Q5 A): the orb first on the phone. -->
				<rc-overview-orb />
			}
			@if (envDependent() && !phoneTop.bare()) {
				<div
					class="pseg"
					role="tablist"
					aria-label="Environment"
				>
					@for (e of envs(); track e.name) {
						<span
							role="tab"
							tabindex="0"
							[class.on]="consoleState.environment() === e.name"
							[attr.aria-selected]="consoleState.environment() === e.name"
							(click)="consoleState.setEnvironment(e.name)"
							(keydown.enter)="consoleState.setEnvironment(e.name)"
						>
							{{ e.label }}
						</span>
					}
				</div>
			}
			@if (tabs().length > 1 && !envTabs() && !phoneTop.bare()) {
				<div
					class="row"
					style="gap: 6px; overflow: hidden; white-space: nowrap"
					role="tablist"
				>
					@for (t of phoneTabs(); track t.key) {
						<span
							role="tab"
							tabindex="0"
							[class]="t.key === tabKey() ? 'chipg c' : 'chipg m'"
							[style]="
								t.key === tabKey()
									? 'background:linear-gradient(135deg,rgba(94,214,255,.25),rgba(155,123,255,.2));color:var(--t)'
									: ''
							"
							[attr.aria-selected]="t.key === tabKey()"
							(click)="openTab(t.key)"
							(keydown.enter)="openTab(t.key)"
						>
							{{ t.label }}
						</span>
					}
					@if (tabs().length > 3) {
						<span
							class="chipg m"
							role="button"
							tabindex="0"
							(click)="tabsOpen.set(true)"
							(keydown.enter)="tabsOpen.set(true)"
						>
							+{{ tabs().length - 3 }}
						</span>
					}
				</div>
			}
			@if (pageAction.pick(); as pk) {
				<button
					type="button"
					class="pick"
					style="justify-self: start"
					aria-haspopup="dialog"
					(click)="pickOpen.set(true)"
				>
					<small>{{ pk.label }}</small>
					{{ pickText(pk) }}
					<span class="car">▾</span>
				</button>
			}
		} @else {
			<div class="crumb">
				@for (c of crumbParts(); track $index; let last = $last) {
					@if (last) {
						<b>{{ c }}</b>
					} @else {
						{{ c }}
						<span>›</span>
					}
				}
			</div>
			<div class="ph">
				<h1>
					@if (titleVendor(); as tv) {
						<img
							class="logo"
							alt=""
							style="width: 22px; height: 22px"
							[src]="vendorLogo(tv)"
						/>
					} @else {
						<i
							class="ic l"
							[rcIc]="icon()"
						></i>
					}
					{{ title() }}
				</h1>
				@if (tabs().length > 1 && !envTabs()) {
					<span
						class="tabsr"
						role="tablist"
					>
						@for (t of deskTabs(); track t.key) {
							<span
								role="tab"
								tabindex="0"
								[class.on]="t.key === tabKey()"
								[attr.aria-selected]="t.key === tabKey()"
								[attr.data-tip]="t.part"
								(click)="openTab(t.key)"
								(keydown.enter)="openTab(t.key)"
							>
								{{ t.label }}
								@if (t.plan) {
									<i class="n">{{ t.plan.needs }}</i>
								}
							</span>
						}
						@if (moreTabs()) {
							<span
								role="button"
								tabindex="0"
								(click)="tabsOpen.set(true)"
								(keydown.enter)="tabsOpen.set(true)"
							>
								+{{ moreTabs() }} more ▾
							</span>
						}
					</span>
				}
				<span class="grow"></span>
				@if (pageAction.note(); as n) {
					<span class="sub">{{ n }}</span>
				}
				@if (pageAction.pick(); as pk) {
					<button
						type="button"
						class="pick"
						aria-haspopup="dialog"
						(click)="pickOpen.set(true)"
					>
						<small>{{ pk.label }}</small>
						{{ pickText(pk) }}
						<span class="car">▾</span>
					</button>
				}
				@if (isLater()) {
					<span class="chipg v">appears when built</span>
				}
				@for (a of titleActions(); track a.t) {
					@if (a.mark) {
						<span class="chipg m">{{ a.mark }}</span>
					}
					<button
						type="button"
						[class]="a.primary ? 'btn p' : a.tone ? 'btn ' + a.tone : 'btn'"
						[disabled]="a.disabled"
						(click)="a.run()"
					>
						@if (a.icon) {
							<i
								class="ic s"
								[rcIc]="a.icon"
							></i>
						}
						{{ a.t }}
					</button>
				}
			</div>
		}
		@if (tabsOpen()) {
			<div
				class="xov"
				(click)="tabsOpen.set(false)"
			>
				<div
					class="xpal"
					role="dialog"
					aria-modal="true"
					[attr.aria-label]="title() + ' tabs'"
					(click)="$event.stopPropagation()"
				>
					<div class="grp">{{ title() }}</div>
					@for (t of tabs(); track t.key) {
						<div
							class="it"
							role="option"
							tabindex="0"
							[class.on]="t.key === tabKey()"
							[attr.aria-selected]="t.key === tabKey()"
							(click)="openTab(t.key)"
							(keydown.enter)="openTab(t.key)"
						>
							<span class="tc">›</span>
							<span>{{ t.label }}</span>
							<kbd>{{ t.plan ? t.plan.needs : '↵' }}</kbd>
						</div>
					}
					<div
						class="grp"
						style="padding-bottom: 10px; text-transform: none; letter-spacing: 0"
					>
						↵ to open · esc to close
					</div>
				</div>
			</div>
		}
		@if (pickOpen() && pageAction.pick(); as pk) {
			<div
				class="xov"
				(click)="pickOpen.set(false)"
			>
				<div
					class="xpal"
					role="dialog"
					aria-modal="true"
					[attr.aria-label]="pk.label"
					(click)="$event.stopPropagation()"
				>
					<div class="grp">{{ pk.label }}</div>
					@for (o of pk.options; track o.value) {
						<div
							class="it"
							role="option"
							tabindex="0"
							[class.on]="o.value === pk.value"
							[attr.aria-selected]="o.value === pk.value"
							(click)="choosePick(pk, o.value)"
							(keydown.enter)="choosePick(pk, o.value)"
						>
							<span class="tc">›</span>
							<span>{{ o.label }}</span>
							<kbd>{{ o.value === pk.value ? 'open' : '↵' }}</kbd>
						</div>
					} @empty {
						<div class="it">
							<span class="tc">›</span>
							<span>Nothing to choose yet</span>
							<kbd></kbd>
						</div>
					}
					<div
						class="grp"
						style="padding-bottom: 10px; text-transform: none; letter-spacing: 0"
					>
						↵ to open · esc to close
					</div>
				</div>
			</div>
		}
		@if (notes().length) {
			<rc-k-blocks
				[blocks]="notes()"
				[icon]="icon()"
			/>
		}
		@if (s && !screen().startsWith('later-')) {
			@if (live()) {
				@switch (screen()) {
					@case ('overview') {
						<rc-overview-screen />
					}
					@case ('services') {
						<rc-services-screen />
					}
					@case ('layout') {
						<!-- Run › Layout and Move… (layouts brief, approved 7 Dec 2026). -->
						<rc-layout-screen [tab]="tabKey()" />
					}
					@case ('pulls') {
						<rc-pulls-screen />
					}
					@case ('code') {
						<rc-code-screen />
					}
					@case ('queues') {
						<rc-jobs-screen />
					}
					@case ('messages') {
						<rc-messages-screen />
					}
					@case ('clients') {
						<rc-clients-screen />
					}
					@case ('seo') {
						<rc-seo-screen />
					}
					@case ('costs') {
						<rc-costs-screen />
					}
					@case ('domains') {
						<rc-domains-screen />
					}
					@case ('deps') {
						@if (tabKey() === 'dismiss') {
							<rc-product
								[screen]="screen()"
								[tab]="tabKey()"
								vendor="github"
								noun="Dependencies"
							/>
						} @else {
							<rc-deps-screen />
						}
					}
					@case ('changes') {
						<rc-changes-screen />
					}
					@case ('pipeline') {
						<rc-pipelines-screen />
					}
					@case ('coverage') {
						<!-- Ship › Code › Coverage (brief CRmpBdP3ce62g1JoCAhh23, approved 24 Nov 2026). -->
						<rc-coverage-screen [tab]="tabKey()" />
					}
					@case ('droplets') {
						@if (tabKey() === 'list') {
							<rc-droplets-screen />
						} @else if (tabKey() === 'creating' || tabKey() === 'done' || tabKey() === 'destroy') {
							<rc-do-jobs [tab]="tabKey()" />
						} @else if (tabKey().startsWith('creating')) {
							<!-- The brief's drawings of a create at three moments: the live Creating view. -->
							<rc-do-jobs tab="creating" />
						} @else if (tabKey() === 'environment' || tabKey() === 'imageOpen') {
							<!-- A whole environment starts at the region step; an opened image is the image step. -->
							<rc-do-create [step]="tabKey() === 'imageOpen' ? 'image' : 'region'" />
						} @else {
							<rc-do-create [step]="tabKey()" />
						}
					}
					@case ('doaccount') {
						<rc-do-account-screen />
					}
					@case ('cfdomains') {
						<rc-cf-domains-screen />
					}
					@case ('deploy') {
						<rc-freeze-warning [environment]="tabKey()" />
						@if (deployOnServer()) {
							<rc-server-deploy-screen [environment]="tabKey()" />
						} @else {
							<rc-deploy-screen [environment]="tabKey()" />
						}
					}
					@case ('fleet') {
						<rc-fleet-screen />
					}
					@case ('scaling') {
						<!-- Run › Servers › Scaling (droplet brief Part 1, pictures 4 and 5). -->
						<rc-scaling-screen [tab]="tabKey()" />
					}
					@case ('livemap') {
						<rc-fleet-map />
					}
					@case ('balancing') {
						<!-- Run › Load balancing (droplet brief Part 6 and Part 7). -->
						<rc-balancing-screen [tab]="tabKey()" />
					}
					@case ('cfrotation') {
						<!-- Edge › Cloudflare › Server rotation (R5-B): the same component as the Servers tab. -->
						<rc-cf-rotation-screen />
					}
					@case ('agents') {
						<rc-agents-screen />
					}
					@case ('server') {
						@if (envOnServer()) {
							<rc-server-state />
						} @else {
							<rc-server-screen />
						}
					}
					@case ('infra') {
						@if (envOnServer()) {
							<rc-server-state />
						} @else {
							<rc-infra-screen />
						}
					}
					@case ('tail') {
						<!-- Live logs (D2.5): this Mac through the Mac helper, a server through its observer. -->
						<rc-fleet-logs [mode]="tabKey()" />
					}
					@case ('health') {
						@if (envOnServer()) {
							<rc-server-state />
						} @else {
							<rc-health-screen />
						}
					}
					@case ('secrets') {
						@if (tabKey() === 'rotate') {
							<rc-rotate-screen />
						} @else {
							<rc-secrets-screen [tab]="tabKey()" />
						}
					}
					@case ('apm') {
						<rc-apm-screen [tab]="tabKey()" />
					}
					@case ('alerts') {
						<!-- Alerts and incident (D2.6): the list, the chosen alert's page and the rules. -->
						<rc-fleet-alerts [tab]="tabKey()" />
					}
					@case ('dns') {
						<rc-dns-screen />
					}
				}
			} @else if (screen() === 'traces') {
				<!-- Real tracing (Release Path brief Part 6): VictoriaTraces on this computer, servers after DEC-TRACING-SERVERS. -->
				<rc-traces-screen [tab]="tabKey()" />
			} @else if (screen() === 'queries' && (envOnServer() || tabKey() === 'top')) {
				<!-- Database monitor on a server tab: observe.sh db-report (Release Path brief Q9). -->
				<rc-db-monitor />
			} @else if (product()) {
				<!-- The live pictures of these screen families (Servers Anywhere brief R2, frames 10 and 13). Analytics is on the
				phone too (round 7 Dec, R2 A: P-R2b); Networking keeps its approved phone frame. -->
				@if (screen() === 'cfanalytics') {
					<rc-analytics-family />
				}
				@if (!vp.phone() && screen() === 'cloudnet' && (tabKey() === 'firewalls' || tabKey() === 'vpc')) {
					<rc-network-family />
				}
				<!-- R2 cards over a product screen's own panels (round 7 Dec: G-14, G-16, G-17, G-20). -->
				<rc-product-families
					[screen]="screen()"
					[tab]="tabKey()"
				/>
				<!-- R2 cards over a product screen's own panels (round 7 Dec: G-02, G-04, G-08, G-09, G-11). -->
				<rc-product-figures
					[screen]="screen()"
					[tab]="tabKey()"
				/>
				<rc-product
					[screen]="screen()"
					[tab]="tabKey()"
					[vendor]="productVendor()"
					[noun]="s.label"
				/>
			} @else if (productScreens.isPending()) {
				<rc-loading what="Reading which screens have live data…" />
			} @else {
				<rc-planned-screen
					[info]="s"
					[tab]="tabKey()"
				/>
			}
		}
	`,
})
export class ScreenPage {
	private readonly router = inject(Router);
	protected readonly ctx = inject(ConsoleContext);
	protected readonly consoleState = inject(ConsoleState);
	protected readonly vp = inject(Viewport);
	protected readonly pageAction = inject(PageAction);
	protected readonly phoneTop = inject(PhoneTop);
	/** Live plan answer: a plan lock's badge shows until the feature is on (null while unknown). */
	private readonly features = injectPlanFeatures(
		() => this.ctx.projectId(),
		() => this.ctx.repoId(),
	);
	readonly screen = input('overview');
	readonly tab = input<string | undefined>(undefined);

	private readonly place = computed(() => {
		const m = this.ctx.repoMenu();
		return m ? placeOf(m) : new Map<string, string[]>();
	});
	protected readonly info = computed(() => this.ctx.repoMenu()?.screens[this.screen()]);
	protected readonly icon = computed(() => screenIcon(this.screen()));
	/** A provider's placeholder screen ("screens later") shows that provider's logo. */
	protected readonly titleVendor = computed(() =>
		SCREEN_LATER.test(this.screen())
			? this.ctx.repoMenu()?.menu.find((g) => g.subs.some((sub) => sub.items.includes(this.screen())))?.vendor
			: undefined,
	);
	/** Project › repository › group › sub-group; the last part is lit (approved frames). */
	protected readonly crumbParts = computed(() => {
		const p = this.place().get(this.screen()) ?? [];
		const head = [this.ctx.project()?.name, this.ctx.repo()?.name].filter((x): x is string => !!x);
		return this.screen() === 'overview' ? head : [...head, ...p];
	});
	protected readonly title = computed(
		() => this.info()?.label ?? (this.ctx.projects.isPending() ? '' : 'Not in this repository'),
	);
	protected readonly isLater = computed(() => this.ctx.repoMenu()?.later.includes(this.screen()) ?? false);
	/** Where the screen is about one environment, the phone shows the switch under the title. */
	protected readonly envDependent = computed(() => usesEnvironment(this.ctx.repoMenu(), this.screen()));
	protected readonly envs = computed(() => this.ctx.environments());
	/** The tabs row on a desktop shows seven at most: six, or five and the open one, then "+N more". */
	protected readonly deskTabs = computed(() => {
		const tabs = this.tabs();
		if (tabs.length <= 7) return tabs;
		const cur = tabs.findIndex((t) => t.key === this.tabKey());
		return cur >= 6 ? [...tabs.slice(0, 5), tabs[cur] as (typeof tabs)[number]] : tabs.slice(0, 6);
	});
	protected readonly moreTabs = computed(() => this.tabs().length - this.deskTabs().length);
	/** The phone shows three tab chips around the open one, then "+N". */
	protected readonly phoneTabs = computed(() => {
		const tabs = this.tabs();
		const start = Math.max(0, tabs.findIndex((t) => t.key === this.tabKey()) - 1);
		return tabs.slice(start, start + 3);
	});
	protected readonly tabsOpen = signal(false);
	/** Notes above a screen: a provider whose screens come later, or a screen this repository lacks. */
	protected readonly notes = computed<KitBlock[]>(() => {
		const out: KitBlock[] = [];
		const v = this.laterVendor();
		if (v)
			out.push({
				k: 'banner',
				tone: 'a',
				t: `${v} screens later. This repository's source code is on ${v}; its own screens are built the way ${v} works when it is first needed.`,
			});
		const s = this.info();
		if (!s) {
			if (this.ctx.projects.isSuccess())
				out.push({
					k: 'card',
					title: '',
					empty: {
						title: "This screen is not in this repository's menu.",
						text: 'Search finds only what this repository has.',
					},
				});
		} else if (this.screen().startsWith('later-'))
			out.push({ k: 'banner', tone: 'a', t: `Screens later. ${s.captions['list'] ?? ''}` });
		return out;
	});
	protected readonly tabs = computed(() => {
		const s = this.info();
		if (!s) return [];
		return Object.entries(s.states)
			.filter(([key, label]) => !!label && !s.offStates?.[key])
			.map(([key, label]) => ({
				key,
				label,
				off: s.offStates?.[key] ?? null,
				part: s.partStates?.[key] ?? null,
				plan: this.locked(s.planStates?.[key] ?? s.plan ?? null),
			}));
	});
	/** The lock while the account lacks its feature; null once Cloudflare says it is on. */
	private locked(lock: PlanLock | null): PlanLock | null {
		if (!lock) return null;
		return this.features()?.[lock.feature] ? null : lock;
	}
	/**
	 * A screen whose tabs are the repository's environments (Live deploy): the environment switch picks
	 * the tab, so no tab row repeats it (approved frames: one environment switch).
	 */
	protected readonly envTabs = computed(() => {
		const names = this.ctx.environments().map((e) => e.name);
		const tabs = this.tabs();
		return tabs.length > 0 && tabs.every((t) => names.includes(t.key));
	});
	protected readonly tabKey = computed(() => {
		const wanted = this.envTabs() ? this.consoleState.environment() : this.tab();
		const usable = this.tabs().filter((t) => !t.off);
		return usable.find((t) => t.key === wanted)?.key ?? usable[0]?.key ?? '';
	});
	protected readonly live = computed(() => {
		const tab = LIVE_TABS[this.screen()];
		if (tab === null) return true;
		// Live deploy is live on every environment: this computer runs the local pipeline, a server deploy.yml.
		if (this.screen() === 'deploy') return !!this.ctx.repo()?.environments.some((e) => e.name === this.tabKey());
		if (tab === undefined) return false;
		return Array.isArray(tab) ? tab.includes(this.tabKey()) : tab === this.tabKey();
	});
	protected readonly productScreens = injectProductScreens();
	/** A tab drawn from the console API's live product reads (DigitalOcean and Cloudflare lifecycle). */
	protected readonly product = computed(() => {
		const c = this.productScreens.data()?.[this.screen()];
		if (!c) return false;
		const t = this.tabKey();
		return c.tabs.includes(t) || ((t === 'creating' || t === 'restoring') && c.forms.length > 0);
	});
	protected readonly productVendor = computed(
		() => this.productScreens.data()?.[this.screen()]?.vendor ?? 'digitalocean',
	);

	/** The environment switch is on one that runs on a server (Run and Watch read it differently, C12). */
	protected readonly envOnServer = computed(
		() =>
			(this.ctx.repo()?.environments.find((e) => e.name === this.consoleState.environment())?.cloudId ?? null) !==
			null,
	);
	/** A Fleet page on this computer's environment: it draws its own title row (D2 `.xtop`, D3 `.xlt`). */
	protected readonly ownTop = computed(
		() =>
			!!this.info() &&
			// Live logs' Scrolled back and Past hour, yesterday (Docker's kept log) keep the page's title and tabs, as the
			// approved frames d-86 and d-88 draw them; its live tabs are D2.5's own page.
			((drawsOwnTop(this.screen()) && (this.screen() !== 'tail' || this.live())) ||
				// The phone's Create droplet draws its own title and step chips (DO plans brief, phone frames).
				(this.vp.phone() && this.screen() === 'droplets' && CREATE_TABS.includes(this.tabKey()))),
	);
	/** The open Live deploy tab is an environment that runs on a server. */
	protected readonly deployOnServer = computed(
		() => (this.ctx.repo()?.environments.find((e) => e.name === this.tabKey())?.cloudId ?? null) !== null,
	);
	/** A repository whose source-code vendor has no screens yet shows the Ship screens with a note. */
	protected readonly laterVendor = computed(() => {
		const repo = this.ctx.repo();
		if (!repo || repo.sourceCode.vendor === 'github') return null;
		return this.place().get(this.screen())?.[0] === 'Ship' ? VENDOR_NAMES[repo.sourceCode.vendor] : null;
	});

	constructor() {
		// An address that names an environment tab (Live deploy ?tab=staging) picks that environment.
		effect(() => {
			const t = this.tab() ?? '';
			if (this.envTabs() && this.tabs().some((x) => x.key === t))
				untracked(() => this.consoleState.setEnvironment(t));
		});
	}

	/** A provider's logo for a "screens later" title. */
	protected vendorLogo(v: Vendor): string {
		const l = VENDOR_LOGOS[v];
		return iconUrl(l.icon, 22, l.color);
	}

	/**
	 * The one button the title row repeats, as the approved frames were drawn: the screen's first main
	 * button, or the first that starts something (create, add, start, run, open …).
	 */
	protected readonly titleActions = computed((): TitleButton[] => {
		const all: TitleButton[] = this.pageAction.actions();
		// A screen whose approved frame draws several title buttons marks them (Run › Layout: Plan only, Save).
		const marked = all.filter((x) => x.title);
		if (marked.length) return marked;
		const a = all.find((x) => x.primary || TITLE_VERB.test(x.t));
		return a ? [a] : [];
	});
	/** The item choice's palette is open. */
	protected readonly pickOpen = signal(false);
	/** The chosen item's name on the pick, or a dash while there is nothing to choose. */
	protected pickText(pk: KitChoice): string {
		return pk.options.find((o) => o.value === pk.value)?.label ?? '—';
	}
	/** Escape closes the tabs list and the item choice (their footers say so). */
	protected closeLists(): void {
		this.tabsOpen.set(false);
		this.pickOpen.set(false);
	}
	protected choosePick(pk: KitChoice, value: string): void {
		this.pickOpen.set(false);
		pk.set(value);
	}

	protected openTab(key: string): void {
		this.tabsOpen.set(false);
		void this.router.navigate([], { queryParams: { tab: key }, queryParamsHandling: 'merge' });
	}
}
