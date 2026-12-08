import {
	ChangeDetectionStrategy,
	Component,
	DestroyRef,
	ElementRef,
	afterRenderEffect,
	computed,
	inject,
	input,
	model,
	output,
	signal,
	viewChild,
} from '@angular/core';
import { Router } from '@angular/router';

import { envOfBranch, type PullEvent, type PullPage } from '@saha-textile/release-console-contracts';

import { eventIcon, headingsIn, pullNumberOf } from './pull-view';
import { ConsoleContext } from '../../data/console-context';
import { KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { when } from '../../pages/format-time';
import { injectDefaultBranch } from '../env-tag-dialog';

/**
 * The Overview tab, in kit cards (desktop the kit's two-to-one grid): the whole description as GitHub draws it, with
 * an outline of its headings beside it, the conversation (comments, reviews, pushes and the newest commit's checks,
 * as the kit's step rows) and a comment box, and who and what.
 */
@Component({
	selector: 'rc-pull-overview',
	imports: [KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let p = pull();
		<div
			[class]="vp.phone() ? '' : 'g21'"
			[style.display]="vp.phone() ? 'contents' : null"
		>
			<div [style]="column()">
				<rc-k-panel
					icon="tabler/file-description"
					[title]="'Description · ' + count(p.bodyLength) + ' characters · as GitHub draws it'"
				>
					@if (outline().length && vp.phone()) {
						<button
							k-ch
							type="button"
							class="btn"
							[attr.aria-expanded]="outlineShown()"
							(click)="outlineShown.set(!outlineShown())"
						>
							Outline ▾
						</button>
					}
					<a
						k-ch
						class="btn"
						target="_blank"
						rel="noopener"
						[href]="p.url"
					>
						Edit on GitHub ↗
					</a>
					@if (p.bodyHtml) {
						<div
							#description
							class="t"
							data-md
							tabindex="0"
							style="max-height: 70vh; overflow: auto"
							[innerHTML]="p.bodyHtml"
							(click)="follow($event)"
							(scroll)="track()"
						></div>
					} @else {
						<div
							class="t m"
							style="font-size: 13px"
						>
							No description.
						</div>
					}
				</rc-k-panel>
				<rc-k-panel
					title="Conversation"
					icon="tabler/messages"
				>
					<small
						k-ch
						class="mono m"
					>
						newest last
					</small>
					<div role="list">
						@for (e of p.events; track $index) {
							<div
								class="step"
								role="listitem"
							>
								<span
									class="n"
									aria-hidden="true"
									[style]="e.tone === 'ok' ? '' : bullet"
								>
									<span [class]="tone(e.tone)">{{ icon(e.kind) }}</span>
								</span>
								<span>
									@if (e.who) {
										<b>{{ e.who }}</b>
										&ngsp;
									}
									{{ e.text }}
									@if (e.kind === 'check-failed' && e.checkId) {
										·
										<button
											type="button"
											class="btn"
											(click)="openLog(e)"
										>
											Open its log
										</button>
									} @else if (e.kind === 'other' && e.url) {
										·
										<a
											class="tc"
											target="_blank"
											rel="noopener"
											[href]="e.url"
										>
											GitHub ↗
										</a>
									}
								</span>
								<span
									class="mono m"
									style="font-size: 11px"
								>
									{{ e.at ? when(e.at) : '' }}
								</span>
								@if (e.html) {
									<div
										class="t"
										data-md
										style="grid-column: 2 / -1"
										[innerHTML]="e.html"
										(click)="follow($event)"
									></div>
								}
							</div>
						}
					</div>
					<div class="fld">
						<label>Leave a comment</label>
						<textarea
							class="in"
							rows="3"
							aria-label="Leave a comment"
							placeholder="Written like GitHub: Markdown, @names, #numbers"
							[value]="draft()"
							(input)="draft.set($any($event.target).value)"
						></textarea>
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn p"
							[disabled]="!draft().trim()"
							(click)="send()"
						>
							Comment
						</button>
					</div>
				</rc-k-panel>
			</div>
			<div [style]="column()">
				@if (outline().length && (!vp.phone() || outlineShown())) {
					<rc-k-panel
						title="Outline"
						icon="tabler/list-tree"
					>
						<small
							k-ch
							class="mono m"
						>
							{{ outline().length }}
						</small>
						<nav
							aria-label="Outline of the description"
							style="display: grid; gap: 2px"
						>
							@for (h of outline(); track h.id) {
								<button
									type="button"
									[class]="h.id === reading() ? 't tc' : 't m'"
									[attr.aria-current]="h.id === reading() ? 'true' : null"
									[style.padding-left.px]="(h.level - 1) * 14"
									(click)="jump(h.id)"
								>
									{{ h.text }}
								</button>
							}
						</nav>
					</rc-k-panel>
				}
				<rc-k-panel
					title="About"
					icon="tabler/info-circle"
				>
					<dl
						class="xkv"
						style="font-size: 12.5px; gap: 8px 16px"
					>
						<dt>Reviewers</dt>
						<dd [class]="p.reviewers.length ? '' : 'ta'">{{ reviewers() }}</dd>
						<dt>Labels</dt>
						<dd>{{ p.labels.join(', ') || '—' }}</dd>
						<dt>Goes to</dt>
						<dd>{{ goesTo() }}</dd>
						<dt>Changes</dt>
						<dd>
							<span class="tg">+{{ count(p.additions) }}</span>
							&ngsp;
							<span class="tr">−{{ count(p.deletions) }}</span>
						</dd>
						<dt>Files</dt>
						<dd>{{ count(p.changedFiles) }}</dd>
					</dl>
				</rc-k-panel>
			</div>
		</div>
	`,
})
export class PullOverview {
	private readonly router = inject(Router);
	private readonly ctx = inject(ConsoleContext);
	private readonly branches = injectDefaultBranch();
	readonly pull = input.required<PullPage>();
	readonly comment = output<string>();
	protected readonly when = when;
	protected readonly icon = eventIcon;
	protected readonly vp = inject(Viewport);
	/** A step's dot for an event that is not a success (the generator's unordered list dot). */
	protected readonly bullet =
		'background:rgba(94,214,255,.1);color:var(--c);box-shadow:inset 0 0 0 1px rgba(94,214,255,.3)';
	/** An event's icon colour: the kit's text tones. */
	protected tone(t: string | null | undefined): string {
		return ({ ok: 'tg', red: 'tr', amber: 'ta', cy: 'tc' } as Record<string, string>)[t ?? ''] ?? '';
	}
	/** A column of the desktop grid: the page's own gap between its cards. */
	protected readonly column = computed(() =>
		this.vp.phone() ? 'display: contents' : 'display: grid; gap: 16px; align-content: start; min-width: 0',
	);
	protected readonly count = (x: number) => x.toLocaleString('en-IN');

	private readonly description = viewChild<ElementRef<HTMLElement>>('description');
	readonly outline = signal<Array<{ id: string; level: number; text: string }>>([]);
	readonly reading = signal<string | null>(null);
	/** On a phone the outline is a menu, opened by Outline ▾ and closed by picking a heading. */
	readonly outlineShown = signal(false);
	/** The comment being written; the page keeps it so a cancelled PIN keeps the words and a posted one clears them. */
	readonly draft = model('');

	constructor() {
		// Once the description is on the page: name its headings for the outline, open its links in a new tab, and
		// put a link in place of any picture GitHub will not show without its own sign-in.
		afterRenderEffect(() => {
			this.pull();
			const el = this.description()?.nativeElement;
			this.outline.set(el ? headingsIn(el) : []);
			if (!el) return;
			for (const a of el.querySelectorAll('a')) {
				a.target = '_blank';
				a.rel = 'noopener';
			}
			for (const img of el.querySelectorAll('img'))
				img.addEventListener('error', () => this.unshown(img), { once: true });
		});
		inject(DestroyRef).onDestroy(() => this.outline.set([]));
	}

	readonly reviewers = computed(() => {
		const said = { approved: '✓', changes: '✕', commented: '…', requested: '?', dismissed: '–' };
		const list = this.pull().reviewers.map((r) => `${r.login} ${said[r.state]}`);
		return list.length ? list.join(', ') : 'none yet';
	});
	readonly goesTo = computed(() => {
		const envs = this.ctx.repo()?.environments ?? [];
		const base = this.pull().base;
		return `${envOfBranch(envs, base, this.branches.data()?.defaultBranch ?? '') ?? '—'} (${base})`;
	});

	/** A picture GitHub refuses (a private repository's needs a GitHub sign-in) becomes its name and a link. */
	unshown(img: HTMLImageElement): void {
		const a = document.createElement('a');
		a.href = img.src;
		a.target = '_blank';
		a.rel = 'noopener';
		a.textContent = `Picture: ${img.alt || img.src.split('/').pop()} ↗`;
		img.replaceWith(a);
	}

	/** A link to another pull request of this repository opens it here; every other link opens in a new tab. */
	follow(e: MouseEvent): void {
		const a = (e.target as HTMLElement).closest('a');
		const n = a ? pullNumberOf(a.href, this.pull().url) : null;
		if (n === null) return;
		e.preventDefault();
		void this.router.navigate([], { queryParams: { pr: n, tab: 'overview' }, queryParamsHandling: 'merge' });
	}

	/** Lights the heading being read: the last one whose top has passed the description's top. */
	track(): void {
		const el = this.description()?.nativeElement;
		if (!el) return;
		const top = el.getBoundingClientRect().top + 8;
		let current: string | null = null;
		for (const h of el.querySelectorAll<HTMLElement>('[id^="pr-h-"]'))
			if (h.getBoundingClientRect().top <= top) current = h.id;
		this.reading.set(current ?? this.outline()[0]?.id ?? null);
	}

	jump(id: string): void {
		this.description()
			?.nativeElement.querySelector(`#${id}`)
			?.scrollIntoView({ block: 'start', behavior: 'smooth' });
		this.reading.set(id);
		this.outlineShown.set(false);
	}

	openLog(e: PullEvent): void {
		void this.router.navigate([], {
			queryParams: { tab: 'checks', check: e.checkId },
			queryParamsHandling: 'merge',
		});
	}

	send(): void {
		this.comment.emit(this.draft().trim());
	}
}
