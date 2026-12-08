import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { injectInfiniteQuery, injectQuery } from '@tanstack/angular-query-experimental';

import { CodeNav } from './code-nav';
import { CodeSwitcher } from './code-switcher';
import { CODE_BOX, CODE_LINE, CODE_NUM, activityWords, fileLines, markWords } from './code-view';
import { ConsoleApi } from '../../data/console-api';
import { type KitBlock, KitBlocks } from '../../kit/blocks';
import { KitIconDirective } from '../../kit/ic';
import { KitBanner, KitPanel } from '../../kit/panel';
import { when } from '../../pages/format-time';
import { Loading } from '../../shared/loading';

import type { CodeActivity, VendorAnswer } from '@saha-textile/release-console-contracts';

/**
 * Search this repository (brief 7Hu1SuB3A8qiJzeDwvFZLR, C11): the words in any case, on any branch or tag, searched
 * with git on the console's copy; one code box in the kit's log look, each file an amber row with its link, its
 * matching lines under it with the words marked, a line opening the file there.
 */
@Component({
	selector: 'rc-code-search',
	imports: [KitIconDirective, KitBlocks, KitBanner, KitPanel, Loading, CodeSwitcher],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<form
			class="row"
			style="flex-wrap: wrap"
			role="search"
			(submit)="$event.preventDefault(); nav.go({ q: typed().trim() || null })"
		>
			<span
				class="srch"
				style="flex: 1"
			>
				<i
					class="ic s mute"
					rcIc="tabler/search"
				></i>
				<input
					type="search"
					aria-label="Search this repository"
					placeholder="Search this repository"
					style="flex: 1; min-width: 0; outline: none"
					[value]="typed()"
					(input)="typed.set($any($event.target).value)"
				/>
			</span>
			<button
				type="submit"
				class="btn p"
			>
				Search
			</button>
			<rc-code-switcher
				[current]="ref()"
				[canCreate]="false"
				(picked)="nav.go({ ref: $event })"
				(viewAll)="nav.open($event)"
			/>
		</form>
		@if (!nav.param('q')) {
			<rc-k-banner>Type what to look for: every text file on {{ ref() }} is searched, in any case.</rc-k-banner>
		} @else if (q.isPending()) {
			<rc-loading what="Searching the repository…" />
		} @else if (found(); as f) {
			@if (f.files.length) {
				<rc-k-panel
					icon="tabler/search"
					[title]="said(f)"
				>
					<div
						class="xlog"
						role="table"
						aria-label="Matches"
						[style]="box"
					>
						@for (file of f.files; track file.path) {
							<div
								class="w"
								role="row"
								[style]="line"
							>
								<a
									class="k1"
									href=""
									(click)="$event.preventDefault(); nav.at(ref(), file.path, 'blob')"
									[textContent]="file.path"
								></a>
							</div>
							@for (l of lines(file.path, file.lines); track l.n) {
								<div
									role="row"
									tabindex="0"
									[style]="line + '; cursor: pointer'"
									(click)="nav.at(ref(), file.path, 'blob', 'L' + l.n)"
									(keydown.enter)="nav.at(ref(), file.path, 'blob', 'L' + l.n)"
								>
									<span
										class="lv-i"
										[style]="num"
										[textContent]="l.n"
									></span>
									<span [innerHTML]="l.html"></span>
								</div>
							}
						}
					</div>
				</rc-k-panel>
			} @else {
				<rc-k-blocks
					icon="tabler/search"
					[blocks]="nothing()"
				/>
			}
		} @else {
			<rc-k-banner tone="r">{{ error() }}</rc-k-banner>
		}
	`,
})
export class CodeSearchTab {
	private readonly api = inject(ConsoleApi);
	protected readonly nav = inject(CodeNav);
	readonly ref = input.required<string>();
	protected readonly count = (n: number) => n.toLocaleString('en-IN');
	readonly typed = signal(this.nav.param('q'));
	protected readonly q = injectQuery(() => ({
		queryKey: ['code-search', this.nav.p(), this.nav.r(), this.ref(), this.nav.param('q')],
		queryFn: () => this.api.codeSearch(this.nav.p(), this.nav.r(), this.ref(), this.nav.param('q')),
		enabled: !!this.nav.param('q'),
	}));
	readonly found = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly error = computed(() => {
		const a = this.q.data();
		return a && a.state !== 'ok' ? a.message : 'The repository could not be searched.';
	});
	protected readonly box = CODE_BOX;
	protected readonly line = CODE_LINE;
	protected readonly num = CODE_NUM;
	/** How many matches in how many files, the card's title. */
	said(f: { total: number; files: unknown[]; cut: boolean }): string {
		const m = `${this.count(f.total)} ${f.total === 1 ? 'match' : 'matches'}`;
		const n = `${f.files.length} ${f.files.length === 1 ? 'file' : 'files'}`;
		return `${m} in ${n}${f.cut ? ' · the first 500 shown' : ''}`;
	}
	/** Nothing matched: the kit's empty state. */
	readonly nothing = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: '0 matches',
			icon: 'tabler/search',
			empty: { title: `Nothing on ${this.ref()} matches “${this.nav.param('q')}”.` },
		},
	]);
	/** Each matching line coloured by its file's type, keeping its own number, with the words marked. */
	lines(path: string, found: Array<{ n: number; text: string }>) {
		// The closing newline keeps a last empty line: fileLines drops one trailing newline.
		const drawn = fileLines(found.map((l) => l.text).join('\n') + '\n', path);
		const words = this.nav.param('q');
		return drawn.map((d, i) => ({ n: (found[i] as { n: number }).n, html: markWords(d.html, words) }));
	}
}

/**
 * Activity (brief 7Hu1SuB3A8qiJzeDwvFZLR, C13): every push, force push, branch made or deleted and merge, newest
 * first, by branch, person and kind (kit fields), 30 at a time, in a kit card with its table. Force pushes are amber.
 */
@Component({
	selector: 'rc-code-activity',
	imports: [KitBlocks, Loading],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="row"
			style="flex-wrap: wrap; align-items: end"
		>
			<div class="fld">
				<label>Branch</label>
				<input
					class="in"
					aria-label="Activity on this branch"
					placeholder="any"
					[value]="nav.param('branch')"
					(change)="nav.go({ branch: $any($event.target).value.trim() || null })"
				/>
			</div>
			<div class="fld">
				<label>Person</label>
				<input
					class="in"
					aria-label="Activity by this GitHub user"
					placeholder="anyone"
					[value]="nav.param('actor')"
					(change)="nav.go({ actor: $any($event.target).value.trim() || null })"
				/>
			</div>
			<div class="fld">
				<label>Kind</label>
				<select
					class="in"
					aria-label="Kind of activity"
					[value]="nav.param('kind')"
					(change)="nav.go({ kind: $any($event.target).value || null })"
				>
					@for (k of kinds; track k.value) {
						<option [value]="k.value">{{ k.label }}</option>
					}
				</select>
			</div>
		</div>
		@if (q.isPending()) {
			<rc-loading what="Reading the activity from GitHub…" />
		} @else {
			<rc-k-blocks
				icon="tabler/activity"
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
						{{ q.isFetchingNextPage() ? 'Reading…' : 'Older activity' }}
					</button>
				</div>
			}
		}
	`,
})
export class CodeActivityTab {
	private readonly api = inject(ConsoleApi);
	protected readonly nav = inject(CodeNav);
	protected readonly when = when;
	protected readonly words = activityWords;
	protected readonly kinds = [
		{ value: '', label: 'Every kind' },
		{ value: 'push', label: 'Pushes' },
		{ value: 'force_push', label: 'Force pushes' },
		{ value: 'branch_creation', label: 'Branches made' },
		{ value: 'branch_deletion', label: 'Branches deleted' },
		{ value: 'pr_merge', label: 'Merges' },
	];
	readonly q = injectInfiniteQuery(() => {
		const filters = { ref: this.nav.param('branch'), actor: this.nav.param('actor'), kind: this.nav.param('kind') };
		return {
			queryKey: ['code-activity', this.nav.p(), this.nav.r(), filters],
			queryFn: ({ pageParam }: { pageParam: string }) =>
				this.api.codeActivity(this.nav.p(), this.nav.r(), { ...filters, after: pageParam }),
			initialPageParam: '',
			getNextPageParam: (last: VendorAnswer<CodeActivity>) =>
				last.state === 'ok' && last.data.next ? last.data.next : undefined,
		};
	});
	readonly rows = computed(() => (this.q.data()?.pages ?? []).flatMap((a) => (a.state === 'ok' ? a.data.rows : [])));
	/** A branch made has no commit before (GitHub sends zeros). */
	made(before: string): boolean {
		return !before || /^0+$/.test(before);
	}
	readonly error = computed(() => {
		const bad = (this.q.data()?.pages ?? []).find((a) => a.state !== 'ok');
		return bad ? bad.message : '';
	});
	/** The activity as a kit card with its table; a force push's kind is amber. */
	readonly blocks = computed<KitBlock[]>(() => [
		{
			k: 'card',
			title: `Activity · ${this.rows().length}`,
			icon: 'tabler/activity',
			wide: true,
			items: [
				{
					k: 'table',
					head: ['Branch', 'What', 'Who', 'Commits', 'When'],
					empty: this.error() || 'No activity matches.',
					rows: this.rows().map((row, n) => ({
						id: String(n),
						cells: [
							{ t: row.ref },
							{ t: this.words(row.kind), pill: row.kind === 'force_push' ? 'a' : 'c' },
							{ t: row.actor },
							{
								t: `${this.made(row.before) ? '' : `${row.before.slice(0, 7)} → `}${row.after.slice(0, 7)}`,
							},
							{ t: when(row.at) },
						],
					})),
				},
			],
		},
	]);
}
