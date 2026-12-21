import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { type VisitorPart } from '@saha-textile/release-console-contracts';

import { type LbFigure, LbFigures } from './lb-figures';
import {
	type BehindPart,
	type LbBehind,
	type LbCopy,
	type LbModel,
	agoWords,
	behindRefusal,
	changeTime,
	copiesWords,
	copyFigureWords,
	fmt,
	putBackRefusal,
	short,
	takeOutRefusal,
} from './lb-model';

/** The visitor parts' panels: their titles and words (picture 7). */
const PARTS: { part: VisitorPart; title: string; sub: string; phoneSub: string }[] = [
	{ part: 'shop', title: 'Shop', sub: 'storefront · page server', phoneSub: '' },
	{ part: 'api', title: 'API', sub: 'NestJS · checkout and shop data', phoneSub: '' },
	{ part: 'admin', title: 'Admin', sub: 'admin panel', phoneSub: '' },
];
const BEHIND: { part: BehindPart; title: string; sub: string; phoneSub: string; head: string[] }[] = [
	{
		part: 'mongo',
		title: 'MongoDB',
		sub: 'reads and writes go to the leader',
		phoneSub: 'all to the leader',
		head: ['Member', 'Server', 'Role', 'Behind the leader', 'Last check', ''],
	},
	{
		part: 'redis',
		title: 'Redis',
		sub: 'job queues · workers take jobs from the main',
		phoneSub: 'job queues',
		head: ['Copy', 'Server', 'Role', 'Jobs waiting', 'Last check', ''],
	},
	{
		part: 'meili',
		title: 'Meilisearch',
		sub: 'writes to every copy · searches to a healthy one',
		phoneSub: 'healthy copies',
		head: ['Copy', 'Server', 'Share of searches', 'Index updated', 'Last check', ''],
	},
	{
		part: 'worker',
		title: 'Worker',
		sub: 'the queue gives each job to one copy',
		phoneSub: 'one job, one copy',
		head: ['Copy', 'Server', 'Jobs · 5 min', 'Running now', 'Last check', ''],
	},
];
const ROLE: Record<string, string> = {
	leader: 'leader',
	follower: 'follower',
	'never-leads': 'never leads',
	main: 'main',
	standby: 'standby',
};
const HEAD = ['Copy', 'Server', 'State', 'Share · 5 min', 'Open · peak', 'Req / s', 'p95', '5xx', 'Last check', ''];

/**
 * Run › Load balancing › Copies (droplet brief Part 7, picture 7 on every placement): every copy on every server, each
 * with its server, and a filter for one server; Nginx's parts (shop, API, admin) with their share, state and last check,
 * Take out and Put back; "Behind Nginx", MongoDB, Redis, Meilisearch and the worker, shown even with one copy; the
 * health check rules and the changes. On the phone and the tablet the same in the phone's pieces (each copy a small block
 * of name, button, one line and meter). Built from the markup the pictures were drawn with (pictures/desk2.mjs,
 * small2.mjs).
 */
@Component({
	selector: 'rc-lb-copies',
	imports: [NgTemplateOutlet, LbFigures],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let m = model();
		@if (phone()) {
			<rc-lb-figures
				[figures]="phoneFigures()"
				[phone]="true"
			/>
			<div
				class="row"
				style="gap: 6px; flex-wrap: nowrap; overflow: hidden; white-space: nowrap"
				role="tablist"
				aria-label="Server"
			>
				@if (many()) {
					<span
						role="tab"
						tabindex="0"
						[class]="server() === null ? 'c chipg' : 'chipg m'"
						[style]="server() === null ? onChip : ''"
						(click)="pick.emit(null)"
						(keydown.enter)="pick.emit(null)"
					>
						All servers
					</span>
					@for (s of m.servers.slice(0, 2); track s.name) {
						<span
							role="tab"
							tabindex="0"
							[class]="server() === s.name ? 'c chipg' : 'chipg m'"
							[style]="server() === s.name ? onChip : ''"
							(click)="pick.emit(s.name)"
							(keydown.enter)="pick.emit(s.name)"
						>
							{{ short(s.name) }}
						</span>
					}
					@if (m.servers.length > 2) {
						<span
							class="chipg m"
							role="button"
							tabindex="0"
							(click)="more.emit()"
							(keydown.enter)="more.emit()"
						>
							+{{ m.servers.length - 2 }}
						</span>
					}
				} @else {
					<span
						class="c chipg"
						role="tab"
						[style]="onChip"
					>
						{{ short(m.servers[0]?.name ?? '') }}
					</span>
				}
			</div>
			@for (p of parts(); track p.part) {
				<div [class]="p.live < p.rows.length ? 'xp hot' : 'xp'">
					<div class="xh">
						{{ p.title }}
						<small>{{ p.rows.length }} on {{ p.on }}</small>
						<span class="xsp"></span>
						<span [class]="p.live < p.rows.length ? 'xpill ta' : 'xpill tg'">
							{{ p.live }} of {{ p.rows.length }}
						</span>
					</div>
					@for (c of p.rows; track c.full + c.server) {
						<div
							style="display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px 10px; align-items: center"
						>
							<b
								class="xm"
								style="font-weight: 600"
							>
								{{ c.name }}
								<span class="tm">· {{ short(c.server) }}</span>
							</b>
							<ng-container *ngTemplateOutlet="copyButton; context: { $implicit: c }" />
							<span
								class="xm tm"
								style="grid-column: 1 / -1"
							>
								<span [class]="c.state === 'in' ? 'tg' : 'ta'">●</span>
								{{ phoneState(c) }} · {{ c.share === null ? '—' : round(c.share) + '%'
								}}{{
									c.state === 'in' && c.reqPerS !== null ? ' · ' + fmt(round(c.reqPerS)) + '/s' : ''
								}}
							</span>
							<div
								class="xmeter"
								style="grid-column: 1 / -1"
							>
								<i [style.width.%]="c.share ?? 0"></i>
							</div>
						</div>
					}
				</div>
			}
			<div class="xp">
				<div class="xh">
					Behind Nginx
					<small>shared by our code · even one copy</small>
				</div>
			</div>
			@for (b of behind(); track b.part) {
				<div class="xp">
					<div class="xh">
						{{ b.title }}
						<small>{{ b.phoneSub }}</small>
						<span class="xsp"></span>
					</div>
					@for (r of b.rows; track r.full + r.server) {
						<div
							style="display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px 10px; align-items: center"
						>
							<b
								class="xm"
								style="font-weight: 600"
							>
								{{ r.name }}
								<span class="tm">· {{ short(r.server) }}</span>
							</b>
							@if (b.part === 'meili' || b.part === 'worker') {
								<ng-container *ngTemplateOutlet="behindButton; context: { $implicit: r }" />
							} @else {
								<span></span>
							}
							<span
								class="xm tm"
								style="grid-column: 1 / -1"
							>
								<span
									[class]="
										r.role === 'leader' ||
										r.role === 'main' ||
										b.part === 'meili' ||
										b.part === 'worker'
											? 'tg'
											: 'tm'
									"
								>
									●
								</span>
								{{ phoneBehind(r, b.rows.length) }}
							</span>
							@if (b.part === 'meili') {
								<div
									class="xmeter"
									style="grid-column: 1 / -1"
								>
									<i [style.width.%]="b.rows.length === 1 ? 100 : 0"></i>
								</div>
							}
						</div>
					}
				</div>
			}
			<div class="xp">
				<div class="xh">
					Health checks
					<span class="xsp"></span>
				</div>
				<dl
					class="xkv"
					style="font-size: 11px; gap: 5px 10px"
				>
					<dt>checked</dt>
					<dd>every 5 s at each copy’s ready address</dd>
					<dt>out after</dt>
					<dd>3 failed checks, or 3 failed requests</dd>
					<dt>back after</dt>
					<dd>2 passing checks</dd>
					<dt>take out</dt>
					<dd>no new requests or jobs; open ones finish</dd>
					<dt>last copy</dt>
					<dd>cannot be taken out</dd>
				</dl>
			</div>
		} @else {
			<rc-lb-figures [figures]="figures()" />
			<div
				class="xrow"
				style="grid-template-columns: minmax(0, 1fr)"
			>
				<div class="xp">
					<div class="xh">
						Nginx on every server
						<small>
							{{
								many()
									? 'each server’s edge-1 sends each request to the least busy copy it can reach'
									: 'edge-1 · nginx 1.30.7 · sends each request to the least busy copy'
							}}
						</small>
						<span class="xsp"></span>
					</div>
					<div
						class="row"
						style="gap: 10px; flex-wrap: wrap"
					>
						<span class="lbl">Server</span>
						<span
							role="tablist"
							aria-label="Server"
							class="xseg js"
						>
							@if (many()) {
								<span
									role="tab"
									tabindex="0"
									[class.on]="server() === null"
									[attr.aria-selected]="server() === null"
									(click)="pick.emit(null)"
									(keydown.enter)="pick.emit(null)"
								>
									All servers
								</span>
								@for (s of m.servers; track s.name) {
									<span
										role="tab"
										tabindex="0"
										[class.on]="server() === s.name"
										[attr.aria-selected]="server() === s.name"
										(click)="pick.emit(s.name)"
										(keydown.enter)="pick.emit(s.name)"
									>
										{{ short(s.name) }}
									</span>
								}
							} @else {
								<span
									role="tab"
									tabindex="0"
									class="on"
									aria-selected="true"
								>
									{{ m.servers[0]?.name }}
								</span>
							}
						</span>
					</div>
				</div>
			</div>
			@for (p of parts(); track p.part) {
				<div
					class="xrow"
					style="grid-template-columns: minmax(0, 1fr)"
				>
					<div [class]="p.live < p.rows.length ? 'xp hot' : 'xp'">
						<div class="xh">
							{{ p.title }}
							<small>{{ p.sub }} · {{ copiesWords(p.rows.length) }} on {{ p.on }}</small>
							<span class="xsp"></span>
							<span [class]="p.live < p.rows.length ? 'xpill ta' : 'xpill tg'">
								{{ p.live }} of {{ p.rows.length }} taking traffic
							</span>
						</div>
						<table class="xtbl">
							<thead>
								<tr>
									@for (h of head; track $index) {
										<th>{{ h }}</th>
									}
								</tr>
							</thead>
							<tbody>
								@for (c of p.rows; track c.full + c.server) {
									<tr [class.hot]="c.state !== 'in'">
										<td style="white-space: nowrap">
											<b>{{ c.name }}</b>
										</td>
										<td class="xm">{{ short(c.server) }}</td>
										<td class="xm">
											<span
												style="display: inline-flex; align-items: center; gap: 6px; white-space: nowrap"
											>
												<span [class]="c.state === 'in' ? 'xdot' : 'xdot a'"></span>
												{{ stateWords(c) }}
											</span>
										</td>
										<td class="xm">
											<div
												style="display: grid; grid-template-columns: minmax(0, 1fr) 34px; gap: 8px; align-items: center; min-width: 90px"
											>
												<div class="xmeter"><i [style.width.%]="c.share ?? 0"></i></div>
												<span class="xm">
													{{ c.share === null ? '—' : round(c.share) + '%' }}
												</span>
											</div>
										</td>
										<td class="xm">{{ figure(c).open }}</td>
										<td class="xm">
											{{
												c.state === 'in' && c.reqPerS !== null
													? fmt(round(c.reqPerS))
													: c.state === 'in'
														? '—'
														: '0'
											}}
										</td>
										<td class="xm">{{ figure(c).p95 }}</td>
										<td class="xm">{{ figure(c).errors }}</td>
										<td class="xm">
											@if (c.check; as k) {
												<span [class]="k.ok ? 'tg' : 'tr'">{{ k.detail }}</span>
												{{ k.ms === null ? '' : ' · ' + round(k.ms) + ' ms' }} · {{ ago(k.at) }}
											} @else {
												—
											}
										</td>
										<td class="xm">
											<ng-container *ngTemplateOutlet="copyButton; context: { $implicit: c }" />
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
				style="grid-template-columns: minmax(0, 1fr)"
			>
				<div class="xp">
					<div class="xh">
						Behind Nginx
						<small>
							work these parts share is decided by our code or by the part itself, not by Nginx · shown
							even with one copy
						</small>
					</div>
				</div>
			</div>
			<div
				class="xrow"
				style="grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)"
			>
				@for (b of behind(); track b.part) {
					<div class="xp">
						<div class="xh">
							{{ b.title }}
							<small>{{ b.sub }}</small>
							<span class="xsp"></span>
							<span class="xpill tv">
								{{
									b.part === 'mongo'
										? copiesWords(b.rows.length, 'member', 'members')
										: copiesWords(b.rows.length)
								}}
							</span>
						</div>
						<table class="xtbl">
							<thead>
								<tr>
									@for (h of b.head; track $index) {
										<th>{{ h }}</th>
									}
								</tr>
							</thead>
							<tbody>
								@for (r of b.rows; track r.full + r.server) {
									<tr>
										<td style="white-space: nowrap">
											<b>{{ r.name }}</b>
										</td>
										<td class="xm">{{ short(r.server) }}</td>
										@switch (b.part) {
											@case ('mongo') {
												<td class="xm">
													<ng-container
														*ngTemplateOutlet="roleCell; context: { $implicit: r }"
													/>
												</td>
												<td class="xm">—</td>
											}
											@case ('redis') {
												<td class="xm">
													<ng-container
														*ngTemplateOutlet="roleCell; context: { $implicit: r }"
													/>
												</td>
												<td class="xm">
													{{
														r.role === 'main'
															? r.waiting === null
																? '—'
																: r.waiting
															: r.role === 'standby'
																? 'copying the main'
																: '—'
													}}
												</td>
											}
											@case ('meili') {
												<td class="xm">
													<div
														style="display: grid; grid-template-columns: minmax(0, 1fr) 34px; gap: 8px; align-items: center; min-width: 90px"
													>
														<div class="xmeter">
															<i [style.width.%]="b.rows.length === 1 ? 100 : 0"></i>
														</div>
														<span class="xm">{{ b.rows.length === 1 ? '100%' : '—' }}</span>
													</div>
												</td>
												<td class="xm">—</td>
											}
											@default {
												<td class="xm">—</td>
												<td class="xm">—</td>
											}
										}
										<td class="xm">
											<span [class]="r.healthy === false ? 'tr' : r.at ? 'tg' : 'tm'">
												{{ r.healthy === false ? 'failing' : r.at ? 'ok' : '—' }}
											</span>
											· {{ ago(r.at) }}
										</td>
										<td class="xm">
											@if (b.part === 'meili' || b.part === 'worker') {
												<ng-container
													*ngTemplateOutlet="behindButton; context: { $implicit: r }"
												/>
											}
										</td>
									</tr>
								}
							</tbody>
						</table>
					</div>
				}
			</div>
			<div
				class="xrow"
				style="grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)"
			>
				<div class="xp">
					<div class="xh">
						Health checks
						<small>what decides who takes traffic</small>
						<span class="xsp"></span>
					</div>
					<dl
						class="xkv"
						style="font-size: 12px; gap: 6px 14px"
					>
						<dt>Checked by</dt>
						<dd>the scaler on each server, every 5 s, at each copy’s ready address</dd>
						<dt>Out after</dt>
						<dd>3 failed checks in a row, or 3 failed visitor requests: Nginx skips that copy for 10 s</dd>
						<dt>Back after</dt>
						<dd>2 passing checks in a row</dd>
						<dt>Take out</dt>
						<dd>
							no new requests or jobs; open ones finish (up to 30 s); the copy keeps running and is still
							checked
						</dd>
						<dt>Last copy</dt>
						<dd>the last copy of a part taking traffic cannot be taken out</dd>
					</dl>
				</div>
				<div class="xp">
					<div class="xh">
						Changes
						<small>copies · every one also in Governance › Audit</small>
						<span class="xsp"></span>
					</div>
					@for (e of changes(); track $index) {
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
		<ng-template
			#copyButton
			let-c
		>
			@if (c.state === 'out-you' || c.state === 'out-failing') {
				<span
					role="button"
					[class]="putBack(c) ? 'xbtn' : 'xbtn p'"
					[attr.tabindex]="putBack(c) ? null : 0"
					[style.opacity]="putBack(c) ? '.45' : null"
					[attr.title]="putBack(c)"
					[attr.aria-disabled]="!!putBack(c)"
					(click)="putBack(c) ? null : back.emit(c)"
					(keydown.enter)="putBack(c) ? null : back.emit(c)"
				>
					Put back
				</span>
			} @else {
				<span
					class="xbtn"
					role="button"
					[attr.tabindex]="takeOut(c) ? null : 0"
					[style.opacity]="takeOut(c) ? '.45' : null"
					[attr.title]="takeOut(c)"
					[attr.aria-disabled]="!!takeOut(c)"
					(click)="takeOut(c) ? null : out.emit(c)"
					(keydown.enter)="takeOut(c) ? null : out.emit(c)"
				>
					Take out
				</span>
			}
		</ng-template>
		<ng-template
			#behindButton
			let-r
		>
			@if (r.state === 'out-you') {
				<span
					class="xbtn p"
					role="button"
					tabindex="0"
					(click)="behindBack.emit(r)"
					(keydown.enter)="behindBack.emit(r)"
				>
					Put back
				</span>
			} @else {
				<span
					class="xbtn"
					role="button"
					[attr.tabindex]="behindOut(r) ? null : 0"
					[style.opacity]="behindOut(r) ? '.45' : null"
					[attr.title]="behindOut(r)"
					[attr.aria-disabled]="!!behindOut(r)"
					(click)="behindOut(r) ? null : behindTake.emit(r)"
					(keydown.enter)="behindOut(r) ? null : behindTake.emit(r)"
				>
					Take out
				</span>
			}
		</ng-template>
		<ng-template
			#roleCell
			let-r
		>
			<span style="display: inline-flex; align-items: center; gap: 6px; white-space: nowrap">
				<span [class]="r.role === 'leader' || r.role === 'main' ? 'xdot' : 'xdot m'"></span>
				{{ r.role ? roles[r.role] : '—' }}
			</span>
		</ng-template>
	`,
})
export class LbCopies {
	readonly model = input.required<LbModel>();
	readonly figures = input.required<LbFigure[]>();
	/** The server the filter shows, or every server (null). */
	readonly server = input<string | null>(null);
	readonly phone = input(false);
	readonly now = input(Date.now());
	readonly pick = output<string | null>();
	readonly more = output<void>();
	readonly out = output<LbCopy>();
	readonly back = output<LbCopy>();
	readonly behindTake = output<LbBehind>();
	readonly behindBack = output<LbBehind>();

	protected readonly head = HEAD;
	protected readonly roles = ROLE;
	protected readonly short = short;
	protected readonly fmt = fmt;
	protected readonly figure = copyFigureWords;
	protected readonly copiesWords = copiesWords;
	protected readonly round = Math.round;
	/** The phone's selected chip, as Fleet's phone draws it. */
	protected readonly onChip =
		'background: linear-gradient(135deg, rgba(94, 214, 255, 0.25), rgba(155, 123, 255, 0.2)); color: var(--t);';
	protected readonly many = computed(() => this.model().servers.length > 1);
	/** The phone's three figures: requests, copies taking traffic, the work behind Nginx. */
	protected readonly phoneFigures = computed(() =>
		[this.figures()[0], this.figures()[3], this.figures()[4]].filter((f): f is LbFigure => !!f),
	);
	private readonly shown = (server: string) => this.server() === null || this.server() === server;
	protected readonly parts = computed(() =>
		PARTS.flatMap((p) => {
			const rows = this.model().copies.filter((c) => c.part === p.part && this.shown(c.server));
			if (!rows.length) return [];
			return [
				{
					...p,
					rows,
					live: rows.filter((c) => c.state === 'in').length,
					on: [...new Set(rows.map((c) => short(c.server)))].join(', '),
				},
			];
		}),
	);
	protected readonly behind = computed(() =>
		BEHIND.flatMap((b) => {
			const rows = this.model().behind.filter((x) => x.part === b.part && this.shown(x.server));
			return rows.length ? [{ ...b, rows }] : [];
		}),
	);
	protected readonly changes = computed(() =>
		this.model()
			.changes.filter((c) => c.kind === 'traffic' || c.kind === 'scale' || c.kind === 'scaler')
			.slice(0, 4)
			.map((c) => ({ time: changeTime(c.at, this.now()), text: c.text, tone: c.tone })),
	);

	protected takeOut(c: LbCopy): string | null {
		return (
			takeOutRefusal(this.model(), c) ?? (c.state === 'server-out' ? 'Its server is out of the rotation' : null)
		);
	}
	protected putBack(c: LbCopy): string | null {
		return putBackRefusal(c);
	}
	protected behindOut(b: LbBehind): string | null {
		return behindRefusal(this.model(), b);
	}
	protected ago(at: string | null): string {
		return agoWords(at, this.now());
	}
	/** A copy's state in the table's words (picture 7). */
	protected stateWords(c: LbCopy): string {
		switch (c.state) {
			case 'in':
				return 'taking traffic';
			case 'out-you':
				return `out · taken out by ${c.by && c.by !== 'owner' ? c.by : 'you'}${c.since ? `, ${changeTime(c.since, this.now())}` : ''}`;
			case 'out-failing':
				return 'out · failing its check';
			case 'server-out':
				return 'its server is out of the rotation';
			default:
				return 'not read yet';
		}
	}
	/** The phone's shorter words. */
	protected phoneState(c: LbCopy): string {
		switch (c.state) {
			case 'in':
				return 'taking traffic';
			case 'out-you':
				return `out · by you${c.since ? `, ${changeTime(c.since, this.now())}` : ''}`;
			case 'out-failing':
				return 'out · failing';
			case 'server-out':
				return 'its server is out';
			default:
				return 'not read yet';
		}
	}
	protected phoneBehind(r: LbBehind, n: number): string {
		switch (r.part) {
			case 'mongo':
				return r.role === 'leader'
					? 'leader · every read and write'
					: `${r.role ? ROLE[r.role] : '—'} · copying the leader`;
			case 'redis':
				return r.role === 'main'
					? `main · ${r.waiting === null ? '—' : r.waiting} jobs waiting`
					: `${r.role ? ROLE[r.role] : '—'} · copying the main`;
			case 'meili':
				return `${n === 1 ? '100%' : '—'} of searches · index —`;
			default:
				return '— jobs · 5 min';
		}
	}
}
