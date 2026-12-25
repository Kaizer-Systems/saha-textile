import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';

import { AccountActDialog, AddAccountDialog } from './account-dialogs';
import { ConsoleApi } from '../data/console-api';
import { KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { when } from '../pages/format-time';
import { Picture } from '../shared/picture';

import type { AccountRow } from '@saha-textile/release-console-contracts';

/**
 * Console settings › Accounts (brief "Console Sign-in and Access", 25 Dec 2026): everyone who can sign in, how, and when
 * they last did; Add an account…, and for someone else Reset PIN… and Remove…. Your own row says "you".
 */
@Component({
	selector: 'rc-accounts-card',
	imports: [AccountActDialog, AddAccountDialog, KitPanel, Picture],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@if (vp.phone()) {
			<div class="pgh">Accounts</div>
			<div class="plist">
				@for (r of rows.data(); track r.id) {
					<div
						class="li"
						[attr.role]="r.current ? null : 'button'"
						[attr.tabindex]="r.current ? null : 0"
						(click)="open(r)"
						(keydown.enter)="open(r)"
					>
						<rc-picture
							[person]="r"
							[size]="34"
						/>
						<span style="min-width: 0; overflow-wrap: anywhere">
							{{ r.name }}
							<small>{{ under(r) }}</small>
						</span>
						@if (r.current) {
							<span class="chipg c">you</span>
						} @else {
							<span class="chev">›</span>
						}
					</div>
				} @empty {
					<div
						class="li"
						style="grid-template-columns: minmax(0, 1fr)"
					>
						{{ waiting() }}
					</div>
				}
			</div>
			<button
				type="button"
				class="btn p"
				style="justify-content: center"
				(click)="adding.set(true)"
			>
				Add an account…
			</button>
		} @else {
			<rc-k-panel
				title="Accounts"
				icon="tabler/users"
			>
				<div style="overflow-x: auto">
					<table class="tb">
						<thead>
							<tr>
								<th>Person</th>
								<th>Login ID</th>
								<th>Email</th>
								<th>Signs in with</th>
								<th>Last sign-in</th>
								<th><span hidden>Actions</span></th>
							</tr>
						</thead>
						<tbody>
							@for (r of rows.data(); track r.id) {
								<tr>
									<td>
										<span
											class="row"
											style="gap: 10px; flex-wrap: nowrap"
										>
											<rc-picture
												[person]="r"
												[size]="30"
											/>
											<b>{{ r.name }}</b>
										</span>
									</td>
									<td
										class="mono"
										style="font-size: 12px"
									>
										{{ r.login }}
									</td>
									<td
										class="mono"
										style="font-size: 12px; overflow-wrap: anywhere"
									>
										{{ r.email }}
									</td>
									<td>{{ waysOf(r) }}</td>
									<td
										class="mono"
										style="font-size: 12px"
									>
										{{ when(r.lastSignIn) }}
									</td>
									<td style="text-align: right">
										@if (r.current) {
											<span class="chipg c">you</span>
										} @else {
											<span
												class="row"
												style="gap: 8px; justify-content: flex-end"
											>
												<button
													type="button"
													class="btn"
													style="padding: 6px 10px; font-size: 12px"
													[attr.aria-label]="'Reset the PIN of ' + r.name"
													(click)="acting.set({ row: r, start: 'reset' })"
												>
													Reset PIN…
												</button>
												<button
													type="button"
													class="btn"
													style="padding: 6px 10px; font-size: 12px"
													[attr.aria-label]="'Remove ' + r.name"
													(click)="acting.set({ row: r, start: 'remove' })"
												>
													Remove…
												</button>
											</span>
										}
									</td>
								</tr>
							} @empty {
								<tr>
									<td colspan="6">
										<b>{{ waiting() }}</b>
									</td>
								</tr>
							}
						</tbody>
					</table>
				</div>
				<div
					class="t m"
					style="font-size: 13px"
				>
					Everyone here can do everything in the console. Each change asks for that person’s own PIN, and
					Audit keeps their name.
				</div>
				<div
					class="row"
					style="flex-wrap: wrap"
				>
					<button
						type="button"
						class="btn p"
						(click)="adding.set(true)"
					>
						Add an account…
					</button>
				</div>
			</rc-k-panel>
		}
		@if (adding()) {
			<rc-add-account (closed)="adding.set(false)" />
		}
		@if (acting(); as a) {
			<rc-account-act
				[row]="a.row"
				[start]="a.start"
				(closed)="acting.set(null)"
			/>
		}
	`,
})
export class AccountsCard {
	private readonly api = inject(ConsoleApi);
	protected readonly vp = inject(Viewport);
	protected readonly when = when;
	protected readonly rows = injectQuery(() => ({ queryKey: ['accounts'], queryFn: () => this.api.accounts() }));
	protected readonly adding = signal(false);
	protected readonly acting = signal<{ row: AccountRow; start: 'choose' | 'reset' | 'remove' } | null>(null);

	protected waiting(): string {
		return this.rows.isError() ? 'The console API is not answering.' : 'Reading the accounts…';
	}
	/** A person who came with a moved console has no way in here until a code gives them one. */
	protected waysOf(r: AccountRow): string {
		return r.signsInWith.join(', ') || 'no PIN here yet';
	}
	/** The phone's line under the name: login ID, ways in, last sign-in. */
	protected under(r: AccountRow): string {
		return [r.login, this.waysOf(r), ...(r.lastSignIn ? [when(r.lastSignIn)] : [])].join(' · ');
	}
	protected open(r: AccountRow): void {
		if (!r.current) this.acting.set({ row: r, start: 'choose' });
	}
}
