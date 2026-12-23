import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { TOOLS_ENVIRONMENT } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AgentLink, AgentPin, AgentRevoke, defaultServer, takePinOffer } from './agent-link';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { Viewport } from '../kit/viewport';

import type { AgentSeen, AgentsView, Environment } from '@saha-textile/release-console-contracts';

/** How often the list asks: within the console's 15 seconds, so the agents keep sending every 2 s meanwhile. */
const EVERY_MS = 5000;

/** An agent's state, as Server agents names it (agent linking brief D5). */
export type AgentState = 'live' | 'waiting' | 'silent' | 'none';

/** One server on Server agents: its agent's state, last frame and key, and what can be done with it. */
export interface AgentRow {
	key: string;
	server: string;
	environment: string;
	envLabel: string;
	state: AgentState;
	/** The desktop's pill and the phone's (D5 "LIVE · 2 S", P-d "LIVE"). */
	pill: string;
	phonePill: string;
	tone: string;
	last: string;
	keyWords: string;
	phoneSub: string;
}

/** A moment's local time to the second ("13:52:07"). */
function clock(iso: string): string {
	return new Date(iso).toTimeString().slice(0, 8);
}
/** A day as the brief writes it ("5 Dec"). */
function day(iso: string): string {
	return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** A linked agent's row: live, waiting for its first frame, or silent. */
export function agentRow(a: AgentSeen, envLabel: string, everyMs: number): AgentRow {
	const state: AgentState = a.silent ? 'silent' : a.frame ? 'live' : 'waiting';
	const f = a.frame;
	const n = f?.containers.length ?? 0;
	const containers = `${n} container${n === 1 ? '' : 's'}`;
	const at = a.lastAt ? clock(a.lastAt) : null;
	const pill = { live: `LIVE · ${everyMs / 1000} S`, waiting: 'WAITING', silent: 'SILENT' }[state];
	return {
		key: `${a.environment}/${a.server}`,
		server: a.server,
		environment: a.environment,
		envLabel,
		state,
		pill,
		phonePill: state === 'live' ? 'LIVE' : pill,
		tone: { live: 'tg', waiting: 'tc', silent: 'tr' }[state],
		last: at ? [at, ...(f ? [`${f.host.cores.length} cores`, containers] : [])].join(' · ') : '—',
		// The key's private half lives in Infisical either way: saved there, or shown once and ticked as saved there.
		keyWords: `linked ${day(a.enrolledAt)} · Infisical`,
		phoneSub: [envLabel, ...(at ? [at] : ['waiting for its first frame']), ...(f ? [containers] : [])].join(' · '),
	};
}

/** A server environment's own server whose agent is not linked yet. */
export function unlinkedRow(env: Environment): AgentRow {
	return {
		key: `${env.name}/`,
		server: defaultServer(env.name),
		environment: env.name,
		envLabel: env.label,
		state: 'none',
		pill: 'NOT LINKED',
		phonePill: 'LINK ›',
		tone: 'tm',
		last: '—',
		keyWords: '—',
		phoneSub: `${env.label} · no key yet`,
	};
}

/**
 * Every server agent and each server environment still without one, in the environments' order: the
 * linked agents of every environment, then an environment's own server (`saha-textile-<environment>`)
 * when no agent is linked there.
 */
export function agentRows(view: AgentsView | undefined, envs: Environment[]): AgentRow[] {
	const agents = view?.agents ?? [];
	const everyMs = view?.everyMs ?? 30_000;
	const order = (name: string) => {
		const i = envs.findIndex((e) => e.name === name);
		return i < 0 ? envs.length : i;
	};
	const linked = [...agents]
		.sort((a, b) => order(a.environment) - order(b.environment) || a.server.localeCompare(b.server))
		.map((a) => agentRow(a, envs.find((e) => e.name === a.environment)?.label ?? a.environment, everyMs));
	// The tools server (saha-textile-tools) is linked like any other once servers are in use (round 7 Dec, Q10 A), its
	// key in the tools project.
	const servers = envs.filter((e) => e.cloudId);
	const tools = servers.length ? [{ name: TOOLS_ENVIRONMENT, label: 'Tools' } as Environment] : [];
	const rows = [
		...linked,
		...[...servers, ...tools].filter((e) => !agents.some((a) => a.environment === e.name)).map(unlinkedRow),
	];
	return rows.sort((a, b) => order(a.environment) - order(b.environment));
}

/**
 * Run › Servers › Server agents (agent linking brief D5, drawn like D2.8; phone P-d): one row a server
 * with its agent's state, its last frame and its key, then how an agent reaches the console, what it
 * reads and what each state means. Link, Re-key and Revoke each ask the console PIN; on the phone a
 * card swiped left shows Re-key and Revoke, as Containers does (P4).
 */
@Component({
	selector: 'rc-agents-screen',
	imports: [AgentLink, AgentRevoke, AgentPin],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<!-- The approved P pictures draw a 276-pixel D3 phone at 1.41305 times: so does the page. -->
			<div style="margin: -6px -18px 0">
				<div
					class="xpb"
					style="zoom: 1.41305"
				>
					<span
						class="xback"
						role="link"
						tabindex="0"
						(click)="openFleet()"
						(keydown.enter)="openFleet()"
					>
						‹ Fleet
					</span>
					<h1
						class="xlt"
						style="margin: 0"
					>
						Server agents
					</h1>
					@for (r of rows(); track r.key) {
						<div
							style="border-radius: 14px; overflow: hidden; display: grid; transition: grid-template-columns 0.2s ease"
							[style.grid-template-columns]="
								open() === r.key ? 'minmax(0, 1fr) 62px 70px' : 'minmax(0, 1fr) 0 0'
							"
							(pointerdown)="press($event)"
							(pointerup)="release($event, r)"
						>
							<div
								class="xcard"
								role="link"
								tabindex="0"
								style="cursor: pointer; touch-action: pan-y"
								[style.border-radius]="open() === r.key ? '0' : null"
								[attr.aria-label]="
									r.state === 'none'
										? 'Link ' + r.server
										: r.server + '; press the left arrow for Re-key and Revoke'
								"
								(click)="tap(r)"
								(keydown.enter)="tap(r)"
								(keydown.arrowleft)="swipe(r, true)"
								(keydown.arrowright)="open.set(null)"
							>
								<span [class]="dot(r)"></span>
								<div>
									<div class="nm">{{ r.server }}</div>
									<div class="sub">{{ r.phoneSub }}</div>
								</div>
								<span [class]="'xpill ' + r.tone">{{ r.phonePill }}</span>
							</div>
							<span
								role="button"
								style="display: grid; place-items: center; background: #123049; color: var(--c); font: 600 10px var(--f-mono); text-align: center; cursor: pointer; white-space: nowrap; overflow: hidden"
								[attr.tabindex]="open() === r.key ? 0 : -1"
								(click)="rekey(r)"
								(keydown.enter)="rekey(r)"
							>
								⟳
								<br />
								Re-key
							</span>
							<span
								role="button"
								style="display: grid; place-items: center; background: linear-gradient(135deg, #6b4208, #8a2f3d); color: #ffd9a0; font: 600 10px var(--f-mono); text-align: center; cursor: pointer; white-space: nowrap; overflow: hidden"
								[attr.tabindex]="open() === r.key ? 0 : -1"
								(click)="revoking.set(r)"
								(keydown.enter)="revoking.set(r)"
							>
								✕
								<br />
								Revoke
							</span>
						</div>
					}
					<span class="xm tm">Swipe a server left for Re-key and Revoke.</span>
				</div>
			</div>
		} @else {
			<div
				class="xmain"
				style="padding: 0"
			>
				<div class="xtop">
					<h1
						class="xtitle"
						style="margin: 0"
					>
						Server agents
						<small>{{ where() }}</small>
					</h1>
					<span class="xsp"></span>
					@if (linkTo(); as env) {
						<span
							class="xbtn p"
							role="button"
							tabindex="0"
							(click)="link(env, null)"
							(keydown.enter)="link(env, null)"
						>
							+ Link a server
						</span>
					}
				</div>
				<div class="xp">
					<table class="xtbl">
						<thead>
							<tr>
								<th>Server</th>
								<th>Environment</th>
								<th>State</th>
								<th>Last frame</th>
								<th>Its key</th>
								<th></th>
							</tr>
						</thead>
						<tbody>
							@for (r of rows(); track r.key) {
								<tr>
									<td class="xm">{{ r.server }}</td>
									<td class="xm">{{ r.envLabel }}</td>
									<td>
										<span [class]="'xpill ' + r.tone">{{ r.pill }}</span>
									</td>
									<td class="xm">{{ r.last }}</td>
									<td class="xm">{{ r.keyWords }}</td>
									<td
										class="xm"
										style="white-space: nowrap"
									>
										@if (r.state === 'none') {
											<span
												class="tc"
												role="button"
												tabindex="0"
												style="cursor: pointer"
												(click)="link(r.environment, null)"
												(keydown.enter)="link(r.environment, null)"
											>
												Link
											</span>
										} @else {
											<span
												class="tc"
												role="button"
												tabindex="0"
												style="cursor: pointer"
												(click)="rekey(r)"
												(keydown.enter)="rekey(r)"
											>
												Re-key
											</span>
											·
											<span
												class="tr"
												role="button"
												tabindex="0"
												style="cursor: pointer"
												(click)="revoking.set(r)"
												(keydown.enter)="revoking.set(r)"
											>
												Revoke
											</span>
										}
									</td>
								</tr>
							} @empty {
								<tr>
									<td
										class="xm"
										colspan="6"
									>
										<b>No server agent yet, and no environment runs on a server.</b>
									</td>
								</tr>
							}
						</tbody>
					</table>
				</div>
				<div class="xrow c3">
					<div class="xp">
						<div class="xh">How it reaches the console</div>
						<span class="xm">
							Sends only: a signed frame every 2 s while Fleet is open, every 30 s otherwise.
						</span>
						<span class="xm">Through Cloudflare Access with its own service token. It opens no port.</span>
						<span class="xm">The console keeps each server's public key and refuses anything else.</span>
					</div>
					<div class="xp">
						<div class="xh">What it reads</div>
						<span class="xm">
							The machine: cores, memory, network, load, and the size of the disk Docker uses.
						</span>
						<span class="xm">
							Docker: the containers, their facts and their figures. Three read calls, nothing else.
						</span>
						<span class="xm">Each container's open connections: who calls whom.</span>
					</div>
					<div class="xp">
						<div class="xh">States</div>
						<span class="xm">
							<span class="tg">●</span>
							Live: frames arriving
						</span>
						<span class="xm">
							<span class="tc">●</span>
							Waiting: linked, no frame yet
						</span>
						<span class="xm">
							<span class="tr">●</span>
							Silent: no frame for 2 min · an alert fires
						</span>
						<span class="xm">
							<span class="tm">●</span>
							Not linked: no key made yet
						</span>
					</div>
				</div>
			</div>
		}
		@if (linking(); as l) {
			<rc-agent-link
				[environment]="l.environment"
				[server]="l.server"
				[rekey]="l.server !== null"
				(closed)="linking.set(null)"
			/>
		}
		@if (pinning(); as id) {
			<rc-agent-pin
				[offerId]="id"
				(closed)="pinning.set(null)"
			/>
		}
		@if (revoking(); as r) {
			<rc-agent-revoke
				[environment]="r.environment"
				[server]="r.server"
				(closed)="revoking.set(null)"
			/>
		}
	`,
})
export class AgentsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	/** Every environment's agents (asking within 15 s keeps them sending every 2 s while this is open). */
	private readonly agents = injectQuery(() => ({
		queryKey: ['agents', 'all'],
		queryFn: () => this.api.agents(),
		refetchInterval: EVERY_MS,
	}));
	protected readonly rows = computed(() => agentRows(this.agents.data(), this.ctx.environments()));
	protected readonly where = computed(() =>
		[this.ctx.project()?.name, 'one a server', 'they only send'].filter(Boolean).join(' · '),
	);
	/**
	 * Where "+ Link a server" links one: the environment on screen when it runs on a server, else the first
	 * that does; none without a server environment.
	 */
	protected readonly linkTo = computed(() => {
		const servers = this.ctx.environments().filter((e) => e.cloudId);
		return (servers.find((e) => e.name === this.state.environment()) ?? servers[0])?.name ?? null;
	});
	/** The open dialog: Link (a server environment, no server yet) or Re-key (its server), or Revoke. */
	protected readonly linking = signal<{ environment: string; server: string | null } | null>(null);
	protected readonly revoking = signal<AgentRow | null>(null);
	/** Q10 A: the Mac's link to pin a key it made (`#pin=<offer>`), opened here with the device check. */
	protected readonly pinning = signal<string | null>(takePinOffer());
	/** The phone card whose Re-key and Revoke show. */
	protected readonly open = signal<string | null>(null);
	private startX: number | null = null;
	private swiped = false;

	protected link(environment: string, server: string | null): void {
		this.linking.set({ environment, server });
	}
	protected rekey(r: AgentRow): void {
		this.linking.set({ environment: r.environment, server: r.server });
	}
	protected dot(r: AgentRow): string {
		return { live: 'xdot', waiting: 'xdot m', silent: 'xdot r', none: 'xdot a' }[r.state];
	}
	/** Re-key and Revoke show for a linked agent only. */
	protected swipe(r: AgentRow, show: boolean): void {
		this.open.set(show && r.state !== 'none' ? r.key : null);
	}
	/** A swipe of 40 pixels shows a card's Re-key and Revoke (left) or hides them (right). */
	protected press(e: PointerEvent): void {
		this.startX = e.clientX;
		this.swiped = false;
	}
	protected release(e: PointerEvent, r: AgentRow): void {
		if (this.startX === null) return;
		const dx = e.clientX - this.startX;
		this.startX = null;
		if (Math.abs(dx) < 40) return;
		this.swiped = true;
		this.swipe(r, dx < 0);
	}
	/** A tap links a server without an agent, opens a linked one's Fleet page, or hides its actions. */
	protected tap(r: AgentRow): void {
		if (this.swiped) {
			this.swiped = false;
			return;
		}
		if (this.open() === r.key) this.open.set(null);
		else if (r.state === 'none') this.link(r.environment, null);
		else this.openFleet(r);
	}
	/** Fleet (on a linked agent's environment, at its server). */
	protected openFleet(r: AgentRow | null = null): void {
		if (r) this.state.setEnvironment(r.environment);
		void this.router.navigate(
			['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'fleet'],
			r ? { queryParams: { server: r.server } } : {},
		);
	}
}
