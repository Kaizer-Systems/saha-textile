import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';

import {
	type Environment,
	type Project,
	type Repository,
	type ServerDeployView,
	type ServerTarget,
	serverTargetOf,
} from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleState } from '../data/console-state';
import { ThisDevice } from '../devices/this-device';
import { KitDialog } from '../kit/dialog';
import { DeployWaves } from '../screens/deploy-waves';
import { checkWord } from '../screens/fleet-restart';
import { PinBoxes } from '../shared/pin-boxes';

/** A repository and its project. */
interface Place {
	project: Project;
	repo: Repository;
}

/** One server environment's deploy view, read for P9. */
interface EnvView {
	env: Environment;
	target: ServerTarget;
	view: ServerDeployView;
}

/** A deploy waiting for the owner, with what it changes (P9: "production · 4b1c9e2a → c71d03aa · 6 changes"). */
interface Waiting extends EnvView {
	runId: number;
	from: string | null;
	to: string;
}

/**
 * The phone's Ship page (Servers Anywhere brief D3, P9; owner, 7 Dec 2026): "Waiting for you" for a deploy that waits
 * for the owner's approval, approved here with the device check; each deploy live now with its waves; and "Roll back
 * production" with this device's own check. Drawn as the approved picture at its scale; the Ship screens' list follows
 * in the shell.
 */
@Component({
	selector: 'rc-ship-cards',
	imports: [KitDialog, PinBoxes, DeployWaves],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<!-- The approved P pictures draw a 276-pixel D3 phone at 1.41305 times: so does the page. -->
		<div style="margin: -6px -18px 0">
			<div
				class="xpb"
				style="zoom: 1.41305"
			>
				<h1
					class="xlt"
					style="margin: 0"
				>
					Ship
				</h1>
				@for (w of waiting(); track w.env.name) {
					<div
						class="xp"
						style="border-color: rgba(155, 123, 255, 0.6)"
					>
						<div class="xh">
							Waiting for you
							<span class="xsp"></span>
							<span class="xpill tv">APPROVAL</span>
						</div>
						<span class="xm">
							{{ w.env.name }} ·
							@if (w.from) {
								<b>{{ w.from }}</b>
								→
							}
							<b>{{ w.to }}</b>
							{{ changesOf(w) }}
						</span>
						<span
							class="xbtn p"
							role="button"
							tabindex="0"
							style="justify-content: center"
							(click)="approving.set(w)"
							(keydown.enter)="approving.set(w)"
						>
							Approve with {{ method() }}
						</span>
					</div>
				}
				@for (l of live(); track l.env.name) {
					<!-- The deploy's waves (deploy-waves.ts), as P9 draws them. -->
					<rc-deploy-waves
						[waves]="l.view.waves"
						[heading]="l.env.label + ' · live now'"
					/>
				}
				@if (production(); as p) {
					<span
						class="xbtn"
						role="button"
						tabindex="0"
						style="justify-content: center"
						(click)="rollBack(p.env)"
						(keydown.enter)="rollBack(p.env)"
					>
						Roll back {{ p.env.name }} · {{ method() }}
					</span>
				}
			</div>
		</div>
		@if (approving(); as w) {
			<rc-k-dialog
				title="Approve the deploy"
				(closed)="approving.set(null)"
			>
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ w.env.name }} · {{ w.from ? w.from + ' → ' : '' }}{{ w.to }}. The deploy job starts once you
					approve. Recorded in the audit trail.
				</div>
				<rc-pin-boxes
					label="Console PIN to approve the deploy"
					[disabled]="busy()"
					(complete)="approve(w, $event)"
				/>
				@if (message()) {
					<span class="err">{{ message() }}</span>
				}
				<span
					class="xbtn"
					role="button"
					tabindex="0"
					style="justify-content: center"
					(click)="approving.set(null)"
					(keydown.enter)="approving.set(null)"
				>
					{{ busy() ? 'Approving…' : 'Cancel' }}
				</span>
			</rc-k-dialog>
		}
	`,
})
export class ShipCards {
	private readonly api = inject(ConsoleApi);
	private readonly router = inject(Router);
	private readonly state = inject(ConsoleState);
	private readonly queries = inject(QueryClient);
	private readonly device = inject(ThisDevice);
	/** The repository the Ship list is of (the open one, else the one the rail remembers). */
	readonly place = input<Place | null>(null);
	protected readonly approving = signal<Waiting | null>(null);
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	private readonly pins = viewChild(PinBoxes);

	/** This device's own check: its passkey's word (Face ID, Touch ID…), else the PIN. */
	protected readonly method = computed(() => checkWord(this.device));

	/** The repository's environments that deploy to a server. */
	private readonly servers = computed(() =>
		(this.place()?.repo.environments ?? []).flatMap((env) => {
			const target = env.cloudId === null ? null : serverTargetOf(env.name);
			return target ? [{ env, target }] : [];
		}),
	);
	protected readonly reads = injectQuery(() => {
		const at = this.place();
		const servers = this.servers();
		return {
			queryKey: ['ship-cards', at?.project.id, at?.repo.id, servers.map((s) => s.env.name)],
			enabled: !!at && servers.length > 0,
			refetchInterval: 15_000,
			queryFn: () => this.read(at as Place, servers),
		};
	});
	private readonly views = computed(() => this.reads.data() ?? []);

	/** Deploys waiting for the owner: from the live release (its newest tag) to the run's commit. */
	protected readonly waiting = computed<Waiting[]>(() =>
		this.views().flatMap((v) => {
			const run = v.view.run;
			return run?.waiting.length
				? [{ ...v, runId: run.id, from: v.view.tags[0]?.commit ?? null, to: run.commit }]
				: [];
		}),
	);
	/** "6 changes · layout unchanged": what the first waiting deploy brings, read from the repository. */
	private readonly compare = injectQuery(() => {
		const at = this.place();
		const w = this.waiting()[0];
		return {
			queryKey: ['ship-cards-compare', at?.project.id, at?.repo.id, w?.from, w?.to],
			enabled: !!at && !!w?.from,
			staleTime: 300_000,
			queryFn: () => this.changes(at as Place, w as Waiting),
		};
	});
	protected changesOf(w: Waiting): string {
		const c = this.compare.data();
		return c && c.key === `${w.from}…${w.to}` ? c.words : '';
	}

	/** Deploys running now, each with its waves. */
	protected readonly live = computed(() =>
		this.views().filter((v) => v.view.run && v.view.run.status !== 'completed' && !v.view.run.waiting.length),
	);
	/** Production with a release before its live one to go back to. */
	protected readonly production = computed(
		() => this.views().find((v) => v.target === 'production' && v.view.tags.length > 1) ?? null,
	);

	private async read(at: Place, servers: readonly { env: Environment; target: ServerTarget }[]): Promise<EnvView[]> {
		const read = await Promise.all(
			servers.map(async (s) => {
				const a = await this.api.serverDeploy(at.project.id, at.repo.id, s.env.name).catch(() => null);
				return a?.state === 'ok' ? [{ ...s, view: a.data }] : [];
			}),
		);
		return read.flat();
	}

	private async changes(at: Place, w: Waiting): Promise<{ key: string; words: string } | null> {
		const a = await this.api.codeCompare(at.project.id, at.repo.id, w.from as string, w.to);
		if (a.state !== 'ok') return null;
		const layout = `docker/production/layouts/${w.target}.yaml`;
		const changed = a.data.files.files.some((f) => f.path === layout || f.previous === layout);
		const n = a.data.ahead;
		return {
			key: `${w.from}…${w.to}`,
			words: ` · ${n} change${n === 1 ? '' : 's'} · layout ${changed ? 'changed' : 'unchanged'}`,
		};
	}

	/**
	 * A production rollback asks for its name typed as well as the device check (Release Path brief Q6), so the button
	 * opens Ship › Release › Rollback on that environment, where both are asked.
	 */
	protected rollBack(env: Environment): void {
		const at = this.place() as Place;
		this.state.setEnvironment(env.name);
		void this.router.navigate(['/p', at.project.id, 'r', at.repo.id, 'rollback'], { queryParams: { tab: 'fast' } });
	}

	protected async approve(w: Waiting, pin: string): Promise<void> {
		const at = this.place() as Place;
		if (this.busy()) return;
		this.busy.set(true);
		this.message.set('');
		try {
			await this.api.reviewServerDeploy(at.project.id, at.repo.id, w.env.name, {
				pin,
				runId: w.runId,
				approve: true,
			});
			this.approving.set(null);
			await this.queries.invalidateQueries({ queryKey: ['ship-cards'] });
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}
}
