import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';

import {
	type CloudVendor,
	type EdgeVendor,
	type Project,
	type SecretsVendor,
	type Branches,
	type Repository,
	type SourceCodeVendor,
	VENDOR_NAMES,
	repositorySchema,
	vendorScreens,
} from '@saha-textile/release-console-contracts';
import { QueryClient } from '@tanstack/angular-query-experimental';

import {
	CLOUDS,
	EDGES,
	OWN_MENUS,
	SECRETS,
	SECRETS_NOTES,
	SOURCE,
	SOURCE_NOTES,
	needsAddress,
	slugOf,
} from './add-project';
import { ConsoleApi } from '../data/console-api';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { KitPanel, KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { CONSOLE_MENU } from '../menu/console-menu.data';
import { BranchPicker } from '../shared/branch-picker';
import { SettingsCheck } from '../shared/setting-check';

const list = (text: string): string[] =>
	text
		.split(/[\s,]+/)
		.map((t) => t.trim())
		.filter(Boolean);

/** Adds a cloud platform, or removes it and moves its environments back to this computer. */
export function toggleCloudSlot(repo: Repository, vendor: CloudVendor): Repository {
	if (!repo.cloud.some((c) => c.vendor === vendor))
		return { ...repo, cloud: [...repo.cloud, { id: vendor, vendor, account: '', keyIds: [] }] };
	const gone = repo.cloud.filter((c) => c.vendor === vendor).map((c) => c.id);
	return {
		...repo,
		cloud: repo.cloud.filter((c) => c.vendor !== vendor),
		environments: repo.environments.map((e) =>
			e.cloudId && gone.includes(e.cloudId) ? { ...e, cloudId: null } : e,
		),
	};
}

/** Adds an edge platform with no domains, or removes it. */
export function toggleEdgeSlot(repo: Repository, vendor: EdgeVendor): Repository {
	return {
		...repo,
		edge: repo.edge.some((e) => e.vendor === vendor)
			? repo.edge.filter((e) => e.vendor !== vendor)
			: [...repo.edge, { id: vendor, vendor, account: '', zones: [], keyIds: [] }],
	};
}

/** Adds a secrets manager, or removes it and moves its environments back to no manager. */
export function toggleSecretsSlot(repo: Repository, vendor: SecretsVendor): Repository {
	if (!repo.secrets.some((x) => x.vendor === vendor))
		return { ...repo, secrets: [...repo.secrets, { id: vendor, vendor, address: '', keyIds: [] }] };
	const gone = repo.secrets.filter((x) => x.vendor === vendor).map((x) => x.id);
	return {
		...repo,
		secrets: repo.secrets.filter((x) => x.vendor !== vendor),
		environments: repo.environments.map((e) =>
			e.secretsId && gone.includes(e.secretsId) ? { ...e, secretsId: null, secretsPath: '' } : e,
		),
	};
}

/** A new repository that starts with the first repository's environments, clouds, edges and secrets managers (keys included). */
export function newRepository(
	first: Repository | undefined,
	vendor: SourceCodeVendor,
	repository: string,
	role: string,
	menus: string[],
): Repository {
	// add() only lets owner/name through, so the name part is always there.
	const name = repository.split('/')[1] as string;
	return {
		id: slugOf(name),
		name,
		role,
		sourceCode: { vendor, repository, keyId: null },
		environments: structuredClone(
			first?.environments ?? [
				{
					name: 'local',
					label: 'Local',
					cloudId: null,
					domains: [],
					secretsId: null,
					secretsPath: '',
					branch: '',
				},
			],
		),
		cloud: structuredClone(first?.cloud ?? []),
		edge: structuredClone(first?.edge ?? []),
		secrets: structuredClone(first?.secrets ?? []),
		menus,
	};
}

/**
 * Project settings › Repositories: add a repository, change one's environments, clouds, edges and
 * own menus, or remove it. Slots that stay keep their keys; new slots start without keys.
 */
@Component({
	selector: 'rc-repository-editor',
	imports: [NgTemplateOutlet, BranchPicker, KitBlocks, KitPanel, KitPickDirective],
	host: { style: 'display: contents' },
	changeDetection: ChangeDetectionStrategy.OnPush,
	template: `
		@let p = project();
		<rc-k-blocks
			icon="tabler/brand-git"
			[blocks]="blocks()"
		/>
		@if (draft(); as d) {
			<rc-k-panel
				icon="tabler/brand-git"
				[title]="d.name + ' · ' + names[d.sourceCode.vendor] + ' · ' + d.sourceCode.repository"
			>
				<div class="fld">
					<label for="rc-edit-role">Role</label>
					<input
						id="rc-edit-role"
						class="in"
						type="text"
						autocomplete="off"
						[value]="d.role"
						(input)="patch({ role: $any($event.target).value })"
					/>
				</div>
				<div class="fld">
					<label for="rc-edit-env">Add an environment</label>
					<input
						#envName
						id="rc-edit-env"
						class="in"
						type="text"
						autocomplete="off"
						placeholder="preview, qa, demo…"
					/>
				</div>
				<div
					class="row"
					style="flex-wrap: wrap"
				>
					<button
						type="button"
						class="btn"
						(click)="addEnv(envName)"
					>
						+ Add environment
					</button>
				</div>
			</rc-k-panel>
			<div
				[class]="vp.phone() ? '' : 'g2'"
				[style.display]="vp.phone() ? 'contents' : null"
			>
				@for (e of d.environments; track e.name; let i = $index) {
					<rc-k-panel
						icon="tabler/stack-2"
						[title]="e.label"
					>
						<span
							k-ch
							class="chipg m"
						>
							{{ e.name }}
						</span>
						<div class="fld"><label>Runs on</label></div>
						<div
							class="row"
							style="flex-wrap: wrap"
							role="radiogroup"
							[attr.aria-label]="e.label + ' runs on'"
						>
							<span
								role="radio"
								tabindex="0"
								[class]="e.cloudId === null ? 'chipg c' : 'chipg m'"
								[attr.aria-checked]="e.cloudId === null"
								(click)="setEnv(i, { cloudId: null })"
								(keydown.enter)="setEnv(i, { cloudId: null })"
							>
								this computer
							</span>
							@for (c of d.cloud; track c.id) {
								<span
									role="radio"
									tabindex="0"
									[class]="e.cloudId === c.id ? 'chipg c' : 'chipg m'"
									[attr.aria-checked]="e.cloudId === c.id"
									(click)="setEnv(i, { cloudId: c.id })"
									(keydown.enter)="setEnv(i, { cloudId: c.id })"
								>
									{{ names[c.vendor] }}
								</span>
							}
						</div>
						<!-- The environment's branch: changed here or in the wizard, never on Live deploy for a server (owner, 20 Nov). -->
						@if (d.sourceCode.vendor === 'github') {
							<rc-branch-picker
								label="Branch"
								[context]="e.label"
								[branches]="branchList()?.branches ?? []"
								[defaultBranch]="branchList()?.defaultBranch ?? null"
								[current]="branchList()?.current ?? null"
								[value]="e.branch"
								[waitingText]="branchList()?.note || 'loading branches…'"
								[refreshing]="fetchingBranches()"
								(picked)="setEnv(i, { branch: $event })"
								(refresh)="readBranches(d.sourceCode.repository, true)"
							/>
						} @else {
							<div class="fld">
								<label>Branch</label>
								<div class="in m">default branch</div>
							</div>
						}
						<div class="fld">
							<label [for]="'rc-edit-domains-' + i">Domains</label>
							<input
								class="in"
								type="text"
								autocomplete="off"
								[id]="'rc-edit-domains-' + i"
								[value]="e.domains.join(', ')"
								(change)="setEnv(i, { domains: split($any($event.target).value) })"
							/>
						</div>
						<div class="fld">
							<label>Secrets from, and where inside it</label>
							<div
								class="row"
								style="flex-wrap: wrap"
								role="radiogroup"
								[attr.aria-label]="e.label + ' reads its secrets from'"
							>
								<span
									role="radio"
									tabindex="0"
									[class]="e.secretsId === null ? 'chipg c' : 'chipg m'"
									[attr.aria-checked]="e.secretsId === null"
									(click)="setEnv(i, { secretsId: null, secretsPath: '' })"
									(keydown.enter)="setEnv(i, { secretsId: null, secretsPath: '' })"
								>
									no manager
								</span>
								@for (x of d.secrets; track x.id) {
									<span
										role="radio"
										tabindex="0"
										[class]="e.secretsId === x.id ? 'chipg c' : 'chipg m'"
										[attr.aria-checked]="e.secretsId === x.id"
										(click)="setEnv(i, { secretsId: x.id })"
										(keydown.enter)="setEnv(i, { secretsId: x.id })"
									>
										{{ names[x.vendor] }}
									</span>
								}
							</div>
							<input
								class="in"
								type="text"
								autocomplete="off"
								placeholder="project/environment, e.g. saha-textile-local/dev"
								[attr.aria-label]="e.label + ' reads from'"
								[value]="e.secretsPath"
								[disabled]="e.secretsId === null"
								(change)="setEnv(i, { secretsPath: $any($event.target).value.trim() })"
							/>
						</div>
						<div
							class="row"
							style="flex-wrap: wrap"
						>
							<button
								type="button"
								class="btn d"
								(click)="dropEnv(i)"
							>
								Remove {{ e.label }}
							</button>
						</div>
					</rc-k-panel>
				}
			</div>
			<div
				[class]="vp.phone() ? '' : 'g2'"
				[style.display]="vp.phone() ? 'contents' : null"
			>
				<rc-k-panel
					title="Cloud platforms · one or more"
					icon="tabler/cloud"
				>
					<div [style]="grid">
						@for (c of clouds; track c) {
							<button
								type="button"
								role="checkbox"
								[rcPick]="hasCloud(c)"
								[attr.aria-checked]="hasCloud(c)"
								(click)="toggleCloud(c)"
							>
								<b style="font: 600 13.5px var(--f-body)">{{ names[c] }}</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ screens(c) === 'full' ? 'full console screens' : 'screens later' }}
								</span>
								<ng-container
									[ngTemplateOutlet]="slotChip"
									[ngTemplateOutletContext]="{ on: hasCloud(c), later: screens(c) === 'later' }"
								/>
							</button>
						}
					</div>
				</rc-k-panel>
				<rc-k-panel
					title="Edge, DNS and security · each domain on one"
					icon="tabler/world"
				>
					<div [style]="grid">
						@for (v of edges; track v) {
							<button
								type="button"
								role="checkbox"
								[rcPick]="hasEdge(v)"
								[attr.aria-checked]="hasEdge(v)"
								(click)="toggleEdge(v)"
							>
								<b style="font: 600 13.5px var(--f-body)">{{ names[v] }}</b>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ screens(v) === 'full' ? 'full console screens' : 'screens later' }}
								</span>
								<ng-container
									[ngTemplateOutlet]="slotChip"
									[ngTemplateOutletContext]="{ on: hasEdge(v), later: screens(v) === 'later' }"
								/>
							</button>
						}
					</div>
					@for (e of d.edge; track e.id; let i = $index) {
						<div class="fld">
							<label [for]="'rc-edit-zones-' + i">{{ names[e.vendor] }}</label>
							<input
								class="in"
								type="text"
								autocomplete="off"
								placeholder="example.com"
								[id]="'rc-edit-zones-' + i"
								[value]="e.zones.join(', ')"
								(change)="setZones(i, $any($event.target).value)"
							/>
						</div>
					}
				</rc-k-panel>
			</div>
			<rc-k-panel
				title="Secrets managers · one or more; each environment reads one"
				icon="tabler/key"
			>
				<div [style]="grid">
					@for (v of secretsVendors; track v) {
						<button
							type="button"
							role="checkbox"
							[rcPick]="hasSecrets(v)"
							[attr.aria-checked]="hasSecrets(v)"
							(click)="toggleSecrets(v)"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ names[v] }}</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ secretsNotes[v] }}
							</span>
							<ng-container
								[ngTemplateOutlet]="slotChip"
								[ngTemplateOutletContext]="{ on: hasSecrets(v), later: screens(v) === 'later' }"
							/>
						</button>
					}
				</div>
				@for (x of d.secrets; track x.id; let i = $index) {
					@if (addressNeeded(x.vendor)) {
						<div class="fld">
							<label [for]="'rc-edit-address-' + i">{{ names[x.vendor] }} address</label>
							<input
								class="in"
								type="url"
								autocomplete="off"
								placeholder="https://secrets.example.com"
								[id]="'rc-edit-address-' + i"
								[value]="x.address"
								(change)="setSecretsAddress(i, $any($event.target).value)"
							/>
						</div>
					}
				}
			</rc-k-panel>
			<rc-k-panel
				title="Own menus · first group of this repository's menu"
				icon="tabler/list-details"
			>
				<div [style]="grid">
					@for (m of ownMenus; track m) {
						<button
							type="button"
							role="checkbox"
							[rcPick]="d.menus.includes(m)"
							[attr.aria-checked]="d.menus.includes(m)"
							(click)="toggleMenu(m)"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ menuLabel(m) }}</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ menuCaption(m) }}
							</span>
						</button>
					}
				</div>
				<div
					class="t m"
					style="font-size: 13px"
				>
					Slots that stay keep their keys. A newly added cloud, edge platform or secrets manager starts
					without a key; connect it on the Connections tab.
				</div>
				@if (message(); as m) {
					<div
						class="t"
						style="font-size: 13px"
						role="status"
					>
						{{ m }}
					</div>
				}
			</rc-k-panel>
			<div
				class="row"
				style="flex-wrap: wrap"
			>
				<button
					type="button"
					class="btn d"
					[disabled]="busy() || p.repositories.length === 1"
					(click)="remove()"
				>
					Remove repository
				</button>
				<span class="grow"></span>
				<button
					type="button"
					class="btn"
					(click)="cancel()"
				>
					Cancel
				</button>
				<button
					type="button"
					class="btn p"
					[disabled]="busy()"
					(click)="save()"
				>
					Save {{ d.name }}
				</button>
			</div>
		}
		<rc-k-panel
			title="Add a repository · one source-code vendor per repository"
			icon="tabler/square-rounded-plus"
		>
			<div [style]="grid">
				@for (v of source; track v) {
					<button
						type="button"
						role="radio"
						[rcPick]="newVendor() === v"
						[attr.aria-checked]="newVendor() === v"
						(click)="newVendor.set(v)"
					>
						<b style="font: 600 13.5px var(--f-body)">{{ names[v] }}</b>
						<span
							class="mono m"
							style="font-size: 11px"
						>
							{{ sourceNotes[v] }}
						</span>
						@if (newVendor() === v) {
							<span
								class="chipg c"
								style="justify-self: start"
							>
								● chosen
							</span>
						} @else if (screens(v) === 'later') {
							<span
								class="chipg a"
								style="justify-self: start"
							>
								screens later
							</span>
						}
					</button>
				}
			</div>
			<div class="fld">
				<label for="rc-new-repo">owner/name</label>
				<input
					#repoName
					id="rc-new-repo"
					class="in"
					type="text"
					autocomplete="off"
					placeholder="Kaizer-Systems/shop-web"
				/>
			</div>
			<div class="fld">
				<label for="rc-new-role">Role</label>
				<input
					#repoRole
					id="rc-new-role"
					class="in"
					type="text"
					autocomplete="off"
					placeholder="storefront, API, admin…"
				/>
			</div>
			<div
				class="t m"
				style="font-size: 13px"
			>
				The new repository starts with the environments, clouds and edges of {{ p.repositories[0]?.name }}, keys
				included, and its own menus from its .release-console.json when GitHub has one.
			</div>
			@if (message() && !draft()) {
				<div
					class="t"
					style="font-size: 13px"
					role="status"
				>
					{{ message() }}
				</div>
			}
			<div
				class="row"
				style="flex-wrap: wrap"
			>
				<button
					type="button"
					class="btn"
					[disabled]="busy()"
					(click)="add(repoName, repoRole)"
				>
					+ Add repository
				</button>
			</div>
		</rc-k-panel>
		<ng-template
			#slotChip
			let-on="on"
			let-later="later"
		>
			@if (on) {
				<span
					class="chipg c"
					style="justify-self: start"
				>
					● active
				</span>
			} @else if (later) {
				<span
					class="chipg a"
					style="justify-self: start"
				>
					screens later
				</span>
			}
		</ng-template>
	`,
})
export class RepositoryEditor {
	private readonly api = inject(ConsoleApi);
	private readonly settingsCheck = inject(SettingsCheck);
	private readonly queries = inject(QueryClient);
	private readonly router = inject(Router);
	readonly project = input.required<Project>();
	/** The repository to open for editing, from the `repo` query parameter. */
	readonly open = input<string | undefined>(undefined);
	protected readonly names = VENDOR_NAMES;
	protected readonly source = SOURCE;
	protected readonly sourceNotes = SOURCE_NOTES;
	protected readonly clouds = CLOUDS;
	protected readonly edges = EDGES;
	protected readonly secretsVendors = SECRETS;
	protected readonly secretsNotes = SECRETS_NOTES;
	protected readonly addressNeeded = needsAddress;
	protected readonly ownMenus = OWN_MENUS;
	protected readonly screens = vendorScreens;
	protected readonly split = list;
	protected readonly vp = inject(Viewport);
	protected readonly grid = PICK_GRID;
	protected readonly draft = signal<Repository | null>(null);
	/** The repository as it was when its draft was made, sent with the save. Every draft is made by `take`, which sets it. */
	private was!: Repository;
	protected readonly newVendor = signal<SourceCodeVendor>('github');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	private readonly opened = computed(() => this.project().repositories.find((r) => r.id === this.open()) ?? null);

	/** The open repository's branches for its environments' pickers. */
	protected readonly branchList = signal<Branches | null>(null);
	protected readonly fetchingBranches = signal(false);

	constructor() {
		effect(() => {
			const r = this.opened();
			if (r && this.draft()?.id !== r.id) {
				this.take(r);
				this.branchList.set(null);
				if (r.sourceCode.vendor === 'github') void this.readBranches(r.sourceCode.repository);
			}
		});
	}

	protected async readBranches(repository: string, refresh = false): Promise<void> {
		this.fetchingBranches.set(true);
		try {
			this.branchList.set(await this.api.repositoryBranches(repository, refresh));
		} catch (err) {
			this.branchList.set({ defaultBranch: null, current: null, branches: [], note: (err as Error).message });
		} finally {
			this.fetchingBranches.set(false);
		}
	}

	/** Every repository of the project, the one being edited lit; Edit opens it below. */
	protected readonly blocks = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: 'Repositories · one source-code vendor each',
			icon: 'tabler/brand-git',
			items: [
				{
					k: 'table',
					head: ['Repository', 'Source code', 'Environments', 'Clouds', 'Edges', 'Secrets', ''],
					rows: this.project().repositories.map((r) => ({
						id: r.id,
						sel: r.id === this.draft()?.id,
						cells: [
							{ t: r.role ? `${r.name} · ${r.role}` : r.name },
							{ t: `${VENDOR_NAMES[r.sourceCode.vendor]} · ${r.sourceCode.repository}` },
							{ t: this.envLabels(r) },
							{ t: this.cloudsOf(r) },
							{ t: this.edgesOf(r) },
							{ t: this.secretsOf(r) },
							{ t: 'Edit', act: () => this.edit(r.id) },
						],
					})),
					open: (row) => this.edit(row.id),
					empty: 'No repositories yet.',
				},
			],
		},
	]);

	protected secretsOf(r: Repository): string {
		return r.secrets.map((x) => VENDOR_NAMES[x.vendor]).join(' + ') || 'no manager';
	}
	protected envLabels(r: Repository): string {
		return r.environments.map((e) => e.label).join(' · ');
	}
	protected cloudsOf(r: Repository): string {
		return r.cloud.map((c) => VENDOR_NAMES[c.vendor]).join(' + ') || 'this computer only';
	}
	protected edgesOf(r: Repository): string {
		return (
			r.edge
				.map((e) => `${VENDOR_NAMES[e.vendor]}${e.zones.length ? ` (${e.zones.join(', ')})` : ''}`)
				.join(' + ') || '—'
		);
	}
	protected menuLabel(key: string): string {
		return CONSOLE_MENU.screens[key]?.label ?? key;
	}
	protected menuCaption(key: string): string {
		return Object.values(CONSOLE_MENU.screens[key]?.captions ?? {})[0] ?? '';
	}

	protected edit(id: string): void {
		this.message.set('');
		void this.router.navigate([], { queryParams: { tab: 'repositories', repo: id } });
		const r = this.project().repositories.find((x) => x.id === id);
		if (r) this.take(r);
	}
	private take(r: Repository): void {
		this.was = r;
		this.draft.set(structuredClone(r));
	}
	protected cancel(): void {
		this.draft.set(null);
		void this.router.navigate([], { queryParams: { tab: 'repositories' } });
	}
	protected patch(change: Partial<Repository>): void {
		this.draft.update((d) => (d ? { ...d, ...change } : d));
	}
	protected setEnv(i: number, change: Partial<Repository['environments'][number]>): void {
		this.draft.update((d) =>
			d ? { ...d, environments: d.environments.map((e, n) => (n === i ? { ...e, ...change } : e)) } : d,
		);
	}
	protected addEnv(box: HTMLInputElement): void {
		const label = box.value.trim();
		const name = slugOf(label);
		const d = this.draft();
		if (!d || !name || d.environments.some((e) => e.name === name)) return;
		this.patch({
			environments: [
				...d.environments,
				{ name, label, cloudId: null, domains: [], secretsId: null, secretsPath: '', branch: '' },
			],
		});
		box.value = '';
	}
	protected dropEnv(i: number): void {
		const d = this.draft();
		if (d && d.environments.length > 1) this.patch({ environments: d.environments.filter((_, n) => n !== i) });
		else this.message.set('A repository keeps at least one environment.');
	}
	protected hasCloud(v: CloudVendor): boolean {
		return !!this.draft()?.cloud.some((c) => c.vendor === v);
	}
	protected toggleCloud(v: CloudVendor): void {
		this.draft.update((d) => (d ? toggleCloudSlot(d, v) : d));
	}
	protected hasEdge(v: EdgeVendor): boolean {
		return !!this.draft()?.edge.some((e) => e.vendor === v);
	}
	protected toggleEdge(v: EdgeVendor): void {
		this.draft.update((d) => (d ? toggleEdgeSlot(d, v) : d));
	}
	protected hasSecrets(v: SecretsVendor): boolean {
		return !!this.draft()?.secrets.some((x) => x.vendor === v);
	}
	protected toggleSecrets(v: SecretsVendor): void {
		this.draft.update((d) => (d ? toggleSecretsSlot(d, v) : d));
	}
	protected setSecretsAddress(i: number, text: string): void {
		this.draft.update((d) =>
			d ? { ...d, secrets: d.secrets.map((x, n) => (n === i ? { ...x, address: text.trim() } : x)) } : d,
		);
	}
	protected setZones(i: number, text: string): void {
		this.draft.update((d) =>
			d ? { ...d, edge: d.edge.map((e, n) => (n === i ? { ...e, zones: list(text) } : e)) } : d,
		);
	}
	protected toggleMenu(m: string): void {
		const d = this.draft();
		if (d) this.patch({ menus: d.menus.includes(m) ? d.menus.filter((x) => x !== m) : [...d.menus, m] });
	}

	protected async save(): Promise<void> {
		const missing = this.draft()?.secrets.find(
			(x) => needsAddress(x.vendor) && !/^https?:\/\/\S+$/.test(x.address),
		);
		if (missing) {
			this.message.set(`Give ${VENDOR_NAMES[missing.vendor]} its server's address, starting with https://.`);
			return;
		}
		const parsed = repositorySchema.safeParse(this.draft());
		if (!parsed.success) {
			this.message.set(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
			return;
		}
		// On the console's server it takes the device check: it decides where later changes land (owner msg 66).
		const check = await this.settingsCheck.check({
			title: `Save ${parsed.data.name}`,
			body: 'Its keys, environments and domains are saved as edited.',
			confirm: 'Save',
		});
		if (!check) return;
		await this.run(async () => {
			const saved = await this.api.updateRepository(this.project().id, parsed.data, this.was, check);
			// The next save starts from what this one left.
			this.was = saved.repositories.find((r) => r.id === parsed.data.id) as Repository;
			this.message.set(`${parsed.data.name} saved.`);
		});
	}

	protected async remove(): Promise<void> {
		const d = this.draft();
		if (!d) return;
		const check = await this.settingsCheck.confirm({
			title: `Remove ${d.name}?`,
			body: `It leaves ${this.project().name}. The project's keys stay linked.`,
			confirm: 'Remove',
			danger: true,
		});
		if (!check) return;
		await this.run(async () => {
			await this.api.removeRepository(this.project().id, d.id, check);
			this.cancel();
		});
	}

	protected async add(box: HTMLInputElement, role: HTMLInputElement): Promise<void> {
		const repository = box.value.trim();
		if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
			this.message.set('Write the repository as owner/name.');
			return;
		}
		const p = this.project();
		const first = p.repositories[0];
		const vendor = this.newVendor();
		let menus: string[] = [];
		if (vendor === 'github') {
			// Off from the first press on: the repository's own file is read before the question, and takes a moment.
			this.busy.set(true);
			const file = await this.api.repositoryFile({ vendor, repository }).catch(() => null);
			this.busy.set(false);
			if (file?.state === 'ok') menus = file.data.menus.filter((m) => !!CONSOLE_MENU.screens[m]);
		}
		const repo = newRepository(first, vendor, repository, role.value.trim(), menus);
		const check = await this.settingsCheck.check({
			title: `Add ${repo.name}`,
			body: `It joins ${p.name}.`,
			confirm: 'Add',
		});
		if (!check) return;
		await this.run(async () => {
			await this.api.addRepository(p.id, repo, check);
			box.value = '';
			role.value = '';
			this.message.set(
				`${repo.name} added${menus.length ? ` with its own menus from .release-console.json` : ''}. Connect its source code on the Connections tab.`,
			);
		});
	}

	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		try {
			await work();
		} catch (err) {
			this.message.set((err as Error).message);
		} finally {
			// Read again after a refusal too: it may be that somebody else changed the project.
			await this.queries.invalidateQueries({ queryKey: ['projects'] });
			this.busy.set(false);
		}
	}
}
