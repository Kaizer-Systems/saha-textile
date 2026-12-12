import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { type TrafficRow, trafficMap } from './screen-family-figures';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { ConsoleState } from '../../data/console-state';
import { KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { size } from '../fleet-pages';

const EVERY_MS = 5000;

interface Machine {
	host: string;
	docker: string | null;
	rows: TrafficRow[];
}

/**
 * Run › Logs and traffic (round of 7 Dec, G-09; R2's Network family): the live map of a machine's containers, a dotted
 * line to each, the thicker the more it moved. This Mac's from Docker through the helper; a server's from its agent's
 * latest frame (one map per server). Read every 5 seconds. The Live map's own model (part columns and who calls whom)
 * does not draw traffic per container, so this card draws the approved picture with the map's pieces (.xflow lines,
 * its boxes).
 */
@Component({
	selector: 'rc-traffic-family',
	imports: [KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@for (m of maps(); track m.host) {
			<rc-k-panel
				icon="tabler/topology-star"
				[title]="'Live map · ' + (m.host === 'this Mac' ? 'this Mac’s' : m.host + '’s') + ' containers'"
			>
				<span
					k-ch
					class="xlive"
				>
					LIVE
				</span>
				<svg
					class="xsvg"
					role="img"
					aria-label="Traffic map"
					style="width: 100%; height: auto; display: block"
					[attr.viewBox]="'0 0 ' + m.map.width + ' ' + m.map.height"
				>
					<defs>
						<radialGradient
							id="rc-traffic-glow"
							cx="50%"
							cy="50%"
							r="50%"
						>
							<stop
								offset="0"
								stop-color="#5ed6ff"
								stop-opacity=".35"
							/>
							<stop
								offset="1"
								stop-color="#5ed6ff"
								stop-opacity="0"
							/>
						</radialGradient>
					</defs>
					<circle
						r="40"
						fill="url(#rc-traffic-glow)"
						[attr.cx]="m.map.hostX"
						[attr.cy]="m.map.hostY"
					/>
					<circle
						r="26"
						fill="#0b2233"
						stroke="#5ed6ff"
						[attr.cx]="m.map.hostX"
						[attr.cy]="m.map.hostY"
					/>
					@for (w of m.words; track $index) {
						<text
							text-anchor="middle"
							fill="#e2f6ff"
							[attr.x]="m.map.hostX"
							[attr.y]="m.map.hostY + w.dy"
						>
							{{ w.t }}
						</text>
					}
					@if (m.docker) {
						<text
							text-anchor="middle"
							fill="#86a7bb"
							[attr.x]="m.map.hostX"
							[attr.y]="m.map.hostY + 48"
							[attr.font-size]="m.map.phone ? 9 : null"
						>
							Docker {{ m.docker }}
						</text>
					}
					@for (b of m.map.boxes; track b.key) {
						<path
							fill="none"
							stroke-linecap="round"
							[class]="b.slow ? 'xflow slow' : 'xflow'"
							[attr.d]="b.d"
							[attr.stroke]="b.colour"
							[attr.stroke-width]="b.width"
						/>
						<rect
							rx="9"
							fill="#0b2233"
							stroke="#5ed6ff"
							[attr.x]="m.map.boxX"
							[attr.y]="b.y"
							[attr.width]="m.map.boxW"
							[attr.height]="m.map.boxH"
						/>
						<text
							fill="#e2f6ff"
							[attr.x]="m.map.boxX + (m.map.phone ? 9 : 14)"
							[attr.y]="b.y + (m.map.phone ? 16 : 21)"
						>
							{{ b.name }}
						</text>
						<text
							fill="#86a7bb"
							[attr.text-anchor]="m.map.phone ? 'start' : 'end'"
							[attr.x]="m.map.phone ? m.map.boxX + 9 : m.map.boxX + m.map.boxW - 14"
							[attr.y]="b.y + (m.map.phone ? 30 : 21)"
							[attr.font-size]="m.map.phone ? 10 : null"
						>
							{{ b.text }}
						</text>
					}
				</svg>
				<div class="xm tm">{{ m.line }}</div>
			</rc-k-panel>
		} @empty {
			@if (said(); as s) {
				<rc-k-panel
					title="Live map"
					icon="tabler/topology-star"
				>
					<div class="xm tm">{{ s }}</div>
				</rc-k-panel>
			}
		}
	`,
})
export class TrafficFamily {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly vp = inject(Viewport);
	/** Whether the environment on the top bar runs on a server. */
	protected readonly onServer = computed(
		() =>
			(this.ctx.repo()?.environments.find((e) => e.name === this.state.environment())?.cloudId ?? null) !== null,
	);
	protected readonly docker = injectQuery(() => ({
		queryKey: ['docker'],
		queryFn: () => this.api.docker(),
		refetchInterval: EVERY_MS,
		enabled: !this.onServer(),
	}));
	protected readonly agents = injectQuery(() => ({
		queryKey: ['agents', this.state.environment()],
		queryFn: () => this.api.agents(this.state.environment()),
		refetchInterval: EVERY_MS,
		enabled: this.onServer(),
	}));
	private readonly machines = computed<Machine[]>(() => {
		if (this.onServer())
			return (this.agents.data()?.agents ?? []).flatMap((a) =>
				a.frame
					? [
							{
								host: a.server,
								docker: null,
								rows: a.frame.containers.map((c) => ({ name: c.name, rx: c.netRx, tx: c.netTx })),
							},
						]
					: [],
			);
		const d = this.docker.data();
		if (!d?.reachable) return [];
		const running = new Set(d.containers.filter((c) => c.state === 'running').map((c) => c.name));
		return [
			{
				host: 'this Mac',
				docker: d.version,
				rows: d.stats
					.filter((s) => running.has(s.name))
					.map((s) => ({ name: s.name, rx: s.netRxBytes, tx: s.netTxBytes })),
			},
		];
	});
	protected readonly maps = computed(() =>
		this.machines().map((m) => ({
			host: m.host,
			docker: m.docker,
			map: trafficMap(m.rows, size, this.vp.phone()),
			words:
				m.host === 'this Mac'
					? [
							{ t: 'this', dy: -3 },
							{ t: 'Mac', dy: 8 },
						]
					: [{ t: m.host.replace(/^saha-textile-/, '').slice(0, 9), dy: 4 }],
			line:
				m.host === 'this Mac'
					? 'Traffic since each container started, read by Docker on this Mac · the thicker the line, the more it moved'
					: `Traffic since each container started, read by its agent on ${m.host} · the thicker the line, the more it moved`,
		})),
	);
	/** Why there is no map: the helper not answering, or no agent that sent a frame. */
	protected readonly said = computed(() => {
		if (this.onServer())
			return this.agents.data()
				? 'No server of this environment has sent its containers yet: they show once its agent sends.'
				: '';
		const d = this.docker.data();
		return d && !d.reachable ? 'Docker is not running on this Mac.' : '';
	});
}
