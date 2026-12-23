import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';

import {
	FILE_LIMIT_BYTES,
	type CodeRelease,
	type CodeReleases,
	type CodeTags,
	type RepoInfo,
	type VendorAnswer,
} from '@saha-textile/release-console-contracts';
import { injectInfiniteQuery, injectQueryClient } from '@tanstack/angular-query-experimental';

import { CodeChange } from './code-change';
import { CodeMarkdown } from './code-markdown';
import { CodeNav } from './code-nav';
import { base64Of, sizeSaid } from './code-view';
import { ConsoleApi } from '../../data/console-api';
import { type KitBlock, KitBlocks } from '../../kit/blocks';
import { usePageActions } from '../../kit/page-action';
import { KitPanel } from '../../kit/panel';
import { when } from '../../pages/format-time';
import { Loading } from '../../shared/loading';

/**
 * Tags (brief 7Hu1SuB3A8qiJzeDwvFZLR, C10): newest first in a kit card with its table, each with its commit, date,
 * .zip and .tar.gz, and whether a release was made from it; a row opens the code at the tag.
 */
@Component({
	selector: 'rc-code-tags',
	imports: [KitBlocks, Loading],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (q.isPending()) {
			<rc-loading what="Reading the tags from GitHub…" />
		} @else {
			<rc-k-blocks
				icon="tabler/tag"
				[blocks]="blocks()"
			/>
			@if (q.hasNextPage()) {
				<div
					class="row"
					style="justify-content: center"
				>
					<button
						type="button"
						class="btn"
						[disabled]="q.isFetchingNextPage()"
						(click)="q.fetchNextPage()"
					>
						{{ q.isFetchingNextPage() ? 'Reading…' : 'Next 30' }}
					</button>
				</div>
			}
		}
	`,
})
export class CodeTagsTab {
	private readonly api = inject(ConsoleApi);
	protected readonly nav = inject(CodeNav);
	readonly info = input.required<RepoInfo>();
	protected readonly when = when;
	readonly q = injectInfiniteQuery(() => ({
		queryKey: ['code-tags', this.nav.p(), this.nav.r()],
		queryFn: ({ pageParam }: { pageParam: string }) => this.api.codeTags(this.nav.p(), this.nav.r(), pageParam),
		initialPageParam: '',
		getNextPageParam: (last: VendorAnswer<CodeTags>) =>
			last.state === 'ok' && last.data.next ? last.data.next : undefined,
	}));
	readonly tags = computed(() => (this.q.data()?.pages ?? []).flatMap((a) => (a.state === 'ok' ? a.data.tags : [])));
	readonly error = computed(() => {
		const bad = (this.q.data()?.pages ?? []).find((a) => a.state !== 'ok');
		return bad ? bad.message : '';
	});
	private readonly create = (): void => this.nav.open('releases', { new: '1' });
	/** The tags as a kit card (its empty state when there are none), or GitHub's reason as a red banner. */
	readonly blocks = computed<KitBlock[]>(() => {
		if (this.error()) return [{ k: 'banner', tone: 'r', t: this.error() }];
		const tags = this.tags();
		const act = { t: 'Create a release', primary: true, run: this.create };
		if (!tags.length)
			return [
				{
					k: 'card',
					title: 'Tags · 0',
					icon: 'tabler/tag',
					empty: {
						title: 'No tags yet.',
						text: 'Tags appear here once a release or a deploy makes one.',
						act,
					},
				},
			];
		const url = this.info().url;
		return [
			{
				k: 'card',
				title: `Tags · ${tags.length}`,
				icon: 'tabler/tag',
				buttons: [act],
				items: [
					{
						k: 'table',
						head: ['Tag', 'Release', 'Date', 'Commit', '', ''],
						open: (row) => this.nav.at(row.id, '', 'tree'),
						rows: tags.map((t) => ({
							id: t.name,
							cells: [
								{ t: t.name },
								t.release ? { t: 'release', pill: 'g' as const } : { t: '—' },
								{ t: t.date ? when(t.date) : '' },
								{ t: t.sha.slice(0, 7) },
								{ t: '.zip', href: `${url}/archive/refs/tags/${t.name}.zip` },
								{ t: '.tar.gz', href: `${url}/archive/refs/tags/${t.name}.tar.gz` },
							],
						})),
					},
				],
			},
		];
	});

	constructor() {
		// The approved frames repeat a screen's main action by its title.
		usePageActions(() => [{ t: 'Create a release', primary: true, run: this.create }]);
	}
}

/**
 * Releases (brief 7Hu1SuB3A8qiJzeDwvFZLR, C10): each release a kit card, its notes as GitHub draws them, its files
 * with sizes and download counts, Latest, Pre-release and Draft as chips; and the release form, with GitHub's own
 * Generate release notes, files to attach, Edit and Delete, every change with the PIN.
 */
@Component({
	selector: 'rc-code-releases',
	imports: [KitBlocks, KitPanel, Loading, CodeChange, CodeMarkdown],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="row"
			style="flex-wrap: wrap"
		>
			<span class="grow"></span>
			<button
				type="button"
				class="btn p"
				(click)="draft(null)"
			>
				Draft a new release
			</button>
		</div>
		@if (q.isPending()) {
			<rc-loading what="Reading the releases from GitHub…" />
		} @else {
			@for (r of releases(); track r.id) {
				<rc-k-panel
					icon="tabler/package"
					[title]="r.name"
				>
					@if (r.latest) {
						<span
							k-ch
							class="chipg g"
						>
							● Latest
						</span>
					}
					@if (r.prerelease) {
						<span
							k-ch
							class="chipg a"
						>
							● Pre-release
						</span>
					}
					@if (r.draft) {
						<span
							k-ch
							class="chipg m"
						>
							Draft
						</span>
					}
					<button
						k-ch
						type="button"
						class="btn"
						aria-label="Edit this release"
						data-tip="Edit"
						(click)="draft(r)"
					>
						✎
					</button>
					<button
						k-ch
						type="button"
						class="btn d"
						aria-label="Delete this release"
						data-tip="Delete"
						(click)="deleting.set(r)"
					>
						Delete
					</button>
					<div
						class="mono m"
						style="font-size: 11.5px"
					>
						{{ r.tag }} · {{ r.author }} · {{ r.publishedAt ? when(r.publishedAt) : 'not published' }}
					</div>
					@if (r.bodyHtml) {
						<rc-code-markdown
							[html]="r.bodyHtml"
							[repoUrl]="info().url"
							[ref]="r.tag"
							[withOutline]="false"
						/>
					}
					<dl
						class="xkv"
						style="font-size: 12.5px; gap: 8px 16px"
					>
						@for (a of r.assets; track a.id) {
							<dt>
								<a
									class="tc"
									target="_blank"
									rel="noopener"
									[href]="a.url"
								>
									{{ a.name }}
								</a>
							</dt>
							<dd>{{ size(a.size) }} · {{ a.downloads }} downloads</dd>
						}
						<dt>Source code</dt>
						<dd>
							<a
								class="tc"
								target="_blank"
								rel="noopener"
								[href]="info().url + '/archive/refs/tags/' + r.tag + '.zip'"
							>
								.zip
							</a>
							·
							<a
								class="tc"
								target="_blank"
								rel="noopener"
								[href]="info().url + '/archive/refs/tags/' + r.tag + '.tar.gz'"
							>
								.tar.gz
							</a>
						</dd>
					</dl>
				</rc-k-panel>
			} @empty {
				<rc-k-blocks
					icon="tabler/package"
					[blocks]="emptyBlocks()"
				/>
			}
			@if (q.hasNextPage()) {
				<div
					class="row"
					style="justify-content: center"
				>
					<button
						type="button"
						class="btn"
						[disabled]="q.isFetchingNextPage()"
						(click)="q.fetchNextPage()"
					>
						{{ q.isFetchingNextPage() ? 'Reading…' : 'Older releases' }}
					</button>
				</div>
			}
		}
		@if (editing()) {
			<rc-code-change
				[title]="editingId() ? 'Edit release' : 'New release'"
				[submit]="asDraft() ? 'Save draft' : editingId() ? 'Update release' : 'Publish release'"
				[width]="560"
				[ready]="!!tag().trim() && !!target().trim()"
				[run]="saveRun"
				(closed)="editing.set(false)"
				(finished)="changed()"
			>
				<div class="fld">
					<label>Tag (an existing one, or a new one made on publishing)</label>
					<input
						class="in"
						aria-label="Tag"
						[value]="tag()"
						(input)="tag.set($any($event.target).value)"
					/>
				</div>
				<div class="fld">
					<label>Target (the branch or commit a new tag is made on)</label>
					<input
						class="in"
						aria-label="Target"
						[value]="target()"
						(input)="target.set($any($event.target).value)"
					/>
				</div>
				<div class="fld">
					<label>Title</label>
					<input
						class="in"
						aria-label="Title"
						[value]="title()"
						(input)="title.set($any($event.target).value)"
					/>
				</div>
				<div class="fld">
					<label>Notes</label>
					<textarea
						class="in"
						rows="8"
						aria-label="Notes"
						[value]="notes()"
						(input)="notes.set($any($event.target).value)"
					></textarea>
				</div>
				<div
					class="row"
					style="flex-wrap: wrap; align-items: end"
				>
					<div
						class="fld"
						style="flex: 1; min-width: 160px"
					>
						<label>Previous tag (optional)</label>
						<input
							class="in"
							aria-label="Previous tag for the notes"
							placeholder="previous tag (optional)"
							[value]="previous()"
							(input)="previous.set($any($event.target).value)"
						/>
						@if (notesError()) {
							<span class="err">{{ notesError() }}</span>
						}
					</div>
					<button
						type="button"
						class="btn"
						[disabled]="writing() || !tag().trim()"
						(click)="generate()"
					>
						{{ writing() ? 'GitHub is writing…' : '✦ Generate release notes' }}
					</button>
				</div>
				@for (o of toggles(); track o.label) {
					<div
						class="row"
						role="switch"
						[attr.tabindex]="o.off ? -1 : 0"
						[attr.aria-checked]="o.on"
						[attr.aria-disabled]="o.off"
						[style.opacity]="o.off ? 0.45 : null"
						(click)="o.off || o.flip()"
						(keydown.enter)="o.off || o.flip()"
					>
						<span [class]="o.on ? 'chipg c' : 'chipg m'">{{ o.on ? 'on' : 'off' }}</span>
						<span class="t">{{ o.label }}</span>
					</div>
				}
				<div class="fld">
					<label>Attach files ({{ files().length }}, up to 10, {{ size(maxSize) }} each)</label>
					<label
						class="btn"
						style="justify-self: start"
					>
						Choose files
						<input
							type="file"
							multiple
							hidden
							(change)="attach($any($event.target).files)"
						/>
					</label>
				</div>
				@for (f of files(); track f.name; let i = $index) {
					<div class="row">
						<span
							class="mono"
							style="font-size: 12px"
						>
							{{ f.name }} · {{ size(f.size) }}
						</span>
						<span class="grow"></span>
						<button
							type="button"
							class="btn"
							[attr.aria-label]="'Remove ' + f.name"
							[title]="'Remove ' + f.name"
							(click)="files.set(files().filter((_, at) => at !== i))"
						>
							✕
						</button>
					</div>
				}
				@if (editingId()) {
					@for (a of existing(); track a.id) {
						<div class="row">
							<span
								class="mono"
								style="font-size: 12px"
							>
								{{ a.name }} · {{ size(a.size) }}
							</span>
							<span class="grow"></span>
							<button
								type="button"
								class="btn d"
								[attr.aria-label]="'Remove ' + a.name + ' from the release'"
								[title]="'Remove ' + a.name + ' from the release'"
								(click)="removing.set(a.id)"
							>
								Delete
							</button>
						</div>
					}
				}
			</rc-code-change>
		}
		@if (removing(); as id) {
			<rc-code-change
				title="Remove a release file"
				submit="Remove file"
				[danger]="true"
				[run]="removeRun(id)"
				(closed)="removing.set(null)"
				(finished)="removedAsset(id)"
			>
				<div class="t">The file is removed from the release on GitHub.</div>
			</rc-code-change>
		}
		@if (deleting(); as r) {
			<rc-code-change
				title="Delete a release"
				submit="Delete release"
				[danger]="true"
				[run]="deleteRun(r.id)"
				(closed)="deleting.set(null)"
				(finished)="changed()"
			>
				<div class="t">
					<b>{{ r.name }}</b>
					is deleted. Its tag {{ r.tag }} stays.
				</div>
			</rc-code-change>
		}
	`,
})
export class CodeReleasesTab {
	private readonly api = inject(ConsoleApi);
	private readonly queries = injectQueryClient();
	protected readonly nav = inject(CodeNav);
	readonly info = input.required<RepoInfo>();
	protected readonly when = when;
	protected readonly size = sizeSaid;
	protected readonly maxSize = FILE_LIMIT_BYTES;
	readonly editing = signal(false);
	readonly editingId = signal<number | null>(null);
	readonly tag = signal('');
	readonly target = signal('');
	readonly title = signal('');
	readonly notes = signal('');
	readonly previous = signal('');
	readonly prerelease = signal(false);
	readonly latest = signal(true);
	readonly asDraft = signal(false);
	readonly writing = signal(false);
	readonly notesError = signal('');
	readonly files = signal<File[]>([]);
	readonly existing = signal<CodeRelease['assets']>([]);
	readonly removing = signal<number | null>(null);
	readonly deleting = signal<CodeRelease | null>(null);

	readonly q = injectInfiniteQuery(() => ({
		queryKey: ['code-releases', this.nav.p(), this.nav.r()],
		queryFn: ({ pageParam }: { pageParam: number }) => this.api.codeReleases(this.nav.p(), this.nav.r(), pageParam),
		initialPageParam: 1,
		getNextPageParam: (last: VendorAnswer<CodeReleases>, all: unknown[]) =>
			last.state === 'ok' && last.data.more ? all.length + 1 : undefined,
	}));
	readonly releases = computed(() =>
		(this.q.data()?.pages ?? []).flatMap((a) => (a.state === 'ok' ? a.data.releases : [])),
	);
	readonly error = computed(() => {
		const bad = (this.q.data()?.pages ?? []).find((a) => a.state !== 'ok');
		return bad ? bad.message : '';
	});
	/** No releases: the kit's empty state with the way to the first, or GitHub's reason as a red banner. */
	readonly emptyBlocks = computed<KitBlock[]>(() =>
		this.error()
			? [{ k: 'banner', tone: 'r', t: this.error() }]
			: [
					{
						k: 'card',
						title: 'Releases · 0',
						icon: 'tabler/package',
						empty: {
							title: 'No releases yet.',
							text: 'Draft a new release to make the first.',
							act: { t: 'Draft a new release', primary: true, run: () => this.draft(null) },
						},
					},
				],
	);
	/** The form's three switches: pre-release, latest (not for a pre-release or a draft) and draft. */
	readonly toggles = computed(() => [
		{
			label: 'Set as a pre-release',
			on: this.prerelease(),
			off: false,
			flip: () => this.prerelease.set(!this.prerelease()),
		},
		{
			label: 'Set as the latest release',
			on: this.latest(),
			off: this.prerelease() || this.asDraft(),
			flip: () => this.latest.set(!this.latest()),
		},
		{
			label: 'Save as a draft (not public yet)',
			on: this.asDraft(),
			off: false,
			flip: () => this.asDraft.set(!this.asDraft()),
		},
	]);

	constructor() {
		// The approved frames repeat a screen's main action by its title.
		usePageActions(() => [{ t: 'Draft a new release', primary: true, run: () => this.draft(null) }]);
		// "Create a new release" from the home or Tags opens the form.
		effect(() => {
			if (this.nav.param('new') === '1') {
				this.draft(null);
				this.nav.go({ new: null });
			}
		});
	}

	draft(r: CodeRelease | null): void {
		this.editingId.set(r?.id ?? null);
		this.tag.set(r?.tag ?? '');
		this.target.set(r?.target ?? this.info().defaultBranch);
		this.title.set(r?.name ?? '');
		this.notes.set(r?.body ?? '');
		this.previous.set('');
		this.prerelease.set(r?.prerelease ?? false);
		this.latest.set(r ? r.latest : true);
		this.asDraft.set(r?.draft ?? false);
		this.files.set([]);
		this.existing.set(r?.assets ?? []);
		this.notesError.set('');
		this.editing.set(true);
	}
	attach(list: FileList | null): void {
		const picked = [...(list ?? [])].filter((f) => f.size <= FILE_LIMIT_BYTES);
		this.files.set([...this.files(), ...picked].slice(0, 10));
	}
	/** GitHub's own notes: the pull requests merged since the previous release (or the tag named). */
	async generate(): Promise<void> {
		this.writing.set(true);
		this.notesError.set('');
		try {
			const a = await this.api.codeNotes(this.nav.p(), this.nav.r(), {
				tag: this.tag().trim(),
				target: this.target().trim(),
				previous: this.previous().trim(),
			});
			if (a.state === 'ok') {
				this.notes.set(a.data.body);
				if (!this.title().trim()) this.title.set(a.data.name);
			} else this.notesError.set(a.message);
		} finally {
			this.writing.set(false);
		}
	}
	readonly saveRun = async (pin: string) =>
		this.api.codeChange(this.nav.p(), this.nav.r(), 'release', {
			pin,
			id: this.editingId(),
			tag: this.tag().trim(),
			target: this.target().trim(),
			name: this.title().trim(),
			body: this.notes(),
			draft: this.asDraft(),
			prerelease: this.prerelease(),
			latest: this.latest(),
			assets: await Promise.all(this.files().map(async (f) => ({ name: f.name, content: await base64Of(f) }))),
		});
	removeRun(id: number) {
		return (pin: string) => this.api.codeChange(this.nav.p(), this.nav.r(), 'asset/delete', { pin, id });
	}
	deleteRun(id: number) {
		return (pin: string) => this.api.codeChange(this.nav.p(), this.nav.r(), 'release/delete', { pin, id });
	}
	removedAsset(id: number): void {
		this.removing.set(null);
		this.existing.set(this.existing().filter((a) => a.id !== id));
		void this.queries.invalidateQueries({ queryKey: ['code-releases'] });
	}
	changed(): void {
		this.editing.set(false);
		this.deleting.set(null);
		void this.queries.invalidateQueries({ queryKey: ['code-releases'] });
		void this.queries.invalidateQueries({ queryKey: ['code-tags'] });
		void this.queries.invalidateQueries({ queryKey: ['code-repo'] });
	}
}
