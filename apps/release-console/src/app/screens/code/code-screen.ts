import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal } from '@angular/core';

import { injectQuery, injectQueryClient } from '@tanstack/angular-query-experimental';

import { CodeBranches } from './code-branches';
import { CodeChange } from './code-change';
import { CodeCompare } from './code-compare';
import { CodeEdit } from './code-edit';
import { CodeFileView } from './code-file';
import { CodeFinder } from './code-finder';
import { CodeCommit, CodeHistoryTab } from './code-history';
import { CodeHome } from './code-home';
import { CodeActivityTab, CodeSearchTab } from './code-more';
import { CodeNav } from './code-nav';
import { CodeReleasesTab, CodeTagsTab } from './code-releases';
import { CODE_TAB_LABELS, SHOWN_TABS } from './code-view';
import { ConsoleApi } from '../../data/console-api';
import { type KitBlock, KitBlocks } from '../../kit/blocks';
import { KitIconDirective } from '../../kit/ic';
import { usePageNote } from '../../kit/page-action';
import { Viewport } from '../../kit/viewport';
import { Loading } from '../../shared/loading';

type Change = 'watch' | 'star' | 'fork';

/**
 * Ship › Code › Code (brief 7Hu1SuB3A8qiJzeDwvFZLR, Part C, approved 24 Nov 2026): GitHub's repository pages in the
 * console, in the kit. The repository's name and visibility stand by the title; a row holds GitHub's pages as the
 * kit's tabs (Q5 B; chips on the phone), Search, Watch ▾, Fork ▾ and Star (menus as the kit's palette). Keys as
 * GitHub's: t Go to file, w the branch switcher, s or / Search.
 */
@Component({
	selector: 'rc-code-screen',
	imports: [
		KitIconDirective,
		KitBlocks,
		Loading,
		CodeChange,
		CodeHome,
		CodeFileView,
		CodeEdit,
		CodeFinder,
		CodeHistoryTab,
		CodeCommit,
		CodeBranches,
		CodeTagsTab,
		CodeReleasesTab,
		CodeCompare,
		CodeSearchTab,
		CodeActivityTab,
	],
	providers: [CodeNav],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents', '(document:keydown)': 'key($event)' },
	template: `
		@if (q.isPending()) {
			<rc-loading what="Reading the repository from GitHub…" />
		} @else if (info(); as i) {
			@if (vp.phone()) {
				<div
					class="mono m"
					style="font-size: 12px"
				>
					{{ i.owner }} / {{ i.name }} · {{ visibility(i.visibility) }}
				</div>
				<div
					class="row"
					style="gap: 6px; flex-wrap: wrap"
					role="tablist"
					aria-label="Repository"
				>
					@for (t of tabs; track t) {
						<span
							role="tab"
							tabindex="0"
							[class]="t === nav.tab() ? 'chipg c' : 'chipg m'"
							[style]="t === nav.tab() ? onChip : ''"
							[attr.aria-selected]="t === nav.tab()"
							(click)="nav.open(t)"
							(keydown.enter)="nav.open(t)"
						>
							{{ labels[t] }}
							@if (tabCount(t); as n) {
								· {{ count(n) }}
							}
						</span>
					}
				</div>
			}
			<div
				class="row"
				style="flex-wrap: wrap"
			>
				@if (!vp.phone()) {
					<span
						class="tabsr"
						role="tablist"
						aria-label="Repository"
					>
						@for (t of tabs; track t) {
							<span
								role="tab"
								tabindex="0"
								[class.on]="t === nav.tab()"
								[attr.aria-selected]="t === nav.tab()"
								(click)="nav.open(t)"
								(keydown.enter)="nav.open(t)"
							>
								{{ labels[t] }}
								@if (tabCount(t); as n) {
									<i class="n">{{ count(n) }}</i>
								}
							</span>
						}
					</span>
					<span class="grow"></span>
				}
				<form
					role="search"
					class="srch"
					[style.flex]="vp.phone() ? '1 1 100%' : null"
					(submit)="$event.preventDefault(); search()"
				>
					<i
						class="ic s mute"
						rcIc="tabler/search"
					></i>
					<input
						type="search"
						aria-label="Search this repository"
						placeholder="Search code"
						aria-keyshortcuts="/"
						style="flex: 1; min-width: 0; outline: none"
						[value]="words()"
						(input)="words.set($any($event.target).value)"
					/>
					<kbd>/</kbd>
				</form>
				<button
					type="button"
					class="btn"
					aria-haspopup="menu"
					[attr.aria-expanded]="menu() === 'watch'"
					(click)="toggle('watch')"
				>
					<i
						class="ic s"
						rcIc="tabler/eye"
					></i>
					{{ i.watching === 'none' ? 'Watch' : i.watching === 'ignored' ? 'Ignoring' : 'Unwatch' }}
					<span class="mono m">{{ count(i.watchers) }}</span>
					▾
				</button>
				<button
					type="button"
					class="btn"
					aria-haspopup="menu"
					[attr.aria-expanded]="menu() === 'fork'"
					(click)="toggle('fork')"
				>
					<i
						class="ic s"
						rcIc="tabler/git-fork"
					></i>
					Fork
					<span class="mono m">{{ count(i.forks) }}</span>
					▾
				</button>
				<button
					type="button"
					class="btn"
					[attr.aria-pressed]="i.starred"
					(click)="ask('star', i.starred ? 'off' : 'on')"
				>
					<i
						class="ic s"
						[rcIc]="i.starred ? 'tabler/star-filled' : 'tabler/star'"
					></i>
					{{ i.starred ? 'Starred' : 'Star' }}
					<span class="mono m">{{ count(i.stars) }}</span>
				</button>
			</div>
			@switch (nav.tab()) {
				@case ('commits') {
					@if (nav.param('sha'); as sha) {
						<rc-code-commit [sha]="sha" />
					} @else {
						<rc-code-history [ref]="ref()" />
					}
				}
				@case ('branches') {
					<rc-code-branches />
				}
				@case ('tags') {
					<rc-code-tags [info]="i" />
				}
				@case ('releases') {
					<rc-code-releases [info]="i" />
				}
				@case ('compare') {
					<rc-code-compare [info]="i" />
				}
				@case ('activity') {
					<rc-code-activity />
				}
				@case ('search') {
					<rc-code-search [ref]="ref()" />
				}
				@default {
					@switch (mode()) {
						@case ('blob') {
							<rc-code-file
								[info]="i"
								[ref]="ref()"
								[viewer]="i.viewer"
							/>
						}
						@case ('tree') {
							<rc-code-home
								[info]="i"
								[ref]="ref()"
							/>
						}
						@default {
							<rc-code-edit
								[info]="i"
								[ref]="ref()"
								[viewer]="i.viewer"
								[mode]="editMode()"
							/>
						}
					}
				}
			}
			@if (menu(); as m) {
				<div
					class="xov"
					(click)="menu.set(null)"
					(keydown.escape)="menu.set(null)"
				>
					<div
						class="xpal"
						role="menu"
						[attr.aria-label]="m === 'watch' ? 'Watch' : 'Fork'"
						(click)="$event.stopPropagation()"
					>
						@if (m === 'watch') {
							<div class="grp">Notifications</div>
							@for (w of watchWays; track w.value) {
								<div
									class="it"
									role="menuitemradio"
									tabindex="0"
									[class.on]="i.watching === w.value"
									[attr.aria-checked]="i.watching === w.value"
									(click)="ask('watch', w.value)"
									(keydown.enter)="ask('watch', w.value)"
								>
									<i
										class="ic s"
										[rcIc]="w.icon"
									></i>
									<span>
										{{ w.label }}
										<span class="tm">&ngsp;· {{ w.sub }}</span>
									</span>
									<kbd>{{ i.watching === w.value ? '✓' : '↵' }}</kbd>
								</div>
							}
						} @else {
							<div class="grp">Fork</div>
							<div
								class="it"
								role="menuitem"
								tabindex="0"
								(click)="ask('fork', '')"
								(keydown.enter)="ask('fork', '')"
							>
								<i
									class="ic s"
									rcIc="tabler/plus"
								></i>
								<span>
									Create a new fork
									<span class="tm">&ngsp;· in the account this key signs in as ({{ i.viewer }})</span>
								</span>
								<kbd>↵</kbd>
							</div>
							<a
								class="it"
								role="menuitem"
								target="_blank"
								rel="noopener"
								[href]="i.url + '/forks'"
							>
								<i
									class="ic s"
									rcIc="tabler/git-fork"
								></i>
								<span>
									{{ count(i.forks) }} existing {{ i.forks === 1 ? 'fork' : 'forks' }}
									<span class="tm">&ngsp;· GitHub's list of forks</span>
								</span>
								<kbd>↗</kbd>
							</a>
						}
					</div>
				</div>
			}
			@if (nav.finding()) {
				<rc-code-finder [ref]="ref()" />
			}
			@if (asking(); as a) {
				<rc-code-change
					[title]="a.title"
					[submit]="a.submit"
					[run]="a.run"
					(closed)="asking.set(null)"
					(finished)="changed()"
				>
					<div class="t">{{ a.said }}</div>
					@if (a.kind === 'fork') {
						<div class="fld">
							<label>Name (empty keeps {{ i.name }})</label>
							<input
								class="in"
								aria-label="Name of the fork"
								[value]="forkName()"
								(input)="forkName.set($any($event.target).value)"
							/>
						</div>
						<div
							class="row"
							role="switch"
							tabindex="0"
							[attr.aria-checked]="forkDefaultOnly()"
							(click)="forkDefaultOnly.set(!forkDefaultOnly())"
							(keydown.enter)="forkDefaultOnly.set(!forkDefaultOnly())"
						>
							<span [class]="forkDefaultOnly() ? 'chipg c' : 'chipg m'">
								{{ forkDefaultOnly() ? 'on' : 'off' }}
							</span>
							<span class="t">Copy the {{ i.defaultBranch }} branch only</span>
						</div>
					}
				</rc-code-change>
			}
		} @else {
			<rc-k-blocks [blocks]="errorBlocks()" />
		}
	`,
})
export class CodeScreen {
	private readonly api = inject(ConsoleApi);
	private readonly queries = injectQueryClient();
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	protected readonly nav = inject(CodeNav);
	protected readonly vp = inject(Viewport);
	protected readonly tabs = SHOWN_TABS;
	/** The open tab's chip on the phone (the screen tabs' chip, as ScreenPage draws it). */
	protected readonly onChip =
		'background:linear-gradient(135deg,rgba(94,214,255,.25),rgba(155,123,255,.2));color:var(--t)';
	protected readonly labels = CODE_TAB_LABELS;
	protected readonly count = (n: number) => n.toLocaleString('en-IN');
	protected readonly watchWays = [
		{
			value: 'none' as const,
			label: 'Participating and @mentions',
			sub: 'only when you take part or are mentioned',
			icon: 'tabler/at',
		},
		{
			value: 'subscribed' as const,
			label: 'All activity',
			sub: 'every pull request, issue and release',
			icon: 'tabler/eye',
		},
		{ value: 'ignored' as const, label: 'Ignore', sub: 'never, not even when mentioned', icon: 'tabler/eye-off' },
	];
	readonly menu = signal<'watch' | 'fork' | null>(null);
	readonly words = signal(this.nav.param('q'));
	readonly forkName = signal('');
	readonly forkDefaultOnly = signal(true);
	readonly asking = signal<{
		kind: Change;
		title: string;
		submit: string;
		said: string;
		run: (pin: string) => ReturnType<ConsoleApi['codeChange']>;
	} | null>(null);

	protected readonly q = injectQuery(() => ({
		queryKey: ['code-repo', this.nav.p(), this.nav.r()],
		queryFn: () => this.api.codeRepo(this.nav.p(), this.nav.r()),
	}));
	readonly info = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly error = computed(() => {
		const a = this.q.data();
		return a && a.state !== 'ok' ? a.message : 'The repository could not be read.';
	});
	/** Why the repository could not be read, as the kit's red banner. */
	readonly errorBlocks = computed<KitBlock[]>(() => [{ k: 'banner', tone: 'r', t: this.error() }]);
	/** The ref shown: the address's, or the default branch. */
	readonly ref = computed(() => this.nav.ref() || this.info()?.defaultBranch || '');
	/** Files shows a folder, a file, or the editor (Edit, Create new file, Upload files). */
	readonly mode = computed(() => {
		const type = this.nav.param('type');
		return type === 'blob' ? 'blob' : type === 'edit' || type === 'new' || type === 'upload' ? 'edit' : 'tree';
	});
	readonly editMode = computed(() => this.nav.param('type') as 'edit' | 'new' | 'upload');

	constructor() {
		// The repository's name and visibility by the title (the kit's small line there).
		usePageNote(() => {
			const i = this.info();
			return i ? `${i.owner} / ${i.name} · ${this.visibility(i.visibility)}` : '';
		});
	}

	visibility(v: string): string {
		return { public: 'Public', private: 'Private', internal: 'Internal' }[v] ?? v;
	}
	tabCount(t: string): number {
		const i = this.info();
		return { branches: i?.branches ?? 0, tags: i?.tags ?? 0, releases: i?.releases.total ?? 0 }[t] ?? 0;
	}
	toggle(which: 'watch' | 'fork'): void {
		this.menu.set(this.menu() === which ? null : which);
	}
	search(): void {
		const q = this.words().trim();
		if (q) this.nav.open('search', { q });
	}

	/** Watch, Star and Fork each ask for the PIN in the console's form box. */
	ask(kind: Change, value: string): void {
		this.menu.set(null);
		const p = this.nav.p();
		const r = this.nav.r();
		if (kind === 'watch') {
			const watching = value as 'subscribed' | 'ignored' | 'none';
			const way = this.watchWays.find((w) => w.value === watching);
			this.asking.set({
				kind,
				title: 'Watch',
				submit: 'Save',
				said: `Notifications: ${way?.label} (${way?.sub}).`,
				run: (pin) => this.api.codeChange(p, r, 'watch', { pin, watching }),
			});
		} else if (kind === 'star') {
			const starred = value === 'on';
			this.asking.set({
				kind,
				title: starred ? 'Star' : 'Remove the star',
				submit: starred ? 'Star' : 'Remove star',
				said: starred ? 'Star this repository with the key’s account.' : 'Remove this repository’s star.',
				run: (pin) => this.api.codeChange(p, r, 'star', { pin, starred }),
			});
		} else {
			this.forkName.set('');
			this.forkDefaultOnly.set(true);
			this.asking.set({
				kind,
				title: 'Create a new fork',
				submit: 'Create fork',
				said: 'A copy of this repository in the account the key signs in as.',
				run: (pin) =>
					this.api.codeChange(p, r, 'fork', {
						pin,
						name: this.forkName().trim(),
						defaultOnly: this.forkDefaultOnly(),
					}),
			});
		}
	}
	changed(): void {
		this.asking.set(null);
		void this.queries.invalidateQueries({ queryKey: ['code-repo'] });
	}

	/** GitHub's keys: t Go to file, w the branch switcher, s or / Search. Typing in a field is left alone. */
	key(e: KeyboardEvent): void {
		const target = e.target as HTMLElement | null;
		if (e.metaKey || e.ctrlKey || e.altKey || target?.closest('input, textarea, select, [contenteditable]')) return;
		if (e.key === 't') {
			e.preventDefault();
			this.nav.finding.set(true);
		} else if (e.key === 'w') {
			e.preventDefault();
			this.host.nativeElement.querySelector<HTMLButtonElement>('rc-code-switcher button')?.click();
		} else if (e.key === 's' || e.key === '/') {
			e.preventDefault();
			this.host.nativeElement.querySelector<HTMLInputElement>('form[role="search"] input')?.focus();
		}
	}
}
