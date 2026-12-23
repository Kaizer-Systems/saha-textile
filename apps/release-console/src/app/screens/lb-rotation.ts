import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { VISITOR_PARTS, type VisitorPart } from '@saha-textile/release-console-contracts';

import { type LbFigure, LbFigures } from './lb-figures';
import {
	type LbModel,
	type LbServer,
	type LbWatcher,
	changeTime,
	heardWords,
	lastNamesOf,
	serverRefusal,
	short,
	watchWords,
} from './lb-model';
import { type KitBlock, KitBlocks } from '../kit/blocks';

const ROLE: Record<string, string> = {
	leader: 'leader',
	follower: 'follower',
	'never-leads': 'never leads',
	main: 'main',
	standby: 'standby',
};

/**
 * Cloudflare's part of load balancing (droplet brief Part 7, picture 4 on every placement, R5-B): one component in
 * two places, Run › Load balancing › Servers and Edge › Cloudflare › Server rotation. The banner while a server is out;
 * the figures; the rotation with one column per Cloudflare name ("in" with its share, "out", or "—" for a part the
 * server does not run); the servers with no public address; the watchers (Phase C: "—" until they report); the rules;
 * the changes to Cloudflare's addresses. The phone and the tablet draw each server as a card. On Local, the kit's empty
 * state: this Mac isn't behind Cloudflare.
 */
@Component({
	selector: 'rc-lb-rotation',
	imports: [NgTemplateOutlet, LbFigures, KitBlocks],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let m = model();
		@if (m.local) {
			<rc-k-blocks
				[blocks]="localBlocks()"
				icon="tabler/arrows-shuffle"
			/>
		} @else if (phone()) {
			@if (outServer(); as o) {
				<div class="xp hot">
					<div class="xh">
						{{ short(o.name) }} is out
						<span class="xsp"></span>
						<span class="xpill ta">{{ o.rotation === 'out-you' ? 'by you' : 'automatic' }}</span>
					</div>
					<span class="xm">{{ bannerWords(o, true) }}</span>
					<div class="row">
						<span
							class="xbtn"
							role="button"
							tabindex="0"
							(click)="openServer.emit(o.name)"
							(keydown.enter)="openServer.emit(o.name)"
						>
							Open the server
						</span>
					</div>
				</div>
			}
			<rc-lb-figures
				[figures]="phoneFigures()"
				[phone]="true"
			/>
			<div class="row">
				<span class="xpill tg">{{ failoverWords() }}</span>
			</div>
			@for (s of pub(); track s.name) {
				<div [class]="isOut(s) ? 'xp hot' : 'xp'">
					<div class="xh">
						{{ s.name }}
						<span class="xsp"></span>
						<span [class]="isOut(s) ? 'xpill ta' : 'xpill tg'">
							{{
								s.rotation === 'in'
									? 'in'
									: isOut(s)
										? s.rotation === 'out-you'
											? 'out · you'
											: 'out · auto'
										: '—'
							}}
						</span>
					</div>
					<dl
						class="xkv"
						style="font-size: 11px; gap: 5px 10px"
					>
						<dt>address</dt>
						<dd>{{ s.address ?? '—' }}</dd>
						<dt>names</dt>
						<dd>
							@for (p of s.names; track p; let last = $last) {
								{{ p }}
								@if (isOut(s)) {
									<span class="ta">out</span>
								} @else if (s.rotation === 'in') {
									<span class="tg">in</span>
									{{ shareOf(p) }}
								} @else {
									—
								}
								{{ last ? '' : ' · ' }}
							}
						</dd>
						<dt>watchers</dt>
						<dd>
							<ng-container *ngTemplateOutlet="watchCell; context: { $implicit: s }" />
						</dd>
					</dl>
					<div
						class="row"
						style="flex-wrap: wrap"
					>
						<ng-container *ngTemplateOutlet="serverButton; context: { $implicit: s, phone: true }" />
					</div>
				</div>
			}
			@if (offCf().length) {
				<div class="xp">
					<div class="xh">
						Not in Cloudflare
						<small>private network only</small>
						<span class="xsp"></span>
					</div>
					<dl
						class="xkv"
						style="font-size: 11px; gap: 5px 10px"
					>
						@for (s of offCf(); track s.name) {
							<dt>{{ short(s.name) }}</dt>
							<dd>{{ runs(s) }}</dd>
						}
					</dl>
				</div>
			}
			<div class="xp">
				<div class="xh">
					Watchers
					<small>{{ pub().length === 1 ? 'one server' : 'every 10 s' }}</small>
					<span class="xsp"></span>
				</div>
				<dl
					class="xkv"
					style="font-size: 11px; gap: 5px 10px"
				>
					@for (w of m.servers; track w.name) {
						@let v = watcher(w.name);
						<dt>on {{ short(w.name) }}</dt>
						<dd>
							@if (!v) {
								—
							} @else if (v.silent) {
								<span class="ta">{{ heard(v) }}</span>
							} @else {
								@for (t of pub(); track t.name) {
									<!-- One tick a server, a space after each, as the phone picture writes them. -->
									@if (v.views[t.name]; as c) {
										<span [class]="c.ok ? 'tg' : 'tr'">{{ (c.ok ? '✓' : '✗') + ' ' }}</span>
									} @else {
										<span class="tm">{{ '— ' }}</span>
									}
								}
								· {{ heard(v) }}
							}
						</dd>
					}
					@if (pub().length === 1) {
						<dt>note</dt>
						<dd>nothing is ever removed while one server is alone</dd>
					}
				</dl>
			</div>
			<div class="xp">
				<div class="xh">
					Rules
					<span class="xsp"></span>
				</div>
				<dl
					class="xkv"
					style="font-size: 11px; gap: 5px 10px"
				>
					<dt>out when</dt>
					<dd>2 watchers agree: failed for 30 s</dd>
					<dt>back when</dt>
					<dd>2 watchers: healthy for 60 s</dd>
					<dt>never</dt>
					<dd>the last address of a name</dd>
					<dt>names</dt>
					<dd>shop → storefront, api → API, admin → admin</dd>
					<dt>not used</dt>
					<dd>Cloudflare Load Balancing, DigitalOcean load balancers</dd>
				</dl>
			</div>
			<div class="xp">
				<div class="xh">
					Changes
					<small>Cloudflare addresses</small>
					<span class="xsp"></span>
				</div>
				<ng-container *ngTemplateOutlet="events; context: { $implicit: 3 }" />
			</div>
		} @else {
			@if (outServer(); as o) {
				<div
					class="xrow"
					style="grid-template-columns: minmax(0, 1fr)"
				>
					<div class="xp hot">
						<div class="xh">
							{{ o.name }} is out of the rotation
							<small>
								since {{ since(o) }} · {{ o.rotation === 'out-you' ? 'by you' : 'automatic' }}
							</small>
							<span class="xsp"></span>
							<span class="xpill ta">
								{{
									o.rotation === 'out-you'
										? 'back when you put it back'
										: 'back by itself after 60 s healthy'
								}}
							</span>
						</div>
						<span class="xm">{{ bannerWords(o, false) }}</span>
						<div class="row">
							<span
								class="xbtn"
								role="button"
								tabindex="0"
								(click)="openServer.emit(o.name)"
								(keydown.enter)="openServer.emit(o.name)"
							>
								Open the server
							</span>
							<span
								class="xbtn"
								role="button"
								tabindex="0"
								(click)="openLogs.emit(o.name)"
								(keydown.enter)="openLogs.emit(o.name)"
							>
								Open its live logs
							</span>
						</div>
					</div>
				</div>
			}
			<rc-lb-figures [figures]="figures()" />
			<div
				class="xrow"
				style="grid-template-columns: minmax(0, 1fr)"
			>
				<div class="xp">
					<div class="xh">
						Cloudflare rotation
						<small>{{ zoneWords() }}</small>
						<span class="xsp"></span>
						<span class="xpill tg">{{ failoverWords() }}</span>
					</div>
					@if (m.dns.state !== 'ok') {
						<span class="xm ta">Cloudflare’s records could not be read: {{ m.dns.message }}</span>
					}
					<table class="xtbl">
						<thead>
							<tr>
								<th>Server</th>
								<th>Address</th>
								@for (p of parts; track p) {
									<th>{{ m.hosts[p] ?? p }}</th>
								}
								<th>State</th>
								<th>Watchers say</th>
								<th></th>
							</tr>
						</thead>
						<tbody>
							@for (s of pub(); track s.name) {
								<tr [class.hot]="isOut(s)">
									<td style="white-space: nowrap">
										<b>{{ s.name }}</b>
									</td>
									<td class="xm">{{ s.address ?? '—' }}</td>
									@for (p of parts; track p) {
										<td class="xm">
											@if (!s.names.includes(p)) {
												<span class="tm">—</span>
											} @else if (isOut(s)) {
												<span class="ta">out</span>
											} @else if (s.rotation === 'in') {
												<span class="tg">in</span>
												· {{ shareOf(p) }}
											} @else {
												<span class="tm">—</span>
											}
										</td>
									}
									<td class="xm">
										<span
											style="display: inline-flex; align-items: center; gap: 6px; white-space: nowrap"
										>
											<span
												[class]="isOut(s) ? 'xdot a' : s.rotation === 'in' ? 'xdot' : 'xdot m'"
											></span>
											{{ stateWords(s) }}
										</span>
									</td>
									<td class="xm">
										<ng-container *ngTemplateOutlet="watchCell; context: { $implicit: s }" />
									</td>
									<td class="xm">
										<ng-container
											*ngTemplateOutlet="serverButton; context: { $implicit: s, phone: false }"
										/>
									</td>
								</tr>
							}
						</tbody>
					</table>
				</div>
			</div>
			@if (offCf().length) {
				<div
					class="xrow"
					style="grid-template-columns: minmax(0, 1fr)"
				>
					<div class="xp">
						<div class="xh">
							Not in Cloudflare
							<small>servers with no public address · reached only over the private network</small>
							<span class="xsp"></span>
						</div>
						<table class="xtbl">
							<thead>
								<tr>
									<th>Server</th>
									<th>Runs</th>
									<th>Watcher</th>
									<th>Health</th>
								</tr>
							</thead>
							<tbody>
								@for (s of offCf(); track s.name) {
									<tr>
										<td style="white-space: nowrap">
											<b>{{ s.name }}</b>
										</td>
										<td class="xm">{{ runs(s) }}</td>
										<td class="xm">—</td>
										<td class="xm">
											<span
												style="display: inline-flex; align-items: center; gap: 6px; white-space: nowrap"
											>
												<span
													[class]="
														health(s) === 'healthy'
															? 'xdot'
															: health(s) === '—'
																? 'xdot m'
																: 'xdot a'
													"
												></span>
												{{ health(s) }}
											</span>
										</td>
									</tr>
								}
							</tbody>
						</table>
					</div>
				</div>
			}
			<div
				class="xrow"
				style="grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)"
			>
				<div class="xp">
					<div class="xh">
						Watchers
						<small>
							{{
								pub().length === 1
									? 'one server: it checks itself, and nothing is ever removed while it is alone'
									: 'one on every server · each checks every server holding an address, every 10 s'
							}}
						</small>
						<span class="xsp"></span>
					</div>
					<table class="xtbl">
						<thead>
							<tr>
								<th>Watcher on</th>
								@for (t of pub(); track t.name) {
									<th>→ {{ short(t.name) }}</th>
								}
								<th>Last heard</th>
							</tr>
						</thead>
						<tbody>
							@for (w of m.servers; track w.name) {
								@let v = watcher(w.name);
								<tr [class.hot]="!!v?.silent">
									<td style="white-space: nowrap">
										<b>{{ w.name }}</b>
									</td>
									@for (t of pub(); track t.name) {
										<td class="xm">
											@if (v?.views?.[t.name]; as c) {
												<span [class]="c.ok ? 'tg' : 'tr'">{{ c.ok ? '✓' : '✗' }}</span>
												{{ c.detail }}
											} @else {
												—
											}
										</td>
									}
									<td class="xm">
										@if (v) {
											<span [class.ta]="v.silent">{{ heard(v) }}</span>
										} @else {
											—
										}
									</td>
								</tr>
							}
						</tbody>
					</table>
				</div>
				<div class="xp">
					<div class="xh">
						Rules
						<small>how a server leaves the rotation and comes back</small>
						<span class="xsp"></span>
					</div>
					<dl
						class="xkv"
						style="font-size: 12px; gap: 6px 14px"
					>
						<dt>Out when</dt>
						<dd>2 watchers agree its ready address has failed for 30 s</dd>
						<dt>Back when</dt>
						<dd>2 watchers see it healthy for 60 s</dd>
						<dt>Never</dt>
						<dd>the last address of a name is never removed; one watcher alone changes nothing</dd>
						<dt>Names</dt>
						<dd>
							each name lists the servers that run its part: shop → storefront, api → API, admin → admin
						</dd>
						<dt>Cloudflare</dt>
						<dd>
							takes turns over a name’s addresses; one it cannot reach is skipped, and the request retried
							on the next
						</dd>
						<dt>Key</dt>
						<dd>can edit only the zone’s DNS records · kept in Infisical</dd>
						<dt>Not used</dt>
						<dd>
							Cloudflare Load Balancing (Edge › Cloudflare › Traffic) and DigitalOcean load balancers: no
							cost
						</dd>
					</dl>
				</div>
			</div>
			<div
				class="xrow"
				style="grid-template-columns: minmax(0, 1fr)"
			>
				<div class="xp">
					<div class="xh">
						Changes
						<small>Cloudflare addresses · every one also in Governance › Audit</small>
						<span class="xsp"></span>
					</div>
					<ng-container *ngTemplateOutlet="events; context: { $implicit: 4 }" />
				</div>
			</div>
		}
		<ng-template
			#events
			let-n
		>
			@for (e of changes().slice(0, n); track $index) {
				<div class="xev">
					<time>{{ e.time }}</time>
					<span [class]="e.tone === 'g' ? 'xdot' : 'xdot ' + e.tone"></span>
					<span>{{ e.text }}</span>
				</div>
			} @empty {
				<span class="xm tm">No changes to Cloudflare’s addresses yet.</span>
			}
		</ng-template>
		<!-- What the servers' watchers say (R3-E d): a tick for each fresh view that agrees, then the verdict; — before they
		     report, on one server and on this Mac. -->
		<ng-template
			#watchCell
			let-s
		>
			@if (s.watch; as w) {
				@let words = watchWords(w);
				@if (words.ticks) {
					<span [class]="words.tone">{{ words.ticks }}</span>
				}
				{{ words.words }}
			} @else {
				—
			}
		</ng-template>
		<ng-template
			#serverButton
			let-s
			let-phone="phone"
		>
			@if (isOut(s)) {
				<span
					role="button"
					[class]="s.rotation === 'out-you' ? 'xbtn p' : 'xbtn'"
					[attr.tabindex]="s.rotation === 'out-you' ? 0 : null"
					[style.opacity]="s.rotation === 'out-you' ? null : '.45'"
					[attr.title]="s.rotation === 'out-you' ? null : stillFailing"
					[attr.aria-disabled]="s.rotation !== 'out-you'"
					(click)="s.rotation === 'out-you' ? back.emit(s) : null"
					(keydown.enter)="s.rotation === 'out-you' ? back.emit(s) : null"
				>
					Put back
				</span>
				@if (phone && s.rotation !== 'out-you') {
					<span class="xm tm">back by itself once healthy</span>
				}
			} @else {
				<span
					class="xbtn"
					role="button"
					[attr.tabindex]="refusal(s) ? null : 0"
					[style.opacity]="refusal(s) ? '.45' : null"
					[attr.title]="refusal(s)"
					[attr.aria-disabled]="!!refusal(s)"
					(click)="refusal(s) ? null : out.emit(s)"
					(keydown.enter)="refusal(s) ? null : out.emit(s)"
				>
					Take out
				</span>
				@if (phone && lastOf(s).length) {
					<span class="xm tm">the last address of {{ lastOf(s).join(', ') }}</span>
				}
			}
		</ng-template>
	`,
})
export class LbRotation {
	readonly model = input.required<LbModel>();
	readonly figures = input.required<LbFigure[]>();
	readonly phone = input(false);
	readonly now = input(Date.now());
	readonly out = output<LbServer>();
	readonly back = output<LbServer>();
	readonly openServer = output<string>();
	readonly openLogs = output<string>();
	readonly openCopies = output<void>();

	protected readonly parts: readonly VisitorPart[] = VISITOR_PARTS;
	protected readonly short = short;
	protected readonly watchWords = watchWords;
	/** A server's watcher in the watchers' matrix, or null without it. */
	protected watcher(name: string): LbWatcher | null {
		return this.model().watchers?.find((w) => w.name === name) ?? null;
	}
	protected heard(w: LbWatcher): string {
		return heardWords(w, this.now());
	}
	protected readonly stillFailing = 'Still failing its check; it comes back by itself once healthy for a minute';
	protected readonly pub = computed(() => this.model().servers.filter((s) => s.names.length));
	/** Servers with no public address: not in Cloudflare. */
	protected readonly offCf = computed(() => this.model().servers.filter((s) => !s.names.length));
	protected readonly outServer = computed(() => this.pub().find((s) => this.isOut(s)) ?? null);
	protected readonly phoneFigures = computed(() =>
		[this.figures()[3], this.figures()[2], this.figures()[4]].filter((f): f is LbFigure => !!f),
	);
	protected readonly localBlocks = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: 'Servers',
			empty: {
				title: 'This Mac isn’t behind Cloudflare',
				act: { t: 'Open Copies', run: () => this.openCopies.emit(), primary: true },
			},
		},
	]);
	protected readonly changes = computed(() =>
		this.model()
			.changes.filter((c) => c.kind === 'rotation')
			.map((c) => ({ time: changeTime(c.at, this.now()), text: c.text, tone: c.tone })),
	);

	protected isOut(s: LbServer): boolean {
		return s.rotation === 'out-auto' || s.rotation === 'out-you';
	}
	protected refusal(s: LbServer): string | null {
		return serverRefusal(this.model(), s);
	}
	protected lastOf(s: LbServer): VisitorPart[] {
		return lastNamesOf(this.model(), s.name);
	}
	/** A name's share for a server in the rotation: Cloudflare takes turns, so an even share of its holders. */
	protected shareOf(p: VisitorPart): string {
		const n = this.model().holders[p].length;
		return n ? `${Math.round(100 / n)}%` : '—';
	}
	protected stateWords(s: LbServer): string {
		return s.rotation === 'in'
			? 'in rotation'
			: s.rotation === 'out-you'
				? 'out · by you'
				: s.rotation === 'out-auto'
					? 'out · automatic'
					: 'not read';
	}
	protected zoneWords(): string {
		const m = this.model();
		return `${m.zone ? `${m.zone} zone · ` : ''}${m.dns.state === 'ok' ? 'proxied' : 'not read'} · each name lists the servers that run its part · Cloudflare takes turns over them`;
	}
	protected failoverWords(): string {
		const f = this.model().failover;
		return `zero-downtime failover · ${f === null ? '—' : f ? 'on' : 'off'}`;
	}
	protected since(s: LbServer): string {
		const c = this.model().changes.find((x) => x.kind === 'rotation' && x.text.startsWith(`${s.name} `));
		return c ? changeTime(c.at, this.now()) : '—';
	}
	protected bannerWords(s: LbServer, phone: boolean): string {
		if (s.rotation === 'out-you')
			return phone
				? 'You took it out. Cloudflare sends its visitors to the other servers holding the same names until you put it back.'
				: 'You took it out of the rotation. Cloudflare sends its visitors to the other servers holding the same names. Its addresses go back when you put it back.';
		return phone
			? 'Its addresses are out of Cloudflare. Cloudflare sends its visitors to the other servers holding the same names. It goes back by itself after a healthy minute.'
			: 'Its addresses are out of Cloudflare: Cloudflare sends its visitors to the other servers holding the same names. They go back once two watchers see it healthy for a minute.';
	}
	/** What a server with no public address runs, with each part's role or count where its agent says. */
	protected runs(s: LbServer): string {
		const mine = this.model().behind.filter((b) => b.server === s.name);
		if (!mine.length) return s.parts.map((p) => (p === 'search' ? 'meilisearch' : p)).join(' · ') || '—';
		const of = (part: string) => mine.filter((b) => b.part === part);
		const words: string[] = [];
		for (const b of [...of('mongo'), ...of('redis')]) words.push(b.role ? `${b.name} ${ROLE[b.role]}` : b.name);
		if (of('meili').length) words.push(`meilisearch ×${of('meili').length}`);
		if (of('worker').length) words.push(`worker ×${of('worker').length}`);
		return words.join(' · ');
	}
	protected health(s: LbServer): string {
		const f = s.frame;
		if (!f) return '—';
		return f.containers.some((c) => c.health === 'unhealthy' || c.state !== 'running') ? 'needs a look' : 'healthy';
	}
}
