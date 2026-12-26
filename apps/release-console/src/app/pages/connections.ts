import {
	ChangeDetectionStrategy,
	Component,
	type ElementRef,
	computed,
	inject,
	input,
	signal,
	viewChild,
} from '@angular/core';

import {
	KEY_KINDS,
	SECRETS_HOSTING,
	VENDOR_NAMES,
	CONSOLE_KEYS_FOLDER,
	envNameSchema,
	vendorScreens,
	indiaDayEnd,
	type KeyKind,
	type KeyRef,
	type Project,
	type SlotKeys,
	type Vendor,
} from '@saha-textile/release-console-contracts';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';

import { day, when } from './format-time';
import { ConsoleApi } from '../data/console-api';
import { type KitBlock, KitBlocks, toneOf } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { usePageActions } from '../kit/page-action';
import { KitPanel, KitPickDirective, PICK_GRID } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { SettingsCheck } from '../shared/setting-check';
import { WhenBox } from '../shared/when-box';

/** Kinds the owner can link here, each by its Infisical name; the GitHub CLI sign-in needs none. */
const LINK_KINDS: KeyKind[] = [
	'do-read',
	'do-change',
	'spaces-key',
	'cf-read',
	'cf-change',
	'github-token',
	'github-cli',
	'service-key',
];

interface SlotChoice {
	id: string;
	label: string;
	vendor: Vendor;
	slot: SlotKeys;
}

/** A key's state as the brief's pill: colour and words. */
export function keyPill(ref: KeyRef | undefined): { cls: string; text: string } {
	if (!ref) return { cls: 'muted', text: 'not connected' };
	switch (ref.state) {
		case 'verified':
			return { cls: 'ok', text: 'connected' };
		case 'expiring':
			return { cls: 'amber', text: `expires ${day(ref.expiresAt)}` };
		case 'expired':
			return { cls: 'red', text: 'expired' };
		case 'failed':
			return { cls: 'red', text: 'check failed' };
		default:
			return { cls: 'cy', text: 'unchecked' };
	}
}

/**
 * Project settings › Connections: every key by category and repository. Keys live in Infisical; the
 * console links each to its Infisical name and never sees a pasted value. One key serves every repository of
 * this project that uses the same account, and never another project.
 */
@Component({
	selector: 'rc-connections',
	imports: [WhenBox, KitBlocks, KitDialog, KitPanel, KitPickDirective],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let p = project();
		<rc-k-blocks
			icon="tabler/plug-connected"
			[blocks]="blocks()"
		/>
		<form
			#linkForm
			style="display: contents"
			(submit)="save($event)"
		>
			<rc-k-panel
				icon="tabler/link"
				title="Link a key · by its Infisical name, never a pasted value"
			>
				<div [style]="grid">
					@for (k of linkKinds; track k) {
						<button
							type="button"
							role="radio"
							[rcPick]="kind() === k"
							[off]="macOnly(k)"
							[disabled]="macOnly(k)"
							[attr.aria-checked]="kind() === k"
							(click)="choose(k)"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ kinds[k].label }}</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								{{ kinds[k].vendor ? vendors[kinds[k].vendor] : 'any service' }}
							</span>
							<!-- On the console's server the GitHub CLI's sign-in is the Mac's (round 7 Dec, E-D4). -->
							@if (macOnly(k)) {
								<span
									class="chipg m"
									style="justify-self: start"
								>
									On the Mac only
								</span>
							}
						</button>
					}
				</div>
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ kinds[kind()].howTo }}
				</div>
				@if (onServer()) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						<b class="tc">On the Mac only:</b>
						the GitHub CLI’s sign-in (gh auth login) lives on the Mac. On its server the console reaches
						GitHub with its own fine-grained token, CONSOLE_GITHUB_TOKEN from Infisical, linked as “GitHub
						fine-grained token”.
					</div>
				}
				@if (kinds[kind()].stored) {
					@for (n of kinds[kind()].envNames; track n; let i = $index) {
						<div class="fld">
							<label [for]="'rc-link-env' + i">
								{{
									kind() === 'spaces-key'
										? i === 0
											? 'Access key name'
											: 'Secret name'
										: 'Infisical name'
								}}
							</label>
							<input
								class="in"
								type="text"
								autocomplete="off"
								spellcheck="false"
								[id]="'rc-link-env' + i"
								[attr.name]="'env' + i"
								[value]="n"
								[attr.aria-label]="'Infisical name ' + (i + 1)"
							/>
						</div>
					}
					@if (!kinds[kind()].envNames.length) {
						<div class="fld">
							<label for="rc-link-env0">Infisical name</label>
							<input
								id="rc-link-env0"
								class="in"
								type="text"
								autocomplete="off"
								spellcheck="false"
								name="env0"
								placeholder="CONSOLE_SERVICE_KEY"
								aria-label="Infisical name"
							/>
						</div>
					}
				} @else {
					<div
						class="t m"
						style="font-size: 13px"
					>
						Nothing is read from Infisical: the console uses the GitHub CLI's own sign-in, which works only
						when the console runs outside Docker, and checks that it opens each chosen repository.
					</div>
				}
				@if (kind() === 'spaces-key') {
					<div class="fld">
						<label for="rc-link-target">Bucket</label>
						<input
							id="rc-link-target"
							class="in"
							type="text"
							name="target"
							autocomplete="off"
							placeholder="sgp1/saha-textile-media"
							aria-label="Spaces region and bucket"
						/>
					</div>
				}
				@if (kinds[kind()].stored) {
					<rc-when-box
						boxId="rc-link-expires"
						label="Expires"
						placeholder="never, or pick its last day"
						[picks]="expires()"
						[first]="today()"
						[today]="today()"
						(picked)="expires.set($event)"
					/>
				}
				<div class="fld"><label>Use it for</label></div>
				<div [style]="grid">
					@for (c of slotChoices(); track c.id) {
						<button
							type="button"
							role="checkbox"
							[rcPick]="picked().has(c.id)"
							[attr.aria-checked]="picked().has(c.id)"
							(click)="toggle(c.id)"
						>
							<b style="font: 600 13.5px var(--f-body)">{{ c.label }}</b>
							<span
								class="mono m"
								style="font-size: 11px"
							>
								this project only
							</span>
						</button>
					} @empty {
						<div class="t m">
							No repository of {{ p.name }} uses {{ vendors[kindVendor()] }}; the key is kept for later.
						</div>
					}
				</div>
				<div
					class="t m"
					style="font-size: 13px"
				>
					Save the key in Infisical ({{ keysFolder }}) under the name above, run
					<span class="mono">pnpm console:env</span>
					, then link it here; it is checked at once. The console never sees or shows the value. Cloudflare
					tokens come from the Cloudflare account that holds the domain.
				</div>
				@if (formMessage(); as m) {
					<div
						class="t"
						style="font-size: 13px"
						role="status"
					>
						{{ m }}
					</div>
				}
				@if (!vp.phone()) {
					<div
						class="row"
						style="flex-wrap: wrap"
					>
						<button
							type="submit"
							class="btn p"
							[disabled]="busy()"
						>
							Link and check
						</button>
					</div>
				}
			</rc-k-panel>
			@if (vp.phone()) {
				<button
					type="submit"
					class="btn p"
					style="justify-content: center"
					[disabled]="busy()"
				>
					Link and check
				</button>
			}
		</form>
		@if (opened(); as k) {
			<rc-k-dialog
				[title]="k.label"
				(closed)="keyOpen.set(null)"
			>
				<dl
					class="xkv"
					style="font-size: 12.5px; gap: 8px 16px"
				>
					<dt>Infisical name</dt>
					<dd>{{ k.envNames.length ? k.envNames.join(' + ') : 'kept by the GitHub CLI' }}</dd>
					<dt>Account</dt>
					<dd>{{ k.account || '—' }}</dd>
					<dt>Expires</dt>
					<dd>{{ day(k.expiresAt) }}</dd>
					<dt>Checked</dt>
					<dd>{{ when(k.checkedAt) }}</dd>
				</dl>
				<div
					class="row"
					style="justify-content: flex-end"
				>
					<button
						type="button"
						class="btn d"
						[disabled]="busy()"
						(click)="keyOpen.set(null); remove(k)"
					>
						Unlink
					</button>
					<button
						type="button"
						class="btn p"
						[disabled]="busy()"
						(click)="keyOpen.set(null); check(k.id)"
					>
						Check
					</button>
				</div>
			</rc-k-dialog>
		}
	`,
})
export class Connections {
	private readonly api = inject(ConsoleApi);
	private readonly settingsCheck = inject(SettingsCheck);
	private readonly queries = inject(QueryClient);
	readonly project = input.required<Project>();
	protected readonly keysFolder = CONSOLE_KEYS_FOLDER;
	protected readonly source = injectQuery(() => ({
		queryKey: ['key-source'],
		queryFn: () => this.api.keySource(),
		refetchInterval: 15_000,
	}));
	protected readonly kinds = KEY_KINDS;
	/** The console's mode, read before anything is pressed (round 7 Dec, part E). */
	private readonly mode = injectQuery(() => ({
		queryKey: ['console-mode'],
		queryFn: () => this.api.consoleMode(),
		retry: false,
		staleTime: 60_000,
	}));
	/** Today in India by the console's API: a key's last day is today or later. */
	protected readonly today = computed(() => this.mode.data()?.today ?? null);
	/** The key's last day, as picked; empty when it never ends. */
	protected readonly expires = signal<string[]>([]);
	protected readonly onServer = computed(() => this.mode.data()?.mode === 'server');
	/** On the console's server the GitHub CLI sign-in on this computer is the Mac's, never the server's. */
	protected macOnly(k: KeyKind): boolean {
		return k === 'github-cli' && this.onServer();
	}
	protected readonly vendors = VENDOR_NAMES;
	protected readonly linkKinds = LINK_KINDS;
	protected readonly day = day;
	protected readonly when = when;
	protected readonly kind = signal<KeyKind>('do-read');
	protected readonly picked = signal<Set<string>>(new Set());
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	protected readonly formMessage = signal('');
	protected readonly vp = inject(Viewport);
	protected readonly grid = PICK_GRID;
	private readonly linkForm = viewChild<ElementRef<HTMLFormElement>>('linkForm');
	/** The key a phone row opened: its Check and Unlink. */
	protected readonly keyOpen = signal<string | null>(null);
	protected readonly opened = computed(() => this.keyById(this.keyOpen()));

	protected readonly kindVendor = computed(() => KEY_KINDS[this.kind()].vendor ?? 'github');
	/** A new key id: the kind, or the kind with a number when the project has one already. */
	protected readonly nextId = computed(() => {
		const ids = new Set(this.project().keys.map((k) => k.id));
		const base = this.kind();
		let id: string = base;
		for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
		return id;
	});

	protected readonly slotChoices = computed<SlotChoice[]>(() => {
		const info = KEY_KINDS[this.kind()];
		const out: SlotChoice[] = [];
		for (const r of this.project().repositories) {
			if (info.slot === 'source-code' && r.sourceCode.vendor === info.vendor)
				out.push({
					id: `${r.id}:sc`,
					label: `${r.name} · ${VENDOR_NAMES[r.sourceCode.vendor]}`,
					vendor: r.sourceCode.vendor,
					slot: { repositoryId: r.id, slot: 'source-code', slotId: '', keyIds: [] },
				});
			if (info.slot === 'cloud')
				for (const c of r.cloud.filter((c) => c.vendor === info.vendor))
					out.push({
						id: `${r.id}:c:${c.id}`,
						label: `${r.name} · ${VENDOR_NAMES[c.vendor]}`,
						vendor: c.vendor,
						slot: { repositoryId: r.id, slot: 'cloud', slotId: c.id, keyIds: c.keyIds },
					});
			if (info.slot === 'edge')
				for (const e of r.edge.filter((e) => e.vendor === info.vendor))
					out.push({
						id: `${r.id}:e:${e.id}`,
						label: `${r.name} · ${VENDOR_NAMES[e.vendor]} (${e.zones.join(', ') || 'no domain'})`,
						vendor: e.vendor,
						slot: { repositoryId: r.id, slot: 'edge', slotId: e.id, keyIds: e.keyIds },
					});
		}
		return out;
	});

	protected readonly cloudRows = computed(() =>
		this.project().repositories.flatMap((r) =>
			r.cloud.map((c) => ({
				id: `${r.id}:${c.id}`,
				repo: r.name,
				vendor: c.vendor,
				keys: this.labels(c.keyIds),
				pill: c.vendor === 'digitalocean' ? this.slotPill(c.keyIds) : { cls: 'amber', text: 'screens later' },
			})),
		),
	);
	protected readonly edgeRows = computed(() =>
		this.project().repositories.flatMap((r) =>
			r.edge.map((e) => ({
				id: `${r.id}:${e.id}`,
				repo: r.name,
				vendor: e.vendor,
				zones: e.zones.join(', ') || '—',
				keys: this.labels(e.keyIds),
				pill: e.vendor === 'cloudflare' ? this.slotPill(e.keyIds) : { cls: 'amber', text: 'screens later' },
			})),
		),
	);

	protected readonly secretsRows = computed(() =>
		this.project().repositories.flatMap((r) =>
			r.secrets.map((x) => ({
				id: `${r.id}:${x.id}`,
				repo: r.name,
				vendor: x.vendor,
				runs:
					x.address ||
					(SECRETS_HOSTING[x.vendor] === 'managed'
						? 'managed service'
						: SECRETS_HOSTING[x.vendor] === 'source-code'
							? 'inside the source-code vendor'
							: 'on the server'),
				envs:
					r.environments
						.filter((e) => e.secretsId === x.id)
						.map((e) => (e.secretsPath ? `${e.label} (${e.secretsPath})` : e.label))
						.join(', ') || 'none yet',
			})),
		),
	);

	/** The approved frame's cards: source code, clouds, edges, secrets managers, the key file and the keys. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const p = this.project();
		const f = this.source.data();
		const keyFile: KitBlock = {
			k: 'card',
			title: 'Key file · from Infisical, written with your login',
			icon: 'tabler/file-certificate',
			items: f
				? [
						{
							k: 'kv',
							pairs: [
								['Infisical folder', f.folder],
								['Key file', f.present ? f.file : 'not written yet'],
								['Written', when(f.readAt)],
								['Names with a value', f.names.join(', ') || 'none'],
								['Not in Infisical yet', f.missing.join(', ') || 'none'],
								['Optional, blank', f.optionalBlank.join(', ') || 'none'],
							],
						},
						{
							k: 'note',
							t: 'Add or change a key in Infisical, then run pnpm console:env on this Mac; the console reads the new file at once. Names only are shown here, never values.',
						},
					]
				: [
						{
							k: 'note',
							t: this.source.isError()
								? 'The console API is not answering.'
								: "Reading the console's key file…",
						},
					],
		};
		return [
			{
				k: 'card',
				title: 'Source code · one vendor per repository',
				icon: 'tabler/brand-git',
				items: [
					{
						k: 'table',
						head: ['Repository', 'Vendor · repository', 'Key', 'State'],
						rows: p.repositories.map((r) => {
							const ref = this.keyById(r.sourceCode.keyId);
							const pill = keyPill(ref);
							return {
								id: r.id,
								cells: [
									{ t: r.name },
									{
										t: `${VENDOR_NAMES[r.sourceCode.vendor]} · ${r.sourceCode.repository}${ref?.account ? ` · ${ref.account}` : ''}`,
									},
									{ t: ref?.label ?? '—' },
									{
										t: r.sourceCode.vendor === 'github' ? pill.text : 'screens later',
										pill: toneOf(pill.cls),
									},
								],
							};
						}),
						empty: 'No repositories yet.',
					},
				],
			},
			{
				k: 'card',
				title: 'Cloud platforms · per repository',
				icon: 'tabler/cloud',
				items: [
					{
						k: 'table',
						head: ['Repository', 'Platform', 'Keys', 'State'],
						rows: this.cloudRows().map((row) => ({
							id: row.id,
							cells: [
								{ t: row.repo },
								{ t: VENDOR_NAMES[row.vendor] },
								{ t: row.keys },
								{ t: row.pill.text, pill: toneOf(row.pill.cls) },
							],
						})),
						empty: 'No repository of this project uses a cloud platform.',
					},
				],
			},
			{
				k: 'card',
				title: 'Edge, DNS and security',
				icon: 'tabler/world',
				items: [
					{
						k: 'table',
						head: ['Repository', 'Platform', 'Domains', 'Keys', 'State'],
						rows: this.edgeRows().map((row) => ({
							id: row.id,
							cells: [
								{ t: row.repo },
								{ t: VENDOR_NAMES[row.vendor] },
								{ t: row.zones },
								{ t: row.keys },
								{ t: row.pill.text, pill: toneOf(row.pill.cls) },
							],
						})),
						empty: 'No repository of this project uses an edge platform.',
					},
				],
			},
			{
				k: 'card',
				title: 'Secrets managers · per repository',
				icon: 'tabler/key',
				items: [
					{
						k: 'table',
						head: ['Repository', 'Manager', 'Runs', 'Environments reading it', 'State'],
						rows: this.secretsRows().map((row) => {
							// Infisical Cloud is read on Run › Secrets with the owner's own Infisical login: no key here.
							const full = vendorScreens(row.vendor) === 'full';
							return {
								id: row.id,
								cells: [
									{ t: row.repo },
									{ t: VENDOR_NAMES[row.vendor] },
									{ t: row.runs },
									{ t: row.envs },
									{
										t: full ? 'Run › Secrets · your login' : 'screens later',
										pill: full ? 'c' : 'a',
									},
								],
							};
						}),
						empty: 'No repository of this project names a secrets manager; its environments read no manager.',
					},
				],
			},
			keyFile,
			{
				k: 'card',
				title: `Keys in ${p.name} · values only in Infisical`,
				icon: 'tabler/key',
				items: [
					{
						k: 'table',
						head: ['Key', 'Account', 'Rights', 'Expires', 'Checked', 'State', '', ''],
						rows: p.keys.map((k) => {
							const pill = keyPill(k);
							return {
								id: k.id,
								cells: [
									{
										t: `${k.label} ${k.envNames.length ? k.envNames.join(' + ') : 'kept by the GitHub CLI'}`,
									},
									{ t: k.account || '—' },
									{ t: k.rights.join(', ') || '—' },
									{ t: day(k.expiresAt) },
									{ t: when(k.checkedAt) },
									{ t: k.note ? `${pill.text} ${k.note}` : pill.text, pill: toneOf(pill.cls) },
									{ t: 'Check', act: () => void this.check(k.id) },
									{ t: 'Unlink', act: () => void this.remove(k) },
								],
							};
						}),
						// On the phone a key's row opens its Check and Unlink.
						open: this.vp.phone() ? (row) => this.keyOpen.set(row.id) : undefined,
						empty: 'No keys yet.',
					},
					...(this.message() ? [{ k: 'note' as const, t: this.message() }] : []),
				],
			},
		];
	});

	constructor() {
		this.choose('do-read');
		usePageActions(() => [
			{
				t: 'Link and check',
				primary: true,
				disabled: this.busy(),
				run: () => this.linkForm()?.nativeElement.requestSubmit(),
			},
		]);
	}

	protected keyById(id: string | null): KeyRef | undefined {
		return this.project().keys.find((k) => k.id === id);
	}
	protected pillOf(ref: KeyRef | undefined) {
		return keyPill(ref);
	}
	private labels(ids: string[]): string {
		return ids.map((id) => this.keyById(id)?.label ?? id).join(' · ') || '—';
	}
	/** A slot is as good as its best key. */
	private slotPill(ids: string[]): { cls: string; text: string } {
		const refs = ids.map((id) => this.keyById(id)).filter((k): k is KeyRef => !!k);
		const order = ['verified', 'expiring', 'unchecked', 'failed', 'expired'];
		refs.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
		return keyPill(refs[0]);
	}

	protected choose(k: KeyKind): void {
		this.kind.set(k);
		queueMicrotask(() => this.picked.set(new Set(this.slotChoices().map((c) => c.id))));
	}
	protected toggle(id: string): void {
		const next = new Set(this.picked());
		if (next.has(id)) next.delete(id);
		else next.add(id);
		this.picked.set(next);
	}

	protected async save(e: Event): Promise<void> {
		e.preventDefault();
		const form = e.target as HTMLFormElement;
		const field = (name: string) => form.querySelector<HTMLInputElement>(`input[name=${name}]`)?.value.trim() ?? '';
		const kind = this.kind();
		const kindOf = KEY_KINDS[kind];
		const envNames = [field('env0'), field('env1')].filter(Boolean);
		const target = field('target');
		// The day picked, kept here: nothing written into the page's field is sent.
		const [expires] = kindOf.stored ? this.expires() : [];
		if (KEY_KINDS[kind].stored && !envNames.length) {
			this.formMessage.set('Name the Infisical variable that holds this key.');
			return;
		}
		const badName = envNames.find((n) => !envNameSchema.safeParse(n).success);
		if (badName) {
			this.formMessage.set(`${badName} is not an Infisical name: use capitals, digits and underscores.`);
			return;
		}
		if (kind === 'spaces-key' && !/^[a-z0-9-]+\/[a-z0-9.-]+$/.test(target)) {
			this.formMessage.set('Give the bucket as region/bucket, for example sgp1/saha-textile-media.');
			return;
		}
		const p = this.project();
		const id = this.nextId();
		// On the console's server a key link takes the device check, once for the key and its slots (owner msg 66).
		const check = await this.settingsCheck.check({
			title: `Link ${KEY_KINDS[kind].label}`,
			body: `${p.name} uses it where you picked.`,
			confirm: 'Link',
		});
		if (!check) return;
		this.busy.set(true);
		this.formMessage.set('Linking and checking with the vendor…');
		try {
			const ref = await this.api.linkKey(
				p.id,
				{
					id,
					kind,
					label: KEY_KINDS[kind].label,
					envNames: KEY_KINDS[kind].stored ? envNames : [],
					expiresAt: expires ? indiaDayEnd(expires) : null,
					note: '',
					target,
				},
				check,
			);
			for (const c of this.slotChoices().filter((c) => this.picked().has(c.id)))
				await this.api.setSlotKeys(
					p.id,
					{ ...c.slot, keyIds: c.slot.slot === 'source-code' ? [id] : [...new Set([...c.slot.keyIds, id])] },
					check,
				);
			this.formMessage.set(`${ref.label}: ${keyPill(ref).text}${ref.note ? ` · ${ref.note}` : ''}`);
			await this.refresh();
		} catch (err) {
			this.formMessage.set((err as Error).message);
		} finally {
			this.busy.set(false);
		}
	}

	protected async check(keyId: string): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		try {
			const ref = await this.api.checkKey(this.project().id, keyId);
			this.message.set(`${ref.label}: ${keyPill(ref).text}${ref.note ? ` · ${ref.note}` : ''}`);
			await this.refresh();
		} catch (err) {
			this.message.set((err as Error).message);
		} finally {
			this.busy.set(false);
		}
	}

	protected async remove(k: KeyRef): Promise<void> {
		if (this.busy()) return;
		const check = await this.settingsCheck.confirm({
			title: `Unlink ${k.label}?`,
			body: `It stops being used by ${this.project().name}. The key itself stays in Infisical, and you can link it again.`,
			confirm: 'Unlink',
			danger: true,
		});
		if (!check) return;
		this.busy.set(true);
		try {
			await this.api.removeKey(this.project().id, k.id, check);
			this.message.set(`${k.label} unlinked; it stays in Infisical.`);
			await this.refresh();
		} catch (err) {
			this.message.set((err as Error).message);
		} finally {
			this.busy.set(false);
		}
	}

	private async refresh(): Promise<void> {
		await this.queries.invalidateQueries({ queryKey: ['projects'] });
		await this.queries.invalidateQueries({ queryKey: ['attention'] });
		await this.queries.invalidateQueries({ queryKey: ['vendor'] });
		await this.queries.invalidateQueries({ queryKey: ['key-source'] });
	}
}
