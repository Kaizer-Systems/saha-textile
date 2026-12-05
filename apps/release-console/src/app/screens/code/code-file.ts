import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	afterRenderEffect,
	computed,
	effect,
	inject,
	input,
	signal,
} from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { CodeChange } from './code-change';
import { save } from './code-home';
import { CodeMarkdown } from './code-markdown';
import { CodeNav } from './code-nav';
import { CodeSwitcher } from './code-switcher';
import { CodeTree } from './code-tree';
import {
	CODE_BOX,
	CODE_LINE,
	CODE_NUM,
	blameLines,
	checkMark,
	crumbsOf,
	fileLines,
	linesFragment,
	sizeSaid,
	toneText,
} from './code-view';
import { ConsoleApi } from '../../data/console-api';
import { KitDialog } from '../../kit/dialog';
import { KitIconDirective } from '../../kit/ic';
import { KitBanner, KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { when } from '../../pages/format-time';
import { Loading } from '../../shared/loading';
import { fileRows } from '../pulls/pull-view';

import type { PullFile, RepoInfo } from '@saha-textile/release-console-contracts';

/**
 * A file on a ref (brief 7Hu1SuB3A8qiJzeDwvFZLR, C5–C6), in the kit: the branch's tree in its own card on the left
 * (the Coverage screen's rows; on the phone behind Files ▾), the path with ⧉, the file's last commit and its History,
 * then Code, Blame (custom C8) or a Markdown file's Preview as switch chips, the code in the kit's log look, with Raw,
 * copy, Download, ✎ Edit and ⋯ (Delete, Copy permalink, View on GitHub). Line numbers mark lines in the address.
 */
@Component({
	selector: 'rc-code-file',
	imports: [
		KitIconDirective,
		KitPanel,
		KitBanner,
		KitDialog,
		Loading,
		CodeSwitcher,
		CodeMarkdown,
		CodeChange,
		CodeTree,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents', '(document:keydown)': 'key($event)' },
	template: `
		<div
			class="row"
			style="flex-wrap: wrap"
		>
			<button
				type="button"
				class="btn"
				[attr.aria-expanded]="treeShown()"
				(click)="treeShown.set(!treeShown())"
			>
				Files ▾
			</button>
			<rc-code-switcher
				[current]="ref()"
				(picked)="nav.at($event, nav.path(), 'blob')"
				(viewAll)="nav.open($event)"
			/>
			<span
				class="mono"
				style="font-size: 12px"
			>
				<a
					class="tc"
					href=""
					(click)="$event.preventDefault(); nav.at(ref(), '', 'tree')"
				>
					{{ info().name }}
				</a>
				@for (c of crumbs(); track c.path; let last = $last) {
					/
					@if (last) {
						<b>{{ c.name }}</b>
					} @else {
						<a
							class="tc"
							href=""
							(click)="$event.preventDefault(); nav.at(ref(), c.path, 'tree')"
						>
							{{ c.name }}
						</a>
					}
				}
			</span>
			<button
				type="button"
				class="btn"
				aria-label="Copy the path"
				[attr.data-tip]="copied() === 'path' ? 'Copied' : 'Copy the path'"
				(click)="copy(nav.path(), 'path')"
			>
				<i
					class="ic s"
					[rcIc]="copied() === 'path' ? 'tabler/check' : 'tabler/copy'"
				></i>
			</button>
			<span class="grow"></span>
			<span
				class="srch"
				role="button"
				tabindex="0"
				aria-label="Go to file"
				aria-haspopup="dialog"
				aria-keyshortcuts="t"
				(click)="nav.finding.set(true)"
				(keydown.enter)="nav.finding.set(true)"
			>
				<i
					class="ic s mute"
					rcIc="tabler/file-search"
				></i>
				Go to file
				<kbd>t</kbd>
			</span>
		</div>
		<div
			[class]="treeShown() && !vp.phone() ? 'g12' : ''"
			[style.display]="vp.phone() || !treeShown() ? 'contents' : null"
		>
			@if (treeShown()) {
				<rc-k-panel
					title="Files"
					icon="tabler/folder-open"
				>
					<div class="fld">
						<input
							class="in"
							aria-label="Find a file in the tree"
							placeholder="Find a file"
							[value]="findText()"
							(input)="findText.set($any($event.target).value)"
						/>
					</div>
					<rc-code-tree
						label="Files of this branch"
						[rows]="rows()"
						[selected]="nav.path()"
						(picked)="pickRow($event.path, $event.folder)"
					/>
				</rc-k-panel>
			}
			<div [style]="column()">
				@if (q.isPending()) {
					<rc-loading what="Reading the file…" />
				} @else if (file(); as f) {
					@if (f.last; as l) {
						<rc-k-panel
							title="Last commit"
							icon="tabler/git-commit"
						>
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								<span class="t">
									<b>{{ l.author }}</b>
									&ngsp;
									<a
										class="tc"
										href=""
										(click)="$event.preventDefault(); nav.open('commits', { sha: l.sha })"
									>
										{{ l.headline }}
									</a>
									@if (mark(l.checks); as m) {
										&ngsp;
										<span [class]="tone(m.tone)">{{ m.text }}</span>
									}
								</span>
								<span class="grow"></span>
								<span
									class="mono m"
									style="font-size: 12px"
								>
									{{ l.sha.slice(0, 7) }} · {{ when(l.date) }}
								</span>
								<button
									type="button"
									class="btn"
									(click)="nav.open('commits', { ref: ref(), path: nav.path() })"
								>
									⟲ History
								</button>
							</div>
						</rc-k-panel>
					}
					<rc-k-panel
						title="File"
						icon="tabler/file-code"
					>
						@for (v of views(); track v.key) {
							<span
								k-ch
								role="tab"
								tabindex="0"
								[class]="v.key === shown() ? 'chipg c' : 'chipg m'"
								[attr.aria-selected]="v.key === shown()"
								(click)="nav.go({ view: v.key === 'code' ? null : v.key })"
								(keydown.enter)="nav.go({ view: v.key === 'code' ? null : v.key })"
							>
								{{ v.label }}
							</span>
						}
						<div
							class="row"
							style="flex-wrap: wrap"
						>
							<span
								class="mono m"
								style="font-size: 12px"
							>
								{{ f.lines !== null ? count(f.lines) + (f.lines === 1 ? ' line · ' : ' lines · ') : ''
								}}{{ size(f.size) }}
							</span>
							<span class="grow"></span>
							<button
								type="button"
								class="btn"
								(click)="raw()"
							>
								Raw
							</button>
							@if (f.text !== null) {
								<button
									type="button"
									class="btn"
									aria-label="Copy the file"
									[attr.data-tip]="copied() === 'raw' ? 'Copied' : 'Copy the file'"
									(click)="copy(f.text, 'raw')"
								>
									<i
										class="ic s"
										[rcIc]="copied() === 'raw' ? 'tabler/check' : 'tabler/copy'"
									></i>
								</button>
							}
							<button
								type="button"
								class="btn"
								aria-label="Download the file"
								data-tip="Download"
								(click)="download()"
							>
								<i
									class="ic s"
									rcIc="tabler/download"
								></i>
							</button>
							@if (f.kind === 'text') {
								<button
									type="button"
									class="btn"
									aria-label="Edit this file"
									data-tip="Edit"
									(click)="nav.go({ type: 'edit', view: null })"
								>
									✎
								</button>
							}
							<button
								type="button"
								class="btn"
								aria-label="More"
								aria-haspopup="menu"
								title="More"
								[attr.aria-expanded]="more()"
								(click)="more.set(!more())"
							>
								⋯
							</button>
						</div>
						@if (f.kind === 'image') {
							@if (picture(); as src) {
								<img
									style="max-width: 100%; justify-self: center"
									[src]="src"
									[alt]="nav.path()"
								/>
							} @else {
								<rc-loading what="Reading the picture…" />
							}
						} @else if (f.kind !== 'text') {
							<div
								class="t m"
								style="font-size: 13px"
							>
								{{
									f.kind === 'big'
										? 'This file is too big to show (' + size(f.size) + ').'
										: 'A binary file (' + size(f.size) + ').'
								}}
								Raw and Download have it.
							</div>
						} @else if (shown() === 'preview' && f.html) {
							<rc-code-markdown
								[html]="f.html"
								[repoUrl]="info().url"
								[ref]="ref()"
							/>
						} @else if (shown() === 'blame') {
							@if (bq.isPending()) {
								<rc-loading what="Reading who wrote each line…" />
							} @else if (blamed(); as b) {
								<div
									class="xlog"
									role="table"
									aria-label="Blame"
									[style]="box"
								>
									@for (l of b; track $index) {
										<div
											role="row"
											[class]="isMarked($index + 1) ? 'w' : ''"
											[style]="line"
											[attr.data-line]="$index + 1"
										>
											<span
												class="lv-i"
												[style]="who"
												[attr.title]="l.run ? l.run.headline + ' · ' + l.run.author : ''"
												(click)="l.run && nav.open('commits', { sha: l.run.sha })"
											>
												@if (l.first && l.run) {
													@if (l.run.previous; as was) {
														<a
															class="k1"
															href=""
															aria-label="The file before this change"
															data-tip="The file before this change"
															(click)="
																$event.preventDefault();
																$event.stopPropagation();
																before(was)
															"
															[textContent]="'⟲ '"
														></a>
													}
													<span
														[textContent]="when(l.run.date) + ' · ' + l.run.headline"
													></span>
												}
											</span>
											<span
												class="lv-i"
												[style]="num"
												(click)="markLine($index + 1, $event)"
												[textContent]="$index + 1"
											></span>
											<span [innerHTML]="l.html"></span>
										</div>
									}
								</div>
							} @else {
								<div
									class="t tr"
									style="font-size: 13px"
								>
									{{ blameError() }}
								</div>
							}
						} @else {
							<div
								class="xlog"
								role="table"
								aria-label="Code"
								[style]="box"
							>
								@for (l of lines(); track $index) {
									<div
										role="row"
										[class]="isMarked($index + 1) ? 'w' : ''"
										[style]="line"
										[attr.data-line]="$index + 1"
									>
										<span
											class="lv-i"
											[style]="num"
											(click)="markLine($index + 1, $event)"
											[textContent]="$index + 1"
										></span>
										<span [innerHTML]="l.html"></span>
									</div>
								}
							</div>
						}
					</rc-k-panel>
				} @else {
					<rc-k-banner tone="r">{{ fileError() }}</rc-k-banner>
				}
			</div>
		</div>
		@if (more() && file(); as f) {
			<div
				class="xov"
				(click)="more.set(false)"
				(keydown.escape)="more.set(false)"
			>
				<div
					class="xpal"
					role="menu"
					aria-label="More"
					(click)="$event.stopPropagation()"
				>
					<div class="grp">This file</div>
					<div
						class="it"
						role="menuitem"
						tabindex="0"
						(click)="permalink()"
						(keydown.enter)="permalink()"
					>
						<i
							class="ic s"
							rcIc="tabler/link"
						></i>
						<span>
							Copy permalink
							<span class="tm">
								· {{ copied() === 'link' ? 'Copied' : 'this file at ' + f.sha.slice(0, 7) }}
							</span>
						</span>
						<kbd>y</kbd>
					</div>
					<a
						class="it"
						role="menuitem"
						target="_blank"
						rel="noopener"
						[href]="info().url + '/blob/' + ref() + '/' + nav.path()"
					>
						<i
							class="ic s"
							rcIc="tabler/brand-github"
						></i>
						<span>View on GitHub</span>
						<kbd>↗</kbd>
					</a>
					<div
						class="it"
						role="menuitem"
						tabindex="0"
						(click)="deleting.set(true); more.set(false)"
						(keydown.enter)="deleting.set(true); more.set(false)"
					>
						<i
							class="ic s"
							rcIc="tabler/trash"
						></i>
						<span>
							<span class="tr">Delete file</span>
							<span class="tm">&ngsp;· a commit, with your PIN</span>
						</span>
						<kbd>↵</kbd>
					</div>
				</div>
			</div>
		}
		@if (jumping()) {
			<rc-k-dialog
				title="Jump to line"
				(closed)="jumping.set(false)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); jump()"
				>
					<div class="fld">
						<label>Line (1 to {{ file()?.lines }})</label>
						<input
							class="in"
							type="number"
							min="1"
							autofocus
							aria-label="Line"
							[max]="file()?.lines"
							[value]="jumpTo()"
							(input)="jumpTo.set($any($event.target).value)"
						/>
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="jumping.set(false)"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn p"
						>
							Go
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
		@if (deleting()) {
			<rc-code-change
				title="Delete this file"
				submit="Delete file"
				[danger]="true"
				[ready]="!!message().trim()"
				[run]="deleteRun"
				(closed)="deleting.set(false)"
				(finished)="deleted()"
			>
				<div class="t">
					<b>{{ nav.path() }}</b>
					on
					<b>{{ ref() }}</b>
				</div>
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
					<label>New branch for this change (empty: straight onto {{ ref() }})</label>
					<input
						class="in"
						aria-label="New branch for this change"
						[value]="branchFor()"
						(input)="branchFor.set($any($event.target).value)"
					/>
				</div>
			</rc-code-change>
		}
	`,
})
export class CodeFileView {
	private readonly api = inject(ConsoleApi);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	protected readonly nav = inject(CodeNav);
	protected readonly vp = inject(Viewport);
	readonly info = input.required<RepoInfo>();
	readonly ref = input.required<string>();
	/** Who is signed in, for a change's branch name. */
	readonly viewer = input('');
	protected readonly when = when;
	protected readonly mark = checkMark;
	protected readonly tone = toneText;
	protected readonly size = sizeSaid;
	protected readonly count = (n: number) => n.toLocaleString('en-IN');
	protected readonly box = CODE_BOX;
	protected readonly line = CODE_LINE;
	protected readonly num = `${CODE_NUM}; cursor: pointer`;
	/** Blame's commit column: the run's date and headline on its first line, cut to the column. */
	protected readonly who =
		'display: inline-block; width: 34ch; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; margin-right: 12px; cursor: pointer';
	readonly crumbs = computed(() => crumbsOf(this.nav.path()));
	/** The tree opens beside the file on a desktop; on the phone it waits behind Files ▾. */
	readonly treeShown = signal(!this.vp.phone());
	/** The file's column beside the tree: the page's own gap between its cards. */
	readonly column = computed(() =>
		this.vp.phone() ? 'display: contents' : 'display: grid; gap: 16px; align-content: start; min-width: 0',
	);
	readonly findText = signal('');
	readonly opened = signal(new Set<string>());
	readonly copied = signal('');
	readonly more = signal(false);
	readonly deleting = signal(false);
	readonly message = signal('');
	readonly branchFor = signal('');
	/** Jump to line (l), asked in the console's own box. */
	readonly jumping = signal(false);
	readonly jumpTo = signal('');
	/** The first line of a range being marked (shift-click marks to the next one). */
	private anchor: number | null = null;

	protected readonly q = injectQuery(() => ({
		queryKey: ['code-file', this.nav.p(), this.nav.r(), this.ref(), this.nav.path()],
		queryFn: () => this.api.codeFile(this.nav.p(), this.nav.r(), this.ref(), this.nav.path()),
	}));
	readonly file = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly fileError = computed(() => {
		const a = this.q.data();
		return a && a.state !== 'ok' ? a.message : 'The file could not be read.';
	});
	protected readonly pq = injectQuery(() => ({
		queryKey: ['code-paths', this.nav.p(), this.nav.r(), this.ref()],
		queryFn: () => this.api.codePaths(this.nav.p(), this.nav.r(), this.ref()),
	}));
	/** Blame's ⟲: the file's blame on the commit before this run's, under the path it had there. */
	before(was: { sha: string; path: string }): void {
		this.nav.go({ ref: was.sha, path: was.path, view: 'blame' });
	}
	/** The tree: the folders on the way to the file open, and any the person opened. */
	readonly rows = computed(() => {
		const a = this.pq.data();
		const paths = a?.state === 'ok' ? a.data.paths : [];
		const files: PullFile[] = paths.map((path) => ({
			path,
			previous: null,
			status: 'modified',
			additions: 0,
			deletions: 0,
			binary: false,
		}));
		const open = new Set(this.opened());
		for (const c of crumbsOf(this.nav.path()).slice(0, -1)) open.add(c.path);
		return fileRows(files, open, this.findText());
	});
	readonly views = computed(() => [
		...(this.file()?.html ? [{ key: 'preview', label: 'Preview' }] : []),
		{ key: 'code', label: 'Code' },
		{ key: 'blame', label: 'Blame' },
	]);
	/** A Markdown file opens as Preview, others as Code, unless the address says otherwise. */
	readonly shown = computed(() => this.nav.view() || (this.file()?.html ? 'preview' : 'code'));
	readonly lines = computed(() => {
		const f = this.file();
		return f?.text !== null && f?.text !== undefined ? fileLines(f.text, f.path) : [];
	});
	protected readonly bq = injectQuery(() => ({
		queryKey: ['code-blame', this.nav.p(), this.nav.r(), this.ref(), this.nav.path()],
		queryFn: () => this.api.codeBlame(this.nav.p(), this.nav.r(), this.ref(), this.nav.path()),
		enabled: this.shown() === 'blame',
	}));
	readonly blamed = computed(() => {
		const a = this.bq.data();
		return a?.state === 'ok' ? blameLines(a.data.lines, a.data.runs, a.data.path) : null;
	});
	readonly blameError = computed(() => {
		const a = this.bq.data();
		return a && a.state !== 'ok' ? a.message : 'The blame could not be read.';
	});
	readonly picture = signal<string | null>(null);

	constructor() {
		// A picture is read with the session, then shown from the browser's own copy.
		effect(() => {
			const f = this.file();
			if (f?.kind !== 'image') return;
			void this.api.codeRaw(this.nav.p(), this.nav.r(), this.ref(), f.path).then(
				(blob) => this.picture.set(URL.createObjectURL(blob)),
				() => this.picture.set(null),
			);
		});
		inject(DestroyRef).onDestroy(() => {
			const src = this.picture();
			if (src) URL.revokeObjectURL(src);
		});
		// The marked lines come into view once drawn.
		afterRenderEffect(() => {
			const at = this.nav.lines();
			this.lines();
			if (at)
				this.host.nativeElement.querySelector(`[data-line="${at.start}"]`)?.scrollIntoView({ block: 'center' });
		});
	}

	isMarked(n: number): boolean {
		const at = this.nav.lines();
		return !!at && n >= at.start && n <= at.end;
	}
	/** A line number marks its line; shift with a second one marks the lines between. */
	markLine(n: number, e: MouseEvent): void {
		const start = e.shiftKey && this.anchor !== null ? this.anchor : n;
		if (!e.shiftKey) this.anchor = n;
		this.nav.go({}, linesFragment(Math.min(start, n), Math.max(start, n)));
	}
	pickRow(path: string, folder: boolean): void {
		if (!folder) {
			this.nav.at(this.ref(), path, 'blob');
			return;
		}
		const next = new Set(this.opened());
		if (next.has(path)) next.delete(path);
		else next.add(path);
		this.opened.set(next);
	}
	copy(text: string, what: string): void {
		const done = () => {
			this.copied.set(what);
			setTimeout(() => this.copied.set(''), 1500);
		};
		if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(done, () => undefined);
	}
	/** Copy permalink: this file at its commit, with the marked lines. */
	permalink(): void {
		const f = this.file();
		if (!f) return;
		const at = this.nav.lines();
		this.copy(this.nav.link({ ref: f.sha }, at ? linesFragment(at.start, at.end) : null), 'link');
	}
	async raw(): Promise<void> {
		const blob = await this.api.codeRaw(this.nav.p(), this.nav.r(), this.ref(), this.nav.path());
		window.open(URL.createObjectURL(blob), '_blank', 'noopener');
	}
	async download(): Promise<void> {
		const blob = await this.api.codeRaw(this.nav.p(), this.nav.r(), this.ref(), this.nav.path());
		save(blob, this.nav.path().slice(this.nav.path().lastIndexOf('/') + 1));
	}
	readonly deleteRun = (pin: string) =>
		this.api.codeChange(this.nav.p(), this.nav.r(), 'commit', {
			pin,
			branch: this.ref(),
			message: this.message().trim(),
			changes: [{ path: this.nav.path(), content: null }],
			newBranch: this.branchFor().trim(),
			pull: true,
		});
	jump(): void {
		const n = Number(this.jumpTo());
		const last = this.file()?.lines ?? 0;
		this.jumping.set(false);
		if (Number.isInteger(n) && n > 0 && n <= last) this.nav.go({}, linesFragment(n, n));
	}
	deleted(): void {
		this.deleting.set(false);
		this.nav.at(
			this.branchFor().trim() || this.ref(),
			crumbsOf(this.nav.path()).slice(-2, -1)[0]?.path ?? '',
			'tree',
		);
	}

	/** GitHub's keys on a file: b Blame, y the permalink in the address, l jump to a line. */
	key(e: KeyboardEvent): void {
		const target = e.target as HTMLElement | null;
		if (e.metaKey || e.ctrlKey || e.altKey || target?.closest('input, textarea, select, [contenteditable]')) return;
		const f = this.file();
		if (!f) return;
		if (e.key === 'b') this.nav.go({ view: this.shown() === 'blame' ? null : 'blame' });
		else if (e.key === 'y') {
			const at = this.nav.lines();
			this.nav.go({ ref: f.sha }, at ? linesFragment(at.start, at.end) : null);
		} else if (e.key === 'l' && f.lines) {
			e.preventDefault();
			this.jumpTo.set('');
			this.jumping.set(true);
		}
	}
}
