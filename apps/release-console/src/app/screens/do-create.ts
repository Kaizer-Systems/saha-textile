import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Injectable, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';

import {
	BACKUP_HOURS,
	BACKUP_SHARE,
	BACKUP_WEEKDAYS,
	DEDICATED_FAMILIES,
	IMAGE_KIND_NAMES,
	IMAGE_KINDS,
	SERVER_SIZES,
	SHARED_FAMILIES,
	SIZE_FAMILY_NAMES,
	VOLUME_PRICE_PER_GB,
	draftProblems,
	dropletCost,
	dropletRequestOf,
	namesFor,
	serverDraftOf,
	type DoCatalog,
	type DoImage,
	type DoRegion,
	type DoSize,
	type DropletDraft,
	type ImageKind,
	type SizeFamily,
} from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { VendorState } from './vendor-screens';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { KitBanner, KitPanel, KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

/** The seven steps, in DigitalOcean's own order (brief v7, screens-do.js). */
export const DO_STEPS = [
	['region', 'Region'],
	['image', 'Image'],
	['size', 'Size'],
	['storage', 'Storage and backups'],
	['auth', 'Sign-in'],
	['network', 'Network and extras'],
	['finalize', 'Name and confirm'],
] as const;
/** Tabs that are another view of a step. */
const STEP_OF: Record<string, string> = { v5: 'size', imageOpen: 'image', confirm: 'finalize' };

const COUNTRY: Record<string, string> = {
	nyc: 'USA',
	sfo: 'USA',
	atl: 'USA',
	ric: 'USA',
	tor: 'Canada',
	lon: 'United Kingdom',
	ams: 'Netherlands',
	fra: 'Germany',
	blr: 'India',
	sgp: 'Singapore',
	syd: 'Australia',
};
export const countryOf = (slug: string): string => COUNTRY[slug.replace(/\d+$/, '')] ?? '';

/** The distributions in DigitalOcean's own order; any other follows. */
const OS_ORDER = ['Ubuntu', 'Debian', 'Fedora', 'CentOS', 'AlmaLinux', 'Rocky Linux'];

export const gb = (mb: number): string => (mb < 1024 ? `${mb} MB` : `${+(mb / 1024).toFixed(1)} GB`);
export const money = (n: number): string => `$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;
const disk = (s: DoSize): string => (s.family === 'regular' ? 'SSD' : 'NVMe SSD');
const ist = (utcHour: number): string => {
	const m = (utcHour * 60 + 330) % 1440;
	return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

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

/** One draft per repository, kept while the console is open, so leaving a step loses nothing. */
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

/** DigitalOcean › Droplets › the seven create steps, read live from DigitalOcean. */
@Component({
	selector: 'rc-do-create',
	imports: [NgTemplateOutlet, VendorState, PinBoxes, KitBlocks, KitBanner, KitPanel, KitPickDirective, KitDialog],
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
				<rc-k-banner [hasAct]="envs().length > 1">
					New droplet for {{ d.environment }} · every choice on DigitalOcean's own create page, in the same
					order, read live {{ when(readAt()) }}. The console starts from the agreed {{ d.environment }}
					server; change anything before you confirm.
					@for (e of envs(); track e) {
						<span
							k-act
							role="radio"
							tabindex="0"
							[class]="e === d.environment ? 'chipg c' : 'chipg m'"
							[attr.aria-checked]="e === d.environment"
							(click)="useEnvironment(e)"
							(keydown.enter)="useEnvironment(e)"
						>
							{{ e }}
						</span>
					}
				</rc-k-banner>
				@if (c.missing.length) {
					<rc-k-banner tone="a">
						DigitalOcean did not let this key read: {{ c.missing.join(', ') }}. Those choices stay empty
						until the key may read them.
					</rc-k-banner>
				}
				<!-- Step cards two to a row, as the frames draw them; Storage's frame stacks its cards full width. -->
				<div
					[class]="stacked() ? '' : 'g2'"
					[style.display]="stacked() ? 'contents' : null"
				>
					@switch (stepKey()) {
						@case ('region') {
							<rc-k-panel title="Choose a region GET /v2/regions">
								<div [style]="grid">
									@for (r of c.regions; track r.slug) {
										<button
											type="button"
											role="radio"
											[rcPick]="r.slug === d.region"
											[off]="!r.available"
											[attr.aria-checked]="r.slug === d.region"
											(click)="pickRegion(r)"
										>
											<b style="font: 600 13.5px var(--f-body)">{{ r.name }}</b>
											<span
												class="mono m"
												style="font-size: 11px"
											>
												{{ countryOf(r.slug) }}{{ countryOf(r.slug) ? ' · ' : '' }}{{ r.slug }}
											</span>
											@if (!r.available) {
												<span
													class="chipg m"
													style="justify-self: start"
												>
													not taking new servers
												</span>
											} @else if (r.slug === d.region) {
												<span
													class="chipg c"
													style="justify-self: start"
												>
													● selected
												</span>
											} @else if (r.slug === planRegion) {
												<span
													class="chipg v"
													style="justify-self: start"
												>
													the agreed region
												</span>
											}
										</button>
									}
								</div>
							</rc-k-panel>
							<rc-k-panel title="Private network (VPC) GET /v2/vpcs">
								<div [style]="grid">
									<button
										type="button"
										role="radio"
										[rcPick]="d.vpcId === null"
										[attr.aria-checked]="d.vpcId === null"
										(click)="patch({ vpcId: null })"
									>
										<b style="font: 600 13.5px var(--f-body)">The region's default</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											{{ defaultVpc()?.name ?? 'made by DigitalOcean on first use'
											}}{{ defaultVpc() ? ' · ' + defaultVpc()?.ipRange : '' }}
										</span>
									</button>
									@for (v of regionVpcs(); track v.id) {
										@if (!v.isDefault) {
											<button
												type="button"
												role="radio"
												[rcPick]="d.vpcId === v.id"
												[attr.aria-checked]="d.vpcId === v.id"
												(click)="patch({ vpcId: v.id })"
											>
												<b style="font: 600 13.5px var(--f-body)">{{ v.name }}</b>
												<span
													class="mono m"
													style="font-size: 11px"
												>
													{{ v.ipRange }}
												</span>
											</button>
										}
									}
								</div>
								<div
									class="t m"
									style="font-size: 13px"
								>
									Droplets in the same VPC talk over private addresses. Give staging and production
									separate VPCs so neither can reach the other.
								</div>
							</rc-k-panel>
						}
						@case ('image') {
							<rc-k-panel title="Choose an image GET /v2/images · /v2/droplets/:id/backups">
								<span
									class="tabsr"
									role="tablist"
									style="justify-self: start; max-width: 100%; overflow-x: auto"
								>
									@for (k of imageKinds; track k) {
										<span
											role="tab"
											tabindex="0"
											[class.on]="k === imageTab()"
											[attr.aria-selected]="k === imageTab()"
											(click)="imageTab.set(k)"
											(keydown.enter)="imageTab.set(k)"
										>
											{{ imageKindNames[k] }}
											@if (k !== 'os' && k !== 'app') {
												<i class="n">{{ imagesOf(k).length }}</i>
											}
										</span>
									}
								</span>
								@switch (imageTab()) {
									@case ('os') {
										<div [style]="grid">
											@for (g of osGroups(); track g.name) {
												<button
													type="button"
													role="radio"
													[rcPick]="g.name === chosenOs()?.name"
													[attr.aria-checked]="g.name === chosenOs()?.name"
													(click)="pickImage(g.versions[0])"
												>
													<b style="font: 600 13.5px var(--f-body)">{{ g.name }}</b>
													<span
														class="mono m"
														style="font-size: 11px"
													>
														{{
															g.name === chosenOs()?.name
																? chosenImage()?.name
																: g.versions[0]?.name
														}}
														·
														{{ g.versions.length }}
														{{ g.versions.length === 1 ? 'version' : 'versions' }}
													</span>
												</button>
											}
										</div>
										@if (chosenOs(); as g) {
											<div
												class="row"
												style="flex-wrap: wrap"
											>
												@for (v of g.versions; track v.id) {
													<span
														role="radio"
														tabindex="0"
														[class]="isChosen(v) ? 'chipg c' : 'chipg m'"
														[attr.aria-checked]="isChosen(v)"
														(click)="pickImage(v)"
														(keydown.enter)="pickImage(v)"
													>
														{{ v.name
														}}{{ v.slug === planImage ? ' · our servers use this' : ''
														}}{{
															v.regions.length && !v.regions.includes(d.region)
																? ' · not in ' + d.region
																: ''
														}}
													</span>
												}
											</div>
										}
									}
									@case ('app') {
										<div class="fld">
											<label>Marketplace</label>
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
											{{ apps().length }} of {{ imagesOf('app').length }} shown; search narrows
											the list.
										</div>
									}
									@default {
										<rc-k-blocks [blocks]="imageTable()" />
									}
								}
								<div
									class="t m"
									style="font-size: 13px"
								>
									Versions and the Marketplace are listed live, so a new Ubuntu appears by itself.
								</div>
							</rc-k-panel>
						}
						@case ('size') {
							<rc-k-panel title="Choose a size GET /v2/sizes">
								<span
									class="tabsr"
									role="tablist"
									style="justify-self: start"
								>
									<span
										class="on"
										role="tab"
										aria-selected="true"
									>
										Bundled plans
									</span>
									<span
										role="tab"
										tabindex="0"
										(click)="go('v5')"
										(keydown.enter)="go('v5')"
									>
										Build your own (sliders)
									</span>
								</span>
								<div [style]="grid">
									@for (g of cpuGroups; track g.key) {
										<button
											type="button"
											role="radio"
											[rcPick]="g.key === cpuGroup()"
											[attr.aria-checked]="g.key === cpuGroup()"
											(click)="pickGroup(g.key)"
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
								@if (cpuGroup() !== 'gpu') {
									<div class="fld">
										<label>{{ cpuGroup() === 'shared' ? 'CPU option' : 'Kind' }}</label>
									</div>
									<div [style]="grid">
										@for (f of groupFamilies(); track f) {
											<button
												type="button"
												role="radio"
												[rcPick]="f === d.sizeFamily"
												[attr.aria-checked]="f === d.sizeFamily"
												(click)="pickFamily(f)"
											>
												<b style="font: 600 13.5px var(--f-body)">{{ familyNames[f] }}</b>
												<span
													class="mono m"
													style="font-size: 11px"
												>
													{{ familyCount(f) }} sizes in {{ d.region }}
												</span>
											</button>
										}
									</div>
								}
								<div [style]="grid">
									@for (s of familySizes(); track s.slug) {
										<button
											type="button"
											role="radio"
											[rcPick]="s.slug === d.size"
											[off]="!offered(s)"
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
												{{ gb(s.memoryMb) }} · {{ s.vcpus }} vCPU · {{ s.diskGb }} GB
												{{ disk(s) }} · {{ s.transferTb }} TB transfer{{
													offered(s) ? '' : ' · not in ' + d.region
												}}
											</span>
											@if (s.slug === planSize()) {
												<span
													class="chipg v"
													style="justify-self: start"
												>
													{{ d.environment }} plan
												</span>
											}
										</button>
									} @empty {
										<div class="t m">DigitalOcean lists no sizes of this kind.</div>
									}
								</div>
								<div
									class="t m"
									style="font-size: 13px"
								>
									Prices, memory, disk and transfer per size, read live with the regions each is
									offered in.
								</div>
							</rc-k-panel>
						}
						@case ('v5') {
							<rc-k-panel title="Choose a size GET /v2/sizes">
								<span
									class="tabsr"
									role="tablist"
									style="justify-self: start"
								>
									<span
										role="tab"
										tabindex="0"
										(click)="go('size')"
										(keydown.enter)="go('size')"
									>
										Bundled plans
									</span>
									<span
										class="on"
										role="tab"
										aria-selected="true"
									>
										Build your own (sliders)
									</span>
								</span>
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
												{{ s.slug }} · {{ gb(s.memoryMb) }} · {{ s.vcpus }} vCPU ·
												{{ s.diskGb }} GB {{ disk(s) }}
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
									The console names it by its size code, the same way the API does.
								</div>
							</rc-k-panel>
						}
						@case ('storage') {
							<rc-k-panel title="Extra storage POST /v2/volumes · then volumes: [id]">
								<div [style]="grid">
									<button
										type="button"
										role="checkbox"
										[rcPick]="d.volumeGb > 0"
										[attr.aria-checked]="d.volumeGb > 0"
										(click)="patch({ volumeGb: d.volumeGb > 0 ? 0 : 100 })"
									>
										<b style="font: 600 13.5px var(--f-body)">Add a block storage volume</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											{{ money(volumePrice) }} per GB a month
										</span>
										<span
											style="justify-self: start"
											[class]="d.volumeGb > 0 ? 'chipg c' : 'chipg m'"
										>
											{{
												d.volumeGb > 0
													? '● on'
													: 'not needed: the shop’s data fits the droplet’s disk'
											}}
										</span>
									</button>
								</div>
								<div class="fld">
									<label>Size, GB</label>
									<input
										class="in"
										type="number"
										min="1"
										max="16384"
										aria-label="Volume size in GB"
										[disabled]="d.volumeGb === 0"
										[value]="d.volumeGb || 100"
										(change)="setVolume($any($event.target).value)"
									/>
								</div>
								<div class="fld">
									<label>Name</label>
									<div class="in">
										{{ d.names[0] }}-data · {{ money(d.volumeGb * volumePrice) }}/mo
									</div>
								</div>
								<div [style]="grid">
									@for (f of volumeFormats; track f.key) {
										<button
											type="button"
											role="radio"
											[rcPick]="f.key === d.volumeFormat"
											[off]="d.volumeGb === 0"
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
							</rc-k-panel>
							<rc-k-panel title="DigitalOcean backups backups + backup_policy">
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
								@if (d.backups !== 'off') {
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
								<div
									class="t m"
									style="font-size: 13px"
								>
									The shop's own nightly database backup to Spaces runs whatever is chosen here; these
									are whole-disk copies on top.
								</div>
							</rc-k-panel>
						}
						@case ('auth') {
							<rc-k-panel title="SSH keys on this DigitalOcean account GET /v2/account/keys">
								<div [style]="grid">
									@for (k of c.sshKeys; track k.id) {
										<button
											type="button"
											role="checkbox"
											[rcPick]="d.sshKeyIds.includes(k.id)"
											[attr.aria-checked]="d.sshKeyIds.includes(k.id)"
											(click)="toggleKey(k.id)"
										>
											<b style="font: 600 13.5px var(--f-body)">{{ k.name }}</b>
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
							</rc-k-panel>
							<rc-k-blocks [blocks]="authFacts" />
						}
						@case ('network') {
							<rc-k-panel title="Network">
								<div [style]="grid">
									<button
										type="button"
										role="checkbox"
										aria-checked="true"
										aria-disabled="true"
										[rcPick]="true"
									>
										<b style="font: 600 13.5px var(--f-body)">Public IPv4 address</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											always: Cloudflare reaches the shop through it
										</span>
									</button>
									<button
										type="button"
										role="checkbox"
										[rcPick]="d.ipv6"
										[attr.aria-checked]="d.ipv6"
										(click)="patch({ ipv6: !d.ipv6 })"
									>
										<b style="font: 600 13.5px var(--f-body)">Public IPv6 address</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											free · can also be turned on later
										</span>
									</button>
									<button
										type="button"
										role="checkbox"
										aria-checked="true"
										aria-disabled="true"
										[rcPick]="true"
									>
										<b style="font: 600 13.5px var(--f-body)">Private address in the VPC</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											always on
										</span>
									</button>
								</div>
							</rc-k-panel>
							<rc-k-panel title="Monitoring and agents">
								<div [style]="grid">
									<button
										type="button"
										role="checkbox"
										[rcPick]="d.monitoring"
										[attr.aria-checked]="d.monitoring"
										(click)="patch({ monitoring: !d.monitoring })"
									>
										<b style="font: 600 13.5px var(--f-body)">
											Metrics agent (improved monitoring)
										</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											free · memory, disk and load graphs and alerts
										</span>
									</button>
									<button
										type="button"
										role="checkbox"
										[rcPick]="d.agent"
										[attr.aria-checked]="d.agent"
										(click)="patch({ agent: !d.agent })"
									>
										<b style="font: 600 13.5px var(--f-body)">Droplet console agent</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											lets DigitalOcean's web console open a shell
										</span>
									</button>
								</div>
							</rc-k-panel>
							<rc-k-panel title="First-boot file (startup script) user_data">
								<div [style]="grid">
									<button
										type="button"
										role="checkbox"
										[rcPick]="d.firstBoot"
										[attr.aria-checked]="d.firstBoot"
										(click)="patch({ firstBoot: !d.firstBoot })"
									>
										<b style="font: 600 13.5px var(--f-body)">docker/production/first-boot.yaml</b>
										<span
											class="mono m"
											style="font-size: 11px"
										>
											admin and deploy users, SSH on 127.0.0.1 only, Docker, cloudflared, UFW,
											swap, patches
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
								</div>
								<div
									class="t m"
									style="font-size: 13px"
								>
									Its values (your keys, the admin's password hash, the tunnel's token) are filled in
									on this Mac when you create; they never reach the browser.
								</div>
							</rc-k-panel>
							<rc-k-blocks [blocks]="afterCreate()" />
						}
						@case ('finalize') {
							<rc-k-panel title="Name and place">
								<div class="fld">
									<label>How many</label>
									<input
										class="in"
										type="number"
										min="1"
										max="10"
										aria-label="How many droplets"
										[value]="d.quantity"
										(change)="setQuantity($any($event.target).value)"
									/>
								</div>
								<div class="fld">
									<label>Name</label>
									<input
										class="in"
										type="text"
										aria-label="Droplet name"
										[value]="d.names[0]"
										(change)="setName($any($event.target).value)"
									/>
								</div>
								@if (d.quantity > 1) {
									<div class="fld">
										<label>All names</label>
										<div class="in">{{ d.names.join(', ') }}</div>
									</div>
								}
								<div class="fld">
									<label>Tags</label>
									@if (d.tags.length) {
										<div
											class="row"
											style="flex-wrap: wrap"
										>
											@for (t of d.tags; track t) {
												<span
													class="chipg c"
													role="button"
													tabindex="0"
													[attr.aria-label]="'Remove tag ' + t"
													(click)="removeTag(t)"
													(keydown.enter)="removeTag(t)"
												>
													{{ t }} ✕
												</span>
											}
										</div>
									}
									<input
										class="in"
										type="text"
										placeholder="add a tag, Enter"
										aria-label="Add a tag"
										(keydown.enter)="addTag($any($event.target))"
									/>
								</div>
								<div class="fld"><label>Project</label></div>
								<div [style]="grid">
									@for (p of c.projects; track p.id) {
										<button
											type="button"
											role="radio"
											[rcPick]="p.id === d.projectId"
											[attr.aria-checked]="p.id === d.projectId"
											(click)="patch({ projectId: p.id })"
										>
											<b style="font: 600 13.5px var(--f-body)">{{ p.name }}</b>
											<span
												class="mono m"
												style="font-size: 11px"
											>
												{{ p.isDefault ? 'the account default' : 'project' }}
											</span>
										</button>
									}
								</div>
								<div
									class="t m"
									style="font-size: 13px"
								>
									Tags are how the console and the metrics screens find a server, so a new droplet
									appears everywhere by itself. Up to 10 droplets in one request.
								</div>
							</rc-k-panel>
							<rc-k-blocks [blocks]="beforeCreate()" />
						}
					}
					@if (pairSummary()) {
						<ng-container [ngTemplateOutlet]="yourDroplet" />
					}
				</div>
				@if (!pairSummary()) {
					<ng-container [ngTemplateOutlet]="yourDroplet" />
				}
				<div
					class="row"
					style="justify-content: space-between; flex-wrap: wrap"
				>
					<button
						type="button"
						class="btn"
						(click)="back()"
					>
						{{ stepIndex() === 0 ? 'Cancel' : '‹ Back' }}
					</button>
					@if (stepIndex() < steps.length - 1) {
						<button
							type="button"
							class="btn p"
							(click)="next()"
						>
							Next: {{ nextLabel() }} ›
						</button>
					} @else {
						<button
							type="button"
							[class]="d.environment === 'production' ? 'btn d' : 'btn p'"
							[disabled]="problems().length > 0"
							(click)="go('confirm')"
						>
							Create {{ d.environment }} droplet
						</button>
					}
				</div>
				<ng-template #yourDroplet>
					<rc-k-panel title="Your droplet">
						<span
							k-ch
							class="chipg v"
						>
							{{ money(cost().total) }}/mo
						</span>
						<dl
							class="xkv"
							style="font-size: 12.5px; gap: 8px 16px"
						>
							@for (row of summary(); track row[0]) {
								<dt>{{ row[0] }}</dt>
								<dd [class]="summaryTone(row[2])">{{ row[1] }}</dd>
							}
						</dl>
						<div
							class="t m"
							style="font-size: 13px"
						>
							Prices and lists are read live from DigitalOcean each time you open this, so new sizes,
							regions and OS versions appear by themselves.
						</div>
						<details>
							<summary
								class="t m"
								style="font-size: 13px; cursor: pointer"
							>
								The request the console will send · about {{ money(cost().hourly) }} an hour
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
					</rc-k-panel>
				</ng-template>
				@if (step() === 'confirm') {
					<rc-k-dialog
						[title]="'Create ' + d.names[0]"
						(closed)="go('finalize')"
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
									(click)="go('finalize')"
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
	readonly step = input('region');

	protected readonly when = when;
	protected readonly gb = gb;
	protected readonly money = money;
	protected readonly disk = disk;
	protected readonly ist = ist;
	protected readonly countryOf = countryOf;
	protected readonly steps = DO_STEPS;
	protected readonly imageKinds = IMAGE_KINDS;
	protected readonly imageKindNames = IMAGE_KIND_NAMES;
	protected readonly familyNames = SIZE_FAMILY_NAMES;
	protected readonly weekdays = BACKUP_WEEKDAYS;
	protected readonly hours = BACKUP_HOURS;
	protected readonly volumePrice = VOLUME_PRICE_PER_GB;
	protected readonly planRegion = serverDraftOf('x', 'staging').region;
	protected readonly planImage = serverDraftOf('x', 'staging').image;
	protected readonly cpuGroups = [
		{ key: 'shared', label: 'Shared CPU · Basic', note: 'bursty work; the shop servers use it' },
		{ key: 'dedicated', label: 'Dedicated CPU', note: 'steady heavy work' },
		{ key: 'gpu', label: 'GPU', note: 'GPU droplets, not for the shop' },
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

	private readonly slot = computed(() => this.ctx.repo()?.cloud.find((c) => c.vendor === 'digitalocean')?.id ?? '');
	protected readonly q = injectQuery(() => ({
		queryKey: ['vendor', 'do-catalog', this.ctx.projectId(), this.ctx.repoId(), this.slot()],
		queryFn: () => this.api.doCatalog(this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.slot()),
		enabled: !!this.slot(),
		staleTime: 5 * 60_000,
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
		return on.length ? on : ['staging'];
	});
	private readonly key = computed(() => `${this.ctx.projectId()}/${this.ctx.repoId()}`);
	protected readonly draft = computed<DropletDraft>(() => {
		const kept = this.drafts.get(this.key());
		if (kept) return kept;
		// envs() is never empty: it falls back to staging itself.
		const first = this.envs().find((e) => !/prod/i.test(e)) ?? (this.envs()[0] as string);
		return serverDraftOf(this.ctx.projectId() ?? 'project', first);
	});

	protected readonly stepKey = computed(() => {
		const s = this.step();
		return s === 'imageOpen' ? 'image' : s === 'confirm' ? 'finalize' : s;
	});
	protected readonly stepIndex = computed(() => {
		const k = STEP_OF[this.step()] ?? this.step();
		return Math.max(
			0,
			DO_STEPS.findIndex(([s]) => s === k),
		);
	});

	protected readonly imageTab = signal<ImageKind>('os');
	protected readonly appSearch = signal('');
	protected readonly sliderGroup = signal<'shared' | 'dedicated'>('shared');
	private readonly sliderAt = signal<Record<string, number>>({});

	constructor() {
		// The DigitalOcean project named like this console project, once the lists arrive.
		effect(() => {
			const c = this.catalog();
			const d = this.draft();
			if (!c || d.projectId) return;
			const name = (this.ctx.project()?.name ?? '').toLowerCase();
			const match = c.projects.find((p) => p.name.toLowerCase() === name) ?? c.projects.find((p) => p.isDefault);
			if (match) this.patch({ projectId: match.id });
		});
	}

	protected patch(p: Partial<DropletDraft>): void {
		this.drafts.set(this.key(), { ...this.draft(), ...p });
	}

	protected readonly nextLabel = computed(() => DO_STEPS[this.stepIndex() + 1]?.[1] ?? '');

	protected go(tab: string): void {
		void this.router.navigate([], { queryParams: { tab }, queryParamsHandling: 'merge' });
	}
	protected next(): void {
		const n = DO_STEPS[this.stepIndex() + 1];
		if (n) this.go(n[0]);
	}
	protected back(): void {
		const p = DO_STEPS[this.stepIndex() - 1];
		this.go(p ? p[0] : 'list');
	}

	protected useEnvironment(environment: string): void {
		const fresh = serverDraftOf(this.ctx.projectId() ?? 'project', environment);
		const d = this.draft();
		this.drafts.set(this.key(), { ...fresh, sshKeyIds: d.sshKeyIds, projectId: d.projectId });
	}

	// ---- region
	protected readonly regionVpcs = computed(() =>
		(this.catalog()?.vpcs ?? []).filter((v) => v.region === this.draft().region),
	);
	protected readonly defaultVpc = computed(() => this.regionVpcs().find((v) => v.isDefault));
	protected pickRegion(r: DoRegion): void {
		if (!r.available) return;
		const d = this.draft();
		const vpcOk = d.vpcId && this.catalog()?.vpcs.some((v) => v.id === d.vpcId && v.region === r.slug);
		this.patch({ region: r.slug, vpcId: vpcOk ? d.vpcId : null });
	}

	// ---- image
	protected imagesOf(kind: ImageKind): DoImage[] {
		return (this.catalog()?.images ?? []).filter((i) => i.kind === kind);
	}
	protected readonly osGroups = computed(() => {
		const groups = new Map<string, DoImage[]>();
		for (const i of this.imagesOf('os')) {
			// DigitalOcean's GPU-ready images run only on GPU sizes: their own group, last.
			const name = i.slug?.startsWith('gpu-') ? `${i.distribution} for GPU droplets` : i.distribution;
			groups.set(name, [...(groups.get(name) ?? []), i]);
		}
		const rank = (n: string) => OS_ORDER.indexOf(n) + 1 || 99;
		return [...groups.entries()]
			.map(([name, versions]) => ({
				name,
				versions: versions.sort(
					(a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name),
				),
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

	// ---- size
	protected readonly cpuGroup = computed(() => {
		const f = this.draft().sizeFamily;
		return SHARED_FAMILIES.includes(f) ? 'shared' : f === 'gpu' ? 'gpu' : 'dedicated';
	});
	protected readonly groupFamilies = computed(() =>
		this.cpuGroup() === 'shared' ? SHARED_FAMILIES : DEDICATED_FAMILIES,
	);
	protected readonly planSize = computed(() => SERVER_SIZES[this.draft().environment] ?? '');
	protected offered(s: DoSize): boolean {
		return s.available && s.regions.includes(this.draft().region);
	}
	protected familyCount(f: SizeFamily): number {
		return (this.catalog()?.sizes ?? []).filter((s) => s.family === f && this.offered(s)).length;
	}
	protected readonly familySizes = computed(() =>
		(this.catalog()?.sizes ?? [])
			.filter((s) => s.family === this.draft().sizeFamily)
			.sort((a, b) => Number(this.offered(b)) - Number(this.offered(a)) || a.priceMonthly - b.priceMonthly),
	);
	protected pickGroup(g: 'shared' | 'dedicated' | 'gpu'): void {
		this.pickFamily(g === 'shared' ? 'regular' : g === 'gpu' ? 'gpu' : 'general');
	}
	protected pickFamily(f: SizeFamily): void {
		const first = (this.catalog()?.sizes ?? [])
			.filter((s) => s.family === f && this.offered(s))
			.sort((a, b) => a.priceMonthly - b.priceMonthly)[0];
		this.patch({ sizeFamily: f, size: first?.slug ?? this.draft().size });
	}
	protected pickSize(s: DoSize): void {
		if (!this.offered(s)) return;
		this.patch({ sizeFamily: s.family, size: s.slug });
	}

	// ---- sliders: real sizes only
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
	private setSlider(key: string, index: number): void {
		const sl = this.sliders().find((s) => s.key === key);
		if (!sl) return;
		const i = Math.max(0, Math.min(sl.values.length - 1, index));
		this.sliderAt.update((a) => ({ ...a, [key]: i }));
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
		this.setSlider(key, Math.round(ratio * (sl.values.length - 1)));
	}
	protected slideKey(key: string, e: KeyboardEvent): void {
		const sl = this.sliders().find((s) => s.key === key);
		if (!sl) return;
		const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
		if (step === undefined) return;
		e.preventDefault();
		this.setSlider(key, sl.index + step);
	}

	// ---- storage
	protected readonly backupPlans = computed(() => {
		const price = this.catalog()?.sizes.find((s) => s.slug === this.draft().size)?.priceMonthly ?? 0;
		return [
			{ key: 'off' as const, label: 'Off', note: 'the shop backs up its database to Spaces nightly' },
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

	// ---- sign-in
	protected toggleKey(id: number): void {
		const ids = this.draft().sshKeyIds;
		this.patch({ sshKeyIds: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] });
	}

	// ---- finalize
	protected setQuantity(v: string): void {
		const n = Math.max(1, Math.min(10, Math.round(Number(v)) || 1));
		this.patch({ quantity: n, names: namesFor(this.draft().names[0] as string, n) });
	}
	protected setName(v: string): void {
		const name = v.trim();
		if (name) this.patch({ names: namesFor(name, this.draft().quantity) });
	}
	protected addTag(input: HTMLInputElement): void {
		const t = input.value.trim();
		input.value = '';
		if (t && !this.draft().tags.includes(t)) this.patch({ tags: [...this.draft().tags, t] });
	}
	protected removeTag(t: string): void {
		this.patch({ tags: this.draft().tags.filter((x) => x !== t) });
	}

	protected readonly projectName = computed(() => {
		const id = this.draft().projectId;
		return this.catalog()?.projects.find((p) => p.id === id)?.name ?? 'the account default';
	});
	/** The environment's own domains, which get Cloudflare records after the droplet is up. */
	protected readonly domains = computed(
		() => this.ctx.repo()?.environments.find((e) => e.name === this.draft().environment)?.domains ?? [],
	);

	// ---- summary
	protected readonly size = computed(() => this.catalog()?.sizes.find((s) => s.slug === this.draft().size));
	protected readonly cost = computed(() => dropletCost(this.draft(), this.size()));
	// ---- confirm (PIN, typed name, the admin's Recovery Console password)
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

	protected readonly vp = inject(Viewport);
	/** A step with one card pairs it with the summary, two cards to a row (as the approved size step). */
	protected readonly pairSummary = computed(() => ['image', 'size', 'v5'].includes(this.stepKey()));
	protected readonly stacked = computed(() => this.vp.phone() || this.stepKey() === 'storage');
	/** The picker cards' grid, as on the approved create steps. */
	protected readonly grid = PICK_GRID;
	/** A summary value's colour in the kit: chosen (cyan), fine (green), to check (amber), not yet (muted). */
	protected summaryTone(word: string): string {
		return ({ cy: 'tc', ok: 'tg', amber: 'ta', muted: 'm' } as Record<string, string>)[word] ?? '';
	}
	/** Snapshots, backups and your own images: a table of them, the chosen one lit. */
	protected readonly imageTable = computed<KitBlock[]>(() => {
		const kind = this.imageTab();
		const backup = kind === 'backup';
		return [
			{
				k: 'card',
				title: `${this.imageKindNames[kind]} · ${this.imagesOf(kind).length}`,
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
	protected readonly authFacts: KitBlock[] = [
		{
			k: 'card',
			title: 'What happens to each choice',
			items: [
				{
					k: 'kv',
					pairs: [
						['Keys picked here', 'go on root, which the first-boot file locks: no root sign-in'],
						['No key at all', 'DigitalOcean would email a root password, so pick one'],
						['Your own sign-in', 'the admin user, SSH only through the Cloudflare tunnel'],
						['Password sign-in over SSH', 'always off in the first-boot file'],
						['Recovery Console password', "the admin's, set from its hash; the password stays in NordPass"],
					],
				},
			],
		},
	];
	protected readonly afterCreate = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: 'Applied right after creation',
			items: [
				{
					k: 'kv',
					pairs: [
						['Cloud Firewall', `${this.draft().names[0]} · 443 from Cloudflare's ranges only`],
						['Project', this.projectName()],
						['DNS records at Cloudflare', this.domains().join(', ') || 'none for this environment'],
					],
				},
			],
		},
	]);
	protected readonly beforeCreate = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: 'Before you create',
			items: [
				{
					k: 'kv',
					pairs: [
						['Monthly cost', `${money(this.cost().total)} (about ${money(this.cost().hourly)} an hour)`],
						['DNS records to add', this.domains().join(', ') || 'none'],
						['Written to the audit log', 'yes, with the full request'],
					],
				},
			],
		},
		...(this.problems().length
			? [{ k: 'banner' as const, tone: 'a' as const, t: `Not ready to create: ${this.problems().join(' ')}` }]
			: []),
	]);
	protected readonly problems = computed(() => {
		const c = this.catalog();
		return c ? draftProblems(this.draft(), c) : [];
	});
	protected readonly requestText = computed(() => JSON.stringify(dropletRequestOf(this.draft()), null, 2));
	protected readonly summary = computed<[string, string, string][]>(() => {
		const d = this.draft();
		const c = this.catalog();
		const reached = (k: string) => this.stepIndex() >= DO_STEPS.findIndex(([s]) => s === k);
		const region = c?.regions.find((r) => r.slug === d.region);
		const img = this.chosenImage();
		const s = this.size();
		const keys = (c?.sshKeys ?? []).filter((k) => d.sshKeyIds.includes(k.id)).map((k) => k.name);
		const row = (step: string, label: string, value: string, cls = ''): [string, string, string] =>
			reached(step) ? [label, value, cls] : [label, '—', 'muted'];
		return [
			row('region', 'Region', `${region?.name ?? d.region} · ${d.vpcId ? 'own VPC' : 'default VPC'}`, 'cy'),
			row('image', 'Image', img ? `${img.distribution} ${img.name}` : String(d.image), 'cy'),
			row(
				'size',
				'Size',
				s ? `${SIZE_FAMILY_NAMES[s.family]} · ${gb(s.memoryMb)} · ${s.vcpus} vCPU · ${s.diskGb} GB` : d.size,
				'cy',
			),
			row(
				'storage',
				'Volume and backups',
				`${d.volumeGb ? `${d.volumeGb} GB volume` : 'no volume'} · backups ${d.backups}`,
			),
			row(
				'auth',
				'Sign-in',
				keys.length ? `SSH key ${keys.join(', ')}` : 'no key picked',
				keys.length ? 'ok' : 'amber',
			),
			row(
				'network',
				'Network',
				[
					d.ipv6 ? 'IPv4 + IPv6' : 'IPv4',
					d.monitoring ? 'metrics agent' : '',
					d.firstBoot ? 'first-boot file' : '',
				]
					.filter(Boolean)
					.join(' · '),
			),
			row('finalize', 'Name', `${d.names.join(', ')} · ${this.projectName()}`),
		];
	});
}
