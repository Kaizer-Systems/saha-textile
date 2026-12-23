import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';

import {
	COMMIT_FILES_LIMIT,
	FILE_LIMIT_BYTES,
	type CodeDone,
	type RepoInfo,
} from '@saha-textile/release-console-contracts';
import { injectQuery, injectQueryClient } from '@tanstack/angular-query-experimental';

import { CodeChange } from './code-change';
import { CodeMarkdown } from './code-markdown';
import { CodeNav } from './code-nav';
import { base64Of, crumbsOf, patchBranch, sizeSaid, textBase64 } from './code-view';
import { ConsoleApi } from '../../data/console-api';
import { KitIconDirective } from '../../kit/ic';
import { KitPanel, KitPickDirective, PICK_GRID } from '../../kit/panel';
import { Loading } from '../../shared/loading';

/**
 * Changing files from the console (brief 7Hu1SuB3A8qiJzeDwvFZLR, C9, Q6 A), in the kit: ✎ Edit with Preview for
 * Markdown, Create new file and Upload files (the kit's empty-state box is the drop place), each ending in the commit
 * box, where the two ways are the kit's picker cards. By default the change goes on a new branch with a pull request
 * (GitHub's "Propose changes"); straight onto the branch only when no rule guards it. GitHub signs the commit.
 */
@Component({
	selector: 'rc-code-edit',
	imports: [KitIconDirective, KitPanel, KitPickDirective, Loading, CodeChange, CodeMarkdown],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="row"
			style="flex-wrap: wrap"
		>
			<span
				class="mono"
				style="font-size: 12px"
			>
				{{ info().name }} /
				@for (c of folders(); track c.path) {
					{{ c.name }} /
				}
				@if (mode() === 'edit') {
					<b>{{ name() }}</b>
				} @else if (mode() === 'new') {
					<b>{{ newName().trim() || '…' }}</b>
				}
				in
				<b>{{ ref() }}</b>
			</span>
			<span class="grow"></span>
			<button
				type="button"
				class="btn"
				(click)="cancel()"
			>
				Cancel changes
			</button>
			<button
				type="button"
				class="btn p"
				[disabled]="!changes().length"
				(click)="committing.set(true)"
			>
				Commit changes…
			</button>
		</div>
		@if (mode() === 'upload') {
			<rc-k-panel
				title="Upload files"
				icon="tabler/upload"
			>
				<div
					class="empty"
					role="region"
					aria-label="Drop files here"
					(dragover)="$event.preventDefault()"
					(drop)="$event.preventDefault(); take($any($event).dataTransfer?.files)"
				>
					<div class="orb">
						<i
							class="ic l"
							rcIc="tabler/upload"
						></i>
					</div>
					<h3>Drag files here</h3>
					<p>Up to {{ maxFiles }} files, {{ size(maxSize) }} each, as on GitHub.</p>
					<label class="btn p">
						Choose your files
						<input
							type="file"
							multiple
							hidden
							(change)="take($any($event.target).files)"
						/>
					</label>
				</div>
				@for (u of uploads(); track u.path; let i = $index) {
					<div class="row">
						<span
							class="mono"
							style="font-size: 12px"
						>
							{{ u.path }} · {{ size(u.size) }}
						</span>
						<span class="grow"></span>
						<button
							type="button"
							class="btn d"
							[attr.aria-label]="'Remove ' + u.path"
							[title]="'Remove ' + u.path"
							(click)="drop(i)"
						>
							✕
						</button>
					</div>
				}
				@if (refused()) {
					<div
						class="t ta"
						style="font-size: 13px"
					>
						{{ refused() }}
					</div>
				}
			</rc-k-panel>
		} @else {
			@if (mode() === 'edit' && q.isPending()) {
				<rc-loading what="Reading the file…" />
			} @else {
				<rc-k-panel
					icon="tabler/edit"
					[title]="mode() === 'edit' ? name() : 'New file'"
				>
					<span
						k-ch
						role="tab"
						tabindex="0"
						[class]="previewing() ? 'chipg m' : 'chipg c'"
						[attr.aria-selected]="!previewing()"
						(click)="previewing.set(false)"
						(keydown.enter)="previewing.set(false)"
					>
						Edit
					</span>
					@if (markdownFile()) {
						<span
							k-ch
							role="tab"
							tabindex="0"
							[class]="previewing() ? 'chipg c' : 'chipg m'"
							[attr.aria-selected]="previewing()"
							(click)="preview()"
							(keydown.enter)="preview()"
						>
							Preview
						</span>
					}
					@if (mode() === 'new') {
						<div class="fld">
							<label>Name your file</label>
							<input
								class="in"
								aria-label="Name your file"
								placeholder="Name your file…"
								[value]="newName()"
								(input)="newName.set($any($event.target).value)"
							/>
						</div>
					}
					@if (previewing()) {
						@if (previewHtml(); as html) {
							<rc-code-markdown
								[html]="html"
								[repoUrl]="info().url"
								[ref]="ref()"
							/>
						} @else {
							<rc-loading what="GitHub is drawing the preview…" />
						}
					} @else {
						<div class="fld">
							<textarea
								class="in mono"
								rows="28"
								spellcheck="false"
								aria-label="The file's text"
								style="font-size: 12px; resize: vertical"
								[value]="text()"
								(input)="text.set($any($event.target).value)"
							></textarea>
						</div>
					}
				</rc-k-panel>
			}
		}
		@if (committing()) {
			<rc-code-change
				title="Commit changes"
				submit="Commit changes"
				[width]="560"
				[ready]="!!message().trim() && (!toNewBranch() || !!branchName().trim())"
				[run]="commitRun"
				(closed)="committing.set(false)"
				(finished)="done($event)"
			>
				<div class="fld">
					<label>Commit message</label>
					<input
						class="in"
						aria-label="Commit message"
						[value]="message()"
						(input)="message.set($any($event.target).value)"
					/>
				</div>
				<div class="fld">
					<label>Extended description</label>
					<textarea
						class="in"
						rows="3"
						aria-label="Extended description"
						[value]="description()"
						(input)="description.set($any($event.target).value)"
					></textarea>
				</div>
				<div
					role="radiogroup"
					aria-label="Where the commit goes"
					[style]="grid"
				>
					<button
						type="button"
						role="radio"
						[rcPick]="!toNewBranch()"
						[off]="ruled()"
						[disabled]="ruled()"
						[attr.aria-checked]="!toNewBranch()"
						(click)="toNewBranch.set(false)"
					>
						<b style="font: 600 13.5px var(--f-body)">Commit directly to the {{ ref() }} branch</b>
						@if (ruled()) {
							<span
								class="mono m"
								style="font-size: 11px"
							>
								a rule guards it, so GitHub refuses direct changes
							</span>
						}
					</button>
					<button
						type="button"
						role="radio"
						[rcPick]="toNewBranch()"
						[attr.aria-checked]="toNewBranch()"
						(click)="toNewBranch.set(true)"
					>
						<b style="font: 600 13.5px var(--f-body)">Create a new branch for this commit</b>
						<span
							class="mono m"
							style="font-size: 11px"
						>
							and start a pull request
						</span>
					</button>
				</div>
				@if (toNewBranch()) {
					<div class="fld">
						<label>New branch</label>
						<input
							class="in"
							aria-label="New branch"
							[value]="branchName()"
							(input)="branchName.set($any($event.target).value)"
						/>
					</div>
				}
			</rc-code-change>
		}
	`,
})
export class CodeEdit {
	private readonly api = inject(ConsoleApi);
	private readonly queries = injectQueryClient();
	protected readonly nav = inject(CodeNav);
	readonly info = input.required<RepoInfo>();
	readonly ref = input.required<string>();
	readonly viewer = input('');
	/** ✎ Edit a file, Create new file or Upload files. */
	readonly mode = input.required<'edit' | 'new' | 'upload'>();
	protected readonly size = sizeSaid;
	protected readonly grid = PICK_GRID;
	protected readonly maxFiles = COMMIT_FILES_LIMIT;
	protected readonly maxSize = FILE_LIMIT_BYTES;
	readonly text = signal('');
	readonly newName = signal('');
	readonly uploads = signal<Array<{ path: string; size: number; file: Blob }>>([]);
	readonly refused = signal('');
	readonly previewing = signal(false);
	readonly previewHtml = signal<string | null>(null);
	readonly committing = signal(false);
	readonly message = signal('');
	readonly description = signal('');
	readonly toNewBranch = signal(true);
	readonly branchName = signal('');

	/** The folder the change is in: the file's own for Edit, the address's folder for a new file or an upload. */
	readonly folder = computed(() =>
		this.mode() === 'edit' ? this.nav.path().split('/').slice(0, -1).join('/') : this.nav.path(),
	);
	readonly folders = computed(() => crumbsOf(this.folder()));
	readonly name = computed(() => this.nav.path().slice(this.nav.path().lastIndexOf('/') + 1));
	readonly target = computed(() =>
		this.mode() === 'edit' ? this.nav.path() : [this.folder(), this.newName().trim()].filter(Boolean).join('/'),
	);
	readonly markdownFile = computed(() => /\.(md|markdown|mdx)$/i.test(this.target()));

	protected readonly q = injectQuery(() => ({
		queryKey: ['code-file', this.nav.p(), this.nav.r(), this.ref(), this.nav.path()],
		queryFn: () => this.api.codeFile(this.nav.p(), this.nav.r(), this.ref(), this.nav.path()),
		enabled: this.mode() === 'edit',
	}));
	private readonly original = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? (a.data.text ?? '') : '';
	});
	protected readonly rq = injectQuery(() => ({
		queryKey: ['code-refs', this.nav.p(), this.nav.r()],
		queryFn: () => this.api.codeRefs(this.nav.p(), this.nav.r()),
	}));
	/** A rule guards the branch: GitHub refuses a direct change. */
	readonly ruled = computed(() => {
		const a = this.rq.data();
		return a?.state === 'ok' && !!a.data.branches.find((b) => b.name === this.ref())?.rule;
	});
	/** What would be committed: the edited or new file, or the uploads. */
	readonly changes = computed(() => {
		if (this.mode() === 'upload') return this.uploads().map((u) => u.path);
		if (this.mode() === 'new') return this.newName().trim() ? [this.target()] : [];
		return this.text() !== this.original() ? [this.target()] : [];
	});

	constructor() {
		// The file's own text, once read, is where editing starts.
		effect(() => {
			if (this.mode() === 'edit') this.text.set(this.original());
		});
		// GitHub's suggested message and branch, filled in once the box opens.
		effect(() => {
			if (!this.committing()) return;
			const what = {
				edit: `Update ${this.name()}`,
				new: `Create ${this.newName().trim()}`,
				upload: 'Add files via upload',
			};
			this.message.set(what[this.mode()]);
			const a = this.rq.data();
			const taken = a?.state === 'ok' ? a.data.branches.map((b) => b.name) : [];
			this.branchName.set(patchBranch(this.viewer(), taken));
			this.toNewBranch.set(true);
		});
	}

	/** Files dropped or picked: kept up to GitHub's 100, each up to 25 MB; the rest are named and left out. */
	take(list: FileList | null | undefined): void {
		const picked = [...(list ?? [])];
		const over = picked.filter((f) => f.size > FILE_LIMIT_BYTES).map((f) => f.name);
		const kept = picked
			.filter((f) => f.size <= FILE_LIMIT_BYTES)
			.map((f) => ({ path: [this.folder(), f.name].filter(Boolean).join('/'), size: f.size, file: f as Blob }));
		const all = [...this.uploads(), ...kept].slice(0, COMMIT_FILES_LIMIT);
		this.uploads.set(all);
		this.refused.set(over.length ? `Over ${sizeSaid(FILE_LIMIT_BYTES)}, so left out: ${over.join(', ')}.` : '');
	}
	drop(i: number): void {
		this.uploads.set(this.uploads().filter((_, at) => at !== i));
	}
	async preview(): Promise<void> {
		this.previewing.set(true);
		this.previewHtml.set(null);
		const a = await this.api.codeMarkdown(this.nav.p(), this.nav.r(), this.text());
		this.previewHtml.set(a.state === 'ok' ? a.data.html : `<p>${a.message}</p>`);
	}
	cancel(): void {
		this.nav.go({ type: this.mode() === 'edit' ? 'blob' : null });
	}
	readonly commitRun = async (pin: string) => {
		const changes =
			this.mode() === 'upload'
				? await Promise.all(
						this.uploads().map(async (u) => ({ path: u.path, content: await base64Of(u.file) })),
					)
				: [{ path: this.target(), content: await textBase64(this.text()) }];
		return this.api.codeChange(this.nav.p(), this.nav.r(), 'commit', {
			pin,
			branch: this.ref(),
			message: this.message().trim(),
			description: this.description().trim(),
			changes,
			newBranch: this.toNewBranch() ? this.branchName().trim() : '',
			pull: true,
		});
	};
	done(d: CodeDone): void {
		this.committing.set(false);
		void this.queries.invalidateQueries({ queryKey: ['code-tree'] });
		void this.queries.invalidateQueries({ queryKey: ['code-file'] });
		const on = d.branch ?? this.ref();
		if (this.mode() === 'upload') this.nav.at(on, this.folder(), 'tree');
		else this.nav.at(on, this.target(), 'blob');
	}
}
