import {
	ChangeDetectionStrategy,
	Component,
	ElementRef,
	computed,
	effect,
	inject,
	input,
	signal,
	untracked,
	viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { map } from 'rxjs';

import { FOLD_AT, changeStarts, diffRows, fileRows, filesInOrder } from './pull-view';
import { ConsoleApi } from '../../data/console-api';
import { ConsoleContext } from '../../data/console-context';
import { KitBanner, KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { when } from '../../pages/format-time';
import { Loading } from '../../shared/loading';
import { CodeDiff } from '../code/code-diff';
import { CodeTree } from '../code/code-tree';

import type { FileRow } from './pull-view';
import type { PullFile, PullPage } from '@saha-textile/release-console-contracts';

/** With this many files or fewer, every folder opens; past it, only the folders above the open file. */
const OPEN_ALL_UP_TO = 80;

/**
 * The Files changed tab, in kit cards: the Coverage screen's tree with each folder's added and removed lines, and the
 * chosen file's changes beside it (the kit's log look, old and new line numbers, kit tones). Opened from a commit
 * (`?commit=`), it shows that commit's message, checks and files instead. Keys: j and k next and previous file, n and
 * p next and previous change, / find a file.
 */
@Component({
	selector: 'rc-pull-files',
	imports: [KitPanel, KitBanner, Loading, CodeTree, CodeDiff],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents', '(document:keydown)': 'key($event)' },
	template: `
		@if (commitInfo(); as c) {
			<rc-k-panel
				icon="tabler/git-commit"
				[title]="'Commit ' + c.sha.slice(0, 8) + ' · ' + c.author + ' · ' + when(c.date)"
			>
				<button
					k-ch
					type="button"
					class="btn"
					(click)="allFiles()"
				>
					All files of #{{ pull().number }}
				</button>
				<div class="t">
					<b>{{ c.headline }}</b>
				</div>
				@for (para of c.body; track $index) {
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ para }}
					</div>
				}
				<div
					class="t m"
					style="font-size: 13px"
				>
					Checks: {{ c.checks.total }} ·
					<span class="tg">{{ c.checks.passed }} passed</span>
					·
					<span [class]="c.checks.failed ? 'tr' : 'm'">{{ c.checks.failed }} failed</span>
					@if (c.checks.running) {
						·
						<span class="ta">{{ c.checks.running }} running</span>
					}
				</div>
			</rc-k-panel>
		}
		@if (filesQ.isPending()) {
			<rc-loading what="Reading the changed files…" />
		} @else if (list(); as l) {
			@if (l.note) {
				<rc-k-banner [tone]="l.source === 'copy' ? 'a' : 'r'">{{ l.note }}</rc-k-banner>
			}
			<div class="row">
				<button
					type="button"
					class="btn"
					[attr.aria-expanded]="treeShown()"
					(click)="treeShown.set(!treeShown())"
				>
					Files ▾
				</button>
				<span class="grow"></span>
				<span
					class="mono m"
					style="font-size: 11.5px"
				>
					◂ k · j ▸ files · p · n changes · / find
				</span>
			</div>
			<div
				[class]="treeShown() && !vp.phone() ? 'g12' : ''"
				[style.display]="vp.phone() || !treeShown() ? 'contents' : null"
			>
				@if (treeShown()) {
					<rc-k-panel
						icon="tabler/files"
						[title]="'Changed files · ' + count(l.files.length)"
					>
						<div class="fld">
							<input
								#find
								class="in"
								aria-label="Find a file"
								placeholder="Find a file  /"
								[value]="findText()"
								(input)="findText.set($any($event.target).value)"
							/>
						</div>
						<rc-code-tree
							label="Changed files"
							[counts]="true"
							[viewed]="viewed()"
							[rows]="rows()"
							[selected]="chosen()?.path ?? ''"
							[empty]="findText() ? 'No file matches.' : 'No changed files.'"
							(picked)="pick($event)"
						/>
					</rc-k-panel>
				}
				<rc-k-panel
					icon="tabler/file-diff"
					title="Changes"
				>
					@if (chosen(); as f) {
						<ng-container ngProjectAs="[k-ch]">
							<span
								class="mono"
								style="font-size: 11.5px"
							>
								<span class="tg">+{{ count(f.additions) }}</span>
								&ngsp;
								<span class="tr">−{{ count(f.deletions) }}</span>
							</span>
							<span
								role="switch"
								tabindex="0"
								[class]="viewed().has(f.path) ? 'chipg g' : 'chipg m'"
								[attr.aria-checked]="viewed().has(f.path)"
								(click)="toggleViewed(f.path)"
								(keydown.enter)="toggleViewed(f.path)"
							>
								{{ viewed().has(f.path) ? '✓ Viewed' : 'Viewed' }}
							</span>
							<span
								role="switch"
								tabindex="0"
								[class]="whole() ? 'chipg c' : 'chipg m'"
								[attr.aria-checked]="whole()"
								(click)="whole.set(!whole())"
								(keydown.enter)="whole.set(!whole())"
							>
								Whole file
							</span>
						</ng-container>
					}
					@if (chosen(); as f) {
						<div
							class="mono tc"
							style="font-size: 12px"
							data-file
						>
							{{ fileTitle() }}
						</div>
						@if (diffQ.isPending()) {
							<rc-loading what="Reading the changes…" />
						} @else if (diff(); as d) {
							@if (d.binary) {
								<div
									class="t m"
									style="font-size: 13px"
								>
									A binary file:
									{{ d.sizeBefore === null ? 'new' : size(d.sizeBefore) }} →
									{{ d.sizeAfter === null ? 'removed' : size(d.sizeAfter) }}.
								</div>
							} @else if (!d.lines.length) {
								<div
									class="t m"
									style="font-size: 13px"
								>
									{{
										f.status === 'renamed'
											? 'Renamed with no changes to its lines.'
											: 'No changed lines.'
									}}
								</div>
							} @else {
								<rc-code-diff [rows]="drawn()" />
								@if (folded()) {
									<div
										class="row"
										style="justify-content: center"
									>
										<button
											type="button"
											class="btn"
											(click)="showAll.set(true)"
										>
											Show all {{ count(rowsAll().length) }} lines
										</button>
									</div>
								}
							}
						} @else {
							<div
								class="t tr"
								style="font-size: 13px"
							>
								{{ diffError() }}
							</div>
						}
					} @else {
						<div
							class="t m"
							style="font-size: 13px"
						>
							Choose a file.
						</div>
					}
				</rc-k-panel>
			</div>
		} @else {
			<rc-k-banner tone="r">{{ filesError() }}</rc-k-banner>
		}
	`,
})
export class PullFilesTab {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly router = inject(Router);
	readonly pull = input.required<PullPage>();
	protected readonly vp = inject(Viewport);
	protected readonly when = when;
	protected readonly count = (x: number) => x.toLocaleString('en-IN');
	protected size(bytes: number): string {
		return bytes < 1024
			? `${bytes} B`
			: bytes < 1_048_576
				? `${(bytes / 1024).toFixed(1)} KB`
				: `${(bytes / 1_048_576).toFixed(1)} MB`;
	}

	private readonly params = toSignal(
		inject(ActivatedRoute).queryParamMap.pipe(map((q) => ({ file: q.get('file'), commit: q.get('commit') }))),
		{ initialValue: { file: null, commit: null } },
	);
	readonly commit = computed(() => this.params().commit);

	readonly filesQ = injectQuery(() => ({
		queryKey: [
			'pull-files',
			this.ctx.projectId(),
			this.ctx.repoId(),
			this.pull().number,
			this.pull().headSha,
			this.commit(),
		],
		queryFn: async () => {
			const p = this.ctx.projectId() ?? '';
			const r = this.ctx.repoId() ?? '';
			const sha = this.commit();
			if (!sha) return this.api.pullFiles(p, r, this.pull().number);
			const c = await this.api.pullCommit(p, r, this.pull().number, sha);
			return c.state === 'ok' ? { ...c, data: c.data.files, commit: c.data } : c;
		},
	}));
	readonly list = computed(() => {
		const a = this.filesQ.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly filesError = computed(() => {
		const a = this.filesQ.data();
		return a && a.state !== 'ok' ? a.message : 'The console API is not answering.';
	});
	readonly commitInfo = computed(() => {
		const a = this.filesQ.data() as
			| { commit?: { sha: string; message: string; author: string; date: string; checks: PullPage['checks'] } }
			| undefined;
		if (!a?.commit) return null;
		const [headline, ...rest] = a.commit.message.split('\n');
		return {
			...a.commit,
			headline: headline as string,
			body: rest
				.join('\n')
				.trim()
				.split(/\n\s*\n/)
				.filter(Boolean),
		};
	});

	/* the tree */
	readonly findText = signal('');
	readonly open = signal<ReadonlySet<string>>(new Set());
	/** The tree opens beside the changes on a desktop; on the phone it waits behind Files ▾. */
	readonly treeShown = signal(!this.vp.phone());
	private readonly files = computed(() => this.list()?.files ?? []);
	readonly rows = computed(() => fileRows(this.files(), this.open(), this.findText()));
	private readonly ordered = computed(() => filesInOrder(this.rows().flatMap((r) => (r.file ? [r.file] : []))));
	readonly chosen = computed<PullFile | null>(() => {
		const want = this.params().file;
		return this.files().find((f) => f.path === want) ?? filesInOrder(this.files())[0] ?? null;
	});

	constructor() {
		// A small pull request opens every folder; a big one only the folders above the open file.
		effect(() => {
			const files = this.files();
			const chosen = this.chosen();
			untracked(() => {
				const folders = new Set(this.open());
				const above = (path: string) =>
					path
						.split('/')
						.slice(0, -1)
						.map((_, i, all) => all.slice(0, i + 1).join('/'));
				for (const f of files.length <= OPEN_ALL_UP_TO ? files : files.filter((x) => x === chosen))
					for (const d of above(f.path)) folders.add(d);
				this.open.set(folders);
			});
		});
		// A new file starts with its changes only, folded when long.
		effect(() => {
			this.chosen();
			untracked(() => {
				this.whole.set(false);
				this.showAll.set(false);
			});
		});
	}

	/** The chosen file's card title: its path, with where it was renamed from. */
	readonly fileTitle = computed(() => {
		const f = this.chosen();
		return f ? (f.previous ? `${f.previous} → ${f.path}` : f.path) : '';
	});

	pick(r: FileRow): void {
		if (r.folder) {
			const next = new Set(this.open());
			if (next.has(r.path)) next.delete(r.path);
			else next.add(r.path);
			this.open.set(next);
			return;
		}
		void this.router.navigate([], {
			queryParams: { file: r.path },
			queryParamsHandling: 'merge',
			replaceUrl: true,
		});
	}
	allFiles(): void {
		void this.router.navigate([], { queryParams: { commit: null, file: null }, queryParamsHandling: 'merge' });
	}

	/* the changes */
	readonly whole = signal(false);
	readonly showAll = signal(false);
	readonly diffQ = injectQuery(() => ({
		queryKey: [
			'pull-diff',
			this.ctx.projectId(),
			this.ctx.repoId(),
			this.pull().number,
			this.pull().headSha,
			this.commit(),
			this.chosen()?.path,
			this.whole(),
		],
		queryFn: () =>
			this.api.pullDiff(
				this.ctx.projectId() ?? '',
				this.ctx.repoId() ?? '',
				this.pull().number,
				// The read is on only while a file is chosen.
				(this.chosen() as PullFile).path,
				this.whole(),
				this.commit(),
			),
		enabled: !!this.chosen(),
	}));
	readonly diff = computed(() => {
		const a = this.diffQ.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly diffError = computed(() => {
		const a = this.diffQ.data();
		return a && a.state !== 'ok' ? a.message : 'The console API is not answering.';
	});
	readonly rowsAll = computed(() => {
		const d = this.diff();
		return d ? diffRows(d.lines, d.path) : [];
	});
	readonly folded = computed(() => !this.showAll() && this.rowsAll().length > FOLD_AT);
	readonly drawn = computed(() => (this.folded() ? this.rowsAll().slice(0, FOLD_AT) : this.rowsAll()));

	/* viewed ticks, kept per person in this browser for the pull request's newest commit */
	private readonly viewedKey = computed(
		() => `rc-pr-viewed:${this.ctx.repoId()}:${this.pull().number}:${this.pull().headSha}`,
	);
	readonly viewed = computed<ReadonlySet<string>>(() => {
		this.viewedTick();
		try {
			return new Set(JSON.parse(localStorage.getItem(this.viewedKey()) ?? '[]') as string[]);
		} catch {
			return new Set();
		}
	});
	private readonly viewedTick = signal(0);
	toggleViewed(path: string): void {
		const next = new Set(this.viewed());
		if (next.has(path)) next.delete(path);
		else next.add(path);
		try {
			localStorage.setItem(this.viewedKey(), JSON.stringify([...next]));
		} catch {
			// Storage refused (a private window): the tick lasts until the page is left.
		}
		this.viewedTick.update((n) => n + 1);
	}

	/* keys */
	private readonly findBox = viewChild<ElementRef<HTMLInputElement>>('find');
	private readonly code = viewChild(CodeDiff);
	private change = -1;
	key(e: KeyboardEvent): void {
		const target = e.target as HTMLElement | null;
		if (e.metaKey || e.ctrlKey || e.altKey || target?.closest('input, textarea, select, [role="dialog"]')) return;
		if (e.key === '/') {
			e.preventDefault();
			this.findBox()?.nativeElement.focus();
		} else if (e.key === 'j' || e.key === 'k') this.step(e.key === 'j' ? 1 : -1);
		else if (e.key === 'n' || e.key === 'p') this.jump(e.key === 'n' ? 1 : -1);
	}
	/** The next or previous file of the tree as it is shown. */
	step(by: 1 | -1): void {
		const list = this.ordered();
		const at = list.findIndex((f) => f.path === this.chosen()?.path);
		const next = list[Math.min(list.length - 1, Math.max(0, at + by))];
		this.change = -1;
		if (next) this.pick({ path: next.path, folder: false } as FileRow);
	}
	/** The next or previous change of the open file, scrolled to the top of the code. */
	jump(by: 1 | -1): void {
		const starts = changeStarts(this.drawn());
		if (!starts.length) return;
		this.change = Math.min(starts.length - 1, Math.max(0, this.change + by));
		this.code()
			?.host.nativeElement.querySelector(`[data-i="${starts[this.change]}"]`)
			?.scrollIntoView({ block: 'start' });
	}
}
