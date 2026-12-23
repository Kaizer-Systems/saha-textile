import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';

import { injectQuery, injectQueryClient } from '@tanstack/angular-query-experimental';

import { CodeChange } from './code-change';
import { CodeMarkdown } from './code-markdown';
import { CodeNav } from './code-nav';
import { CodeSwitcher } from './code-switcher';
import { checkMark, cloneWays, crumbsOf, parentOf, toneText } from './code-view';
import { ConsoleApi } from '../../data/console-api';
import { KitIconDirective } from '../../kit/ic';
import { usePageActions } from '../../kit/page-action';
import { KitPanel } from '../../kit/panel';
import { Viewport } from '../../kit/viewport';
import { when } from '../../pages/format-time';
import { GithubSignIn } from '../../shared/github-sign-in';
import { Loading } from '../../shared/loading';

import type { RepoInfo } from '@saha-textile/release-console-contracts';

/** The language ring's colours, in the kit's order (the approved frame's donut). */
const RING_COLOURS = ['#5ed6ff', '#9b7bff', '#ff4fd8', '#5dffa8', '#ffb547', '#86a7bb'];
const RING_R = 54;
const RING_C = 2 * Math.PI * RING_R;

/**
 * A folder on a ref (brief 7Hu1SuB3A8qiJzeDwvFZLR, C1), in the approved frame (Ship › Code › Code): at the top,
 * GitHub's right column as the kit's cards two to a row (About, Releases; Packages, Deployments; Contributors,
 * Languages with its ring); then the folder's card (the switcher, Go to file, Add file ▾ and Code ▾, the newest
 * commit reaching it, its files with each one's last commit); then its README with the community files as chips.
 */
@Component({
	selector: 'rc-code-home',
	imports: [
		NgTemplateOutlet,
		KitIconDirective,
		KitPanel,
		Loading,
		CodeSwitcher,
		CodeMarkdown,
		CodeChange,
		GithubSignIn,
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@let top = !nav.path();
		@let i = info();
		@if (top) {
			@if (vp.phone()) {
				<div class="pgh">
					About
					<button
						type="button"
						aria-label="Edit About"
						data-tip="Edit"
						(click)="editAbout()"
					>
						✎
					</button>
				</div>
				@if (aboutEmpty()) {
					<div
						class="empty"
						style="padding: 22px 14px"
					>
						<div
							class="orb"
							style="width: 56px; height: 56px"
						>
							<i
								class="ic l"
								rcIc="tabler/code"
							></i>
						</div>
						<h3 style="font-size: 15px">No description, website or topics yet.</h3>
					</div>
				} @else {
					<div class="pcard">
						<ng-container [ngTemplateOutlet]="aboutWords" />
					</div>
					<div class="plist">
						@for (kv of aboutPairs(); track kv[0]) {
							<div
								class="li"
								style="grid-template-columns: minmax(0, 1fr) auto"
							>
								<span>
									<small style="margin: 0 0 2px">{{ kv[0] }}</small>
									<span
										class="clamp"
										style="-webkit-line-clamp: 2"
									>
										{{ kv[1] }}
									</span>
								</span>
								<span></span>
							</div>
						}
					</div>
					<ng-container [ngTemplateOutlet]="aboutButtons" />
				}
				<div class="pgh">Releases · {{ count(i.releases.total) }}</div>
				@if (i.releases.latest; as l) {
					<div class="pcard">
						<ng-container
							[ngTemplateOutlet]="latestRelease"
							[ngTemplateOutletContext]="{ $implicit: l }"
						/>
					</div>
					<button
						type="button"
						class="btn"
						style="justify-content: center"
						(click)="nav.open('releases')"
					>
						All releases
					</button>
				} @else {
					<div
						class="empty"
						style="padding: 22px 14px"
					>
						<div
							class="orb"
							style="width: 56px; height: 56px"
						>
							<i
								class="ic l"
								rcIc="tabler/code"
							></i>
						</div>
						<h3 style="font-size: 15px">No releases yet.</h3>
						<button
							type="button"
							class="btn p"
							style="width: 100%; justify-content: center"
							(click)="nav.open('releases', i.releases.total ? {} : { new: '1' })"
						>
							{{ i.releases.total ? 'All releases' : 'Create a new release' }}
						</button>
					</div>
				}
				<div class="pgh">Packages</div>
				<ng-container [ngTemplateOutlet]="packagesBody" />
				<div class="pgh">Deployments · {{ count(i.environments.length) }}</div>
				<div class="pcard">
					<ng-container [ngTemplateOutlet]="deployments" />
				</div>
				<div class="pgh">Contributors · {{ count(i.contributors.total) }}</div>
				<div class="plist">
					@for (c of i.contributors.people; track c.login) {
						<div
							class="li"
							style="grid-template-columns: minmax(0, 1fr)"
							[attr.data-tip]="count(c.contributions) + ' commits'"
						>
							<span
								class="clamp"
								style="-webkit-line-clamp: 2"
							>
								{{ c.login }}
							</span>
						</div>
					}
				</div>
				@if (i.languages.length) {
					<div class="pgh">Languages</div>
					<div class="pcard">
						<ng-container
							[ngTemplateOutlet]="languages"
							[ngTemplateOutletContext]="{ $implicit: 120 }"
						/>
					</div>
				}
			} @else {
				<div class="g2">
					<div class="card">
						<div class="ch">
							About
							<button
								type="button"
								aria-label="Edit About"
								data-tip="Edit"
								(click)="editAbout()"
							>
								✎
							</button>
							<span class="sp"></span>
						</div>
						@if (aboutEmpty()) {
							<div
								class="empty"
								style="padding: 28px 18px"
							>
								<div class="orb">
									<i
										class="ic l"
										rcIc="tabler/code"
									></i>
								</div>
								<h3>No description, website or topics yet.</h3>
							</div>
						} @else {
							<ng-container [ngTemplateOutlet]="aboutWords" />
							<dl
								class="xkv"
								style="font-size: 12.5px; gap: 8px 16px"
							>
								@for (kv of aboutPairs(); track kv[0]) {
									<dt>{{ kv[0] }}</dt>
									<dd>{{ kv[1] }}</dd>
								}
							</dl>
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								<ng-container [ngTemplateOutlet]="aboutButtons" />
							</div>
						}
					</div>
					<div class="card">
						<div class="ch">
							Releases · {{ count(i.releases.total) }}
							<span class="sp"></span>
						</div>
						@if (i.releases.latest; as l) {
							<ng-container
								[ngTemplateOutlet]="latestRelease"
								[ngTemplateOutletContext]="{ $implicit: l }"
							/>
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								<button
									type="button"
									class="btn"
									(click)="nav.open('releases')"
								>
									All releases
								</button>
							</div>
						} @else {
							<div
								class="empty"
								style="padding: 28px 18px"
							>
								<div class="orb">
									<i
										class="ic l"
										rcIc="tabler/code"
									></i>
								</div>
								<h3>No releases yet.</h3>
								<button
									type="button"
									class="btn p"
									(click)="nav.open('releases', i.releases.total ? {} : { new: '1' })"
								>
									{{ i.releases.total ? 'All releases' : 'Create a new release' }}
								</button>
							</div>
						}
					</div>
				</div>
				<div class="g2">
					<div class="card">
						<div class="ch">
							Packages
							<span class="sp"></span>
						</div>
						<ng-container [ngTemplateOutlet]="packagesBody" />
					</div>
					<div class="card">
						<div class="ch">
							Deployments · {{ count(i.environments.length) }}
							<span class="sp"></span>
						</div>
						<ng-container [ngTemplateOutlet]="deployments" />
					</div>
				</div>
				<div [class]="i.languages.length ? 'g2' : ''">
					<div class="card">
						<div class="ch">
							Contributors · {{ count(i.contributors.total) }}
							<span class="sp"></span>
							@for (c of i.contributors.people.slice(0, 4); track c.login) {
								<span class="chipg c">{{ c.login }}</span>
							}
						</div>
						<div
							class="xkv"
							style="grid-template-columns: 1fr; gap: 6px; font-size: 12.5px"
						>
							@for (c of i.contributors.people; track c.login) {
								<dd
									[style]="contributorBox"
									[attr.data-tip]="count(c.contributions) + ' commits'"
								>
									{{ c.login }}
								</dd>
							}
						</div>
					</div>
					@if (i.languages.length) {
						<div class="card">
							<div class="ch">
								Languages
								<span class="sp"></span>
							</div>
							<ng-container
								[ngTemplateOutlet]="languages"
								[ngTemplateOutletContext]="{ $implicit: 150 }"
							/>
						</div>
					}
				</div>
			}
		}
		<!-- The folder: its toolbar, its newest commit and its files (desktop the kit's card and table, phone the app's list). -->
		@if (vp.phone()) {
			<div class="pgh">Files</div>
			<div class="pcard">
				<ng-container [ngTemplateOutlet]="toolbar" />
				@if (tree(); as t) {
					<ng-container
						[ngTemplateOutlet]="headCommit"
						[ngTemplateOutletContext]="{ $implicit: t }"
					/>
				}
			</div>
			@if (q.isPending()) {
				<rc-loading what="Reading the folder…" />
			} @else if (tree(); as t) {
				<div
					class="plist"
					aria-label="Files"
				>
					@if (nav.path()) {
						<div
							class="li"
							role="link"
							tabindex="0"
							[title]="'Up to ' + (parent() || i.name)"
							(click)="nav.at(ref(), parent(), 'tree')"
							(keydown.enter)="nav.at(ref(), parent(), 'tree')"
						>
							<span class="bx">
								<i
									class="ic s"
									rcIc="tabler/folder"
								></i>
							</span>
							<span>..</span>
							<span class="chev">›</span>
						</div>
					}
					@for (e of t.entries; track e.path) {
						<div
							class="li"
							role="link"
							tabindex="0"
							(click)="openEntry(e.path, e.kind)"
							(keydown.enter)="openEntry(e.path, e.kind)"
						>
							<span class="bx">
								<i
									class="ic s"
									[rcIc]="icon(e.kind)"
								></i>
							</span>
							<span>
								<span
									class="clamp"
									style="-webkit-line-clamp: 1"
								>
									{{ e.name }}
								</span>
								@if (e.last; as l) {
									<small
										class="clamp"
										style="-webkit-line-clamp: 1"
									>
										{{ l.headline }} · {{ when(l.date) }}
									</small>
								}
							</span>
							<span class="chev">›</span>
						</div>
					}
				</div>
			} @else {
				<div class="pcard">
					<div class="t tr">{{ treeError() }}</div>
				</div>
			}
		} @else {
			<div class="card">
				<div class="ch">
					<i
						class="ic s"
						rcIc="tabler/folder"
					></i>
					Files
					<span class="sp"></span>
					@if (tree(); as t) {
						<small>{{ count(t.entries.length) }} {{ t.entries.length === 1 ? 'entry' : 'entries' }}</small>
					}
				</div>
				<ng-container [ngTemplateOutlet]="toolbar" />
				@if (q.isPending()) {
					<rc-loading what="Reading the folder…" />
				} @else if (tree(); as t) {
					<ng-container
						[ngTemplateOutlet]="headCommit"
						[ngTemplateOutletContext]="{ $implicit: t }"
					/>
					<div style="overflow: hidden">
						<table
							class="tb"
							aria-label="Files"
						>
							<thead>
								<tr>
									<th>Name</th>
									<th>Last commit</th>
									<th>Updated</th>
								</tr>
							</thead>
							<tbody>
								@if (nav.path()) {
									<!-- GitHub's way up a level: a folder named "..", with where it leads on hover. -->
									<tr
										tabindex="0"
										style="cursor: pointer"
										[title]="'Up to ' + (parent() || i.name)"
										(click)="nav.at(ref(), parent(), 'tree')"
										(keydown.enter)="nav.at(ref(), parent(), 'tree')"
									>
										<td colspan="3">
											<div class="clamp">
												<b>
													<i
														class="ic s"
														rcIc="tabler/folder"
													></i>
													..
												</b>
											</div>
										</td>
									</tr>
								}
								@for (e of t.entries; track e.path) {
									<tr
										tabindex="0"
										style="cursor: pointer"
										(click)="openEntry(e.path, e.kind)"
										(keydown.enter)="openEntry(e.path, e.kind)"
									>
										<td>
											<div class="clamp">
												<b>
													<i
														class="ic s"
														[rcIc]="icon(e.kind)"
													></i>
													{{ e.name }}
												</b>
											</div>
										</td>
										<td
											class="mono"
											style="font-size: 12px"
										>
											<div class="clamp">
												@if (e.last; as l) {
													<a
														href=""
														(click)="
															$event.preventDefault();
															$event.stopPropagation();
															nav.open('commits', { sha: l.sha })
														"
													>
														{{ l.headline }}
													</a>
												}
											</div>
										</td>
										<td
											class="mono"
											style="font-size: 12px"
										>
											<div class="clamp">{{ e.last ? when(e.last.date) : '' }}</div>
										</td>
									</tr>
								}
							</tbody>
						</table>
					</div>
				} @else {
					<div
						class="t tr"
						style="font-size: 13px"
					>
						{{ treeError() }}
					</div>
				}
			</div>
		}
		@if (tree(); as t) {
			@if (t.readme || (top && docs().length > 1)) {
				<rc-k-panel
					icon="tabler/book"
					[title]="docLabel()"
				>
					@for (d of docs(); track d.key) {
						<span
							k-ch
							role="tab"
							tabindex="0"
							[class]="d.key === doc() ? 'chipg c' : 'chipg m'"
							[attr.aria-selected]="d.key === doc()"
							(click)="doc.set(d.key)"
							(keydown.enter)="doc.set(d.key)"
						>
							{{ d.label }}
						</span>
					}
					@if (docPath(); as path) {
						<button
							k-ch
							type="button"
							class="btn"
							aria-label="Edit this file"
							data-tip="Edit"
							(click)="nav.go({ tab: 'files', type: 'edit', path })"
						>
							✎
						</button>
					}
					@if (doc() === 'readme' && t.readme) {
						<rc-code-markdown
							[html]="t.readme.html"
							[repoUrl]="i.url"
							[ref]="ref()"
						/>
					} @else if (dq.isPending()) {
						<rc-loading what="Reading the file…" />
					} @else if (docHtml(); as html) {
						<rc-code-markdown
							[html]="html"
							[repoUrl]="i.url"
							[ref]="ref()"
						/>
					}
				</rc-k-panel>
			}
		}

		<!-- The folder's toolbar: the switcher, branches and tags (or the path), Go to file, Add file ▾, Code ▾. -->
		<ng-template #toolbar>
			<div
				class="row"
				style="flex-wrap: wrap"
			>
				<rc-code-switcher
					[current]="ref()"
					(picked)="nav.at($event, nav.path(), 'tree')"
					(viewAll)="nav.open($event)"
				/>
				@if (top) {
					<button
						type="button"
						class="btn"
						(click)="nav.open('branches')"
					>
						<i
							class="ic s"
							rcIc="tabler/git-branch"
						></i>
						{{ count(i.branches) }} {{ i.branches === 1 ? 'branch' : 'branches' }}
					</button>
					<button
						type="button"
						class="btn"
						(click)="nav.open('tags')"
					>
						<i
							class="ic s"
							rcIc="tabler/tag"
						></i>
						{{ count(i.tags) }} {{ i.tags === 1 ? 'tag' : 'tags' }}
					</button>
				} @else {
					<span
						class="mono"
						style="font-size: 12px"
					>
						<a
							class="tc"
							href=""
							(click)="$event.preventDefault(); nav.at(ref(), '', 'tree')"
						>
							{{ i.name }}
						</a>
						@for (c of crumbs(); track c.path) {
							/
							<a
								class="tc"
								href=""
								(click)="$event.preventDefault(); nav.at(ref(), c.path, 'tree')"
							>
								{{ c.name }}
							</a>
						}
					</span>
				}
				<span class="grow"></span>
				<!-- GitHub's Go to file box: the kit's search box, which opens the finder (t). -->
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
				<button
					type="button"
					class="btn"
					aria-haspopup="menu"
					[attr.aria-expanded]="menu() === 'add'"
					(click)="toggle('add')"
				>
					Add file ▾
				</button>
				<button
					type="button"
					class="btn p"
					aria-haspopup="menu"
					[attr.aria-expanded]="menu() === 'code'"
					(click)="toggle('code')"
				>
					&lt;&gt; Code ▾
				</button>
			</div>
			@if (zipError()) {
				<div
					class="t tr"
					style="font-size: 13px"
				>
					{{ zipError() }}
				</div>
			}
		</ng-template>

		<!-- The newest commit reaching the folder, and the way to its history. -->
		<ng-template
			#headCommit
			let-t
		>
			<div
				class="row"
				style="flex-wrap: wrap"
			>
				<span class="t">
					<b>{{ t.head.author }}</b>
					&ngsp;
					<a
						class="tc"
						href=""
						(click)="$event.preventDefault(); nav.open('commits', { sha: t.head.sha })"
					>
						{{ t.head.headline }}
					</a>
					@if (mark(t.head.checks); as m) {
						&ngsp;
						<span [class]="tone(m.tone)">{{ m.text }}</span>
					}
				</span>
				<span class="grow"></span>
				<span
					class="mono m"
					style="font-size: 12px"
				>
					{{ t.head.sha.slice(0, 7) }} · {{ when(t.head.date) }}
				</span>
				<button
					type="button"
					class="btn"
					(click)="nav.open('commits', { ref: ref(), path: nav.path() || null })"
				>
					⟲ {{ count(t.commits) }} {{ t.commits === 1 ? 'commit' : 'commits' }}
				</button>
			</div>
		</ng-template>

		<!-- About's words: the description, the website and the topics. -->
		<ng-template #aboutWords>
			@if (i.description) {
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ i.description }}
				</div>
			}
			@if (i.homepage; as home) {
				<div
					class="t m"
					style="font-size: 13px"
				>
					<a
						class="tc"
						target="_blank"
						rel="noopener"
						[href]="home"
					>
						{{ home }} ↗
					</a>
				</div>
			}
			@if (i.topics.length) {
				<div
					class="row"
					style="flex-wrap: wrap"
				>
					@for (topic of i.topics; track topic) {
						<span class="chipg c">{{ topic }}</span>
					}
				</div>
			}
		</ng-template>
		<ng-template #aboutButtons>
			<button
				type="button"
				class="btn"
				[style.justify-content]="vp.phone() ? 'center' : null"
				(click)="doc.set('readme')"
			>
				Readme
			</button>
			<button
				type="button"
				class="btn"
				[style.justify-content]="vp.phone() ? 'center' : null"
				(click)="nav.open('activity')"
			>
				Activity
			</button>
		</ng-template>
		<ng-template
			#latestRelease
			let-l
		>
			<div class="t">
				<b>{{ l.name || l.tag }}</b>
				&ngsp;
				<span class="chipg g">● Latest</span>
			</div>
			<div
				class="mono m"
				style="font-size: 11.5px"
			>
				{{ l.tag }} · {{ when(l.publishedAt) }}
			</div>
		</ng-template>
		<ng-template #packagesBody>
			@if (packages(); as list) {
				@if (list.length) {
					<div
						[class]="vp.phone() ? 'pcard' : ''"
						[style.display]="vp.phone() ? null : 'contents'"
					>
						@for (pk of list; track pk.name) {
							<div
								class="t m"
								style="font-size: 13px"
							>
								<a
									class="tc mono"
									target="_blank"
									rel="noopener"
									[href]="pk.url"
								>
									{{ pk.name }} ↗
								</a>
							</div>
						}
					</div>
				} @else {
					<div
						class="empty"
						[style.padding]="vp.phone() ? '22px 14px' : '28px 18px'"
					>
						<div
							class="orb"
							[style.width.px]="vp.phone() ? 56 : null"
							[style.height.px]="vp.phone() ? 56 : null"
						>
							<i
								class="ic l"
								rcIc="tabler/code"
							></i>
						</div>
						<h3 [style.font-size.px]="vp.phone() ? 15 : null">No packages published.</h3>
					</div>
				}
			} @else {
				<div
					[class]="vp.phone() ? 'pcard' : ''"
					[style.display]="vp.phone() ? null : 'contents'"
				>
					<div
						class="t m"
						style="font-size: 13px"
					>
						{{ packagesError() }}
					</div>
				</div>
				@if (needsRight()) {
					@if (vp.phone()) {
						<button
							type="button"
							class="btn p"
							style="justify-content: center"
							(click)="signing.set(true)"
						>
							Add the Packages right
						</button>
					} @else {
						<div
							class="row"
							style="flex-wrap: wrap"
						>
							<button
								type="button"
								class="btn p"
								(click)="signing.set(true)"
							>
								Add the Packages right
							</button>
						</div>
					}
				}
			}
		</ng-template>
		<ng-template #deployments>
			@for (e of i.environments; track e.name) {
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ e.name }}
					{{ e.deployedAt ? when(e.deployedAt) + (e.state ? ' · ' + e.state : '') : 'no deployments yet' }}
				</div>
			} @empty {
				<div
					class="t m"
					style="font-size: 13px"
				>
					No environments.
				</div>
			}
		</ng-template>
		<!-- The languages as the approved frame's ring: one arc per language in the kit's colours, the count inside. -->
		<ng-template
			#languages
			let-size
		>
			<div
				class="row"
				style="gap: 22px; align-items: center"
			>
				<svg
					viewBox="0 0 140 140"
					[attr.width]="size"
					[attr.height]="size"
				>
					<circle
						cx="70"
						cy="70"
						r="54"
						fill="none"
						stroke="rgba(94,214,255,.1)"
						stroke-width="16"
					/>
					@for (a of arcs(); track a.name) {
						<circle
							cx="70"
							cy="70"
							r="54"
							fill="none"
							stroke-width="16"
							transform="rotate(-90 70 70)"
							[attr.stroke]="a.colour"
							[attr.stroke-dasharray]="a.dash"
							[attr.stroke-dashoffset]="a.offset"
							[style.filter]="'drop-shadow(0 0 6px ' + a.colour + ')'"
						/>
					}
					<text
						x="70"
						y="76"
						text-anchor="middle"
						font-family="Chakra Petch"
						font-size="20"
						font-weight="600"
						fill="#e2f6ff"
					>
						{{ i.languages.length }}
					</text>
				</svg>
				<div style="display: grid; gap: 8px">
					@for (a of arcs(); track a.name) {
						<div class="row">
							<span
								style="width: 12px; height: 12px; border-radius: 4px"
								[style.background]="a.colour"
								[style.box-shadow]="'0 0 10px ' + a.colour"
							></span>
							<span
								class="t"
								style="min-width: 110px"
							>
								{{ a.name }}
							</span>
							<b class="mono">{{ a.share }}%</b>
						</div>
					}
				</div>
			</div>
		</ng-template>

		@if (menu(); as m) {
			<div
				class="xov"
				(click)="menu.set(null)"
				(keydown.escape)="menu.set(null)"
			>
				<div
					class="xpal"
					role="menu"
					[attr.aria-label]="m === 'add' ? 'Add file' : 'Code'"
					(click)="$event.stopPropagation()"
				>
					@if (m === 'add') {
						<div class="grp">Add file</div>
						<div
							class="it"
							role="menuitem"
							tabindex="0"
							(click)="add('new')"
							(keydown.enter)="add('new')"
						>
							<i
								class="ic s"
								rcIc="tabler/file-plus"
							></i>
							<span>
								Create new file
								<span class="tm">&ngsp;· in {{ nav.path() || 'the top folder' }}</span>
							</span>
							<kbd>↵</kbd>
						</div>
						<div
							class="it"
							role="menuitem"
							tabindex="0"
							(click)="add('upload')"
							(keydown.enter)="add('upload')"
						>
							<i
								class="ic s"
								rcIc="tabler/upload"
							></i>
							<span>
								Upload files
								<span class="tm">&ngsp;· drop files or pick them</span>
							</span>
							<kbd>↵</kbd>
						</div>
					} @else {
						<div class="grp">Clone</div>
						@for (w of clone(); track w.label) {
							<div
								class="it"
								role="menuitem"
								tabindex="0"
								[attr.aria-label]="'Copy ' + w.label + ' address'"
								(click)="copy(w.text)"
								(keydown.enter)="copy(w.text)"
							>
								<i
									class="ic s"
									rcIc="tabler/copy"
								></i>
								<span>
									<span class="mono">{{ w.text }}</span>
									<span class="tm">
										· {{ w.label }} · {{ copied() === w.text ? 'Copied' : 'click to copy' }}
									</span>
								</span>
								<kbd>{{ copied() === w.text ? '✓' : '⧉' }}</kbd>
							</div>
						}
						<div class="grp">More</div>
						<div
							class="it"
							role="menuitem"
							tabindex="0"
							[attr.aria-disabled]="zipping()"
							(click)="zipping() || zip()"
							(keydown.enter)="zipping() || zip()"
						>
							<i
								class="ic s"
								rcIc="tabler/download"
							></i>
							<span>
								Download ZIP
								<span class="tm">
									·
									{{ zipping() ? 'Reading the .zip from GitHub…' : ref() + ', straight from GitHub' }}
								</span>
							</span>
							<kbd>↓</kbd>
						</div>
						<a
							class="it"
							role="menuitem"
							[href]="'x-github-client://openRepo/' + i.url"
						>
							<i
								class="ic s"
								rcIc="tabler/device-desktop"
							></i>
							<span>
								Open with GitHub Desktop
								<span class="tm">&ngsp;· where the console runs on your Mac</span>
							</span>
							<kbd>↗</kbd>
						</a>
						<a
							class="it"
							role="menuitem"
							target="_blank"
							rel="noopener"
							[href]="
								'https://github.com/codespaces/new?repo=' + i.owner + '/' + i.name + '&ref=' + ref()
							"
						>
							<i
								class="ic s"
								rcIc="tabler/cloud"
							></i>
							<span>
								Codespaces
								<span class="tm">&ngsp;· opens GitHub</span>
							</span>
							<kbd>↗</kbd>
						</a>
					}
				</div>
			</div>
		}
		@if (signing()) {
			<rc-github-sign-in
				mode="packages"
				[repository]="i.owner + '/' + i.name"
				(closed)="rightAdded()"
			/>
		}
		@if (about()) {
			<rc-code-change
				title="Edit About"
				submit="Save About"
				[run]="aboutRun"
				(closed)="about.set(false)"
				(finished)="changed()"
			>
				<div class="fld">
					<label>Description</label>
					<textarea
						class="in"
						rows="3"
						maxlength="350"
						aria-label="Description"
						[value]="aboutText()"
						(input)="aboutText.set($any($event.target).value)"
					></textarea>
				</div>
				<div class="fld">
					<label>Website</label>
					<input
						class="in"
						type="url"
						aria-label="Website"
						[value]="aboutHome()"
						(input)="aboutHome.set($any($event.target).value)"
					/>
				</div>
				<div class="fld">
					<label>Topics (separated by spaces or commas)</label>
					<input
						class="in"
						aria-label="Topics"
						[value]="aboutTopics()"
						(input)="aboutTopics.set($any($event.target).value)"
					/>
				</div>
			</rc-code-change>
		}
	`,
})
export class CodeHome {
	private readonly api = inject(ConsoleApi);
	private readonly queries = injectQueryClient();
	protected readonly nav = inject(CodeNav);
	protected readonly vp = inject(Viewport);
	readonly info = input.required<RepoInfo>();
	/** The ref shown: the address's, or the default branch. */
	readonly ref = input.required<string>();
	protected readonly when = when;
	protected readonly mark = checkMark;
	protected readonly tone = toneText;
	protected readonly count = (n: number) => n.toLocaleString('en-IN');
	/** A contributor's box (the approved frame's line box). */
	protected readonly contributorBox =
		'white-space: normal; padding: 6px 10px; border-radius: 8px; background: rgba(94,214,255,.04); border: 1px solid rgba(94,214,255,.08)';
	readonly menu = signal<'add' | 'code' | null>(null);
	readonly copied = signal('');
	readonly zipping = signal(false);
	readonly zipError = signal('');
	readonly doc = signal<string>('readme');
	readonly about = signal(false);
	/** Adding GitHub's packages right (Q7 A): the owner approves it on GitHub's own page. */
	readonly signing = signal(false);
	readonly aboutText = signal('');
	readonly aboutHome = signal('');
	readonly aboutTopics = signal('');

	protected readonly q = injectQuery(() => ({
		queryKey: ['code-tree', this.nav.p(), this.nav.r(), this.ref(), this.nav.path()],
		queryFn: () => this.api.codeTree(this.nav.p(), this.nav.r(), this.ref(), this.nav.path()),
	}));
	readonly tree = computed(() => {
		const a = this.q.data();
		return a?.state === 'ok' ? a.data : null;
	});
	readonly treeError = computed(() => {
		const a = this.q.data();
		return a && a.state !== 'ok' ? a.message : 'The folder could not be read.';
	});
	constructor() {
		// The approved frame's title action: a new release, from the repository's top.
		usePageActions(() =>
			this.nav.path()
				? []
				: [{ t: 'Create a new release', primary: true, run: () => this.nav.open('releases', { new: '1' }) }],
		);
		// Git keeps no empty folders: a folder address with nothing under it names a file, which opens in its place,
		// as GitHub sends a folder address that names a file to the file's page.
		effect(() => {
			const t = this.tree();
			if (t?.path && !t.entries.length) untracked(() => this.nav.at(this.ref(), t.path, 'blob', null, true));
		});
	}
	/** About has no description, website or topics: the frame's empty state. */
	readonly aboutEmpty = computed(() => {
		const i = this.info();
		return !i.description && !i.homepage && !i.topics.length;
	});
	/** About's figures, as a key and its value. */
	readonly aboutPairs = computed<Array<[string, string]>>(() => {
		const i = this.info();
		return [
			['Stars', this.count(i.stars)],
			['Watching', this.count(i.watchers)],
			['Forks', this.count(i.forks)],
			...(i.license ? [['Licence', i.license] as [string, string]] : []),
		];
	});
	/** The language ring's arcs: each language's share of the circle, after the ones before it. */
	readonly arcs = computed(() => {
		let off = 0;
		return this.info().languages.map((l, k) => {
			const len = (RING_C * l.share) / 100;
			const arc = {
				name: l.name,
				share: l.share,
				colour: RING_COLOURS[k % RING_COLOURS.length] as string,
				dash: `${len.toFixed(1)} ${RING_C.toFixed(1)}`,
				offset: (-off).toFixed(1),
			};
			off += len;
			return arc;
		});
	});
	readonly crumbs = computed(() => crumbsOf(this.nav.path()));
	readonly parent = computed(() => parentOf(this.nav.path()));
	readonly clone = computed(() => cloneWays(this.info().owner, this.info().name));
	/** README first, then the licence, code of conduct, contributing guide and security policy the branch has. */
	readonly docs = computed(() => {
		const readme = this.tree()?.readme;
		const first = readme ? [{ key: 'readme', label: 'README', path: readme.path }] : [];
		const rest = this.nav.path() ? [] : this.info().community.filter((c) => c.key !== 'readme');
		return [...first, ...rest];
	});
	readonly docPath = computed(() => this.docs().find((d) => d.key === this.doc())?.path ?? '');
	/** The open document's name, the card's title. */
	readonly docLabel = computed(() => this.docs().find((d) => d.key === this.doc())?.label ?? 'README');
	protected readonly dq = injectQuery(() => ({
		queryKey: ['code-doc', this.nav.p(), this.nav.r(), this.ref(), this.docPath()],
		queryFn: () => this.api.codeDoc(this.nav.p(), this.nav.r(), this.ref(), this.docPath()),
		enabled: this.doc() !== 'readme' && !!this.docPath(),
	}));
	readonly docHtml = computed(() => {
		const a = this.dq.data();
		return a?.state === 'ok' ? a.data.html : a ? `<p>${a.message}</p>` : '';
	});
	protected readonly pq = injectQuery(() => ({
		queryKey: ['code-packages', this.nav.p(), this.nav.r()],
		queryFn: () => this.api.codePackages(this.nav.p(), this.nav.r()),
		enabled: !this.nav.path(),
	}));
	readonly packages = computed(() => {
		const a = this.pq.data();
		return a?.state === 'ok' ? a.data.packages : null;
	});
	readonly packagesError = computed(() => {
		const a = this.pq.data();
		return a && a.state !== 'ok' ? a.message : 'Reading packages…';
	});

	/** The sign-in lacks the packages right: the box offers to add it. */
	readonly needsRight = computed(() => this.packagesError().includes('read:packages'));
	rightAdded(): void {
		this.signing.set(false);
		void this.pq.refetch();
	}
	icon(kind: string): string {
		return { dir: 'tabler/folder', module: 'tabler/folder-symlink', link: 'tabler/link' }[kind] ?? 'tabler/file';
	}
	openEntry(path: string, kind: string): void {
		this.nav.at(this.ref(), path, kind === 'dir' || kind === 'module' ? 'tree' : 'blob');
	}
	toggle(which: 'add' | 'code'): void {
		this.menu.set(this.menu() === which ? null : which);
	}
	add(mode: 'new' | 'upload'): void {
		this.menu.set(null);
		this.nav.go({ tab: 'files', type: mode });
	}
	copy(text: string): void {
		const done = () => {
			this.copied.set(text);
			setTimeout(() => this.copied.set(''), 1500);
		};
		if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(done, () => undefined);
	}
	/** Download ZIP: GitHub's .zip of the ref, saved under its own name. */
	async zip(): Promise<void> {
		this.zipping.set(true);
		this.zipError.set('');
		try {
			save(
				await this.api.codeZip(this.nav.p(), this.nav.r(), this.ref()),
				`${this.info().name}-${this.ref().replace(/\//g, '-')}.zip`,
			);
			this.menu.set(null);
		} catch (error) {
			this.zipError.set((error as Error).message);
		} finally {
			this.zipping.set(false);
		}
	}
	editAbout(): void {
		this.aboutText.set(this.info().description ?? '');
		this.aboutHome.set(this.info().homepage ?? '');
		this.aboutTopics.set(this.info().topics.join(' '));
		this.about.set(true);
	}
	readonly aboutRun = (pin: string) =>
		this.api.codeChange(this.nav.p(), this.nav.r(), 'about', {
			pin,
			description: this.aboutText().trim(),
			homepage: this.aboutHome().trim(),
			topics: this.aboutTopics()
				.split(/[\s,]+/)
				.map((t) => t.trim().toLowerCase())
				.filter(Boolean),
		});
	changed(): void {
		this.about.set(false);
		void this.queries.invalidateQueries({ queryKey: ['code-repo'] });
	}
}

/** Saves bytes under a name, as the browser's download. */
export function save(blob: Blob, name: string): void {
	const a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
