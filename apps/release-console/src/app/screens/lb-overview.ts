import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

import { type LbFigure, LbFigures } from './lb-figures';
import { linkOf, mapSvg, rateOf, shortList } from './lb-map';
import { type LbModel, type LbServer, changeTime, fmt, short } from './lb-model';
import { KitRing } from '../kit/ring';

const ROLE: Record<string, string> = {
	leader: 'leader',
	follower: 'follower',
	'never-leads': 'never leads',
	main: 'main',
	standby: 'standby',
};

/**
 * Run › Load balancing › Overview (droplet brief Part 7, picture 1 on every placement): both steps on one map, the side
 * panel for the server box clicked (as on Live map), and the changes from both steps. On the phone and the tablet, step 1
 * as server cards with each one's share of visitors, step 2 as each server's copies, and where the parts behind Nginx
 * run. On Local, one "this Mac" box with no Cloudflare column (Q7).
 */
@Component({
	selector: 'rc-lb-overview',
	imports: [LbFigures, KitRing],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let m = model();
		@if (phone()) {
			<rc-lb-figures
				[figures]="phoneFigures()"
				[phone]="true"
			/>
			@if (!m.local) {
				<div class="xp">
					<div class="xh">
						1 · Cloudflare picks a server
						<span class="xsp"></span>
					</div>
					@for (s of pub(); track s.name) {
						<div
							class="xcard"
							role="link"
							tabindex="0"
							(click)="chosen.set(s.name)"
							(keydown.enter)="chosen.set(s.name)"
						>
							<rc-k-ring
								[pct]="isOut(s) ? 0 : shareOf(s)"
								[tone]="isOut(s) ? 'a' : 'c'"
								label="SHARE"
							/>
							<div>
								<div class="nm">{{ s.name }}</div>
								<div class="sub">{{ cardSub(s) }}</div>
							</div>
							<span [class]="isOut(s) ? 'xdot a' : 'xdot'"></span>
						</div>
					}
				</div>
			}
			<div class="xp">
				<div class="xh">
					{{ m.local ? 'Its Nginx picks a copy' : '2 · Its Nginx picks a copy' }}
					<span class="xsp"></span>
				</div>
				<table class="xtbl">
					<thead>
						<tr>
							<th>Server</th>
							<th>Copies</th>
							<th>In</th>
						</tr>
					</thead>
					<tbody>
						@for (r of perServer(); track r.name) {
							<tr [class.hot]="r.live < r.all">
								<td>
									<b>{{ r.short }}</b>
								</td>
								<td class="xm">{{ r.parts }}</td>
								<td class="xm">
									<span [class]="r.live < r.all ? 'xdot a' : 'xdot'"></span>
									{{ r.live }}/{{ r.all }}
								</td>
							</tr>
						}
					</tbody>
				</table>
				<dl
					class="xkv"
					style="font-size: 11px; gap: 5px 10px"
				>
					<dt>picks</dt>
					<dd>the least busy copy</dd>
					@if (linkWords(); as l) {
						<dt>{{ l[0] }}</dt>
						<dd>{{ l[1] }}</dd>
					}
				</dl>
			</div>
			<div class="xp">
				<div class="xh">
					Behind Nginx
					<small>not spread by Nginx</small>
					<span class="xsp"></span>
				</div>
				<dl
					class="xkv"
					style="font-size: 11px; gap: 5px 10px"
				>
					@for (b of behindSummary(); track b[0]) {
						<dt>{{ b[0] }}</dt>
						<dd>{{ b[1] }}</dd>
					}
				</dl>
			</div>
			<div class="xp">
				<div class="xh">
					Changes
					<small>both steps</small>
					<span class="xsp"></span>
				</div>
				@for (e of changes().slice(0, 3); track $index) {
					<div class="xev">
						<time>{{ e.time }}</time>
						<span [class]="e.tone === 'g' ? 'xdot' : 'xdot ' + e.tone"></span>
						<span>{{ e.text }}</span>
					</div>
				} @empty {
					<span class="xm tm">No changes yet.</span>
				}
			</div>
		} @else {
			<rc-lb-figures [figures]="figures()" />
			<div
				class="xrow"
				style="grid-template-columns: minmax(0, 3fr) minmax(0, 1fr)"
			>
				<div
					class="xp"
					style="padding: 6px"
					[innerHTML]="map()"
					(click)="pickBox($event)"
				></div>
				@if (side(); as s) {
					<div class="xp">
						<div class="xh">
							edge-1
							<small>{{ s.name }}</small>
							<span class="xsp"></span>
							<span [class]="isOut(s) ? 'xpill ta' : 'xpill tg'">{{ isOut(s) ? 'out' : 'healthy' }}</span>
						</div>
						<dl
							class="xkv"
							style="font-size: 12px; gap: 6px 12px"
						>
							@for (p of sideWords(s); track p[0]) {
								<dt>{{ p[0] }}</dt>
								<dd>{{ p[1] }}</dd>
							}
						</dl>
						<span
							class="xbtn"
							role="button"
							tabindex="0"
							(click)="openTab.emit('copies')"
							(keydown.enter)="openTab.emit('copies')"
						>
							Open copies
						</span>
						<span
							class="xbtn"
							role="button"
							tabindex="0"
							(click)="openTab.emit('servers')"
							(keydown.enter)="openTab.emit('servers')"
						>
							Open servers
						</span>
					</div>
				}
			</div>
			<div
				class="xrow"
				style="grid-template-columns: minmax(0, 1fr)"
			>
				<div class="xp">
					<div class="xh">
						Changes
						<small>both steps · every one also in Governance › Audit</small>
						<span class="xsp"></span>
					</div>
					@for (e of changes().slice(0, 4); track $index) {
						<div class="xev">
							<time>{{ e.time }}</time>
							<span [class]="e.tone === 'g' ? 'xdot' : 'xdot ' + e.tone"></span>
							<span>{{ e.text }}</span>
						</div>
					} @empty {
						<span class="xm tm">No changes yet.</span>
					}
				</div>
			</div>
		}
	`,
})
export class LbOverview {
	private readonly sanitizer = inject(DomSanitizer);
	readonly model = input.required<LbModel>();
	readonly figures = input.required<LbFigure[]>();
	readonly phone = input(false);
	readonly now = input(Date.now());
	readonly openTab = output<'copies' | 'servers'>();

	protected readonly short = short;
	/** The server box clicked on the map (the side panel's), else the first. */
	protected readonly chosen = signal<string | null>(null);
	protected readonly side = computed(() => {
		const all = this.model().servers;
		return all.find((s) => s.name === this.chosen()) ?? all.find((s) => s.names.length) ?? all[0] ?? null;
	});
	protected readonly pub = computed(() => this.model().servers.filter((s) => s.names.length));
	// Built from the model's numbers and escaped words only (lb-map.ts).
	protected readonly map = computed(() =>
		this.sanitizer.bypassSecurityTrustHtml(mapSvg(this.model(), this.side()?.name ?? null)),
	);
	protected readonly phoneFigures = computed(() =>
		[this.figures()[0], this.figures()[3], this.figures()[4]].filter((f): f is LbFigure => !!f),
	);
	protected readonly changes = computed(() =>
		this.model().changes.map((c) => ({ time: changeTime(c.at, this.now()), text: c.text, tone: c.tone })),
	);
	protected readonly perServer = computed(() =>
		this.model().servers.flatMap((s) => {
			const rows = this.model().copies.filter((c) => c.server === s.name);
			if (!rows.length) return [];
			const counts = new Map<string, number>();
			for (const c of rows) counts.set(c.service, (counts.get(c.service) ?? 0) + 1);
			return [
				{
					name: s.name,
					short: short(s.name),
					parts: [...counts].map(([svc, n]) => `${svc} ×${n}`).join(', '),
					live: rows.filter((c) => c.state === 'in').length,
					all: rows.length,
				},
			];
		}),
	);
	protected readonly linkWords = computed<[string, string] | null>(() => {
		const m = this.model();
		const link = linkOf(m);
		if (!link) return null;
		if (link.label.startsWith('the shop'))
			return [
				'API calls',
				`the shop’s own calls go to ${shortList(link.to.map((i) => (m.servers[i] as LbServer).name))} over the private network`,
			];
		return ['none here?', 'a copy on another server, over the private network'];
	});
	protected readonly behindSummary = computed<[string, string][]>(() => {
		const b = this.model().behind;
		const of = (part: string) => b.filter((x) => x.part === part);
		const out: [string, string][] = [];
		const mongo = of('mongo');
		if (mongo.length)
			out.push(['MongoDB', mongo.map((x) => `${x.role ? ROLE[x.role] : '—'} ${short(x.server)}`).join(' · ')]);
		const redis = of('redis');
		if (redis.length)
			out.push(['Redis', redis.map((x) => `${x.role ? ROLE[x.role] : '—'} ${short(x.server)}`).join(' · ')]);
		const search = of('meili');
		if (search.length) out.push(['search', search.map((x) => `${x.name} ${short(x.server)}`).join(' · ')]);
		const worker = of('worker');
		if (worker.length)
			out.push(['worker', `${worker.length} on ${[...new Set(worker.map((x) => short(x.server)))].join(', ')}`]);
		return out.length ? out : [['parts', '—']];
	});

	protected isOut(s: LbServer): boolean {
		return s.rotation === 'out-auto' || s.rotation === 'out-you';
	}
	/** A server's share of every visitor: its edge's rate of the whole. */
	protected shareOf(s: LbServer): number {
		const m = this.model();
		const rate = rateOf(m, s.name);
		return rate === null || !m.requests.perS ? 0 : Math.round((rate / m.requests.perS) * 100);
	}
	protected cardSub(s: LbServer): string {
		const rate = rateOf(this.model(), s.name);
		return `${s.address ?? '—'} · ${s.names.join(' · ')} · ${this.isOut(s) ? 'out' : rate === null ? '—' : `${fmt(Math.round(rate))}/s`}`;
	}
	/** A click on a server's box (or its edge) opens its side panel. */
	protected pickBox(e: Event): void {
		const at = (e.target as Element).closest('[data-server]');
		const name = at?.getAttribute('data-server');
		if (name) this.chosen.set(name);
	}
	/** The side panel's words for a server (picture 1's callout 7). */
	protected sideWords(s: LbServer): [string, string][] {
		const m = this.model();
		if (m.local)
			return [
				['names', 'this Mac isn’t behind Cloudflare'],
				['picks', 'the least busy copy of each part on this Mac'],
			];
		const pairs: [string, string][] = [
			['names', s.names.map((p) => m.hosts[p] ?? p).join(', ') || '—'],
			['picks', 'the least busy copy of each part on this server'],
		];
		const link = linkOf(m);
		if (link?.label.startsWith('the shop'))
			pairs.push([
				'API calls',
				`the shop’s own calls go to the API copies on ${shortList(link.to.map((i) => (m.servers[i] as LbServer).name))}, least busy first`,
			]);
		else if (link) {
			// A fallback line means two servers take visitors: another one is always there.
			const other = m.servers.find((x) => x.name !== s.name && x.names.length) as LbServer;
			pairs.push(['none here?', `a copy on ${other.name}, over the private network`]);
		}
		const leader = m.behind.find((b) => b.part === 'mongo' && b.role === 'leader');
		pairs.push([
			'database',
			`every read and write goes to the MongoDB leader${leader ? `, on ${short(leader.server)}` : ''}`,
		]);
		pairs.push([
			'Cloudflare',
			this.pub().length > 1
				? 'takes turns over the servers holding each name'
				: 'one address: every visitor comes here',
		]);
		return pairs;
	}
}
