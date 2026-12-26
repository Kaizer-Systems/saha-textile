import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { TABLE_ROWS } from '../kit/blocks';
import { KitIconDirective } from '../kit/ic';
import { KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { Picture } from '../shared/picture';

import type { AccountPerson, AuditEntry } from '@saha-textile/release-console-contracts';

/** One row: what happened, with the picture of who did it. */
interface AuditRow {
	at: string;
	/** Their name; "the console" for its own work, "before accounts" for rows older than the accounts. */
	name: string;
	person: AccountPerson | null;
	project: string;
	action: string;
	detail: string;
}

/**
 * Who did what, newest first (brief "Console Sign-in and Access", 25 Dec 2026): a table with a Who column on a desktop,
 * a list with each person's picture on a phone and a tablet. Console level and project level draw the same.
 */
@Component({
	selector: 'rc-audit-list',
	imports: [KitIconDirective, KitPanel, Picture],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<div class="pgh">{{ title() }}</div>
			<div class="plist">
				@for (r of shown(); track $index) {
					<div class="li">
						@if (r.person; as p) {
							<rc-picture
								[person]="p"
								[size]="34"
							/>
						} @else {
							<span class="bx">
								<i
									class="ic"
									rcIc="tabler/history"
								></i>
							</span>
						}
						<span style="min-width: 0">
							<span
								class="clamp"
								style="-webkit-line-clamp: 2; overflow-wrap: anywhere"
							>
								{{ r.detail }}
							</span>
							<small>{{ under(r) }}</small>
						</span>
						<span class="chev">›</span>
					</div>
				} @empty {
					<div
						class="li"
						style="grid-template-columns: minmax(0, 1fr)"
					>
						{{ nothing() }}
					</div>
				}
			</div>
		} @else {
			<rc-k-panel
				icon="tabler/history"
				[title]="title()"
			>
				<div style="overflow: hidden">
					<table class="tb">
						<thead>
							<tr>
								<th>When</th>
								<th>Who</th>
								@if (projectName()) {
									<th>Project</th>
								}
								<th>Action</th>
								<th>Detail</th>
							</tr>
						</thead>
						<tbody>
							@for (r of shown(); track $index) {
								<tr>
									<td style="white-space: nowrap">
										<b>{{ r.at }}</b>
									</td>
									<td>
										@if (r.person; as p) {
											<span
												class="row"
												style="gap: 9px; flex-wrap: nowrap"
											>
												<rc-picture
													[person]="p"
													[size]="24"
												/>
												{{ r.name }}
											</span>
										} @else {
											<span class="m">{{ r.name }}</span>
										}
									</td>
									@for (cell of cellsOf(r); track $index) {
										<td
											class="mono"
											style="font-size: 12px"
										>
											<div class="clamp">{{ cell }}</div>
										</td>
									}
								</tr>
							} @empty {
								<tr>
									<td [attr.colspan]="projectName() ? 5 : 4">
										<b>{{ nothing() }}</b>
									</td>
								</tr>
							}
						</tbody>
					</table>
				</div>
				@if (more(); as n) {
					<div
						class="mono m"
						style="font-size: 11.5px"
						role="button"
						tabindex="0"
						(click)="all.set(true)"
						(keydown.enter)="all.set(true)"
					>
						+ {{ n }} more
					</div>
				}
			</rc-k-panel>
		}
		@if (vp.phone() && more()) {
			<div
				class="mono m"
				style="font-size: 11.5px"
				role="button"
				tabindex="0"
				(click)="all.set(true)"
				(keydown.enter)="all.set(true)"
			>
				+ {{ more() }} more
			</div>
		}
	`,
})
export class AuditList {
	protected readonly vp = inject(Viewport);
	readonly title = input('Who did what, newest first');
	readonly entries = input.required<AuditEntry[] | undefined>();
	/** At the console level, the name of the project a row is about; none inside a project. */
	readonly projectName = input<((id: string | null) => string) | null>(null);
	/** Every row, not only the first ten. */
	protected readonly all = signal(false);

	private readonly rows = computed<AuditRow[]>(() =>
		(this.entries() ?? []).map((e) => ({
			at: when(e.at),
			name: e.who ? (e.who.id ? e.who.name : 'the console') : 'before accounts',
			person: e.who?.id ? { ...e.who, id: e.who.id } : null,
			project: this.projectName()?.(e.projectId) ?? '',
			action: e.action,
			detail: e.detail,
		})),
	);
	protected readonly shown = computed(() => (this.all() ? this.rows() : this.rows().slice(0, TABLE_ROWS.desk)));
	protected readonly more = computed(() => this.rows().length - this.shown().length);
	protected readonly nothing = computed(() => (this.entries() ? 'Nothing has happened yet.' : 'Reading the audit…'));

	protected cellsOf(r: AuditRow): string[] {
		return this.projectName() ? [r.project, r.action, r.detail] : [r.action, r.detail];
	}
	/** The phone's line under what happened: when, who, where, and the action's own word. */
	protected under(r: AuditRow): string {
		return [r.at, r.name, r.project, r.action].filter(Boolean).join(' · ');
	}
}
