import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';

import { VENDOR_NAMES, formatSecretsPlace, secretsSourceOf, indiaWords } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { SecretNames } from './secret-names';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { SecretDrafts } from '../data/secret-drafts';
import { type KitBlock, KitBlocks, type KitButton, type KitCell, type KitRow, type Tone } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { usePageActions } from '../kit/page-action';
import { KitBanner, KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { environmentIcon } from '../shared/icons';
import { Loading } from '../shared/loading';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';
import { SettingsCheck } from '../shared/setting-check';

import type {
	Repository,
	SaveSecretsResult,
	SecretState,
	SecretTier,
	SecretsSlot,
	SecretsView,
} from '@saha-textile/release-console-contracts';

type Row = SecretsView['folders'][number]['rows'][number];

const FOLDER_ICONS: Record<string, string> = {
	api: 'tabler/server',
	backup: 'tabler/device-floppy',
	infrastructure: 'tabler/topology-star-3',
	deployment: 'tabler/rocket',
	'release-console': 'tabler/layout-grid',
	'github-actions': 'tabler/route-2',
};

/**
 * The name-list tier an environment's name suggests, used only to offer filling in its place in one
 * click: this computer suggests the local project, a development server the development project,
 * staging the staging project, production the production project; anything else suggests none. What
 * a tab reads comes from its own setting.
 */
export function tierOf(name: string, onThisComputer: boolean): SecretTier | null {
	if (/prod/i.test(name)) return 'production';
	if (/stag/i.test(name)) return 'staging';
	if (onThisComputer || /^local/i.test(name)) return 'local';
	if (/^dev/i.test(name)) return 'development';
	return null;
}

/** A row's colour and word. */
function stateOf(state: SecretState, row: Row): { cls: string; word: string } {
	switch (state) {
		case 'set':
			return { cls: 'ok', word: 'set' };
		case 'empty':
			return row.optional ? { cls: '', word: 'empty · may stay' } : { cls: 'amber', word: 'empty' };
		case 'missing':
			return row.optional ? { cls: '', word: 'not added · may stay' } : { cls: 'red', word: 'missing' };
		default:
			return { cls: '', word: 'not read' };
	}
}
/** The kit chip tone of a row's colour: green set, amber empty, red missing, muted the rest. */
const TONE: Record<string, Tone> = { ok: 'g', amber: 'a', red: 'r' };

/** A row that needs the owner: a name without a value that is not allowed to stay empty. */
const needsOwner = (row: Row) => !row.optional && row.state !== 'set';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Run › Secrets: the names in the open environment's own place, per folder, set, empty or missing,
 * never a value; read with the owner's Infisical login only for the open environment. The place is
 * that environment's "reads secrets from" setting in its repository (owner, 20 Nov); a place outside
 * the name list is read only, another manager's screen comes later. Write mode (owner, 20 Nov, brief MFanevSoVvWE25WMCJsPLn): a new value typed in a
 * row waits as a draft; the counter shows how many; one Save sends them all after one PIN, and
 * staging and production also need the environment's name typed. Drawn in the approved kit
 * (Run › Controls › Secrets frames): banners, a card per folder with its table, the new values in
 * kit fields under their folder, and the Save question in the kit's dialog.
 */
@Component({
	selector: 'rc-secrets-screen',
	imports: [Loading, PinBoxes, KitBlocks, KitBanner, KitPanel, KitDialog, SecretNames],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents', '(window:beforeunload)': 'unsaved($event)' },
	template: `
		@if (place()) {
			<!-- G-12: the names as chips with the ring of how many are set, under the title (round 7 Dec). -->
			@if (tab() === 'matrix') {
				<rc-secret-names
					[view]="view.data()"
					[label]="envLabel()"
					[place]="placeLabel()"
				/>
			}
			<rc-k-blocks
				icon="tabler/key"
				[blocks]="head()"
			/>
			@if (waiting().length) {
				<rc-k-banner [hasAct]="true">
					{{ waitingWords() }} in {{ placeLabel() }}. Nothing is saved yet.
					<button
						k-act
						type="button"
						class="btn"
						(click)="discardAll()"
					>
						Discard all
					</button>
					<button
						k-act
						type="button"
						class="btn p"
						(click)="openSave()"
					>
						Save {{ waitingWords() }}
					</button>
				</rc-k-banner>
			}
			<rc-k-blocks
				icon="tabler/key"
				[blocks]="notes()"
			/>
			@for (s of sections(); track s.folder) {
				<rc-k-blocks
					icon="tabler/key"
					[blocks]="s.blocks"
				/>
				@if (s.open.length) {
					<rc-k-panel
						icon="tabler/pencil"
						[title]="'New values · /' + s.folder"
					>
						@for (name of s.open; track name) {
							<div class="fld">
								<label>{{ name }}</label>
								<input
									class="in"
									type="password"
									autocomplete="new-password"
									spellcheck="false"
									[attr.aria-label]="'New value for ' + name"
									[value]="draftOf(s.folder, name)"
									(input)="type(s.folder, name, $any($event.target).value)"
								/>
							</div>
							@if (vp.phone()) {
								<button
									type="button"
									class="btn"
									style="justify-content: center"
									(click)="undo(s.folder, name)"
								>
									Undo {{ name }}
								</button>
							}
						}
					</rc-k-panel>
				}
			}
			@if (!view.data() && !view.isError()) {
				<rc-loading [what]="'Reading ' + placeLabel() + ' with your login; this takes a few seconds…'" />
			}

			@if (saving()) {
				<rc-k-dialog
					[title]="'Save ' + waitingWords() + ' in ' + placeLabel()"
					[width]="520"
					(closed)="closeSave()"
				>
					<form
						style="display: contents"
						(submit)="save($event)"
					>
						<dl
							class="xkv"
							style="font-size: 12.5px; gap: 8px 16px"
						>
							@for (g of groups(); track g.folder) {
								<dt>/{{ g.folder }}</dt>
								<dd>{{ g.names.join(', ') }}</dd>
							}
						</dl>
						<div class="t">
							<b class="tr">This replaces the old values for good.</b>
							Infisical’s free plan keeps no history, so save each new value in NordPass first.
						</div>
						@if (onServer()) {
							<div class="fld">
								<div class="row">
									<label>Type {{ envName() }} to confirm</label>
									<span class="grow"></span>
									<span
										role="button"
										tabindex="0"
										class="chipg c"
										(click)="copy(envName())"
										(keydown.enter)="copy(envName())"
									>
										{{ copied() ? 'Copied' : 'Copy ' + envName() }}
									</span>
								</div>
								<input
									class="in"
									type="text"
									autocomplete="off"
									spellcheck="false"
									aria-label="The environment's name"
									[value]="confirmName()"
									(input)="confirmName.set($any($event.target).value)"
								/>
							</div>
						}
						<div class="fld">
							<label>PIN</label>
							<rc-pin-boxes
								label="Console PIN to save"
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
								[disabled]="busy()"
								(click)="closeSave()"
							>
								Cancel
							</button>
							<button
								type="submit"
								class="btn p"
								[disabled]="!ready()"
							>
								{{ busy() ? 'Saving…' : 'Save ' + waitingWords() }}
							</button>
						</div>
					</form>
				</rc-k-dialog>
			}
		} @else {
			<rc-k-blocks
				icon="tabler/key"
				[blocks]="elsewhere()"
			/>
		}
	`,
})
export class SecretsScreen {
	private readonly api = inject(ConsoleApi);
	private readonly settingsCheck = inject(SettingsCheck);
	private readonly ctx = inject(ConsoleContext);
	private readonly state = inject(ConsoleState);
	private readonly router = inject(Router);
	protected readonly vp = inject(Viewport);
	protected readonly drafts = inject(SecretDrafts);
	private readonly pins = viewChild(PinBoxes);
	readonly tab = input('matrix');
	private readonly fresher = signal(false);
	protected readonly saving = signal(false);
	protected readonly busy = signal(false);
	protected readonly pin = signal('');
	protected readonly confirmName = signal('');
	protected readonly message = signal('');
	protected readonly copied = signal(false);
	protected readonly filling = signal(false);
	protected readonly fillError = signal('');
	protected readonly results = signal<SaveSecretsResult['results']>([]);

	/** The open environment, from the environment switch at the top. */
	protected readonly envName = computed(() => this.state.environment());
	private readonly env = computed(() => this.ctx.repo()?.environments.find((e) => e.name === this.envName()) ?? null);
	protected readonly envLabel = computed(() => this.env()?.label ?? this.envName());
	/** Runs on a server (one of the repository's clouds) rather than this computer. */
	protected readonly onServer = computed(() => (this.env()?.cloudId ?? null) !== null);
	/** What the open environment's own setting says it reads. */
	private readonly source = computed(() => {
		const repo = this.ctx.repo();
		return repo ? secretsSourceOf(repo, this.envName()) : ({ kind: 'none' } as const);
	});
	protected readonly place = computed(() => {
		const s = this.source();
		return s.kind === 'infisical' ? s.place : null;
	});
	protected readonly later = computed(() => {
		const s = this.source();
		return s.kind === 'later' ? s : null;
	});
	protected readonly unplaced = computed(() => {
		const s = this.source();
		return s.kind === 'no-place' ? s : null;
	});

	protected readonly view = injectQuery(() => ({
		queryKey: ['secrets', this.ctx.projectId(), this.ctx.repoId(), this.envName(), this.placeText()],
		queryFn: () =>
			this.api.secrets(
				{
					projectId: this.ctx.projectId() ?? '',
					repositoryId: this.ctx.repoId() ?? '',
					environment: this.envName(),
				},
				this.fresher(),
			),
		enabled: this.place() !== null,
		staleTime: 60_000,
	}));
	private readonly placeText = computed(() => {
		const p = this.place();
		return p ? formatSecretsPlace(p) : '';
	});
	/** The place as read: project/environment, and the folder when it is not the whole environment. */
	protected readonly placeLabel = computed(() => {
		const v = this.view.data();
		const p = this.place();
		if (!p) return '';
		const folder = v?.folder ?? p.folder;
		return [v?.project ?? p.project, v?.environment ?? p.environment, ...(folder === '/' ? [] : [folder])].join(
			' · ',
		);
	});
	/** The name-list tier the place matches; `null` when it is read only. Drafts belong to a tier. */
	private readonly tier = computed<SecretTier | null>(() => this.view.data()?.tier ?? null);

	protected readonly shown = computed(() => {
		const folders = this.view.data()?.folders ?? [];
		if (this.tab() !== 'problem') return folders;
		return folders.map((f) => ({ ...f, rows: f.rows.filter(needsOwner) })).filter((f) => f.rows.length);
	});
	protected readonly problems = computed(() =>
		(this.view.data()?.folders ?? []).reduce((n, f) => n + f.rows.filter(needsOwner).length, 0),
	);
	protected readonly tierIcon = computed(() => environmentIcon(this.envName(), !this.onServer()));
	/** This tier's drafts that hold a value. */
	protected readonly waiting = computed(() => {
		const t = this.tier();
		return t ? this.drafts.of(t) : [];
	});
	protected readonly waitingWords = computed(() => plural(this.waiting().length, 'change'));
	/** The drafts by folder, names only, for the Save dialog. */
	protected readonly groups = computed(() => {
		const out = new Map<string, string[]>();
		for (const d of this.waiting()) out.set(d.folder, [...(out.get(d.folder) ?? []), d.name]);
		return [...out.entries()].map(([folder, names]) => ({ folder, names: names.sort() }));
	});

	/** The name list's places, asked for only while the open environment names none. */
	private readonly places = injectQuery(() => ({
		queryKey: ['secrets-places'],
		queryFn: () => this.api.secretsPlaces(),
		enabled: this.source().kind === 'none' || this.source().kind === 'no-place',
		staleTime: 600_000,
	}));
	/**
	 * The environments of this repository that name no place yet and whose place the name list knows,
	 * offered only when the name list belongs to this repository (the Mac helper's own checkout).
	 */
	protected readonly fill = computed(() => {
		const repo = this.ctx.repo();
		const known = this.places.data();
		if (!repo || !known?.repository) return [];
		if (known.repository.toLowerCase() !== repo.sourceCode.repository.toLowerCase()) return [];
		return repo.environments.flatMap((e) => {
			const kind = secretsSourceOf(repo, e.name).kind;
			if (kind !== 'none' && kind !== 'no-place') return [];
			const tier = tierOf(e.name, e.cloudId === null);
			const p = known.places.find((x) => x.tier === tier);
			return p ? [{ name: e.name, label: e.label, place: `${p.project} · ${p.environment}` }] : [];
		});
	});
	protected readonly fillsThis = computed(() => this.fill().some((f) => f.name === this.envName()));

	constructor() {
		// The approved frames repeat the body's main button by the title: Save, once drafts wait.
		usePageActions(() =>
			this.place() && this.waiting().length
				? [{ t: `Save ${this.waitingWords()}`, primary: true, run: () => this.openSave() }]
				: [],
		);
	}

	private readonly settings: KitButton = { t: 'Repository settings ›', run: () => this.openSettings() };

	/** The place read, what the screen shows of it, and the saves just made. */
	protected readonly head = computed<KitBlock[]>(() => {
		const v = this.view.data();
		const fetching = this.view.isFetching();
		const read = v
			? v.tier
				? `Read ${this.readAt(v.at)} with your login, kept for a minute. Switch the environment at the top to see another environment’s place. The expected names come from docker/infisical/variable-names.json.`
				: `Read ${this.readAt(v.at)} with your login, kept for a minute. Read only: ${v.project} · ${v.environment} is not in this repository’s name list, so no name is expected or marked missing, and new values are added in Infisical itself.`
			: '';
		return [
			{
				k: 'card',
				title: `Infisical · ${this.placeLabel()}`,
				icon: this.tierIcon(),
				items: [
					{
						k: 'note',
						t: 'Names only: values are dropped inside the Infisical reader and never reach the console. Infisical’s command line gives no change dates, so none are shown.',
					},
					...(read ? [{ k: 'note' as const, t: read }] : []),
				],
				buttons: [
					{ t: fetching ? 'Reading Infisical…' : 'Read again', disabled: fetching, run: () => this.fresh() },
				],
			},
			...this.results().map((r): KitBlock =>
				r.saved
					? {
							k: 'banner',
							tone: 'g',
							t: `/${r.folder}: ${r.names.length} saved (${r.names.join(', ')}). The list has been read again.`,
						}
					: {
							k: 'banner',
							tone: 'r',
							t: `/${r.folder}: not saved. ${r.error ?? ''} Its drafts are still here; if the login has expired, run infisical login, then Save again.`,
						},
			),
		];
	});

	/** Folders that could not be read, Infisical not answering, and the problem tab's count. */
	protected readonly notes = computed<KitBlock[]>(() => {
		const failed = this.view.error();
		if (failed)
			return [
				{
					k: 'banner',
					tone: 'r',
					t: `Infisical could not be read. ${failed.message} Check that the Mac helper answers (Watch › Health) and that infisical login is current.`,
				},
			];
		const v = this.view.data();
		if (!v) return [];
		const out: KitBlock[] = v.errors.map((e) => ({
			k: 'banner',
			tone: 'r',
			t: `/${e.folder} could not be read. ${e.message} If the login has expired, run infisical login in a terminal, then Read again.`,
		}));
		if (this.tab() === 'problem') {
			const n = this.problems();
			out.push({
				k: 'banner',
				tone: n ? 'r' : 'g',
				t: !n
					? `Every expected name has a value in ${v.project}.`
					: v.tier
						? `${plural(n, 'name')} need a value in ${v.project}. Type each new value in its row and Save; a missing value stops this environment’s release.`
						: `${n} name${n === 1 ? ' is' : 's are'} empty in ${v.project}. This place is read only here, so add their values in Infisical.`,
			});
		}
		return out;
	});

	/** A card per folder with its names, then the folder's open rows (their new values). */
	protected readonly sections = computed(() => {
		const v = this.view.data();
		if (!v) return [];
		const phone = this.vp.phone();
		return this.shown().map((f) => {
			const open = f.rows.filter((r) => this.isOpen(f.folder, r.name)).map((r) => r.name);
			const rows: KitRow[] = f.rows.map((r) => {
				const c = this.stateOfRow(r);
				const draft = this.draftOf(f.folder, r.name);
				const isOpen = open.includes(r.name);
				const fixed = r.writable && v.tier ? '' : v.tier ? 'not editable' : 'read only';
				const tags = [!r.expected && v.tier ? 'not in the name list' : '', r.devOnly ? 'dev only' : ''];
				const cells: KitCell[] = [
					{ t: r.name },
					draft ? { t: 'draft', pill: 'a' } : { t: c.word, pill: TONE[c.cls] ?? 'm' },
				];
				// The phone list shows no buttons (a tap opens the box), so its line says only what cannot change.
				if (phone) cells.push({ t: [...tags, fixed].filter(Boolean).join(' · ') });
				else
					cells.push(
						{ t: tags.filter(Boolean).join(' · ') },
						isOpen
							? { t: 'Undo', act: () => this.undo(f.folder, r.name) }
							: fixed
								? { t: fixed }
								: { t: 'New value', act: () => this.edit(f.folder, r.name) },
					);
				return { id: `${f.folder}/${r.name}`, sel: isOpen || !!draft, cells };
			});
			const writable = new Set(v.tier ? f.rows.filter((r) => r.writable).map((r) => r.name) : []);
			const blocks: KitBlock[] = [
				{
					k: 'card',
					title: `/${f.folder} · ${plural(f.rows.length, 'name')}`,
					icon: this.folderIcon(f.folder),
					items: [
						{
							k: 'table',
							head: ['Name (values never shown)', `In ${v.project} · ${v.environment}`, 'Note', ''],
							rows,
							// The phone list has no buttons in its rows: a tap on a writable name opens its box.
							open: phone
								? (row) => {
										const name = row.id.slice(f.folder.length + 1);
										if (writable.has(name)) this.edit(f.folder, name);
									}
								: undefined,
						},
					],
				},
			];
			return { folder: f.folder, blocks, open };
		});
	});

	/** No Infisical place for the open environment: what it reads instead, and the places to fill in. */
	protected readonly elsewhere = computed<KitBlock[]>(() => {
		const l = this.later();
		if (l)
			return [
				{
					k: 'banner',
					tone: 'c',
					t: `${this.envLabel()} reads ${VENDOR_NAMES[l.vendor]}. Its Secrets screen comes later; today this screen reads Infisical Cloud.${l.place ? ` Its place there: ${l.place}` : ''}`,
					act: this.settings,
				},
			];
		const u = this.unplaced();
		const out: KitBlock[] = [
			{
				k: 'banner',
				tone: 'a',
				t: u
					? `${this.envLabel()} reads Infisical Cloud but does not say where. ${u.text ? `“${u.text}” is not a place. ` : ''}Type the place as project/environment for the whole environment, or project/environment/folder for one folder. For example: client-shop-dev/dev`
					: `${this.envLabel()} reads no secrets manager. Its apps read env files written by hand, outside the console, so there is nothing to read here. Choose where it reads its secrets to see its names.`,
				act: this.settings,
			},
		];
		if (this.fillsThis())
			out.push({
				k: 'banner',
				tone: 'c',
				t: `This repository’s name list knows where its environments read their secrets in Infisical Cloud ${this.fill()
					.map((f) => `${f.label} → ${f.place}`)
					.join(' ')}`,
				act: {
					t: this.filling() ? 'Saving…' : 'Use these',
					disabled: this.filling(),
					run: () => void this.useFill(),
				},
			});
		if (this.fillError()) out.push({ k: 'banner', tone: 'r', t: this.fillError() });
		return out;
	});

	protected stateOfRow(row: Row) {
		return stateOf(row.state, row);
	}
	protected folderIcon(folder: string): string {
		return FOLDER_ICONS[folder] ?? 'tabler/folder';
	}
	protected readAt(iso: string): string {
		return indiaWords(iso, { timeStyle: 'short', dateStyle: 'medium' }, 'en-IN');
	}
	protected fresh(): void {
		this.fresher.set(true);
		void this.view.refetch().finally(() => this.fresher.set(false));
	}
	private draftKey(folder: string, name: string) {
		const tier = this.tier();
		return tier ? { tier, folder, name } : null;
	}
	protected draftOf(folder: string, name: string): string {
		const d = this.draftKey(folder, name);
		return d ? this.drafts.value(d) : '';
	}
	protected isOpen(folder: string, name: string): boolean {
		const d = this.draftKey(folder, name);
		return d ? this.drafts.isOpen(d) : false;
	}
	protected edit(folder: string, name: string): void {
		const d = this.draftKey(folder, name);
		if (d) this.drafts.edit(d);
	}
	protected undo(folder: string, name: string): void {
		const d = this.draftKey(folder, name);
		if (d) this.drafts.undo(d);
	}
	protected type(folder: string, name: string, value: string): void {
		const d = this.draftKey(folder, name);
		if (d) this.drafts.set({ ...d, value });
	}
	protected discardAll(): void {
		const t = this.tier();
		if (t) this.drafts.drop(t);
	}
	protected openSave(): void {
		this.message.set('');
		this.confirmName.set('');
		this.pin.set('');
		this.saving.set(true);
	}
	protected closeSave(): void {
		this.saving.set(false);
	}
	protected openSettings(): void {
		void this.router.navigate(['/p', this.ctx.projectId(), 'settings'], {
			queryParams: { tab: 'repositories', repo: this.ctx.repoId() },
		});
	}

	/**
	 * Fills in every offered environment's place in one go: Infisical Cloud (added to the repository's
	 * secrets managers if it is not there yet) at the place the name list gives for that environment.
	 */
	protected async useFill(): Promise<void> {
		const repo = this.ctx.repo();
		const projectId = this.ctx.projectId();
		if (!repo || !projectId || this.filling()) return;
		const places = new Map(this.fill().map((f) => [f.name, f.place]));
		const slot = repo.secrets.find((x) => x.vendor === 'infisical') ?? newSlot(repo);
		const next: Repository = {
			...repo,
			secrets: repo.secrets.some((x) => x.id === slot.id) ? repo.secrets : [...repo.secrets, slot],
			environments: repo.environments.map((e) => {
				const place = places.get(e.name);
				return place ? { ...e, secretsId: slot.id, secretsPath: place } : e;
			}),
		};
		// On the console's server it takes the device check: it sets where each environment's secrets are (msg 66).
		const check = await this.settingsCheck.check({
			title: 'Use these places',
			body: `${repo.name}’s environments read their secrets from the places shown.`,
			confirm: 'Use them',
		});
		if (!check) return;
		this.filling.set(true);
		this.fillError.set('');
		try {
			await this.api.updateRepository(projectId, next, repo, check);
		} catch (err) {
			this.fillError.set((err as Error).message);
		} finally {
			// Read again after a refusal too: it may be that somebody else changed the project.
			await this.ctx.projects.refetch();
			this.filling.set(false);
		}
	}

	/** Copies the environment's name, so typing it is a paste; the chip says Copied for a moment. */
	protected copy(text: string): void {
		const done = () => {
			this.copied.set(true);
			setTimeout(() => this.copied.set(false), 1500);
		};
		// Some browser views refuse the clipboard API; a selected text box and the copy command still work there.
		const fallback = () => {
			const box = document.createElement('textarea');
			box.value = text;
			box.setAttribute('readonly', '');
			box.style.position = 'fixed';
			box.style.opacity = '0';
			document.body.append(box);
			box.select();
			const ok = document.execCommand('copy');
			box.remove();
			if (ok) done();
		};
		if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(done, fallback);
		else fallback();
	}
	protected ready(): boolean {
		const named = !this.onServer() || this.confirmName().trim().toLowerCase() === this.envName().toLowerCase();
		return named && this.pin().length === PIN_LENGTH && !this.busy() && this.waiting().length > 0;
	}

	protected async save(e: Event): Promise<void> {
		e.preventDefault();
		const tier = this.tier();
		if (!this.ready() || !tier) return;
		this.busy.set(true);
		this.message.set('');
		try {
			const answer = await this.api.saveSecrets({
				projectId: this.ctx.projectId() ?? '',
				repositoryId: this.ctx.repoId() ?? '',
				environment: this.envName(),
				pin: this.pin(),
				confirmName: this.confirmName(),
				changes: this.waiting().map(({ folder, name, value }) => ({ folder, name, value })),
			});
			for (const r of answer.results) if (r.saved) this.drafts.drop(tier, r.folder);
			this.results.set(answer.results);
			this.saving.set(false);
			this.fresh();
		} catch (err) {
			this.message.set((err as Error).message);
			this.pins()?.clear();
		} finally {
			this.busy.set(false);
		}
	}

	/** Leaving the page would lose the drafts, so the browser asks first while any wait. */
	protected unsaved(e: BeforeUnloadEvent): void {
		if (this.drafts.count() > 0) e.preventDefault();
	}
}

/** A new Infisical Cloud slot for a repository, with an id no other slot uses. */
function newSlot(repo: Repository): SecretsSlot {
	const taken = new Set(repo.secrets.map((x) => x.id));
	let id = 'infisical';
	for (let n = 2; taken.has(id); n += 1) id = `infisical-${n}`;
	return { id, vendor: 'infisical', address: '', keyIds: [] };
}
