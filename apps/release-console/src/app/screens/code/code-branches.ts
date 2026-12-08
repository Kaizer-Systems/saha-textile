import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { injectQuery, injectQueryClient } from '@tanstack/angular-query-experimental';

import { CodeChange } from './code-change';
import { CodeNav } from './code-nav';
import { BRANCH_VIEWS, type BranchView, branchSections, checkMark, ruleWords } from './code-view';
import { ConsoleApi } from '../../data/console-api';
import { type KitBlock, KitBlocks, type KitCell, toneOf } from '../../kit/blocks';
import { KitDialog } from '../../kit/dialog';
import { KitIconDirective } from '../../kit/ic';
import { usePageActions } from '../../kit/page-action';
import { Viewport } from '../../kit/viewport';
import { when } from '../../pages/format-time';
import { Loading } from '../../shared/loading';

import type { BranchRow } from '@saha-textile/release-console-contracts';

/**
 * Branches (brief 7Hu1SuB3A8qiJzeDwvFZLR, C8), as GitHub's page: Overview, Yours, Active, Stale and All as switch
 * chips, a search and New branch; each section a kit card with its table: a branch's checks, its newest commit's
 * date, how far behind and ahead of the default branch it is, its pull request, ✎ Rename and Delete with the PIN, or
 * ⚙ Rules for a branch a rule guards. A row opens the branch's files; on the phone it opens the branch's actions.
 */
@Component({
	selector: 'rc-code-branches',
	imports: [KitIconDirective, KitBlocks, KitDialog, Loading, CodeChange],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<div
			class="row"
			style="flex-wrap: wrap"
		>
			<span
				class="row"
				style="gap: 6px; flex-wrap: wrap"
				role="tablist"
				aria-label="Branches"
			>
				@for (v of views; track v.key) {
					<span
						role="tab"
						tabindex="0"
						[class]="v.key === view() ? 'chipg c' : 'chipg m'"
						[attr.aria-selected]="v.key === view()"
						(click)="nav.go({ view: v.key === 'overview' ? null : v.key })"
						(keydown.enter)="nav.go({ view: v.key === 'overview' ? null : v.key })"
					>
						{{ v.label }}
					</span>
				}
			</span>
			<span class="grow"></span>
			<span class="srch">
				<i
					class="ic s mute"
					rcIc="tabler/search"
				></i>
				<input
					type="search"
					aria-label="Search branches"
					placeholder="Search branches"
					style="flex: 1; min-width: 0; outline: none"
					[value]="find()"
					(input)="find.set($any($event.target).value)"
				/>
			</span>
			<button
				type="button"
				class="btn p"
				(click)="startNew()"
			>
				＋ New branch
			</button>
		</div>
		@if (q.isPending()) {
			<rc-loading what="Reading the branches from GitHub…" />
		} @else {
			<rc-k-blocks
				icon="tabler/git-branch"
				[blocks]="blocks()"
			/>
		}
		@if (acting(); as b) {
			<!-- The phone's way to a branch's actions: the desktop table's buttons in the kit's sheet. -->
			<rc-k-dialog
				[title]="b.name"
				(closed)="acting.set(null)"
			>
				<div
					class="row"
					style="flex-wrap: wrap"
				>
					<button
						type="button"
						class="btn p"
						(click)="acting.set(null); nav.at(b.name, '', 'tree')"
					>
						Browse files
					</button>
					@if (b.pull; as pr) {
						<button
							type="button"
							class="btn"
							(click)="acting.set(null); openPull(pr.number)"
						>
							<span [class]="'chipg ' + toneOf(pullTone(pr.state))">#{{ pr.number }} {{ pr.state }}</span>
							›
						</button>
					} @else if (!b.isDefault) {
						<button
							type="button"
							class="btn"
							(click)="acting.set(null); newPull(b.name, b.base)"
						>
							New pull request
						</button>
					}
					@if (b.rule || b.isDefault) {
						<button
							type="button"
							class="btn"
							(click)="acting.set(null); rulesFor.set(b.name)"
						>
							⚙ Rules
						</button>
					} @else {
						<button
							type="button"
							class="btn"
							(click)="acting.set(null); startRename(b)"
						>
							✎ Rename
						</button>
						<button
							type="button"
							class="btn d"
							(click)="acting.set(null); deleting.set(b.name)"
						>
							Delete
						</button>
					}
				</div>
			</rc-k-dialog>
		}
		@if (rulesFor(); as branch) {
			<rc-k-dialog
				[title]="'Rules for ' + branch"
				(closed)="rulesFor.set('')"
			>
				@if (rq.isPending()) {
					<rc-loading what="Reading the rules…" />
				} @else if (rules(); as list) {
					<div>
						@for (rule of list; track $index) {
							<div class="step">
								<span
									class="n"
									[style]="bullet"
								>
									•
								</span>
								<span>{{ words(rule.type) }}</span>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ rule.ruleset }}
								</span>
							</div>
						} @empty {
							<div class="step">
								<span
									class="n"
									[style]="bullet"
								>
									•
								</span>
								<span>No rule applies to this branch.</span>
								<span></span>
							</div>
						}
					</div>
					<div
						class="t m"
						style="font-size: 13px"
					>
						Rules are set in the repository's settings; GitHub refuses any change one forbids.
					</div>
				} @else {
					<div
						class="t tr"
						style="font-size: 13px"
					>
						{{ rulesError() }}
					</div>
				}
				<div
					class="row"
					style="justify-content: flex-end"
				>
					<button
						type="button"
						class="btn"
						(click)="rulesFor.set('')"
					>
						Close
					</button>
				</div>
			</rc-k-dialog>
		}
		@if (making()) {
			<rc-code-change
				title="Create a branch"
				submit="Create branch"
				[ready]="!!newName().trim() && !!newFrom().trim()"
				[run]="createRun"
				(closed)="making.set(false)"
				(finished)="changed()"
			>
				<div class="fld">
					<label>Branch name</label>
					<input
						class="in"
						aria-label="Branch name"
						[value]="newName()"
						(input)="newName.set($any($event.target).value)"
					/>
				</div>
				<div class="fld">
					<label>From (a branch, tag or commit)</label>
					<input
						class="in"
						aria-label="From"
						[value]="newFrom()"
						(input)="newFrom.set($any($event.target).value)"
					/>
				</div>
			</rc-code-change>
		}
		@if (renaming(); as from) {
			<rc-code-change
				title="Rename a branch"
				submit="Rename branch"
				[ready]="!!renameTo().trim() && renameTo().trim() !== from"
				[run]="renameRun(from)"
				(closed)="renaming.set(null)"
				(finished)="changed()"
			>
				<div class="t">
					<b>{{ from }}</b>
					becomes
				</div>
				<div class="fld">
					<label>New name</label>
					<input
						class="in"
						aria-label="New name"
						[value]="renameTo()"
						(input)="renameTo.set($any($event.target).value)"
					/>
				</div>
				<div
					class="t m"
					style="font-size: 13px"
				>
					GitHub moves its open pull requests and rules to the new name.
				</div>
			</rc-code-change>
		}
		@if (deleting(); as name) {
			<rc-code-change
				title="Delete a branch"
				submit="Delete branch"
				[danger]="true"
				[run]="deleteRun(name)"
				(closed)="deleting.set(null)"
				(finished)="changed()"
			>
				<div class="t">
					<b>{{ name }}</b>
					is deleted on GitHub. Its commits stay reachable from any pull request.
				</div>
			</rc-code-change>
		}
	`,
})
export class CodeBranches {
	private readonly api = inject(ConsoleApi);
	private readonly queries = injectQueryClient();
	private readonly router = inject(Router);
	protected readonly nav = inject(CodeNav);
	private readonly vp = inject(Viewport);
	protected readonly views = BRANCH_VIEWS;
	protected readonly toneOf = toneOf;
	/** A list line's dot (the generator's unordered list). */
	protected readonly bullet =
		'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';
	protected readonly when = when;
	protected readonly mark = checkMark;
	protected readonly words = ruleWords;
	protected readonly count = (n: number) => n.toLocaleString('en-IN');
	readonly find = signal('');
	readonly rulesFor = signal('');
	readonly making = signal(false);
	readonly newName = signal('');
	readonly newFrom = signal('');
	readonly renaming = signal<string | null>(null);
	readonly renameTo = signal('');
	readonly deleting = signal<string | null>(null);
	/** The branch whose actions are open (the phone's row). */
	readonly acting = signal<(BranchRow & { base: string }) | null>(null);

	readonly view = computed<BranchView>(
		() => BRANCH_VIEWS.find((v) => v.key === this.nav.param('view'))?.key ?? 'overview',
	);
	protected readonly q = injectQuery(() => ({
		queryKey: ['code-branches', this.nav.p(), this.nav.r()],
		queryFn: () => this.api.codeBranches(this.nav.p(), this.nav.r()),
	}));
	readonly data = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly error = computed(() => {
		const a = this.q.data();
		return a && a.state !== 'ok' ? a.message : 'The branches could not be read.';
	});
	readonly sections = computed(() => {
		const d = this.data();
		return d ? branchSections(d.rows, this.view(), d.viewer, this.find()) : [];
	});
	/** Each section as a kit card with its table, as GitHub's page lists them. */
	readonly blocks = computed<KitBlock[]>(() => {
		const d = this.data();
		if (!d) return [{ k: 'banner', tone: 'r', t: this.error() }];
		return this.sections().map((s) => ({
			k: 'card',
			title: `${s.title} · ${s.rows.length}`,
			icon: 'tabler/git-branch',
			wide: true,
			items: [
				{
					k: 'table',
					head: [
						'Branch',
						'Checks',
						'Updated',
						`Behind | ahead of ${d.defaultBranch}`,
						'Pull request',
						'',
						'',
					],
					empty: 'No branches here.',
					open: (row) => this.openRow(s.rows.find((b) => b.name === row.id) as BranchRow, d.defaultBranch),
					rows: s.rows.map((b) => ({ id: b.name, cells: this.cells(b, d.defaultBranch) })),
				},
			],
		}));
	});
	/** One branch's row: its name and marks, checks, date, distance, pull request and actions. */
	private cells(b: BranchRow, base: string): KitCell[] {
		const m = this.mark(b.checks);
		const marks = [b.isDefault ? 'default' : '', b.rule ? 'rule' : ''].filter(Boolean).join(' · ');
		const guarded = b.rule || b.isDefault;
		return [
			{ t: `${b.name}${marks ? ` (${marks})` : ''}` },
			m.text ? { t: b.checks, pill: toneOf(m.tone) } : { t: '' },
			{ t: `${when(b.date)} · ${b.author}` },
			{ t: b.isDefault ? '—' : `${this.count(b.behind)} | ${this.count(b.ahead)}` },
			b.pull
				? {
						t: `#${b.pull.number} ${b.pull.state} ›`,
						act: () => this.openPull((b.pull as { number: number }).number),
					}
				: b.isDefault
					? { t: '' }
					: { t: 'New pull request', act: () => this.newPull(b.name, base) },
			guarded
				? { t: '⚙ Rules', act: () => this.rulesFor.set(b.name) }
				: { t: '✎ Rename', act: () => this.startRename(b) },
			guarded ? { t: '' } : { t: 'Delete', act: () => this.deleting.set(b.name) },
		];
	}
	/** A row opens the branch's files; on the phone, where the table's buttons are not drawn, its actions. */
	openRow(b: BranchRow, base: string): void {
		if (this.vp.phone()) this.acting.set({ ...b, base });
		else this.nav.at(b.name, '', 'tree');
	}
	/** A new pull request: Compare with the default branch as its base. */
	newPull(head: string, base: string): void {
		this.nav.open('compare', { base, head });
	}
	protected readonly rq = injectQuery(() => ({
		queryKey: ['code-rules', this.nav.p(), this.nav.r(), this.rulesFor()],
		queryFn: () => this.api.codeRules(this.nav.p(), this.nav.r(), this.rulesFor()),
		enabled: !!this.rulesFor(),
	}));
	readonly rules = computed(() => {
		const a = this.rq.data();
		return a?.state === 'ok' ? a.data.rules : null;
	});
	readonly rulesError = computed(() => {
		const a = this.rq.data();
		return a && a.state !== 'ok' ? a.message : 'The rules could not be read.';
	});

	pullTone(state: string): string {
		return { open: 'ok', draft: 'muted', merged: 'cy', closed: 'red' }[state] ?? 'muted';
	}
	/** A branch's pull request opens on the console's own pull request page. */
	openPull(n: number): void {
		void this.router.navigate(['/p', this.nav.p(), 'r', this.nav.r(), 'pulls'], {
			queryParams: { tab: 'overview', pr: n },
		});
	}
	constructor() {
		// The page's main action by its title, as the approved frames repeat it.
		usePageActions(() => [{ t: '＋ New branch', primary: true, run: () => this.startNew() }]);
	}
	startNew(): void {
		this.newName.set('');
		this.newFrom.set(this.data()?.defaultBranch ?? '');
		this.making.set(true);
	}
	startRename(b: BranchRow): void {
		this.renameTo.set(b.name);
		this.renaming.set(b.name);
	}
	readonly createRun = (pin: string) =>
		this.api.codeChange(this.nav.p(), this.nav.r(), 'branch', {
			pin,
			name: this.newName().trim(),
			from: this.newFrom().trim(),
		});
	renameRun(from: string) {
		return (pin: string) =>
			this.api.codeChange(this.nav.p(), this.nav.r(), 'branch/rename', {
				pin,
				name: from,
				to: this.renameTo().trim(),
			});
	}
	deleteRun(name: string) {
		return (pin: string) => this.api.codeChange(this.nav.p(), this.nav.r(), 'branch/delete', { pin, name });
	}
	changed(): void {
		this.making.set(false);
		this.renaming.set(null);
		this.deleting.set(null);
		void this.queries.invalidateQueries({ queryKey: ['code-branches'] });
		void this.queries.invalidateQueries({ queryKey: ['code-refs'] });
	}
}
