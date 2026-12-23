import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { TOOLS_ENVIRONMENT } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { money } from './do-create';
import { EnvTagDialog, injectEnvTags } from './env-tag-dialog';
import { VendorState } from './vendor-screens';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks, type Tone } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { KitBanner, KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { Loading } from '../shared/loading';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

import type { Droplet, DropletJob, DropletJobStep } from '@saha-textile/release-console-contracts';

const DISMISSED = 'rc-env-tag-dismissed';
function readDismissed(): string[] {
	try {
		const v: unknown = JSON.parse(sessionStorage.getItem(DISMISSED) ?? '[]');
		return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
	} catch {
		return [];
	}
}

/** A step's number box: green when done (the kit's), red failed, cyan running, dim queued or skipped. */
const STEP_STYLE: Record<DropletJobStep['state'], string> = {
	done: '',
	failed: 'background:rgba(255,79,109,.14);color:var(--r);box-shadow:inset 0 0 0 1px rgba(255,79,109,.4)',
	running: 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)',
	queued: 'background:rgba(134,167,187,.08);color:var(--m);box-shadow:inset 0 0 0 1px rgba(134,167,187,.25)',
	skipped: 'background:rgba(134,167,187,.08);color:var(--m);box-shadow:inset 0 0 0 1px rgba(134,167,187,.25)',
};
/** Left for you: a blocking item is amber, the rest the kit's cyan bullet. */
const LEFT_STYLE = {
	blocking: 'background:rgba(255,181,71,.12);color:var(--a);box-shadow:inset 0 0 0 1px rgba(255,181,71,.35)',
	once: 'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)',
};
const JOB_TONE: Record<DropletJob['state'], Tone> = { running: 'c', done: 'g', failed: 'r' };

/** DigitalOcean › Droplets › Creating, Ready and Destroy (brief v7), following one job live. */
@Component({
	selector: 'rc-do-jobs',
	imports: [VendorState, Loading, PinBoxes, EnvTagDialog, KitBlocks, KitBanner, KitPanel, KitDialog, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (tab() === 'destroy') {
			<rc-vendor-state
				vendor="DigitalOcean"
				[answer]="droplets.data()"
				[pending]="droplets.isPending()"
				[failed]="droplets.isError()"
			>
				<rc-k-blocks
					icon="tabler/droplet"
					[blocks]="destroyBlocks()"
				/>
			</rc-vendor-state>
			@if (picked(); as d) {
				<rc-k-dialog
					[title]="'Destroy ' + d.name"
					(closed)="picked.set(null)"
				>
					<form
						style="display: contents"
						(submit)="$event.preventDefault(); destroy(d)"
					>
						<div class="t">
							The droplet, its disk and its address go away for good, and billing stops. Its DNS records,
							Cloud Firewall and Cloudflare tunnel are removed in the same job.
						</div>
						<div class="fld">
							<label>Type its name</label>
							<input
								class="in"
								type="text"
								autocomplete="off"
								[attr.aria-label]="'Type ' + d.name + ' to confirm'"
								(input)="typed.set($any($event.target).value)"
							/>
						</div>
						<!-- On the console's server: what goes, then 5 seconds (round 7 Dec, part A). -->
						<rc-cloud-wait [wait]="wait" />
						<div class="fld">
							<label>PIN</label>
							<rc-pin-boxes
								label="Console PIN to destroy"
								[autofocus]="false"
								[disabled]="busy()"
								(changed)="pin.set($event)"
							/>
							@if (message(); as m) {
								<span class="err">{{ m }}</span>
							}
						</div>
						<div
							class="row"
							style="justify-content: flex-end"
						>
							<button
								type="button"
								class="btn"
								(click)="picked.set(null)"
							>
								Cancel
							</button>
							<button
								type="submit"
								class="btn d"
								[disabled]="
									typed().trim() !== d.name || pin().length !== pinLength || busy() || !wait.ready()
								"
							>
								{{ wait.label('Destroy for good') }}
							</button>
						</div>
					</form>
				</rc-k-dialog>
			}
		} @else if (!jobId()) {
			@if (jobs.isPending()) {
				<rc-loading what="Reading the console's create and destroy jobs…" />
			} @else {
				<rc-k-blocks
					icon="tabler/droplet"
					[blocks]="listBlocks()"
				/>
			}
		} @else if (job.isPending()) {
			<rc-loading what="Reading the job…" />
		} @else if (job.isError()) {
			<rc-k-banner tone="r">{{ job.error().message }}</rc-k-banner>
		} @else if (job.data(); as j) {
			@if (j.state === 'done' && j.kind === 'create') {
				<rc-k-banner
					tone="g"
					[hasAct]="true"
				>
					{{ j.name }} is ready · {{ took(j) }} · {{ money(j.hourly) }} an hour from now.
					@if (j.dropletId) {
						<button
							k-act
							type="button"
							class="btn"
							(click)="tagging.set(true)"
						>
							Tag environment
						</button>
					}
					<!-- The console's own server stops at Server ready; Deploy tools is its own step (tools brief, T3 A).
					     A layout's server stops at PRIVATE_IP: the layout's deploy brings the rest (layout-server brief LS3 A). -->
					@if (!noDeploy(j)) {
						<button
							k-act
							type="button"
							class="btn p"
							(click)="firstDeploy(j)"
						>
							First deploy ›
						</button>
					}
				</rc-k-banner>
				@if (j.dropletId && (tagging() || askTag(j))) {
					<!-- Owner, 23 Nov: when a create finishes, ask which environment the server is for. -->
					<rc-env-tag-dialog
						[resource]="'do:droplet:' + j.dropletId"
						[name]="j.name"
						[preset]="tagOf(j) ?? j.environment"
						(closed)="tagging.set(false); dismiss(j)"
					/>
				}
			} @else if (j.state === 'failed') {
				<rc-k-banner tone="r">{{ doing(j) }} {{ j.name }} stopped. {{ j.error }}</rc-k-banner>
			} @else if (j.state === 'done' && j.kind !== 'destroy') {
				<rc-k-banner tone="g">
					{{ j.name }} {{ j.kind === 'renew' ? 'has a new deploy token' : 'is set up' }} · {{ took(j) }}.
				</rc-k-banner>
			} @else if (j.state === 'done') {
				<rc-k-banner tone="g">{{ j.name }} is destroyed · billing stopped.</rc-k-banner>
			} @else {
				<!-- The job moving: where it is now, on the kit's progress meter. -->
				<rc-k-panel
					icon="tabler/droplet"
					[title]="
						(j.kind === 'create' ? 'Creating ' : 'Destroying ') +
						j.name +
						(j.kind === 'create' ? ' · ' + money(j.monthly) + ' a month' : '')
					"
				>
					<span
						k-ch
						class="chipg c"
					>
						{{ percent(j) }}%
					</span>
					<div
						class="t"
						style="font-weight: 600"
					>
						{{ current(j) }}
					</div>
					<div class="xmeter"><i [style.width.%]="percent(j)"></i></div>
				</rc-k-panel>
			}
			<!-- Release Path brief 1.3: the ready card, what is left for you; Finish setup redoes only GitHub and the host key. -->
			@if (j.left.length) {
				<rc-k-panel title="Left for you">
					<div>
						@for (x of j.left; track x.text) {
							<div class="step">
								<span
									class="n"
									[style]="x.blocking ? leftStyle.blocking : leftStyle.once"
								>
									{{ x.blocking ? '!' : '•' }}
								</span>
								<span>{{ x.text }}</span>
								<span class="mono m">{{ x.blocking ? 'before a deploy' : 'once' }}</span>
							</div>
						}
					</div>
					@if (j.state === 'failed' && j.kind !== 'destroy' && j.kind !== 'renew' && !noDeploy(j)) {
						<div
							class="t m"
							style="font-size: 13px"
						>
							Finish setup gives the deploy token a new secret, then redoes only the GitHub environment,
							the identity and approval check and the host key.
						</div>
						<div
							class="row"
							style="flex-wrap: wrap"
						>
							<button
								type="button"
								class="btn p"
								[style.justify-content]="vp.phone() ? 'center' : null"
								[disabled]="busy()"
								(click)="ask(j.environment, 'finish', j.name)"
							>
								Finish setup
							</button>
						</div>
					}
				</rc-k-panel>
			}
			<div
				[class]="vp.phone() ? '' : 'g2'"
				[style.display]="vp.phone() ? 'contents' : null"
			>
				<rc-k-panel title="Each step, as it happens">
					<div>
						@for (s of j.steps; track s.key) {
							<div class="step">
								<span
									class="n"
									[style]="stepStyle(s)"
								>
									{{ stepMark(s, $index) }}
								</span>
								<span [class.m]="s.state === 'queued' || s.state === 'skipped'">
									{{ s.label }}
									@if (s.detail) {
										<br />
										<span
											class="mono m"
											style="font-size: 11.5px"
										>
											{{ s.detail }}
										</span>
									}
								</span>
								<span class="mono m">
									{{ s.ms === null ? (s.state === 'running' ? 'now' : '') : secs(s.ms) }}
								</span>
							</div>
						}
					</div>
				</rc-k-panel>
				<rc-k-panel title="The server">
					<dl
						class="xkv"
						style="font-size: 12.5px; gap: 8px 16px"
					>
						<dt>Name</dt>
						<dd>{{ j.name }}</dd>
						<dt>Environment</dt>
						<dd>{{ j.environment }}</dd>
						<dt>Droplet</dt>
						<dd>{{ j.dropletId ?? '—' }}</dd>
						@if (j.kind === 'create' && j.dropletId) {
							<dt>Environment tag</dt>
							<dd>{{ tagOf(j) ?? 'not tagged yet' }}</dd>
						}
						<dt>Addresses</dt>
						<dd>{{ addresses(j) }}</dd>
						@if (j.kind === 'create' && j.privateIp) {
							<dt>SSH, WARP on (iTerm, Termius)</dt>
							<dd>ssh {{ admin }}&#64;{{ j.privateIp }}</dd>
							<dt>SFTP, WARP on (Mountain Duck)</dt>
							<dd>sftp://{{ admin }}&#64;{{ j.privateIp }}:22</dd>
						}
						@if (j.kind === 'create' && j.sshHost) {
							<dt>Browser terminal (any phone)</dt>
							<dd>https://{{ j.sshHost }}</dd>
							<dt>Laptop without WARP</dt>
							<dd>
								ssh -o ProxyCommand="cloudflared access ssh --hostname %h" {{ admin }}&#64;{{
									j.sshHost
								}}
							</dd>
						}
						@if (j.kind === 'create') {
							<dt>Cost</dt>
							<dd class="ta">{{ money(j.monthly) }} a month · {{ money(j.hourly) }} an hour</dd>
						}
						<dt>Started</dt>
						<dd>{{ when(j.startedAt) }}</dd>
						<dt>Audit</dt>
						<dd class="tg">with your PIN, in the console's audit log</dd>
					</dl>
					<div
						class="t m"
						style="font-size: 13px"
					>
						SSH reaches the server only through its Cloudflare tunnel, once the first boot has run. Until
						the tunnel is up, the console knows only what DigitalOcean reports.
					</div>
				</rc-k-panel>
			</div>
		}
		<!-- Finish setup or Renew token: the PIN, then the new job opens. -->
		@if (fixing(); as f) {
			<rc-k-dialog
				[title]="(f.kind === 'renew' ? 'Renew the deploy token of ' : 'Finish setup of ') + f.name"
				(closed)="fixing.set(null)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); fix(f.environment, f.kind)"
				>
					<div class="t">
						@if (f.kind === 'renew') {
							Renew token gives the token a new secret and updates the two GitHub secrets that hold it;
							nothing on the server changes.
						} @else {
							Finish setup gives the deploy token a new secret, then redoes only the GitHub environment,
							the identity and approval check and the host key.
						}
					</div>
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							[label]="
								f.kind === 'renew'
									? 'Console PIN to renew a deploy token'
									: 'Console PIN to finish setup'
							"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message(); as m) {
							<span class="err">{{ m }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="fixing.set(null)"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn p"
							[disabled]="pin().length !== pinLength || busy()"
						>
							{{ f.kind === 'renew' ? 'Renew token' : 'Finish setup' }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
	`,
})
export class DoJobsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	readonly tab = input('creating');

	protected readonly when = when;
	protected readonly money = money;
	protected readonly pinLength = PIN_LENGTH;
	protected readonly leftStyle = LEFT_STYLE;
	/** The admin user the first-boot file makes (scripts/release-console/first-boot.mjs). */
	protected readonly admin = 'saha-textile-admin';
	protected readonly jobId = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.get('job') ?? '')), {
		initialValue: '',
	});
	protected readonly projectId = computed(() => this.ctx.projectId() ?? '');
	private readonly slot = computed(() => this.ctx.repo()?.cloud.find((c) => c.vendor === 'digitalocean')?.id ?? '');
	private args(): [string, string, string] {
		return [this.ctx.projectId() ?? '', this.ctx.repoId() ?? '', this.slot()];
	}

	protected readonly job = injectQuery(() => ({
		queryKey: ['droplet-job', this.jobId()],
		queryFn: () => this.api.dropletJob(...this.args(), this.jobId()),
		enabled: !!this.jobId() && !!this.slot(),
		refetchInterval: (q: { state: { data?: DropletJob } }) =>
			q.state.data && q.state.data.state !== 'running' ? false : 2_000,
	}));
	protected readonly jobs = injectQuery(() => ({
		queryKey: ['droplet-jobs', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.dropletJobs(...this.args()),
		enabled: !this.jobId() && this.tab() !== 'destroy' && !!this.slot(),
	}));
	protected readonly droplets = injectQuery(() => ({
		queryKey: ['vendor', 'droplets', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.droplets(...this.args()),
		enabled: this.tab() === 'destroy' && !!this.slot(),
	}));
	protected readonly removable = computed(() => {
		const a = this.droplets.data();
		const p = this.projectId();
		return (a?.state === 'ok' ? a.data : []).filter(
			(d) => d.tags.includes(p) && !/prod/i.test(d.name) && !d.tags.some((t) => /prod/i.test(t)),
		);
	});

	protected readonly tags = injectEnvTags();
	/** The tag box opened by hand (Tag environment), or shown once a create is done and untagged. */
	protected readonly tagging = signal(false);
	private readonly dismissed = signal<ReadonlySet<string>>(new Set(readDismissed()));
	protected tagOf(j: DropletJob): string | null {
		return j.dropletId ? (this.tags.data()?.[`do:droplet:${j.dropletId}`] ?? null) : null;
	}
	/** Ask once per finished create, after the tags are read, unless already tagged or cancelled. */
	/** The Release Console's own server (tools brief): no environment to tag, deploy or finish setting up. */
	protected ownServer(j: DropletJob): boolean {
		return j.environment === TOOLS_ENVIRONMENT;
	}
	/** No First deploy or Finish setup: the console's own server, or one of a layout's servers. */
	protected noDeploy(j: DropletJob): boolean {
		return this.ownServer(j) || !!j.layoutServer;
	}
	protected askTag(j: DropletJob): boolean {
		return (
			j.kind === 'create' &&
			!this.ownServer(j) &&
			j.state === 'done' &&
			this.tags.isSuccess() &&
			!this.tagOf(j) &&
			!this.dismissed().has(j.id)
		);
	}
	protected dismiss(j: DropletJob): void {
		const next = new Set(this.dismissed()).add(j.id);
		this.dismissed.set(next);
		try {
			sessionStorage.setItem(DISMISSED, JSON.stringify([...next]));
		} catch {
			// A private window may refuse storage; the box then asks again on the next visit.
		}
	}

	protected readonly picked = signal<Droplet | null>(null);
	protected readonly typed = signal('');
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	/** On the console's server, destroying waits 5 s after it shows what goes (part A). */
	protected readonly wait = injectCloudWait(() => {
		const d = this.picked();
		const [p, r, slot] = this.args();
		return d
			? {
					method: 'POST',
					path: `/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs/destroy`,
					body: { dropletId: d.id },
				}
			: null;
	});

	protected pick(d: Droplet): void {
		this.typed.set('');
		this.message.set('');
		this.pin.set('');
		this.picked.set(d);
	}
	protected async destroy(d: Droplet): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			const job = await this.api.destroyDroplet(...this.args(), {
				pin: this.pin(),
				confirm: this.typed().trim(),
				dropletId: d.id,
			});
			this.picked.set(null);
			this.open(job.id);
		} catch (err) {
			this.message.set(err instanceof Error ? err.message : 'The console API did not answer.');
		} finally {
			this.busy.set(false);
		}
	}
	/** Each server's deploy token and its end date (Release Path brief C6). */
	protected readonly tokens = injectQuery(() => ({
		queryKey: ['deploy-tokens', this.ctx.projectId(), this.ctx.repoId()],
		queryFn: () => this.api.deployTokens(...this.args()),
		enabled: !this.jobId() && !!this.slot(),
		staleTime: 60_000,
	}));
	protected soon(at: string | null): boolean {
		return !!at && Date.parse(at) - Date.now() < 30 * 86_400_000;
	}
	protected kindLabel(j: DropletJob): string {
		return { create: 'Create', destroy: 'Destroy', finish: 'Finish setup', renew: 'Renew token' }[j.kind];
	}
	protected doing(j: DropletJob): string {
		return {
			create: 'Creating',
			destroy: 'Destroying',
			finish: 'Finishing setup of',
			renew: 'Renewing the token of',
		}[j.kind];
	}
	/** The PIN question open over the page: Finish setup or Renew token, for one server. */
	protected readonly fixing = signal<{ environment: string; kind: 'finish' | 'renew'; name: string } | null>(null);
	protected ask(environment: string, kind: 'finish' | 'renew', name: string): void {
		this.message.set('');
		this.pin.set('');
		this.fixing.set({ environment, kind, name });
	}
	/** Finish setup or Renew token, after the PIN; the new job opens. */
	protected async fix(environment: string, kind: 'finish' | 'renew'): Promise<void> {
		this.busy.set(true);
		this.message.set('');
		try {
			const job = await this.api.serverFix(...this.args(), { pin: this.pin(), environment, kind });
			this.fixing.set(null);
			this.open(job.id);
		} catch (err) {
			this.message.set(err instanceof Error ? err.message : 'The console API did not answer.');
		} finally {
			this.busy.set(false);
		}
	}
	protected open(id: string): void {
		void this.router.navigate([], { queryParams: { tab: 'creating', job: id }, queryParamsHandling: 'merge' });
	}
	protected firstDeploy(j: DropletJob): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'r', this.ctx.repoId(), 'deploy'], {
			queryParams: { tab: j.environment },
		});
	}

	/** The approved Destroy frame: the servers that may go, each with its Destroy, and the rule under them. */
	protected readonly destroyBlocks = computed<KitBlock[]>(() => {
		const p = this.projectId();
		return [
			{
				k: 'card',
				title: `Servers of ${p} you can destroy · staging and development only`,
				items: [
					{
						k: 'table',
						head: ['Droplet', 'Region', 'Size', 'IPv4', 'Made', ''],
						empty: `No staging or development droplet tagged ${p}.`,
						rows: this.removable().map((d) => ({
							id: String(d.id),
							sel: d.id === this.picked()?.id,
							cells: [
								{ t: d.name },
								{ t: d.region },
								{ t: d.size },
								{ t: d.ipv4 ?? '—' },
								{ t: when(d.createdAt) },
								{ t: 'Destroy', act: () => this.pick(d) },
							],
						})),
					},
					{
						k: 'note',
						t: 'Production is never destroyed from the console. Destroying removes the DNS records that point at the droplet, its Cloud Firewall, the droplet and its Cloudflare tunnel, in that order.',
					},
				],
			},
		];
	});
	/** The approved Creating frame: the jobs since the console started (or its empty state), then the deploy tokens. */
	protected readonly listBlocks = computed<KitBlock[]>(() => {
		const jobs = this.jobs.data() ?? [];
		const out: KitBlock[] = [
			{
				k: 'card',
				title: 'Create and destroy jobs since the console started',
				empty: jobs.length
					? undefined
					: { title: 'No server is being created or destroyed.', text: 'Start from Create droplet.' },
				items: jobs.length
					? [
							{
								k: 'table',
								head: ['Job', 'Started', 'State', ''],
								rows: jobs.map((j) => ({
									id: j.id,
									cells: [
										{ t: `${this.kindLabel(j)} ${j.name}` },
										{ t: when(j.startedAt) },
										{ t: j.state, pill: JOB_TONE[j.state] },
										{ t: 'Open', act: () => this.open(j.id) },
									],
								})),
								open: (row) => this.open(row.id),
							},
						]
					: [],
			},
		];
		// Release Path brief F6, C6: each server's deploy token, with an alert 30 days before its end.
		const tokens = this.tokens.data() ?? [];
		if (tokens.length)
			out.push({
				k: 'card',
				title: "Deploy tokens · the tunnel's Access service token per server",
				items: [
					{
						k: 'table',
						head: ['Token', 'Ends', 'State', ''],
						rows: tokens.map((t) => {
							const soon = this.soon(t.expiresAt);
							return {
								id: t.name,
								cells: [
									{ t: `${t.name} deploy` },
									{ t: t.expiresAt ? `ends ${when(t.expiresAt)}` : 'no end date' },
									soon
										? { t: 'renew it now', pill: 'a' as const }
										: { t: t.expiresAt ? 'in date' : 'no end date', pill: 'g' as const },
									{ t: 'Renew token', act: () => this.ask(t.environment, 'renew', t.name) },
								],
							};
						}),
					},
					{
						k: 'note',
						t: 'Renew token gives the token a new secret and updates the two GitHub secrets that hold it; nothing on the server changes.',
					},
				],
			});
		return out;
	});

	/** A step's number box: ✓ done, ! failed, – skipped, else its number. */
	protected stepMark(s: DropletJobStep, i: number): string {
		return s.state === 'done' ? '✓' : s.state === 'failed' ? '!' : s.state === 'skipped' ? '–' : String(i + 1);
	}
	protected stepStyle(s: DropletJobStep): string {
		return STEP_STYLE[s.state];
	}
	protected addresses(j: DropletJob): string {
		return [j.ipv4, j.ipv6, j.privateIp ? `private ${j.privateIp}` : null].filter(Boolean).join(' · ') || '—';
	}
	protected percent(j: DropletJob): number {
		const finished = j.steps.filter((s) => s.state === 'done' || s.state === 'skipped').length;
		return Math.round((finished / Math.max(1, j.steps.length)) * 100);
	}
	protected current(j: DropletJob): string {
		return j.steps.find((s) => s.state === 'running')?.label ?? 'starting';
	}
	protected secs(ms: number): string {
		return ms < 1000
			? `${ms} ms`
			: ms < 60_000
				? `${Math.round(ms / 1000)} s`
				: `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
	}
	protected took(j: DropletJob): string {
		const ms = (j.finishedAt ? Date.parse(j.finishedAt) : Date.now()) - Date.parse(j.startedAt);
		return this.secs(ms);
	}
}
