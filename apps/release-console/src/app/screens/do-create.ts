import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	Injectable,
	afterNextRender,
	computed,
	effect,
	inject,
	input,
	linkedSignal,
	signal,
	untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import {
	BACKUP_HOURS,
	BACKUP_SHARE,
	BACKUP_WEEKDAYS,
	IMAGE_KIND_NAMES,
	SERVER_REGION,
	RUN_SIZES,
	SERVER_SIZES,
	TOOLS_ENVIRONMENT,
	VOLUME_PRICE_PER_GB,
	draftProblems,
	dropletCost,
	dropletRequestOf,
	namedVolume,
	namesFor,
	serverDraftOf,
	sizeFamily,
	type DoCatalog,
	type DoImage,
	type DoRegion,
	type DoSize,
	type DropletDraft,
	type ImageKind,
	type SizeFamily,
} from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { map, of } from 'rxjs';

import { DoCard } from './do-create-card';
import {
	type LayoutChoice,
	draftChoice,
	layoutBoot,
	layoutChip,
	layoutChoices,
	layoutDraft,
	layoutFrom,
	layoutKey,
	layoutLead,
	layoutNote,
	layoutReadFailure,
	layoutStop,
	layoutVolume,
} from './do-create-layout';
import { CHIP_ON, DoPlanPhone, dollars } from './do-create-phone';
import { DoPlanCard } from './do-create-plan';
import {
	OUR_REGIONS,
	PLAN_FITS,
	SSH_KEYS_URL,
	type Plan,
	type PlanAt,
	type PlanCatalog,
	type PlanView,
	diskType,
	hourly,
	money2,
	openAt,
	placeOf,
	planCatalog,
	planView,
	ram,
	regionGroups,
	regionLine,
	regionWords,
	stateOf,
	summaryOption,
	transfer,
} from './do-create-plans';
import { VendorState } from './vendor-screens';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { KitIconDirective } from '../kit/ic';
import { KitBanner, KitPanel, KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

/**
 * The Droplets tabs this page draws (DO plans brief D2: one page in DigitalOcean's order instead of seven steps).
 * On the phone the page draws its own title and step chips, so ScreenPage leaves its title row out for them.
 */
export const CREATE_TABS = ['region', 'environment', 'imageOpen', 'confirm', 'v5'];
/** The phone's steps (phone brief: one step at a time, the price always in view). */
export const PHONE_STEPS = ['Region', 'Image', 'Plan', 'Storage', 'Sign-in', 'Network', 'Name'] as const;
/** The phone shows four step chips, then "+N". */
const STEP_CHIPS = 4;

/** The image tabs, in DigitalOcean's order; Snapshots and Backups appear when the account has some. */
const IMAGE_TABS: ReadonlyArray<[ImageKind, string]> = [
	['os', 'OS'],
	['app', 'Solutions'],
	['custom', IMAGE_KIND_NAMES.custom],
	['snapshot', IMAGE_KIND_NAMES.snapshot],
	['backup', IMAGE_KIND_NAMES.backup],
];
/** The distributions in DigitalOcean's own order; any other follows. */
const OS_ORDER = ['Ubuntu', 'Debian', 'Fedora', 'CentOS', 'AlmaLinux', 'Rocky Linux'];
/** The folded OS list: the first three, then the chosen one, then Show all OS images. */
const OS_FOLD = 3;

export const gb = (mb: number): string => (mb < 1024 ? `${mb} MB` : `${+(mb / 1024).toFixed(1)} GB`);
export const money = (n: number): string => `$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;
const ist = (utcHour: number): string => {
	const m = (utcHour * 60 + 330) % 1440;
	return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const tick = (on: boolean): string => (on ? '☑' : '☐');

/** The cheapest size of these families in a region with at least this much of everything. */
export function cheapestAtLeast(
	sizes: DoSize[],
	families: readonly SizeFamily[],
	region: string,
	min: { vcpus: number; memoryMb: number; diskGb: number },
): DoSize | undefined {
	return sizes
		.filter(
			(s) =>
				families.includes(s.family) &&
				s.available &&
				s.regions.includes(region) &&
				s.vcpus >= min.vcpus &&
				s.memoryMb >= min.memoryMb &&
				s.diskGb >= min.diskGb,
		)
		.sort((a, b) => a.priceMonthly - b.priceMonthly)[0];
}

/** "26.04, 24.04 and 22.04 (LTS)": a distribution's versions as one phrase. */
export function versionsPhrase(names: string[]): string {
	const short = names.map((n) => n.replace(/ x64$/, ''));
	const lts = short.length > 0 && short.every((n) => n.endsWith(' (LTS)'));
	const list = lts ? short.map((n) => n.replace(/ \(LTS\)$/, '')) : short;
	const phrase = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : (list[0] ?? '');
	return lts ? `${phrase} (LTS)` : phrase;
}

/** One draft per repository, kept while the console is open, so leaving the page loses nothing. */
@Injectable({ providedIn: 'root' })
export class DropletDrafts {
	private readonly all = signal<Record<string, DropletDraft>>({});
	get(key: string): DropletDraft | undefined {
		return this.all()[key];
	}
	set(key: string, draft: DropletDraft): void {
		this.all.update((a) => ({ ...a, [key]: draft }));
	}
}

/**
 * DigitalOcean › Droplets › Create droplet (DO plans brief, approved 7 Dec 2026): on a laptop DigitalOcean's own
 * Create Droplet page in its order with the Summary in view (D2); on the phone one step at a time with the price bar.
 * Every list, plan and price is read live from DigitalOcean with the console's key when the page opens.
 */
@Component({
	selector: 'rc-do-create',
	imports: [
		NgTemplateOutlet,
		VendorState,
		PinBoxes,
		KitBlocks,
		KitBanner,
		KitPanel,
		KitPickDirective,
		KitDialog,
		KitIconDirective,
		DoCard,
		DoPlanCard,
		DoPlanPhone,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-vendor-state
			vendor="DigitalOcean"
			[answer]="q.data()"
			[pending]="q.isPending()"
			[failed]="q.isError()"
		>
			@if (catalog(); as c) {
				@let d = draft();
				<ng-template #envBanner>
					<rc-k-banner [hasAct]="envs().length > 1">
						@if (layoutChoice(); as lc) {
							{{ layoutLead(lc) }} · DigitalOcean's own Create Droplet page, in the same order, read live
							{{ when(readAt()) }}. The console starts from {{ layoutFrom(lc) }}; change anything before
							you create.
						} @else if (isTools()) {
							New droplet for the Release Console's own server (tools) · DigitalOcean's own Create Droplet
							page, in the same order, read live {{ when(readAt()) }}. The console starts from the agreed
							tools server ({{ toolsAgreed() }}, its volume, its own first-boot file); change anything
							before you create.
						} @else {
							New droplet for {{ d.environment }} · DigitalOcean's own Create Droplet page, in the same
							order, read live {{ when(readAt()) }}. The console starts from the agreed
							{{ d.environment }} server; change anything before you create.{{ resizeNote() }}
						}
						@for (e of envs(); track e) {
							<span
								k-act
								role="radio"
								tabindex="0"
								[class]="e === d.environment && !d.layoutServer ? 'chipg c' : 'chipg m'"
								[attr.aria-checked]="e === d.environment && !d.layoutServer"
								(click)="useEnvironment(e)"
								(keydown.enter)="useEnvironment(e)"
							>
								{{ e }}
							</span>
						}
						<!-- Layout-server brief L1, P1: one of a layout's servers with no droplet yet. -->
						@for (lc of layoutServers(); track layoutKey(lc)) {
							<span
								k-act
								role="radio"
								tabindex="0"
								[class]="layoutChosen(lc) ? 'chipg c' : 'chipg m'"
								[attr.aria-checked]="layoutChosen(lc)"
								(click)="useLayout(lc)"
								(keydown.enter)="useLayout(lc)"
							>
								{{ layoutChip(lc) }}
							</span>
						}
					</rc-k-banner>
				</ng-template>
				<!-- Layout-server brief LS2 A: another region stops Create; another plan or volume size is said. -->
				<ng-template #layoutBanners>
					@if (layoutReadWhy(); as why) {
						<rc-k-banner tone="a">{{ why }}</rc-k-banner>
					}
					@if (layoutStopWhy(); as why) {
						<rc-k-banner tone="a">{{ why }}</rc-k-banner>
					}
					@if (layoutNoteWhy(); as why) {
						<rc-k-banner tone="a">{{ why }}</rc-k-banner>
					}
				</ng-template>
				<ng-template #missingBanner>
					@if (c.missing.length) {
						<!-- The API's own words (a 403 while the rest reads is the account, not the key: owner, 7 Dec 2026). -->
						<rc-k-banner tone="a">
							{{
								c.missingWhy ??
									'DigitalOcean did not answer for ' +
										c.missing.join(', ') +
										'. Those choices stay empty until it does.'
							}}
						</rc-k-banner>
					}
				</ng-template>

				<!-- The region list, grouped by continent (laptop frame 3); always open on the phone's Region step. -->
				<ng-template #regionList>
					<div
						class="xpal"
						role="listbox"
						aria-label="Datacenter regions"
						style="width: 100%"
					>
						@for (g of regionGroups(); track g.name) {
							<div class="grp">{{ g.name }}</div>
							@for (r of g.regions; track r.slug) {
								@let w = regionWords(r);
								<div
									class="it"
									role="option"
									tabindex="0"
									[class.on]="r.slug === d.region"
									[attr.aria-selected]="r.slug === d.region"
									(click)="chooseRegion(r)"
									(keydown.enter)="chooseRegion(r)"
								>
									<i
										class="ic s"
										rcIc="tabler/world"
									></i>
									<span>
										{{ w.city }}
										<span class="m">· Datacenter {{ w.dc }} · {{ w.up }}</span>
									</span>
									@if (r.slug === d.region) {
										<i
											class="ic s g"
											rcIc="tabler/check"
										></i>
									} @else {
										<span></span>
									}
								</div>
							}
						}
					</div>
				</ng-template>
				<ng-template #regionCard>
					<rc-do-card
						title="Choose a datacenter region"
						small="GET /v2/regions"
					>
						@if (vp.phone()) {
							<ng-container [ngTemplateOutlet]="regionList" />
						} @else {
							<div class="fld">
								<select
									class="in"
									aria-label="Datacenter region"
									[attr.aria-expanded]="regionsOpen()"
									(mousedown)="toggleRegions($event)"
									(keydown)="regionKey($event)"
								>
									<option>{{ currentRegion() }}</option>
								</select>
							</div>
							@if (regionsOpen()) {
								<ng-container [ngTemplateOutlet]="regionList" />
							}
						}
					</rc-do-card>
				</ng-template>

				<ng-template #imageCard>
					<rc-do-card
						title="Choose an image"
						small="GET /v2/images"
					>
						<span
							class="tabsr"
							role="tablist"
							style="justify-self: start; max-width: 100%; overflow-x: auto"
						>
							@for (t of imageTabs(); track t[0]) {
								<span
									role="tab"
									tabindex="0"
									[class.on]="t[0] === imageTab()"
									[attr.aria-selected]="t[0] === imageTab()"
									(click)="imageTab.set(t[0])"
									(keydown.enter)="imageTab.set(t[0])"
								>
									{{ t[1] }}
								</span>
							}
						</span>
						@switch (imageTab()) {
							@case ('os') {
								<div style="display: grid; gap: 10px">
									@for (g of shownOs(); track g.name) {
										@let v = versionShown(g);
										<div
											role="radio"
											tabindex="0"
											[rcPick]="g.name === chosenOs()?.name"
											[attr.aria-checked]="g.name === chosenOs()?.name"
											[attr.aria-label]="g.name"
											(click)="pickImage(v)"
											(keydown.enter)="pickImage(v)"
										>
											<span class="row">
												<b style="font: 600 13.5px var(--f-body)">{{ g.name }}</b>
												@if (g.name === planOs()) {
													<span
														class="chipg m"
														style="justify-self: start"
													>
														RECOMMENDED
													</span>
												}
												<span style="flex: 1"></span>
												@if (g.versions.length > 1) {
													<span class="fld">
														<select
															class="in"
															[attr.aria-label]="g.name + ' version'"
															(click)="$event.stopPropagation()"
															(keydown.enter)="$event.stopPropagation()"
															(change)="pickVersion(g, $any($event.target).value)"
														>
															@for (x of g.versions; track x.id) {
																<option
																	[value]="x.id"
																	[selected]="x.id === v?.id"
																>
																	{{ x.name }}
																</option>
															}
														</select>
													</span>
												} @else {
													<span
														class="mono m"
														style="font-size: 11px"
													>
														{{ v?.name }}
													</span>
												}
											</span>
										</div>
									}
								</div>
								@if (osFolded()) {
									<button
										type="button"
										class="tc"
										style="font: 600 12.5px var(--f-body); justify-self: start"
										(click)="allOs.set(true)"
									>
										Show all OS images
									</button>
								}
								@if (osNote(); as n) {
									<div
										class="t m"
										style="font-size: 13px"
									>
										{{ n }}
									</div>
								}
							}
							@case ('app') {
								<div class="fld">
									<input
										class="in"
										type="search"
										placeholder="Search the Marketplace: Docker, WordPress, Node.js…"
										aria-label="Search the Marketplace"
										[value]="appSearch()"
										(input)="appSearch.set($any($event.target).value)"
									/>
								</div>
								<div [style]="grid">
									@for (i of apps(); track i.id) {
										<button
											type="button"
											role="radio"
											[rcPick]="isChosen(i)"
											[attr.aria-checked]="isChosen(i)"
											(click)="pickImage(i)"
										>
											<b style="font: 600 13.5px var(--f-body)">{{ i.name }}</b>
											<span
												class="mono m"
												style="font-size: 11px"
											>
												{{ i.distribution }} · at least {{ i.minDiskGb }} GB disk
											</span>
										</button>
									} @empty {
										<div class="t m">No Marketplace image matches.</div>
									}
								</div>
								<div
									class="t m"
									style="font-size: 13px"
								>
									{{ apps().length }} of {{ imagesOf('app').length }} shown; search narrows the list.
								</div>
							}
							@default {
								<rc-k-blocks [blocks]="imageTable()" />
							}
						}
					</rc-do-card>
				</ng-template>

				<ng-template #storageCards>
					<rc-do-card
						title="Volumes Block Storage"
						small="POST /v2/volumes"
					>
						@if (d.volumeName) {
							<!-- The console's own server: its volume, found by name or made (tools brief, T2 A). -->
							<button
								type="button"
								role="checkbox"
								aria-checked="true"
								aria-disabled="true"
								[rcPick]="true"
							>
								<b style="font: 600 13.5px var(--f-body)">
									{{ tick(true) }} Attach the console's volume {{ d.volumeName }}
								</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									Found by name on DigitalOcean and attached; made here ({{ d.volumeGb }} GB,
									{{ money2(d.volumeGb * volumePrice) }}/mo) only when it is missing. Kept when the
									droplet is rebuilt.
								</span>
								@if (toolsVolume(); as tv) {
									<span
										style="justify-self: start"
										[class]="'chipg ' + tv.tone"
									>
										{{ tv.words }}
									</span>
								}
							</button>
						} @else if (layoutVol(); as lv) {
							<!-- Layout-server brief L1, P2: the volume the layout gives this server. -->
							<button
								type="button"
								role="checkbox"
								[rcPick]="d.volumeGb > 0"
								[attr.aria-checked]="d.volumeGb > 0"
								(click)="patch({ volumeGb: d.volumeGb > 0 ? 0 : lv.gb })"
							>
								<b style="font: 600 13.5px var(--f-body)">{{ tick(d.volumeGb > 0) }} {{ lv.title }}</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ lv.words }}
								</span>
							</button>
						} @else {
							<button
								type="button"
								role="checkbox"
								[rcPick]="d.volumeGb > 0"
								[attr.aria-checked]="d.volumeGb > 0"
								(click)="patch({ volumeGb: d.volumeGb > 0 ? 0 : 100 })"
							>
								<b style="font: 600 13.5px var(--f-body)">
									{{ tick(d.volumeGb > 0) }} Add additional storage
								</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									NVMe network block storage you can detach and attach to another droplet at any time.
								</span>
							</button>
						}
						@if (d.volumeGb > 0 && !d.volumeName) {
							<div class="fld">
								<label>Size, GB</label>
								<input
									class="in"
									type="number"
									min="1"
									max="16384"
									aria-label="Volume size in GB"
									[value]="d.volumeGb"
									(change)="setVolume($any($event.target).value)"
								/>
							</div>
							<div class="fld">
								<label>Name</label>
								<div class="in">
									{{ d.names[0] }}-data · {{ money(d.volumeGb * volumePrice) }}/mo ({{
										money(volumePrice)
									}}
									per GB a month)
								</div>
							</div>
							<div [style]="grid">
								@for (f of volumeFormats; track f.key) {
									<button
										type="button"
										role="radio"
										[rcPick]="f.key === d.volumeFormat"
										[attr.aria-checked]="f.key === d.volumeFormat"
										(click)="patch({ volumeFormat: f.key })"
									>
										<b style="font: 600 13.5px var(--f-body)">{{ f.label }}</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											{{ f.note }}
										</span>
									</button>
								}
							</div>
						}
					</rc-do-card>
					<rc-do-card title="Backups">
						<button
							type="button"
							role="checkbox"
							[rcPick]="d.backups !== 'off'"
							[attr.aria-checked]="d.backups !== 'off'"
							(click)="patch({ backups: d.backups === 'off' ? 'weekly' : 'off' })"
						>
							<b style="font: 600 13.5px var(--f-body)">
								{{ tick(d.backups !== 'off') }} Enable automated backups
							</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								Restores the droplet if it fails.
							</span>
						</button>
						@if (d.backups !== 'off') {
							<div [style]="grid">
								@for (b of backupPlans(); track b.key) {
									<button
										type="button"
										role="radio"
										[rcPick]="b.key === d.backups"
										[attr.aria-checked]="b.key === d.backups"
										(click)="patch({ backups: b.key })"
									>
										<b style="font: 600 13.5px var(--f-body)">{{ b.label }}</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											{{ b.note }}
										</span>
									</button>
								}
							</div>
							@if (d.backups === 'weekly') {
								<div class="fld"><label>Day</label></div>
								<div
									class="row"
									style="flex-wrap: wrap"
								>
									@for (w of weekdays; track w) {
										<span
											role="radio"
											tabindex="0"
											[class]="w === d.backupWeekday ? 'chipg c' : 'chipg m'"
											[attr.aria-checked]="w === d.backupWeekday"
											(click)="patch({ backupWeekday: w })"
											(keydown.enter)="patch({ backupWeekday: w })"
										>
											{{ w }}
										</span>
									}
								</div>
							}
							<div class="fld"><label>Window starts (4 hours, UTC · IST)</label></div>
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								@for (h of hours; track h) {
									<span
										role="radio"
										tabindex="0"
										[class]="h === d.backupHour ? 'chipg c' : 'chipg m'"
										[attr.aria-checked]="h === d.backupHour"
										(click)="patch({ backupHour: h })"
										(keydown.enter)="patch({ backupHour: h })"
									>
										{{ h.toString().padStart(2, '0') }}:00 · {{ ist(h) }}
									</span>
								}
							</div>
						}
					</rc-do-card>
				</ng-template>

				<ng-template #authCard>
					<rc-do-card
						title="Authentication"
						small="GET /v2/account/keys"
					>
						<span
							class="tabsr"
							role="tablist"
							style="justify-self: start"
						>
							@for (t of authTabs; track t[0]) {
								<span
									role="tab"
									tabindex="0"
									[class.on]="t[0] === authTab()"
									[attr.aria-selected]="t[0] === authTab()"
									(click)="authTab.set(t[0])"
									(keydown.enter)="authTab.set(t[0])"
								>
									{{ t[1] }}
								</span>
							}
						</span>
						@if (authTab() === 'keys') {
							<div class="row">
								<b
									class="t"
									style="font-weight: 600"
								>
									Add an SSH key for authentication
								</b>
								<span style="flex: 1"></span>
								<button
									type="button"
									class="btn"
									(click)="addSshKey()"
								>
									Add SSH key
								</button>
							</div>
							<div style="display: grid; gap: 10px">
								@if (c.sshKeys.length) {
									<button
										type="button"
										role="checkbox"
										[rcPick]="allKeys()"
										[attr.aria-checked]="allKeys()"
										(click)="toggleAllKeys()"
									>
										<b style="font: 600 13.5px var(--f-body)">{{ tick(allKeys()) }} Select all</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											{{ d.sshKeyIds.length }} / {{ c.sshKeys.length }}
										</span>
									</button>
								}
								@for (k of c.sshKeys; track k.id) {
									<button
										type="button"
										role="checkbox"
										[rcPick]="d.sshKeyIds.includes(k.id)"
										[attr.aria-checked]="d.sshKeyIds.includes(k.id)"
										(click)="toggleKey(k.id)"
									>
										<b style="font: 600 13.5px var(--f-body)">
											{{ tick(d.sshKeyIds.includes(k.id)) }} {{ k.name }}
										</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											{{ k.fingerprint }}
										</span>
									</button>
								} @empty {
									<div class="t m">No SSH keys on this DigitalOcean account yet.</div>
								}
							</div>
						} @else {
							<dl
								class="xkv"
								style="font-size: 12.5px; gap: 8px 16px; margin: 0"
							>
								@for (f of authFacts; track f[0]) {
									<dt>{{ f[0] }}</dt>
									<dd style="white-space: normal">{{ f[1] }}</dd>
								}
							</dl>
						}
					</rc-do-card>
				</ng-template>

				<ng-template #networkCards>
					<rc-do-card title="Networking">
						<div
							class="t m"
							style="font-size: 13px"
						>
							Public addresses are optional. A private IPv4 address inside the VPC is always given.
						</div>
						<div style="display: grid; gap: 10px">
							<!-- Owner, 7 Dec 2026: optional, as the approved laptop and phone briefs draw it (DigitalOcean's
							     public_networking). Without it the droplet has no IPv6 either, so that tick goes with it. -->
							<button
								type="button"
								role="checkbox"
								[rcPick]="d.ipv4"
								[attr.aria-checked]="d.ipv4"
								(click)="patch(d.ipv4 ? { ipv4: false, ipv6: false } : { ipv4: true })"
							>
								<b style="font: 600 13.5px var(--f-body)">{{ tick(d.ipv4) }} Public IPv4 address</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									Sends and receives traffic from the internet. Untick to keep the droplet inside its
									VPC. On by default here:
									{{
										d.layoutServer
											? 'its tunnel and its updates go out through it; the other servers reach it on the private address.'
											: isTools()
												? 'its tunnel and its updates go out through it.'
												: 'Cloudflare reaches the shop through it.'
									}}
								</span>
							</button>
							<button
								type="button"
								role="checkbox"
								[rcPick]="d.ipv6"
								[off]="!d.ipv4"
								[attr.aria-checked]="d.ipv6"
								[attr.aria-disabled]="!d.ipv4"
								(click)="d.ipv4 && patch({ ipv6: !d.ipv6 })"
							>
								<b style="font: 600 13.5px var(--f-body)">{{ tick(d.ipv6) }} Public IPv6 address</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									Free. Harder to reach by address scanning.
								</span>
							</button>
						</div>
						<div class="fld">
							<label>VPC network</label>
							<select
								class="in"
								aria-label="VPC network"
								(change)="pickVpc($any($event.target).value)"
							>
								<option
									value=""
									[selected]="d.vpcId === null"
								>
									The region's default ·
									{{
										defaultVpc()
											? defaultVpc()?.name + ' · ' + defaultVpc()?.ipRange
											: 'made by DigitalOcean on first use'
									}}
								</option>
								@for (v of ownVpcs(); track v.id) {
									<option
										[value]="v.id"
										[selected]="v.id === d.vpcId"
									>
										{{ v.name }} · {{ v.ipRange }}
									</option>
								}
							</select>
						</div>
					</rc-do-card>
					<rc-do-card title="Monitoring">
						<button
							type="button"
							role="checkbox"
							[rcPick]="d.monitoring"
							[attr.aria-checked]="d.monitoring"
							(click)="patch({ monitoring: !d.monitoring })"
						>
							<b style="font: 600 13.5px var(--f-body)">
								{{ tick(d.monitoring) }} Improved metrics and monitoring (free)
							</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								Installs DigitalOcean's metrics agent for its graphs and alerts.
							</span>
						</button>
						<button
							type="button"
							role="checkbox"
							[rcPick]="d.agent"
							[attr.aria-checked]="d.agent"
							(click)="patch({ agent: !d.agent })"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ tick(d.agent) }} Droplet console agent</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								Lets DigitalOcean's web console open a shell.
							</span>
						</button>
					</rc-do-card>
					<rc-do-card title="Additional options">
						<button
							type="button"
							role="checkbox"
							[rcPick]="d.firstBoot"
							[attr.aria-checked]="d.firstBoot"
							[attr.aria-disabled]="isTools() || !!d.layoutServer"
							(click)="isTools() || !!d.layoutServer || patch({ firstBoot: !d.firstBoot })"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ tick(d.firstBoot) }} Startup scripts (free)</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{
									layoutBootWords() ??
										(isTools()
											? 'docker/release-console/first-boot.yaml (scripts/release-console/tools-first-boot.mjs)'
											: 'docker/production/first-boot.yaml')
								}}, filled in on this Mac when you create.
							</span>
							@if (!d.firstBoot) {
								<span
									class="chipg a"
									style="justify-self: start"
								>
									● a bare server: no deploy can reach it
								</span>
							}
						</button>
					</rc-do-card>
				</ng-template>

				<ng-template #nameCards>
					<rc-do-card title="Quantity">
						<div class="row">
							<button
								type="button"
								class="btn"
								aria-label="One droplet fewer"
								(click)="stepQuantity(-1)"
							>
								−
							</button>
							<span class="fld">
								<input
									class="in"
									type="number"
									min="1"
									max="10"
									aria-label="How many droplets"
									style="width: 70px; text-align: center"
									[value]="d.quantity"
									(change)="setQuantity($any($event.target).value)"
								/>
							</span>
							<button
								type="button"
								class="btn"
								aria-label="One droplet more"
								(click)="stepQuantity(1)"
							>
								+
							</button>
							<span class="t m">Deploy several droplets with the same configuration.</span>
						</div>
					</rc-do-card>
					<rc-do-card title="Give your droplet a name">
						<div class="fld">
							<input
								class="in"
								type="text"
								aria-label="Droplet name"
								[value]="d.names[0]"
								(change)="setName($any($event.target).value)"
							/>
							<span
								class="t m"
								style="font-size: 12px"
							>
								Letters, digits, dashes and dots only.
							</span>
							@if (d.quantity > 1) {
								<span
									class="t m"
									style="font-size: 12px"
								>
									All names: {{ d.names.join(', ') }}
								</span>
							}
						</div>
					</rc-do-card>
					<rc-do-card
						title="Finalize"
						small="GET /v2/projects"
					>
						<div [class]="vp.phone() ? 'fld' : 'g2'">
							<div class="fld">
								<label>Select a project</label>
								<select
									class="in"
									aria-label="Project"
									(change)="patch({ projectId: $any($event.target).value })"
								>
									@for (p of c.projects; track p.id) {
										<option
											[value]="p.id"
											[selected]="p.id === d.projectId"
										>
											{{ p.name }}
										</option>
									}
								</select>
							</div>
							<div class="fld">
								<label>Tags</label>
								<input
									class="in"
									type="text"
									aria-label="Tags"
									[value]="d.tags.join(', ')"
									(change)="setTags($any($event.target).value)"
								/>
							</div>
						</div>
					</rc-do-card>
				</ng-template>

				@if (vp.phone()) {
					<!-- The phone: our own design, one step at a time with the price bar (phone frames 2–10). -->
					<!-- One column as tall as the phone's page, so the price bar sits on the tab bar even under a short step. -->
					<div
						style="display: flex; flex-direction: column; gap: 14px; min-width: 0"
						[style.min-height.px]="fill()"
					>
						<h1
							class="plt"
							style="font-size: 28px"
						>
							New droplet
						</h1>
						<div
							class="row"
							role="tablist"
							aria-label="Steps"
							style="gap: 6px; overflow: hidden; white-space: nowrap"
						>
							@for (s of stepChips().chips; track s.i) {
								<span
									role="tab"
									tabindex="0"
									[class]="s.on ? 'chipg c' : 'chipg m'"
									[style]="s.on ? chipOn : ''"
									[attr.aria-selected]="s.on"
									(click)="phoneStep.set(s.i)"
									(keydown.enter)="phoneStep.set(s.i)"
								>
									{{ s.label }}
								</span>
							}
							@if (stepChips().rest; as rest) {
								<span
									class="chipg m"
									role="button"
									tabindex="0"
									(click)="phoneStep.set(rest.next)"
									(keydown.enter)="phoneStep.set(rest.next)"
								>
									+{{ rest.n }}
								</span>
							}
						</div>
						<ng-container [ngTemplateOutlet]="missingBanner" />
						<ng-container [ngTemplateOutlet]="layoutBanners" />
						@switch (phoneStep()) {
							@case (0) {
								<ng-container [ngTemplateOutlet]="envBanner" />
								<ng-container [ngTemplateOutlet]="regionCard" />
							}
							@case (1) {
								<ng-container [ngTemplateOutlet]="imageCard" />
							}
							@case (2) {
								@if (view(); as v) {
									<rc-do-plan-phone
										[view]="v"
										[regions]="phoneRegions()"
										[region]="d.region"
										(tab)="pickTab($event)"
										(option)="pickOption($event)"
										(plan)="pickPlan($event)"
										(pickRegion)="chooseRegion($event)"
									/>
								}
							}
							@case (3) {
								<ng-container [ngTemplateOutlet]="storageCards" />
							}
							@case (4) {
								<ng-container [ngTemplateOutlet]="authCard" />
							}
							@case (5) {
								<ng-container [ngTemplateOutlet]="networkCards" />
							}
							@default {
								<ng-container [ngTemplateOutlet]="nameCards" />
							}
						}
						<!-- On the console's server Create waits for the Mac (round 7 Dec, part E, as E-P1 draws it). -->
						@if (onServer() && lastStep()) {
							<div
								class="pcard"
								style="grid-template-columns: auto minmax(0, 1fr); align-items: start"
							>
								<span class="chipg m">On the Mac only</span>
								<span
									class="t"
									style="font-size: 13.5px"
								>
									Create fills in the first-boot file with the Mac’s own Infisical sign-in. Open the
									console on the Mac to create it.
								</span>
							</div>
						}
						@if (showBar()) {
							<div
								class="pcard"
								style="
									position: sticky;
									bottom: -14px;
									margin: auto -18px -14px;
									max-width: none;
									border-radius: 18px 18px 0 0;
									grid-template-columns: minmax(0, 1fr) auto auto;
									align-items: center;
									background: linear-gradient(180deg, #11263a, #0a1625);
									box-shadow: 0 -18px 40px -10px rgba(0, 0, 0, 0.7);
									z-index: 2;
								"
							>
								<span class="xk">
									<span class="l">
										{{ d.layoutServer ?? d.environment }} · {{ d.region.toUpperCase() }}
									</span>
									<span
										class="n"
										style="font-size: 24px"
									>
										<span>{{ dollars(cost().total) }}</span>
										<small>/mo</small>
									</span>
									<span
										class="mono m"
										style="font-size: 10px"
									>
										{{ hourly(cost().hourly) }}/hr · {{ d.size
										}}{{ cost().volume ? ' · volume ' + money2(cost().volume) : '' }}
									</span>
								</span>
								<button
									type="button"
									class="btn"
									aria-label="Compare two plans"
									[disabled]="!compared()"
									(click)="compareOpen.set(true)"
								>
									<i
										class="ic s"
										rcIc="tabler/scale"
									></i>
								</button>
								<button
									type="button"
									class="btn p"
									[disabled]="lastStep() && (problems().length > 0 || !!stop() || onServer())"
									(click)="phoneNext()"
								>
									{{ lastStep() ? 'Create Droplet' : 'Next ›' }}
								</button>
							</div>
						}
					</div>
				} @else {
					<ng-container [ngTemplateOutlet]="envBanner" />
					<ng-container [ngTemplateOutlet]="missingBanner" />
					<div
						class="g21"
						style="align-items: start"
					>
						<div style="display: grid; gap: 16px; align-content: start; min-width: 0">
							<ng-container [ngTemplateOutlet]="regionCard" />
							<ng-container [ngTemplateOutlet]="imageCard" />
							@if (step() === 'v5') {
								<ng-container [ngTemplateOutlet]="sliderCard" />
							} @else if (view(); as v) {
								<rc-do-plan
									[view]="v"
									[environment]="d.environment"
									[chip]="d.layoutServer ? 'layout plan · ' + d.layoutServer : null"
									[all]="allPlans()"
									(tab)="pickTab($event)"
									(option)="pickOption($event)"
									(plan)="pickPlan($event)"
									(showAll)="allPlans.set(true)"
								/>
							}
							<ng-container [ngTemplateOutlet]="storageCards" />
							<ng-container [ngTemplateOutlet]="authCard" />
							<ng-container [ngTemplateOutlet]="networkCards" />
							<ng-container [ngTemplateOutlet]="nameCards" />
						</div>
						<div
							style="display: grid; gap: 16px; align-content: start; min-width: 0; position: sticky; top: 0"
						>
							@if (toolsVolume()?.stop; as why) {
								<rc-k-banner tone="a">{{ why }}</rc-k-banner>
							}
							<ng-container [ngTemplateOutlet]="layoutBanners" />
							<div
								class="card"
								style="position: sticky; top: 16px"
							>
								<div class="ch">
									Summary
									<span class="sp"></span>
									@if (onServer()) {
										<span class="chipg m">On the Mac only</span>
									}
								</div>
								<div class="row">
									<i
										class="ic"
										rcIc="tabler/droplet"
									></i>
									<b
										class="t"
										style="font-weight: 600"
									>
										Compute
									</b>
									<span
										class="grow"
										style="flex: 1"
									></span>
									<b
										class="t"
										style="font-weight: 600"
									>
										{{ chosen()?.priced ? money2(cost().droplet) + '/mo' : '—' }}
									</b>
								</div>
								<dl
									class="xkv"
									style="font-size: 12.5px; gap: 8px 16px; margin: 0"
								>
									@for (row of summary(); track row[0]) {
										<dt>{{ row[0] }}</dt>
										<dd>{{ row[1] }}</dd>
									}
								</dl>
								@if (view()?.none) {
									<div
										class="t m"
										style="font-size: 13px"
									>
										No {{ view()?.tab }} plan can be chosen, so the Summary keeps your last plan.
									</div>
								}
								<div class="xk">
									<span class="l">Total cost</span>
									<span class="n">
										<span>{{ money2(cost().total) }}</span>
										<small>/month</small>
									</span>
									<span
										class="mono m"
										style="font-size: 11px"
									>
										{{ hourly(cost().hourly) }}/hour
									</span>
								</div>
								<button
									type="button"
									class="btn p"
									style="justify-content: center"
									[disabled]="!!stop() || onServer()"
									(click)="go('confirm')"
								>
									Create Droplet
								</button>
								<!-- E-D2: everything can be chosen anywhere; Create waits for the Mac. -->
								@if (onServer()) {
									<div
										class="t m"
										style="font-size: 13px"
									>
										<b class="tc">On the Mac only.</b>
										Create fills in the droplet’s first-boot file on the Mac, with the Mac’s own
										Infisical sign-in. Open the console on the Mac to create it; everything else
										here can be chosen from any device.
									</div>
								} @else {
									<div
										class="t m"
										style="font-size: 13px"
									>
										<i
											class="ic s"
											rcIc="tabler/key"
										></i>
										{{ createNote() }}
									</div>
								}
								<details>
									<summary
										class="t m"
										style="font-size: 13px; cursor: pointer; display: list-item"
									>
										The request the console will send
									</summary>
									<div
										class="xlog"
										style="max-height: 320px; white-space: pre; overflow: auto; -webkit-mask-image: none; mask-image: none"
									>
										<div style="white-space: pre">
											POST https://api.digitalocean.com/v2/droplets {{ requestText() }}
										</div>
									</div>
								</details>
							</div>
						</div>
					</div>
				}

				<!-- DigitalOcean's newer sizes, chosen by sliders (kept for the v5 chunk; not on SGP1 or BLR1). -->
				<ng-template #sliderCard>
					<rc-k-panel title="Choose a size GET /v2/sizes">
						<div [style]="grid">
							@for (g of sliderGroups; track g.key) {
								<button
									type="button"
									role="radio"
									[rcPick]="g.key === sliderGroup()"
									[attr.aria-checked]="g.key === sliderGroup()"
									(click)="sliderGroup.set(g.key)"
								>
									<b style="font: 600 13.5px var(--f-body)">{{ g.label }}</b>
									<span
										class="mono m"
										style="font-size: 11px"
									>
										{{ g.note }}
									</span>
								</button>
							}
						</div>
						@for (sl of sliders(); track sl.key) {
							<div class="fld">
								<label>{{ sl.label }} · {{ sl.text }} · up to {{ sl.max }}</label>
								<div
									role="slider"
									tabindex="0"
									style="padding: 8px 0; cursor: pointer; touch-action: none"
									[attr.aria-label]="sl.label"
									[attr.aria-valuemin]="0"
									[attr.aria-valuemax]="sl.values.length - 1"
									[attr.aria-valuenow]="sl.index"
									[attr.aria-valuetext]="sl.text"
									(pointerdown)="slide(sl.key, $event)"
									(pointermove)="slideMove(sl.key, $event)"
									(keydown)="slideKey(sl.key, $event)"
								>
									<div class="xmeter"><i [style.width.%]="sl.pct"></i></div>
								</div>
							</div>
						}
						@if (sliderPick(); as s) {
							<div [style]="grid">
								<button
									type="button"
									role="radio"
									[rcPick]="s.slug === d.size"
									[attr.aria-checked]="s.slug === d.size"
									(click)="pickSize(s)"
								>
									<b style="font: 600 13.5px var(--f-body)">
										{{ money(s.priceMonthly) }}
										<span class="m">/mo</span>
									</b>
									<span
										class="mono m"
										style="font-size: 11px"
									>
										{{ s.slug }} · {{ gb(s.memoryMb) }} · {{ s.vcpus }} vCPU · {{ s.diskGb }} GB
									</span>
								</button>
							</div>
						} @else {
							<div class="t ta">
								No size in {{ d.region }} has that much of everything. Move a slider down.
							</div>
						}
						<div class="t ta">
							Only in datacenters that offer it ({{ sliderSizes().length }} combinations in
							{{ d.region }}), and a droplet cannot move between this and a bundled plan later.
						</div>
					</rc-k-panel>
				</ng-template>

				@if (compareOpen()) {
					@if (comparePair(); as pair) {
						<rc-k-dialog
							[title]="'Compare · ' + d.region.toUpperCase()"
							(closed)="compareOpen.set(false)"
						>
							<table
								class="tb"
								style="table-layout: fixed"
							>
								<thead>
									<tr>
										<th></th>
										@for (p of pair; track p.slug) {
											<th>{{ dollars(p.priceMonthly ?? 0) }}/mo</th>
										}
									</tr>
								</thead>
								<tbody>
									@for (row of compareRows(); track row[0]) {
										<tr>
											<td>
												<b>{{ row[0] }}</b>
											</td>
											<td [class.tm]="row[0] === 'Fits'">{{ row[1] }}</td>
											<td [class.tm]="row[0] === 'Fits'">{{ row[2] }}</td>
										</tr>
									}
								</tbody>
							</table>
							<div
								class="row"
								style="justify-content: flex-end"
							>
								<button
									type="button"
									class="btn"
									(click)="useCompared()"
								>
									Use {{ dollars(compared()?.priceMonthly ?? 0) }}
								</button>
								<button
									type="button"
									class="btn p"
									(click)="compareOpen.set(false)"
								>
									Keep {{ dollars(chosen()?.priceMonthly ?? 0) }}
								</button>
							</div>
						</rc-k-dialog>
					}
				}

				@if (step() === 'confirm') {
					<rc-k-dialog
						[title]="'Create ' + d.names[0]"
						(closed)="go('region')"
					>
						<form
							style="display: contents"
							(submit)="$event.preventDefault(); create()"
						>
							<div class="t">
								A new {{ d.environment }} server, billed at
								<b>{{ money(cost().total) }} a month</b>
								from now.
								@if (isProduction()) {
									The shop keeps running where it is; nothing moves to this server until a deploy and
									the DNS switch.
								} @else {
									It is billed by the hour and stops costing when you destroy it.
								}
							</div>
							<div class="fld">
								<label>Type {{ d.environment }}</label>
								<input
									class="in"
									type="text"
									autocomplete="off"
									[attr.aria-label]="'Type ' + d.environment + ' to confirm'"
									[value]="typed()"
									(input)="typed.set($any($event.target).value)"
								/>
							</div>
							<div class="fld">
								<label>Admin password</label>
								<input
									class="in"
									type="password"
									autocomplete="new-password"
									aria-label="Admin password for the Recovery Console"
									(input)="password.set($any($event.target).value)"
								/>
							</div>
							<div class="fld">
								<label>Once more</label>
								<input
									class="in"
									type="password"
									autocomplete="new-password"
									aria-label="Admin password again"
									(input)="password2.set($any($event.target).value)"
								/>
							</div>
							<div class="fld">
								<label>May sign in over SSH</label>
								@if (emails().length) {
									<div
										class="row"
										style="flex-wrap: wrap"
									>
										@for (e of emails(); track e) {
											<span
												class="chipg c"
												role="button"
												tabindex="0"
												[attr.aria-label]="'Remove ' + e"
												(click)="removeEmail(e)"
												(keydown.enter)="removeEmail(e)"
											>
												{{ e }} ✕
											</span>
										}
									</div>
								}
								<input
									class="in"
									type="email"
									placeholder="an email, Enter"
									aria-label="Add a person who may sign in over SSH"
									(keydown.enter)="$event.preventDefault(); addEmail($any($event.target))"
									(blur)="addEmail($any($event.target))"
								/>
							</div>
							<div class="fld">
								<label>PIN</label>
								<rc-pin-boxes
									label="Console PIN to create"
									[autofocus]="false"
									[disabled]="busy()"
									(changed)="pin.set($event)"
								/>
								@if (confirmProblem(); as why) {
									<span class="err">{{ why }}</span>
								}
								@if (message(); as m) {
									<span class="err">{{ m }}</span>
								}
							</div>
							<div
								class="t m"
								style="font-size: 13px"
							>
								The admin password opens the Recovery Console when the network is down. It is hashed on
								this Mac into the first-boot file and never kept: save it in NordPass first.
							</div>
							<div
								class="row"
								style="justify-content: flex-end"
							>
								<button
									type="button"
									class="btn"
									(click)="go('region')"
								>
									Cancel
								</button>
								<button
									type="submit"
									[class]="isProduction() ? 'btn d' : 'btn p'"
									[disabled]="!!confirmProblem() || busy()"
								>
									{{ busy() ? 'Starting…' : 'Create and pay' }}
								</button>
							</div>
						</form>
					</rc-k-dialog>
				}
			}
		</rc-vendor-state>
	`,
})
export class DoCreateScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	private readonly drafts = inject(DropletDrafts);
	private readonly queries = inject(QueryClient);
	/** Run › Layout's Create this server opens the page with `layout=<environment>:<server>` (none outside a route). */
	private readonly asked = toSignal(
		(inject(ActivatedRoute, { optional: true })?.queryParamMap ?? of(convertToParamMap({}))).pipe(
			map((m) => m.get('layout')),
		),
		{ initialValue: null },
	);
	/** The Droplets tab: `region` (the page), `image` (the image list open), `confirm` (Create), `v5` (sliders). */
	readonly step = input('region');

	protected readonly vp = inject(Viewport);
	protected readonly when = when;
	protected readonly gb = gb;
	protected readonly money = money;
	protected readonly money2 = money2;
	protected readonly dollars = dollars;
	protected readonly hourly = hourly;
	protected readonly ist = ist;
	protected readonly tick = tick;
	protected readonly layoutKey = layoutKey;
	protected readonly layoutChip = layoutChip;
	protected readonly layoutLead = layoutLead;
	protected readonly layoutFrom = layoutFrom;

	protected readonly regionWords = regionWords;
	protected readonly chipOn = CHIP_ON;
	protected readonly weekdays = BACKUP_WEEKDAYS;
	protected readonly hours = BACKUP_HOURS;
	protected readonly volumePrice = VOLUME_PRICE_PER_GB;
	protected readonly grid = PICK_GRID;
	protected readonly planImage = serverDraftOf('x', 'staging').image;
	protected readonly authTabs = [
		['keys', 'SSH keys'],
		['password', 'Password'],
	] as const;
	protected readonly sliderGroups = [
		{ key: 'shared', label: 'Shared CPU', note: 'v5 Shared' },
		{ key: 'dedicated', label: 'Dedicated CPU', note: 'v5 General Purpose' },
	] as const;
	protected readonly volumeFormats = [
		{ key: 'ext4', label: 'Format ext4 and mount', note: 'at /mnt/<name>' },
		{ key: 'xfs', label: 'Format XFS and mount', note: 'at /mnt/<name>' },
		{ key: 'none', label: 'Leave it raw', note: 'format it yourself' },
	] as const;
	/** What each sign-in choice means here (the Password tab: the console always signs in with keys). */
	protected readonly authFacts = [
		['Keys picked here', 'go on root, which the first-boot file locks: no root sign-in'],
		['No key at all', 'DigitalOcean would email a root password, so pick one'],
		['Your own sign-in', 'the admin user, SSH only through the Cloudflare tunnel'],
		['Password sign-in over SSH', 'always off in the first-boot file'],
		['Recovery Console password', "the admin's, set from its hash; the password stays in NordPass"],
	] as const;

	private readonly slot = computed(() => this.ctx.repo()?.cloud.find((c) => c.vendor === 'digitalocean')?.id ?? '');
	/** Read when the page opens, every time (the owner: plans and prices live from DigitalOcean, never kept). */
	protected readonly q = injectQuery(() => ({
		queryKey: ['vendor', 'do-catalog', this.ctx.projectId(), this.ctx.repoId(), this.slot()],
		queryFn: () => this.api.doCatalog(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.slot()),
		enabled: !!this.slot(),
		staleTime: 0,
		refetchOnMount: 'always' as const,
	}));
	protected readonly catalog = computed<DoCatalog | null>(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	protected readonly readAt = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.readAt : null;
	});

	/** The repository's environments that run on this DigitalOcean account. */
	protected readonly envs = computed(() => {
		const on = (this.ctx.repo()?.environments ?? []).filter((e) => e.cloudId === this.slot()).map((e) => e.name);
		// The Release Console's own server, beside the environments (tools brief, T1 A).
		return [...(on.length ? on : ['staging']), TOOLS_ENVIRONMENT];
	});
	private readonly key = computed(() => `${this.ctx.projectId()}/${this.ctx.repoId()}`);
	protected readonly draft = computed<DropletDraft>(() => {
		const kept = this.drafts.get(this.key());
		if (kept) return kept;
		// envs() is never empty: it falls back to staging itself.
		const first =
			this.envs().find((e) => !/prod/i.test(e) && e !== TOOLS_ENVIRONMENT) ?? (this.envs()[0] as string);
		return serverDraftOf(this.ctx.projectId() ?? 'project', first);
	});

	/**
	 * Each environment's layout, as Run › Layout reads it (the same cached answer), for its servers with no droplet
	 * (layout-server brief LS1 A). The page never waits for it: the chips come when the layouts are read.
	 */
	/** The environments whose layouts are read, in the order of layoutQ's answers. */
	private readonly layoutEnvs = computed(() => this.envs().filter((e) => e !== TOOLS_ENVIRONMENT));
	protected readonly layoutQ = injectQuery(() => {
		const p = this.ctx.projectId() ?? '';
		const r = this.ctx.repoId() ?? '';
		const envs = this.layoutEnvs();
		return {
			queryKey: ['layout-servers', p, r, ...envs],
			queryFn: () =>
				Promise.all(
					envs.map((e) =>
						this.queries
							.fetchQuery({
								queryKey: ['layout', p, r, e],
								queryFn: () => this.api.layout(p, r, e),
								staleTime: 30_000,
							})
							.catch(() => null),
					),
				),
			enabled: !!p && !!r,
			placeholderData: [],
		};
	});
	protected readonly layoutServers = computed<LayoutChoice[]>(() => layoutChoices(this.layoutQ.data()));
	/** The layouts are read (not the page's placeholder). */
	private readonly layoutsRead = computed(() => this.layoutQ.isSuccess() && !this.layoutQ.isPlaceholderData());
	/**
	 * When the draft's layout server's environment could not be read (any refetch, such as on window focus): the
	 * read's own words for its banner, and the draft stays as it is (review R3 #5). '' when it was read.
	 */
	protected readonly layoutReadWhy = computed(() => {
		const d = this.draft();
		if (!d.layoutServer || !this.layoutsRead()) return '';
		const why = layoutReadFailure(this.layoutEnvs(), this.layoutQ.data(), d.environment);
		return why
			? `${d.environment}'s layout could not be read (${why}), so the draft for ${d.layoutServer} stays as it is.`
			: '';
	});
	/** The draft's layout server, from its layout once read, else from the draft itself. */
	protected readonly layoutChoice = computed<LayoutChoice | null>(() => {
		const d = this.draft();
		const found = this.layoutServers().find((c) => c.environment === d.environment && c.server === d.layoutServer);
		return found ?? draftChoice(d);
	});
	/** Volumes (L1, P2): the volume the layout gives the server, when it gives one. */
	protected readonly layoutVol = computed(() => {
		const c = this.layoutChoice();
		return c?.volume ? { ...layoutVolume(c), gb: c.volume } : null;
	});
	/** Additional options (L1): the layout server's own first-boot file. */
	protected readonly layoutBootWords = computed(() => {
		const c = this.layoutChoice();
		return c ? layoutBoot(c) : null;
	});
	protected readonly layoutStopWhy = computed(() => layoutStop(this.draft(), this.layoutChoice()));
	protected readonly layoutNoteWhy = computed(() => layoutNote(this.draft(), this.layoutChoice()));
	/** What keeps Create dimmed: the console's volume (tools) or a layout server's region (LS2 A). */
	protected readonly stop = computed(() => this.toolsVolume()?.stop || this.layoutStopWhy());
	/** The console's mode, read before anything is pressed: on its server Create is On the Mac only (part E). */
	private readonly mode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => this.api.consoleMode(),
		retry: false,
		staleTime: 60_000,
	}));
	protected readonly onServer = computed(() => this.mode.data()?.mode === 'server');

	protected readonly imageTab = signal<ImageKind>('os');
	protected readonly appSearch = signal('');
	protected readonly authTab = signal<'keys' | 'password'>('keys');
	protected readonly regionsOpen = signal(false);
	/** Show all OS images was pressed, or the page opened on the image list (the Image list open tab). */
	protected readonly allOs = linkedSignal(() => this.step() === 'image');
	/** Show all plans was pressed (the list stays open). */
	protected readonly allPlans = signal(false);
	protected readonly sliderGroup = signal<'shared' | 'dedicated'>('shared');
	private readonly sliderAt = signal<Record<string, number>>({});

	constructor() {
		afterNextRender(() => this.watchPage());
		// The DigitalOcean project named like this console project, once the lists arrive.
		effect(() => {
			const c = this.catalog();
			const d = this.draft();
			if (!c || d.projectId) return;
			// "Saha Textile" here is "saha-textile" there: compared by letters and digits only.
			const bare = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
			const name = bare(this.ctx.project()?.name ?? '');
			const match = c.projects.find((p) => bare(p.name) === name) ?? c.projects.find((p) => p.isDefault);
			if (match) this.patch({ projectId: match.id });
		});
		// Opened from Run › Layout: that server's chip, chosen once the layouts are read; the address then drops it.
		effect(() => {
			const want = this.asked();
			if (!want || !this.layoutsRead()) return;
			const c = this.layoutServers().find((x) => layoutKey(x) === want);
			untracked(() => {
				if (c) this.useLayout(c);
				void this.router.navigate([], {
					queryParams: { layout: null },
					queryParamsHandling: 'merge',
					replaceUrl: true,
				});
			});
		});
		// A layout server that has a droplet now (or left its layout) goes back to its environment's own server: only
		// when its layout was read; a failed read keeps the draft (and says why).
		effect(() => {
			const d = this.draft();
			if (!d.layoutServer || !this.layoutsRead() || this.asked() || this.layoutReadWhy()) return;
			if (!this.layoutServers().some((c) => c.environment === d.environment && c.server === d.layoutServer))
				untracked(() => this.useEnvironment(d.environment));
		});
	}

	protected patch(p: Partial<DropletDraft>): void {
		this.drafts.set(this.key(), { ...this.draft(), ...p });
	}
	protected go(tab: string): void {
		void this.router.navigate([], { queryParams: { tab }, queryParamsHandling: 'merge' });
	}
	/** Layout-server brief L1: the page set from the layout's own region, plan, volume and first-boot file. */
	protected useLayout(c: LayoutChoice): void {
		const d = this.draft();
		this.drafts.set(this.key(), {
			...layoutDraft(this.ctx.projectId() ?? 'project', c),
			sshKeyIds: d.sshKeyIds,
			projectId: d.projectId,
		});
		this.viewAt.set(null);
	}
	protected layoutChosen(c: LayoutChoice): boolean {
		const d = this.draft();
		return d.environment === c.environment && d.layoutServer === c.server;
	}
	protected useEnvironment(environment: string): void {
		const fresh = serverDraftOf(this.ctx.projectId() ?? 'project', environment);
		const d = this.draft();
		this.drafts.set(this.key(), { ...fresh, sshKeyIds: d.sshKeyIds, projectId: d.projectId });
		this.viewAt.set(null);
	}

	// ---- region
	protected readonly regionGroups = computed(() => regionGroups(this.catalog()?.regions ?? []));
	protected readonly currentRegion = computed(() => {
		const r = this.catalog()?.regions.find((x) => x.slug === this.draft().region);
		return r ? regionLine(r) : this.draft().region;
	});
	/** The phone's one-tap regions: the owner's two, and the chosen one when it is another. */
	protected readonly phoneRegions = computed(() => {
		const all = this.catalog()?.regions ?? [];
		const slugs = [...OUR_REGIONS, ...(OUR_REGIONS.includes(this.draft().region) ? [] : [this.draft().region])];
		return slugs.map((s) => all.find((r) => r.slug === s)).filter((r): r is DoRegion => !!r);
	});
	protected toggleRegions(e: Event): void {
		e.preventDefault();
		this.regionsOpen.update((o) => !o);
	}
	protected regionKey(e: KeyboardEvent): void {
		if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) this.toggleRegions(e);
		else if (e.key === 'Escape') this.regionsOpen.set(false);
	}
	protected readonly regionVpcs = computed(() =>
		(this.catalog()?.vpcs ?? []).filter((v) => v.region === this.draft().region),
	);
	protected readonly defaultVpc = computed(() => this.regionVpcs().find((v) => v.isDefault));
	protected readonly ownVpcs = computed(() => this.regionVpcs().filter((v) => !v.isDefault));
	protected pickVpc(id: string): void {
		this.patch({ vpcId: id || null });
	}
	/** A region from the list: its VPC goes back to the default, and a plan it lacks moves to one it offers. */
	protected chooseRegion(r: DoRegion): void {
		this.regionsOpen.set(false);
		if (!r.available) return;
		const d = this.draft();
		const vpcOk = d.vpcId && this.catalog()?.vpcs.some((v) => v.id === d.vpcId && v.region === r.slug);
		const pc = this.plans();
		const plan = pc?.plans.find((p) => p.slug === d.size);
		const at = this.at();
		const moved =
			pc && at && (!plan || stateOf(plan, r.slug) !== 'ok') ? openAt(pc, r.slug, at.tab, at.option).slug : null;
		this.patch({
			region: r.slug,
			vpcId: vpcOk ? d.vpcId : null,
			...(moved ? { size: moved, sizeFamily: sizeFamily(moved) } : {}),
		});
	}

	// ---- image
	protected readonly imageTabs = computed(() =>
		IMAGE_TABS.filter(([k]) => k === 'os' || k === 'app' || k === 'custom' || this.imagesOf(k).length > 0),
	);
	protected imagesOf(kind: ImageKind): DoImage[] {
		return (this.catalog()?.images ?? []).filter((i) => i.kind === kind);
	}
	/** One row per distribution, newest version first; GPU-only images go with the GPU droplets page. */
	protected readonly osGroups = computed(() => {
		const groups = new Map<string, DoImage[]>();
		for (const i of this.imagesOf('os')) {
			if (i.slug?.startsWith('gpu-')) continue;
			groups.set(i.distribution, [...(groups.get(i.distribution) ?? []), i]);
		}
		const rank = (n: string) => OS_ORDER.indexOf(n) + 1 || 99;
		return [...groups.entries()]
			.map(([name, versions]) => ({
				name,
				versions: versions.sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true })),
			}))
			.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
	});
	protected readonly chosenImage = computed(() => {
		const d = this.draft();
		return (this.catalog()?.images ?? []).find((i) =>
			typeof d.image === 'number' ? i.id === d.image : i.slug === d.image,
		);
	});
	protected readonly chosenOs = computed(() => {
		const img = this.chosenImage();
		return img?.kind === 'os' ? this.osGroups().find((g) => g.versions.some((v) => v.id === img.id)) : undefined;
	});
	/** The distribution of the agreed server image (Ubuntu): DigitalOcean's RECOMMENDED chip. */
	protected readonly planOs = computed(
		() => this.imagesOf('os').find((i) => i.slug === this.planImage)?.distribution ?? '',
	);
	protected readonly shownOs = computed(() =>
		this.allOs()
			? this.osGroups()
			: this.osGroups().filter((g, i) => i < OS_FOLD || g.name === this.chosenOs()?.name),
	);
	protected readonly osFolded = computed(() => this.shownOs().length < this.osGroups().length);
	protected versionShown(g: { name: string; versions: DoImage[] }): DoImage | undefined {
		return g.name === this.chosenOs()?.name ? this.chosenImage() : g.versions[0];
	}
	protected pickVersion(g: { versions: DoImage[] }, id: string): void {
		this.pickImage(g.versions.find((v) => String(v.id) === id));
	}
	protected readonly osNote = computed(() => {
		const g = this.osGroups().find((x) => x.name === this.planOs());
		if (!g) return '';
		return `${g.name} lists ${versionsPhrase(g.versions.map((v) => v.name))}. The version the console starts from follows the ${g.name} decision you have open.`;
	});
	protected readonly apps = computed(() => {
		const q = this.appSearch().trim().toLowerCase();
		return this.imagesOf('app')
			.filter((i) => !q || `${i.name} ${i.distribution}`.toLowerCase().includes(q))
			.sort((a, b) => a.name.localeCompare(b.name))
			.slice(0, 60);
	});
	protected isChosen(i: DoImage): boolean {
		return this.chosenImage()?.id === i.id;
	}
	protected pickImage(i: DoImage | undefined): void {
		if (!i) return;
		this.patch({
			imageKind: i.kind,
			image: i.slug && i.kind !== 'snapshot' && i.kind !== 'backup' ? i.slug : i.id,
		});
	}

	// ---- plan (DigitalOcean's tabs, CPU options, plans and disk sizes, read live)
	protected readonly plans = computed(() => {
		const c = this.catalog();
		return c ? planCatalog(c) : null;
	});
	/** The tab on view when it holds no plan to choose (Storage-Optimized): the Summary keeps the last plan. */
	private readonly viewAt = signal<PlanAt | null>(null);
	protected readonly at = computed<PlanAt | null>(() => {
		const pc = this.plans();
		if (!pc) return null;
		const d = this.draft();
		return this.viewAt() ?? placeOf(pc, d.size) ?? openAt(pc, d.region, pc.tabs[0]?.name ?? '').at;
	});
	protected readonly view = computed<PlanView | null>(() => {
		const pc = this.plans();
		const at = this.at();
		const d = this.draft();
		if (!pc || !at) return null;
		// A layout server's own plan is the one its layout names (L1: "layout plan · db-2").
		const lc = d.layoutServer ? this.layoutChoice() : null;
		return lc
			? planView(pc, d.region, d.size, at, d.environment, lc.size)
			: planView(pc, d.region, d.size, at, d.environment);
	});
	protected readonly chosen = computed<Plan | undefined>(() =>
		this.plans()?.plans.find((p) => p.slug === this.draft().size),
	);
	/** The plan chosen before this one (the Compare sheet's other side). */
	private readonly previous = signal<string | null>(null);
	protected pickTab(name: string): void {
		this.open((pc, region) => openAt(pc, region, name));
	}
	protected pickOption(option: string): void {
		const tab = this.at()?.tab ?? '';
		this.open((pc, region) => openAt(pc, region, tab, option));
	}
	private open(how: (pc: PlanCatalog, region: string) => { at: PlanAt; slug: string | null }): void {
		const pc = this.plans();
		if (!pc) return;
		const r = how(pc, this.draft().region);
		if (r.slug) this.pickPlan(r.slug);
		else this.viewAt.set(r.at);
	}
	protected pickPlan(slug: string): void {
		const was = this.draft().size;
		if (was !== slug) this.previous.set(was);
		this.patch({ size: slug, sizeFamily: sizeFamily(slug) });
		this.viewAt.set(null);
	}
	/** The sliders' pick (v5). */
	protected pickSize(s: DoSize): void {
		if (this.offered(s)) this.pickPlan(s.slug);
	}
	protected offered(s: DoSize): boolean {
		return s.available && s.regions.includes(this.draft().region);
	}

	// ---- sliders: real sizes only (kept for the v5 chunk)
	protected readonly sliderSizes = computed(() => {
		const fams: readonly SizeFamily[] = this.sliderGroup() === 'shared' ? ['v5shared'] : ['v5general'];
		return (this.catalog()?.sizes ?? []).filter((s) => fams.includes(s.family) && this.offered(s));
	});
	private valuesOf(key: 'vcpus' | 'memoryMb' | 'diskGb'): number[] {
		return [...new Set(this.sliderSizes().map((s) => s[key]))].sort((a, b) => a - b);
	}
	protected readonly sliders = computed(() => {
		const at = this.sliderAt();
		const current = this.catalog()?.sizes.find((s) => s.slug === this.draft().size);
		const make = (key: 'vcpus' | 'memoryMb' | 'diskGb', label: string, fmt: (n: number) => string) => {
			const values = this.valuesOf(key);
			const fallback = current
				? Math.max(
						0,
						values.findIndex((v) => v >= current[key]),
					)
				: 0;
			const index = Math.min(at[key] ?? fallback, Math.max(0, values.length - 1));
			const value = values[index] ?? 0;
			return {
				key,
				label,
				values,
				index,
				value,
				text: fmt(value),
				max: fmt(values[values.length - 1] ?? 0),
				pct: values.length > 1 ? (index / (values.length - 1)) * 100 : 0,
			};
		};
		return [
			make('vcpus', 'vCPU', (n) => String(n)),
			make('memoryMb', 'Memory', gb),
			make('diskGb', 'Disk', (n) => `${n} GB`),
		] as const;
	});
	protected readonly sliderPick = computed(() => {
		// sliders() always answers its three sliders, in this order.
		const [cpu, mem, dsk] = this.sliders();
		const fams: readonly SizeFamily[] = this.sliderGroup() === 'shared' ? ['v5shared'] : ['v5general'];
		return cheapestAtLeast(this.catalog()?.sizes ?? [], fams, this.draft().region, {
			vcpus: cpu.value,
			memoryMb: mem.value,
			diskGb: dsk.value,
		});
	});
	private setSlider(sl: { key: string; values: number[] }, index: number): void {
		const i = Math.max(0, Math.min(sl.values.length - 1, index));
		this.sliderAt.update((a) => ({ ...a, [sl.key]: i }));
		const s = this.sliderPick();
		if (s) this.patch({ sizeFamily: s.family, size: s.slug });
	}
	protected slide(key: string, e: PointerEvent): void {
		const el = e.currentTarget as HTMLElement;
		el.setPointerCapture?.(e.pointerId);
		this.slideTo(key, e, el);
	}
	protected slideMove(key: string, e: PointerEvent): void {
		if (e.buttons === 1) this.slideTo(key, e, e.currentTarget as HTMLElement);
	}
	private slideTo(key: string, e: PointerEvent, el: HTMLElement): void {
		const sl = this.sliders().find((s) => s.key === key);
		if (!sl || sl.values.length < 2) return;
		const r = el.getBoundingClientRect();
		const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
		this.setSlider(sl, Math.round(ratio * (sl.values.length - 1)));
	}
	protected slideKey(key: string, e: KeyboardEvent): void {
		const sl = this.sliders().find((s) => s.key === key);
		if (!sl) return;
		const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
		if (step === undefined) return;
		e.preventDefault();
		this.setSlider(sl, sl.index + step);
	}

	// ---- storage
	protected readonly backupPlans = computed(() => {
		const price = this.catalog()?.sizes.find((s) => s.slug === this.draft().size)?.priceMonthly ?? 0;
		return [
			{
				key: 'weekly' as const,
				label: 'Weekly',
				note: `kept 4 weeks · +${money(price * BACKUP_SHARE.weekly)}/mo (20%)`,
			},
			{
				key: 'daily' as const,
				label: 'Daily',
				note: `kept 7 days · +${money(price * BACKUP_SHARE.daily)}/mo (30%)`,
			},
		];
	});
	protected setVolume(v: string): void {
		const n = Math.round(Number(v));
		if (Number.isFinite(n)) this.patch({ volumeGb: Math.max(1, Math.min(16384, n)) });
	}

	// ---- authentication
	protected toggleKey(id: number): void {
		const ids = this.draft().sshKeyIds;
		this.patch({ sshKeyIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] });
	}
	protected readonly allKeys = computed(() => {
		const keys = this.catalog()?.sshKeys ?? [];
		return keys.length > 0 && keys.every((k) => this.draft().sshKeyIds.includes(k.id));
	});
	protected toggleAllKeys(): void {
		this.patch({ sshKeyIds: this.allKeys() ? [] : (this.catalog()?.sshKeys ?? []).map((k) => k.id) });
	}
	/** DigitalOcean's own page for the account's SSH keys; the list reads again when the console is back in view. */
	protected addSshKey(): void {
		window.open(SSH_KEYS_URL, '_blank', 'noopener');
	}

	// ---- quantity, name, project, tags
	protected setQuantity(v: string): void {
		const n = Math.max(1, Math.min(10, Math.round(Number(v)) || 1));
		this.patch({ quantity: n, names: namesFor(this.draft().names[0] as string, n) });
	}
	protected stepQuantity(by: number): void {
		this.setQuantity(String(this.draft().quantity + by));
	}
	protected setName(v: string): void {
		const name = v.trim();
		if (name) this.patch({ names: namesFor(name, this.draft().quantity) });
	}
	protected setTags(v: string): void {
		this.patch({ tags: [...new Set(v.split(/[,\s]+/).filter(Boolean))] });
	}

	// ---- the Summary (laptop) and the price bar (phone)
	protected readonly size = computed(() => this.catalog()?.sizes.find((s) => s.slug === this.draft().size));
	protected readonly cost = computed(() => dropletCost(this.draft(), this.size(), !!this.toolsVolume()?.found));
	/** The draft is the console's own server. */
	protected readonly isTools = computed(() => this.draft().environment === TOOLS_ENVIRONMENT);
	/** "$6, BLR1": the agreed tools plan's live price and the agreed region. */
	protected readonly toolsAgreed = computed(() => {
		const price = this.catalog()?.sizes.find((s) => s.slug === SERVER_SIZES[TOOLS_ENVIRONMENT])?.priceMonthly;
		return `${price === undefined ? '' : `${dollars(price)}, `}${SERVER_REGION.toUpperCase()}`;
	});
	/** SC1: production is created small and resized, CPU and RAM only, before launch; empty for the other environments. */
	protected readonly resizeNote = computed(() => {
		const slug = RUN_SIZES[this.draft().environment];
		if (!slug) return '';
		const to = this.catalog()?.sizes.find((s) => s.slug === slug);
		const words = to ? `${to.vcpus} vCPU · ${to.memoryMb / 1024} GB` : slug;
		return ` It is then resized, CPU and RAM only, to ${words} before launch, so its disk stays small enough to go back.`;
	});
	/** Where the console's volume stands in the chosen region: found, to be made, or unusable (with why). */
	protected readonly toolsVolume = computed(() => {
		const d = this.draft();
		const c = this.catalog();
		if (!d.volumeName || !c) return null;
		const v = namedVolume(d, c);
		// The read key may not list volumes: the create job looks the volume up by name with the full-access key.
		if (!v && c.missing.includes('volumes'))
			return { found: false, stop: '', tone: 'm', words: 'Create looks it up by name' };
		if (!v)
			return {
				found: false,
				stop: '',
				tone: 'c',
				words: `made here, ${d.volumeGb} GB, ${money2(d.volumeGb * VOLUME_PRICE_PER_GB)}/mo`,
			};
		if (v.region !== d.region) {
			const there = v.region.toUpperCase();
			return {
				found: false,
				stop: `${v.name} is in ${there}: a volume cannot change region. Pick ${there} or make the server there.`,
				tone: 'a',
				words: `in ${there}: cannot change region`,
			};
		}
		if (v.dropletIds.length)
			return {
				found: false,
				stop: `${v.name} is attached to another droplet.`,
				tone: 'a',
				words: 'attached to another droplet',
			};
		return { found: true, stop: '', tone: 'g', words: 'attached; nothing is made' };
	});
	protected readonly summary = computed<Array<[string, string]>>(() => {
		const d = this.draft();
		const p = this.chosen();
		const r = this.catalog()?.regions.find((x) => x.slug === d.region);
		const c = this.cost();
		const rows: Array<[string, string]> = [
			['Plan type', p?.tab ?? '—'],
			['CPU option', p ? summaryOption(p.option) : '—'],
			['vCPU', String(p?.vcpus ?? '—')],
			['RAM', p?.memoryMb ? ram(p.memoryMb) : '—'],
			['Disk', p?.diskGb ? `${p.diskGb} GB` : '—'],
			['Bandwidth', p?.transferTb ? transfer(p.transferTb) : '—'],
			['Slug', d.size],
			['Region', r ? `${regionWords(r).city} · ${regionWords(r).up}` : d.region],
		];
		// Extras the page adds to the bill, said beside the plan (the frames draw none chosen).
		const tv = this.toolsVolume();
		if (d.volumeName)
			rows.push([
				'Volume',
				tv?.found
					? `${namedVolume(d, this.catalog() as DoCatalog)?.sizeGb} GB · attached · ${d.volumeName}`
					: `${d.volumeGb} GB · ${money2(c.volume)}/mo · ${d.volumeName}`,
			]);
		else if (c.volume) rows.push(['Volume', `${d.volumeGb} GB · ${money2(c.volume)}/mo`]);
		if (c.backups) rows.push(['Backups', `${d.backups} · ${money2(c.backups)}/mo`]);
		if (d.quantity > 1) rows.push(['Droplets', String(d.quantity)]);
		return rows;
	});
	protected readonly createNote = computed(() => {
		const why =
			this.draft().sshKeyIds.length === 0 ? 'Select an SSH key to create this droplet.' : this.problems()[0];
		return why ? `${why} Create asks your PIN.` : 'Create asks your PIN.';
	});
	protected readonly problems = computed(() => {
		const c = this.catalog();
		return c ? draftProblems(this.draft(), c) : [];
	});
	protected readonly requestText = computed(() => JSON.stringify(dropletRequestOf(this.draft()), null, 2));

	// ---- the phone: one step at a time, the price bar, Compare
	protected readonly phoneStep = linkedSignal<number>(() =>
		this.step() === 'image' || this.step() === 'imageOpen' ? 1 : 0,
	);
	protected readonly lastStep = computed(() => this.phoneStep() === PHONE_STEPS.length - 1);
	/** Four chips from the step before the open one (done steps ticked), then "+N" for the rest. */
	protected readonly stepChips = computed(() => {
		const at = this.phoneStep();
		const start = Math.max(0, Math.min(at - 2, PHONE_STEPS.length - STEP_CHIPS));
		const chips = PHONE_STEPS.slice(start, start + STEP_CHIPS).map((name, n) => {
			const i = start + n;
			return { i, on: i === at, label: i < at ? `${name} ✓` : name };
		});
		const after = PHONE_STEPS.length - (start + STEP_CHIPS);
		return { chips, rest: after > 0 ? { n: after, next: start + STEP_CHIPS } : null };
	});
	protected phoneNext(): void {
		if (this.lastStep()) this.go('confirm');
		else this.phoneStep.update((s) => s + 1);
	}
	/** The bar stays in view, except over a family with nothing to make here (phone frame 9). */
	protected readonly showBar = computed(() => !(this.phoneStep() === 2 && this.view()?.none));
	/** The phone page's height inside its padding (6 px above, 14 below): the steps' column fills it. */
	protected readonly fill = signal(0);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	private readonly destroyRef = inject(DestroyRef);
	/** Follows the phone page's height, so the price bar stays on the tab bar under a short step. */
	private watchPage(): void {
		const page = this.host.nativeElement.closest<HTMLElement>('.pbody');
		if (!page || typeof ResizeObserver !== 'function') return;
		const seen = new ResizeObserver(() => this.fill.set(Math.max(0, page.clientHeight - 20)));
		seen.observe(page);
		this.destroyRef.onDestroy(() => seen.disconnect());
	}
	protected readonly compareOpen = signal(false);
	/**
	 * The plan the Compare sheet sets beside the chosen one: the one chosen before it, else the nearest cheaper plan
	 * the console knows a use for (the console's $12), else the nearest cheaper, else the next one up.
	 */
	protected readonly compared = computed<Plan | undefined>(() => {
		const pc = this.plans();
		const p = this.chosen();
		if (!pc || !p) return undefined;
		const region = this.draft().region;
		const ok = pc.plans.filter((x) => !x.hidden && x !== p && stateOf(x, region) === 'ok');
		const before = ok.find((x) => x.slug === this.previous());
		if (before) return before;
		const same = ok.filter((x) => x.tab === p.tab && x.option === p.option && x.disk === p.disk);
		const price = (x: Plan) => x.priceMonthly as number;
		const cheaper = same.filter((x) => price(x) < (p.priceMonthly as number)).sort((a, b) => price(b) - price(a));
		const dearer = same.filter((x) => price(x) >= (p.priceMonthly as number)).sort((a, b) => price(a) - price(b));
		return cheaper.find((x) => PLAN_FITS[x.slug]) ?? cheaper[0] ?? dearer[0];
	});
	protected readonly comparePair = computed<Plan[] | null>(() => {
		const a = this.compared();
		const b = this.chosen();
		if (!a || !b) return null;
		return [a, b].sort((x, y) => (x.priceMonthly as number) - (y.priceMonthly as number));
	});
	protected readonly compareRows = computed<Array<[string, string, string]>>(() => {
		const pair = this.comparePair() ?? [];
		const row = (label: string, f: (p: Plan) => string): [string, string, string] => [
			label,
			...(pair.map(f) as [string, string]),
		];
		return pair.length < 2
			? []
			: [
					row('vCPU', (p) => String(p.vcpus)),
					row('RAM', (p) => ram(p.memoryMb as number)),
					row('Disk', (p) => `${p.diskGb} GB ${diskType(p.option)}`),
					row('Transfer', (p) => transfer(p.transferTb as number)),
					row('Hourly', (p) => hourly(p.priceHourly)),
					row('Fits', (p) => PLAN_FITS[p.slug]?.words ?? '—'),
				];
	});
	protected useCompared(): void {
		const other = this.compared();
		if (other) this.pickPlan(other.slug);
		this.compareOpen.set(false);
	}

	// ---- Create (PIN, typed name, the admin's Recovery Console password)
	protected readonly typed = signal('');
	protected readonly password = signal('');
	protected readonly password2 = signal('');
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly isProduction = computed(() => /prod/i.test(this.draft().environment));
	/** Who may sign in over SSH: the project's list, changed here before the create if needed. */
	private readonly emailEdits = signal<string[] | null>(null);
	protected readonly emails = computed(() => this.emailEdits() ?? this.ctx.project()?.sshEmails ?? []);
	protected addEmail(input: HTMLInputElement): void {
		const e = input.value.trim().toLowerCase();
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return;
		input.value = '';
		if (!this.emails().includes(e)) this.emailEdits.set([...this.emails(), e]);
	}
	protected removeEmail(e: string): void {
		this.emailEdits.set(this.emails().filter((x) => x !== e));
	}
	protected readonly confirmProblem = computed(() => {
		if (this.problems().length) return this.problems()[0] as string;
		if (this.typed().trim() !== this.draft().environment) return `Type ${this.draft().environment} to confirm.`;
		const pw = this.password();
		if (pw.length < 12) return 'The admin password needs at least 12 characters.';
		if (pw !== this.password2()) return 'The two passwords differ.';
		if (!this.emails().length) return 'Add at least one person who may sign in over SSH.';
		if (this.pin().length !== PIN_LENGTH) return 'Type your console PIN.';
		return '';
	});
	protected async create(): Promise<void> {
		if (this.confirmProblem() || this.busy()) return;
		this.busy.set(true);
		this.message.set('');
		try {
			const job = await this.api.createDroplet(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.slot(), {
				pin: this.pin(),
				confirm: this.typed().trim(),
				draft: this.draft(),
				adminPassword: this.password(),
				sshEmails: this.emails(),
			});
			this.password.set('');
			this.password2.set('');
			void this.router.navigate([], {
				queryParams: { tab: 'creating', job: job.id },
				queryParamsHandling: 'merge',
			});
		} catch (err) {
			this.message.set(err instanceof Error ? err.message : 'The console API did not answer.');
		} finally {
			this.busy.set(false);
		}
	}

	/** Snapshots, backups and your own images: a table of them, the chosen one lit. */
	protected readonly imageTable = computed<KitBlock[]>(() => {
		const kind = this.imageTab();
		const backup = kind === 'backup';
		return [
			{
				k: 'card',
				title: `${IMAGE_KIND_NAMES[kind]} · ${this.imagesOf(kind).length}`,
				items: [
					{
						k: 'table',
						head: ['Name', ...(backup ? ['Droplet'] : []), 'Made', 'Size', 'Smallest disk', 'Regions'],
						empty: 'None on this account.',
						rows: this.imagesOf(kind).map((i) => ({
							id: String(i.id),
							sel: this.isChosen(i),
							cells: [
								{ t: i.name, pill: this.isChosen(i) ? ('c' as const) : undefined },
								...(backup ? [{ t: i.of ?? '—' }] : []),
								{ t: when(i.createdAt) },
								{ t: i.sizeGb === null ? '—' : `${i.sizeGb} GB` },
								{ t: `${i.minDiskGb} GB` },
								{ t: i.regions.join(', ') || '—' },
							],
						})),
						open: (row) => {
							const i = this.imagesOf(kind).find((x) => String(x.id) === row.id);
							if (i) this.pickImage(i);
						},
					},
				],
			},
		];
	});
}
