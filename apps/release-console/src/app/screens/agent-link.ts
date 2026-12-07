import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';

import {
	type AgentsView,
	type ConsoleMode,
	type EnrolledAgent,
	type HelperStatus,
	type SecretsSource,
	agentNameSchema,
	secretsSourceOf,
} from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { injectAgents } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { KitDialog } from '../kit/dialog';
import { KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

/** The server a new agent is linked as: the environment's droplet, named as the console names droplets. */
export function defaultServer(environment: string): string {
	return `saha-textile-${environment}`;
}

/** Where a server's private key is kept in its environment's Infisical (owner decision E1 A, 6 Dec 2026). */
export function keyPath(server: string): string {
	return `/servers/${server}/AGENT_KEY`;
}

/**
 * Why the key cannot go straight into Infisical from here, or none when it can: on the Mac the helper writes it, so
 * it needs the helper set up and answering; on its server only an Infisical identity that may write /servers can,
 * which Infisical's Free plan does not allow (owner, 7 Dec 2026), so there it is On the Mac only. Either way the
 * environment must read its secrets from Infisical.
 */
export function infisicalReason(
	mode: ConsoleMode | undefined,
	helper: HelperStatus | undefined,
	helperFailed: boolean,
	source: SecretsSource,
): string | null {
	if (mode?.mode === 'server' && !mode.infisicalWrites) return 'On the Mac only';
	if (mode?.mode === 'mac' && !mode.helper) return 'the Mac helper is not set up';
	if (mode?.mode !== 'server' && (helperFailed || helper?.reachable === false))
		return 'the Mac helper is not answering';
	if (source.kind !== 'infisical') return 'this environment does not read its secrets from Infisical';
	return null;
}

/** A moment's local time to the second ("10:42:07"). */
function clock(iso: string): string {
	return new Date(iso).toTimeString().slice(0, 8);
}

/** The ticks and waits of the linked dialog's steps (the kit's `.step` mark, the waiting one cyan). */
export const WAIT_MARK = 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';

/**
 * Linking a server's agent (agent linking brief D2–D4, phone P-b and P-c), and giving it a new key
 * (Re-key: the same dialog, titled "New key for <server>"). The console PIN confirms. By default the Mac
 * helper makes the key pair and saves the private half straight into the environment's Infisical at
 * `/servers/<server>/AGENT_KEY`, never shown (E1 A); when that cannot be done here the dialog says why
 * and shows the key once instead, with Copy and a tick that gates Done. Once linked it watches the
 * environment's stream and turns green when the agent's first frame arrives.
 */
@Component({
	selector: 'rc-agent-link',
	imports: [KitDialog, KitPickDirective, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		<rc-k-dialog
			[title]="title()"
			[width]="560"
			(closed)="close()"
		>
			@if (linked(); as l) {
				<div>
					<div class="step">
						<span class="n">✓</span>
						<span>
							{{
								l.savedIn
									? 'Key made on this Mac. The console keeps only its public half.'
									: 'Key made by the console. It keeps only its public half.'
							}}
						</span>
						<span class="xm tm"></span>
					</div>
					@if (l.savedIn) {
						<div class="step">
							<span class="n">✓</span>
							<span>
								Private half saved in Infisical
								<span class="mono">{{ l.savedIn }}</span>
								<span>.</span>
							</span>
							<span class="xm tm"></span>
						</div>
					}
					@if (key(); as k) {
						<div class="fld">
							<label>Its private key · shown once</label>
							<div class="row">
								<input
									class="in mono"
									readonly
									aria-label="The server's private key"
									[value]="k"
								/>
								<button
									type="button"
									class="btn"
									(click)="copy(k)"
								>
									{{ copied() ? 'Copied' : 'Copy' }}
								</button>
							</div>
							<div
								class="row"
								role="checkbox"
								tabindex="0"
								style="cursor: pointer"
								[attr.aria-checked]="saved()"
								(click)="saved.set(!saved())"
								(keydown.enter)="saved.set(!saved())"
							>
								<span [class]="saved() ? 'chipg c' : 'chipg m'">{{ saved() ? 'yes' : 'no' }}</span>
								<span class="t">
									I saved it in Infisical
									<span class="mono">{{ path() }}</span>
								</span>
							</div>
						</div>
					}
					<div class="step">
						<span class="n">✓</span>
						<span>It starts with {{ label() }}’s next deploy, which reads that key.</span>
						<span class="xm tm"></span>
					</div>
					@if (first(); as f) {
						<div class="step">
							<span class="n">✓</span>
							<span>First frame received: {{ f.words }}</span>
							<span class="xm tm">{{ f.at }}</span>
						</div>
					} @else {
						<div class="step">
							<span
								class="n"
								[style]="waitMark"
							>
								◐
							</span>
							<span>Waiting for its first frame…</span>
							<span class="xm tm">every {{ every() }} s</span>
						</div>
					}
				</div>
				@if (!first()) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ startWords() }}
					</div>
				}
				<div
					class="row"
					style="justify-content: flex-end"
				>
					<button
						type="button"
						class="btn"
						[disabled]="!mayLeave()"
						(click)="close()"
					>
						{{ first() ? 'Close' : 'Done' }}
					</button>
					<button
						type="button"
						class="btn p"
						[disabled]="!mayLeave()"
						(click)="first() ? openFleet() : openDeploy()"
					>
						{{ first() ? 'Open Fleet' : 'Open Live deploy' }}
					</button>
				</div>
			} @else {
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); link()"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						Its agent sends this server's figures to the console, signed with the server's own key. It opens
						no port and takes no command.
					</div>
					<div class="fld">
						<label>Server</label>
						<input
							class="in"
							aria-label="Server"
							[readonly]="rekey()"
							[value]="name()"
							(input)="typeName($event)"
						/>
						@if (!nameOk()) {
							<span class="err">
								Lower-case letters, digits, dots, dashes and underscores, 63 at most.
							</span>
						}
					</div>
					<div class="fld">
						<label>Its key</label>
						<div [style]="vp.phone() ? 'display:grid;gap:10px' : grid">
							<button
								type="button"
								[rcPick]="keyTo() === 'infisical'"
								[off]="reason() !== null"
								[disabled]="reason() !== null"
								(click)="choice.set('infisical')"
							>
								<b style="font: 600 13.5px var(--f-body)">Save it in Infisical</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ reason() ?? path() + ' · never shown' }}
								</span>
								@if (reason() === null) {
									<span
										class="chipg c"
										style="justify-self: start"
									>
										recommended
									</span>
								}
							</button>
							<button
								type="button"
								[rcPick]="keyTo() === 'show'"
								(click)="choice.set('show')"
							>
								<b style="font: 600 13.5px var(--f-body)">Show it once</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									you copy it into Infisical yourself
								</span>
							</button>
						</div>
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							[label]="'Console PIN to ' + (rekey() ? 'give this server a new key' : 'link this server')"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message()) {
							<span class="err">{{ message() }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="close()"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn p"
							[disabled]="!ready()"
						>
							{{ busy() ? 'Linking…' : rekey() ? 'New key · PIN' : 'Link · PIN' }}
						</button>
					</div>
				</form>
			}
		</rc-k-dialog>
	`,
})
export class AgentLink {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly queries = inject(QueryClient);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	/** The environment the server runs in (its name). */
	readonly environment = input.required<string>();
	/** The server's name: its agent's own when it gets a new key, else the environment's droplet. */
	readonly server = input<string | null>(null);
	/** A new key for an agent already linked (Re-key). */
	readonly rekey = input(false);
	readonly closed = output<void>();
	protected readonly grid = PICK_GRID;
	protected readonly waitMark = WAIT_MARK;

	private readonly typed = signal<string | null>(null);
	/** The server's name as typed (the given one until then). */
	protected readonly name = computed(() => this.typed() ?? this.server() ?? defaultServer(this.environment()));
	protected readonly nameOk = computed(() => agentNameSchema.safeParse(this.name()).success);
	protected readonly path = computed(() => keyPath(this.name()));
	protected readonly label = computed(
		() => this.ctx.environments().find((e) => e.name === this.environment())?.label ?? this.environment(),
	);
	protected readonly title = computed(() => {
		if (this.linked()) return `Agent linked · ${this.label()}`;
		return this.rekey() ? `New key for ${this.name()}` : `Link the agent · ${this.label()}`;
	});

	private readonly mode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => this.api.consoleMode(),
		retry: false,
	}));
	private readonly helper = injectQuery(() => ({
		queryKey: ['helper'],
		queryFn: () => this.api.helper(),
		retry: false,
	}));
	/** Why "Save it in Infisical" is dimmed here, or none. */
	protected readonly reason = computed(() => {
		const repo = this.ctx.repo();
		return infisicalReason(
			this.mode.data(),
			this.helper.data(),
			this.helper.isError(),
			repo ? secretsSourceOf(repo, this.environment()) : { kind: 'none' },
		);
	});
	protected readonly choice = signal<'infisical' | 'show'>('infisical');
	/** Where the key goes: Infisical unless that cannot be done here. */
	protected readonly keyTo = computed(() => (this.reason() === null ? this.choice() : 'show'));

	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	private readonly pins = viewChild(PinBoxes);
	protected readonly ready = computed(() => this.nameOk() && this.pin().length === PIN_LENGTH && !this.busy());

	/** Once linked: what came back (the key itself only when shown once), and when the agent last sent then. */
	protected readonly linked = signal<EnrolledAgent | null>(null);
	private readonly before = signal<string | null>(null);
	/** The private key while the dialog is open (shown once); forgotten when it closes. */
	protected readonly key = computed(() => this.linked()?.privateKey ?? null);
	protected readonly saved = signal(false);
	protected readonly copied = signal(false);
	/** The key shown once must be ticked as saved before leaving by a button. */
	protected readonly mayLeave = computed(() => this.key() === null || this.saved());
	/**
	 * How it starts: a deploy starts the agent only from a release built after its key is in Infisical, so
	 * nothing on the server can start it before the environment's next deploy.
	 */
	protected readonly startWords = computed(() =>
		this.key() === null
			? `It starts with ${this.label()}’s next deploy, which reads the key from Infisical.`
			: `It starts with ${this.label()}’s next deploy, once its key is saved in Infisical.`,
	);

	/** The environment's agents, live, once linked. */
	private readonly agents = injectAgents(() => (this.linked() ? this.environment() : null));
	private readonly seen = computed(() =>
		this.agents.data()?.agents.find((a) => a.environment === this.environment() && a.server === this.name()),
	);
	protected readonly every = computed(() => (this.agents.data()?.everyMs ?? 30_000) / 1000);
	/** Its first frame since linking: what it saw and when. */
	protected readonly first = computed(() => {
		const s = this.seen();
		if (!s?.frame || !s.lastAt || s.lastAt === this.before()) return null;
		const cores = s.frame.host.cores.length;
		const n = s.frame.containers.length;
		return {
			words: `${cores} core${cores === 1 ? '' : 's'} · ${n} container${n === 1 ? '' : 's'}.`,
			at: clock(s.lastAt),
		};
	});

	protected async link(): Promise<void> {
		if (!this.ready()) return;
		this.busy.set(true);
		this.message.set('');
		const environment = this.environment();
		const server = this.name();
		const keyTo = this.keyTo();
		// The dialog opens on a repository's screens only (Fleet, Server agents), which always name both.
		const ids =
			keyTo === 'infisical'
				? { projectId: this.ctx.projectId() as string, repositoryId: this.ctx.repoId() as string }
				: {};
		try {
			// The agent's last frame before the new key, so only a frame after it counts as its first.
			const was = [
				['agents', environment],
				['agents', 'all'],
			]
				.flatMap((key) => this.queries.getQueryData<AgentsView>(key)?.agents ?? [])
				.find((a) => a.environment === environment && a.server === server)?.lastAt;
			const done = await this.api.linkAgent({ environment, server, pin: this.pin(), keyTo, ...ids });
			this.before.set(was ?? null);
			this.linked.set(done);
			void this.queries.invalidateQueries({ queryKey: ['agents'] });
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	protected typeName(e: Event): void {
		this.typed.set((e.target as HTMLInputElement).value.trim());
	}

	/** Copies the key shown once; the button says Copied for a moment. Without the clipboard, the field is selectable. */
	protected copy(text: string): void {
		void navigator.clipboard?.writeText(text).then(
			() => {
				this.copied.set(true);
				setTimeout(() => this.copied.set(false), 1500);
			},
			() => undefined,
		);
	}

	/** Closing forgets the key shown once: it is never kept. */
	protected close(): void {
		this.linked.set(null);
		this.closed.emit();
	}
	/** Live deploy for this environment: its next deploy starts the agent (E2 A). */
	protected openDeploy(): void {
		const environment = this.environment();
		this.close();
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'deploy'], {
			queryParams: { tab: environment },
		});
	}
	/** Fleet on this environment, drawn from its agents. */
	protected openFleet(): void {
		this.state.setEnvironment(this.environment());
		this.close();
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'fleet']);
	}
}

/**
 * Revoking a server's agent (agent linking brief D6): its key stops working at once and its open alerts
 * end; its figures stay until they age out. The console PIN confirms; the console records it.
 */
@Component({
	selector: 'rc-agent-revoke',
	imports: [KitDialog, PinBoxes],
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		<rc-k-dialog
			[title]="'Revoke ' + server() + '’s agent'"
			(closed)="closed.emit()"
		>
			<form
				style="display: contents"
				(submit)="$event.preventDefault(); revoke()"
			>
				<div
					class="t m"
					style="font-size: 13px"
				>
					Its key stops working at once and its open alerts end. Its figures stay until they age out. To bring
					it back, link it again.
				</div>
				<div class="fld">
					<label>PIN</label>
					<rc-pin-boxes
						label="Console PIN to revoke this server's agent"
						[disabled]="busy()"
						(changed)="pin.set($event)"
					/>
					@if (message()) {
						<span class="err">{{ message() }}</span>
					}
				</div>
				<div
					class="row"
					style="justify-content: flex-end"
				>
					<button
						type="button"
						class="btn"
						(click)="closed.emit()"
					>
						Cancel
					</button>
					<button
						type="submit"
						class="btn d"
						[disabled]="pin().length !== pinLength || busy()"
					>
						{{ busy() ? 'Revoking…' : 'Revoke · PIN' }}
					</button>
				</div>
			</form>
		</rc-k-dialog>
	`,
})
export class AgentRevoke {
	private readonly api = inject(ConsoleApi);
	private readonly queries = inject(QueryClient);
	readonly environment = input.required<string>();
	readonly server = input.required<string>();
	readonly closed = output<void>();
	protected readonly pinLength = PIN_LENGTH;
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	private readonly pins = viewChild(PinBoxes);

	protected async revoke(): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.revokeAgent(this.environment(), this.server(), this.pin());
			await this.queries.invalidateQueries({ queryKey: ['agents'] });
			this.closed.emit();
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}
}
