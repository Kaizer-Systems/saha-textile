import { NgTemplateOutlet } from '@angular/common';
import {
	ChangeDetectionStrategy,
	Component,
	type ElementRef,
	computed,
	inject,
	input,
	signal,
	viewChild,
} from '@angular/core';
import { Router } from '@angular/router';

import { VENDOR_NAMES } from '@saha-textile/release-console-contracts';
import { injectQuery } from '@tanstack/angular-query-experimental';

import { AddProject } from './add-project';
import { when } from './format-time';
import { PageHead } from './page-head';
import { ConsoleMoveCard } from '../console-move/move-card';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { DevicesPage } from '../devices/devices-page';
import { type KitBlock, KitBlocks, type KitButton } from '../kit/blocks';
import { KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { CONSOLE_PAGE_ICONS } from '../shared/icons';

import type { Project, Vendor } from '@saha-textile/release-console-contracts';

/** The console level: all projects by workspace, Add a project, Attention, Audit, Devices and alerts, Console settings. */
@Component({
	selector: 'rc-console-page',
	imports: [NgTemplateOutlet, PageHead, AddProject, ConsoleMoveCard, DevicesPage, KitBlocks, KitPanel],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@switch (page()) {
			@case ('add') {
				<rc-add-project />
			}
			@case ('devices') {
				<!-- Settings › Devices and alerts (Servers Anywhere brief D2.8). -->
				<rc-devices-page />
			}
			@case ('settings') {
				<rc-page-head
					title="Console settings"
					[icon]="icons['settings'] ?? ''"
					[actions]="settingsActions"
				/>
				<!-- Where the console runs (move brief D1–D6): its server or the Mac, and moving the data between them. -->
				<rc-console-move />
				<div
					[class]="vp.phone() ? '' : 'g2'"
					[style.display]="vp.phone() ? 'contents' : null"
				>
					<rc-k-panel
						title="Lock"
						icon="tabler/lock"
					>
						<div
							class="t m"
							style="font-size: 13px"
						>
							The console locks when this tab closes, after 15 idle minutes (12 hours when this device
							signed in with its passkey), and when its local API restarts.
						</div>
						@if (!vp.phone()) {
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								<button
									type="button"
									class="btn"
									(click)="lockNow()"
								>
									Lock now
								</button>
							</div>
						}
					</rc-k-panel>
					@if (vp.phone()) {
						<button
							type="button"
							class="btn"
							style="justify-content: center"
							(click)="lockNow()"
						>
							Lock now
						</button>
					}
					<form
						#pinForm
						style="display: contents"
						(submit)="changePin($event, cur.value, next.value)"
					>
						<rc-k-panel
							title="Change PIN"
							icon="tabler/dialpad"
						>
							<div class="fld">
								<label for="rc-pin-current">Current PIN</label>
								<input
									#cur
									id="rc-pin-current"
									class="in"
									type="password"
									inputmode="numeric"
									maxlength="6"
									autocomplete="off"
								/>
							</div>
							<div class="fld">
								<label for="rc-pin-new">New PIN</label>
								<input
									#next
									id="rc-pin-new"
									class="in"
									type="password"
									inputmode="numeric"
									maxlength="6"
									autocomplete="off"
								/>
							</div>
							@if (pinMessage(); as m) {
								<div
									class="t"
									style="font-size: 13px"
									role="status"
								>
									{{ m }}
								</div>
							}
							@if (!vp.phone()) {
								<div
									class="row"
									style="flex-wrap: wrap"
								>
									<button
										type="submit"
										class="btn p"
									>
										Change PIN
									</button>
								</div>
							}
						</rc-k-panel>
						@if (vp.phone()) {
							<button
								type="submit"
								class="btn"
								style="justify-content: center"
							>
								Change PIN
							</button>
						}
					</form>
				</div>
				@let l = lock.data();
				<form
					style="display: contents"
					(submit)="savePassword($event)"
				>
					<rc-k-panel
						title="Sign in with a PIN or a password"
						icon="tabler/password"
					>
						@if (l) {
							<dl
								class="xkv"
								style="font-size: 12.5px; gap: 8px 16px"
							>
								<dt>PIN</dt>
								<dd>set</dd>
								<dt>Password</dt>
								<dd>{{ l.passwordSet ? 'set' : 'not set' }}</dd>
								<dt>The lock screen opens with</dt>
								<dd>{{ l.passwordSet && l.preferred === 'password' ? 'the password' : 'the PIN' }}</dd>
							</dl>
							<div class="fld">
								<label for="rc-signin-pin">PIN</label>
								<input
									id="rc-signin-pin"
									name="pin"
									class="in"
									type="password"
									inputmode="numeric"
									maxlength="6"
									autocomplete="off"
									aria-label="Your PIN, to confirm"
									(input)="signInPin.set($any($event.target).value)"
								/>
							</div>
							<div class="fld">
								<label for="rc-signin-password">
									{{ l.passwordSet ? 'New password' : 'Password' }}
								</label>
								<input
									id="rc-signin-password"
									name="password"
									class="in"
									type="password"
									autocomplete="new-password"
									placeholder="12 or more characters"
								/>
							</div>
							<div class="fld">
								<label for="rc-signin-again">Again</label>
								<input
									id="rc-signin-again"
									name="again"
									class="in"
									type="password"
									autocomplete="new-password"
								/>
							</div>
							<div
								class="t m"
								style="font-size: 13px"
							>
								Both are kept only as one-way hashes in the console's own database. Every change here
								needs your PIN. Wrong tries of either count toward the same 15-minute lock.
							</div>
							@if (signInMessage(); as m) {
								<div
									class="t"
									style="font-size: 13px"
									role="status"
								>
									{{ m }}
								</div>
							}
							@if (!vp.phone()) {
								<div
									class="row"
									style="flex-wrap: wrap"
								>
									<ng-container [ngTemplateOutlet]="signInButtons" />
								</div>
							}
						} @else {
							<div
								class="t m"
								style="font-size: 13px"
							>
								{{
									lock.isError()
										? 'The console API is not answering.'
										: 'Reading how the console opens…'
								}}
							</div>
						}
					</rc-k-panel>
					@if (l && vp.phone()) {
						<ng-container [ngTemplateOutlet]="signInButtons" />
					}
					<ng-template #signInButtons>
						@if (l) {
							<button
								type="submit"
								[class]="vp.phone() ? 'btn' : 'btn p'"
								[style.justify-content]="vp.phone() ? 'center' : null"
							>
								{{ l.passwordSet ? 'Change password' : 'Set password' }}
							</button>
							@if (l.passwordSet) {
								<button
									type="button"
									class="btn"
									[style.justify-content]="vp.phone() ? 'center' : null"
									[attr.aria-pressed]="l.preferred === 'pin'"
									(click)="choose('pin', signInPin())"
								>
									Open with the PIN
								</button>
								<button
									type="button"
									class="btn"
									[style.justify-content]="vp.phone() ? 'center' : null"
									[attr.aria-pressed]="l.preferred === 'password'"
									(click)="choose('password', signInPin())"
								>
									Open with the password
								</button>
								<button
									type="button"
									class="btn d"
									[style.justify-content]="vp.phone() ? 'center' : null"
									(click)="removePassword(signInPin())"
								>
									Remove password
								</button>
							}
						}
					</ng-template>
				</form>
			}
			@default {
				<rc-page-head
					[title]="heading()"
					[icon]="icons[page()] ?? icons['projects'] ?? ''"
					[actions]="headActions()"
				/>
				<rc-k-blocks
					[blocks]="blocks()"
					[icon]="icons[page()] ?? icons['projects'] ?? ''"
				/>
			}
		}
	`,
})
export class ConsolePage {
	protected readonly router = inject(Router);
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	protected readonly vp = inject(Viewport);
	private readonly pinForm = viewChild<ElementRef<HTMLFormElement>>('pinForm');
	readonly page = input('projects');
	protected readonly when = when;
	protected readonly icons = CONSOLE_PAGE_ICONS;
	protected readonly pinMessage = signal('');
	protected readonly signInMessage = signal('');
	/** The PIN typed on the sign-in card, for its buttons that are not the form's own submit. */
	protected readonly signInPin = signal('');
	protected readonly lock = injectQuery(() => ({
		queryKey: ['lock-status'],
		queryFn: () => this.api.lockStatus(),
		enabled: this.page() === 'settings',
	}));

	protected readonly counts = injectQuery(() => ({
		queryKey: ['attention-counts'],
		queryFn: () => this.api.attentionCounts(),
		enabled: this.page() === 'attention',
	}));
	protected readonly audit = injectQuery(() => ({
		queryKey: ['audit', null],
		queryFn: () => this.api.audit(null),
		enabled: this.page() === 'audit',
	}));

	/** The title of each page as the approved frames name it. */
	protected readonly heading = computed(
		() => ({ attention: 'Attention', audit: 'Audit' })[this.page()] ?? 'All projects',
	);
	/** The main action by the title: Add a project on All projects; Change PIN on Console settings. */
	protected readonly headActions = computed<KitButton[]>(() =>
		this.page() === 'attention' || this.page() === 'audit'
			? []
			: [{ t: 'Add a project', primary: true, run: () => void this.router.navigate(['/console', 'add']) }],
	);
	protected readonly settingsActions: KitButton[] = [
		{ t: 'Change PIN', primary: true, run: () => this.pinForm()?.nativeElement.requestSubmit() },
	];

	private readonly all = computed(() => this.ctx.projects.data()?.projects ?? []);
	protected readonly workspaces = computed(() => [...new Set(this.all().map((p) => p.workspace))]);
	protected inWorkspace(ws: string): Project[] {
		return this.all().filter((p) => p.workspace === ws);
	}
	protected projectName(id: string | null): string {
		return id ? (this.all().find((p) => p.id === id)?.name ?? id) : 'Console';
	}
	protected sourcesOf(p: Project): Vendor[] {
		return [...new Set(p.repositories.map((r) => r.sourceCode.vendor))];
	}
	protected envsOf(p: Project): { name: string; label: string; local: boolean }[] {
		const seen = new Map<string, { name: string; label: string; local: boolean }>();
		for (const e of p.repositories.flatMap((r) => r.environments))
			if (!seen.has(e.name)) seen.set(e.name, { name: e.name, label: e.label, local: e.cloudId === null });
		return [...seen.values()];
	}
	protected cloudsOf(p: Project): Vendor[] {
		return [...new Set(p.repositories.flatMap((r) => r.cloud.map((c) => c.vendor)))];
	}
	protected edgesOf(p: Project): Vendor[] {
		return [...new Set(p.repositories.flatMap((r) => r.edge.map((e) => e.vendor)))];
	}

	/** Each page's body in the kit, as the approved frames draw it. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		if (this.page() === 'attention') return this.attentionBlocks();
		if (this.page() === 'audit') return this.auditBlocks();
		return this.projectBlocks();
	});

	/** All projects: a card per project, workspace by workspace. */
	private projectBlocks(): KitBlock[] {
		const names = (vs: Vendor[]) => vs.map((v) => VENDOR_NAMES[v]).join(', ');
		const cards = this.workspaces().flatMap((ws) =>
			this.inWorkspace(ws).map((p): KitBlock => ({
				k: 'card',
				title: p.name,
				icon: 'tabler/folder',
				items: [
					{
						k: 'kv',
						pairs: [
							['Workspace', ws],
							[
								'Source code',
								`${names(this.sourcesOf(p))} · ${p.repositories.length} repo${p.repositories.length === 1 ? '' : 's'}`,
							],
							[
								'Environments',
								this.envsOf(p)
									.map((e) => e.label)
									.join(' '),
							],
							['Cloud', names(this.cloudsOf(p)) || 'this computer'],
							['Edge and DNS', names(this.edgesOf(p)) || '—'],
						],
					},
				],
				buttons: [{ t: 'Open ›', primary: true, run: () => this.open(p.id, 'overview') }],
			})),
		);
		if (cards.length || !this.ctx.projects.data()) return cards;
		return [
			{
				k: 'card',
				title: '',
				empty: {
					title: 'No projects yet.',
					text: 'Add a project to choose its repositories, environments, cloud and edge platforms; then connect each one on its Connections tab.',
					act: {
						t: 'Add a project',
						primary: true,
						run: () => void this.router.navigate(['/console', 'add']),
					},
				},
			},
		];
	}

	/** Attention: what needs the owner, per project, by count only. */
	private attentionBlocks(): KitBlock[] {
		const note = "The console level never shows a project's data; open the project to see what each item is.";
		if (this.counts.isPending())
			return [
				{
					k: 'card',
					title: 'What needs you · names and counts only',
					items: [{ k: 'note', t: 'Asking each project…' }],
				},
			];
		return [
			{
				k: 'card',
				title: 'What needs you · names and counts only',
				items: [
					{
						k: 'table',
						head: ['Project', 'Needs you', ''],
						rows: (this.counts.data() ?? []).map((c) => ({
							id: c.projectId,
							cells: [
								{ t: c.name },
								{ t: c.count ? `${c.count} items` : 'nothing', pill: c.count ? 'a' : 'g' },
								{ t: 'Open ›', act: () => this.open(c.projectId, 'attention') },
							],
						})),
						open: (row) => this.open(row.id, 'attention'),
						empty: 'No projects yet.',
					},
					{ k: 'note', t: note },
				],
			},
		];
	}

	/** Audit: who did what across the console, newest first. */
	private auditBlocks(): KitBlock[] {
		return [
			{
				k: 'card',
				title: 'Who did what, newest first · this computer',
				items: [
					{
						k: 'table',
						head: ['When', 'Project', 'Action', 'Detail'],
						rows: (this.audit.data() ?? []).map((e, i) => ({
							id: String(i),
							cells: [
								{ t: when(e.at) },
								{ t: this.projectName(e.projectId) },
								{ t: e.action },
								{ t: e.detail },
							],
						})),
						empty: this.audit.isPending() ? 'Reading the audit…' : 'Nothing has happened yet.',
					},
				],
			},
		];
	}

	protected open(projectId: string, page: string): void {
		void this.router.navigate(['/p', projectId, page]);
	}
	protected lockNow(): void {
		void this.api.lockNow();
	}
	protected async savePassword(e: Event): Promise<void> {
		e.preventDefault();
		const form = e.target as HTMLFormElement;
		const field = (name: string) => form.querySelector<HTMLInputElement>(`input[name=${name}]`)?.value ?? '';
		const [pin, password, again] = [field('pin'), field('password'), field('again')];
		if (password.length < 12) return this.signInMessage.set('Use 12 or more characters.');
		if (password !== again) return this.signInMessage.set('The two passwords differ.');
		await this.signIn(() => this.api.setPassword(pin, password), 'Password saved.', e.target as HTMLFormElement);
	}
	protected async removePassword(pin: string): Promise<void> {
		await this.signIn(() => this.api.removePassword(pin), 'Password removed; the PIN stays the way in.');
	}
	protected async choose(method: 'pin' | 'password', pin: string): Promise<void> {
		await this.signIn(
			() => this.api.setPreferred(pin, method),
			`The lock screen now opens with the ${method === 'pin' ? 'PIN' : 'password'}.`,
		);
	}
	private async signIn(work: () => Promise<unknown>, done: string, form?: HTMLFormElement): Promise<void> {
		try {
			await work();
			this.signInMessage.set(done);
			form?.reset();
			if (form) this.signInPin.set('');
			await this.lock.refetch();
		} catch (err) {
			this.signInMessage.set((err as Error).message);
		}
	}

	protected async changePin(e: Event, current: string, next: string): Promise<void> {
		e.preventDefault();
		if (!/^\d{6}$/.test(current) || !/^\d{6}$/.test(next)) {
			this.pinMessage.set('Both PINs are 6 digits.');
			return;
		}
		try {
			await this.api.changePin(current, next);
			this.pinMessage.set('PIN changed.');
			(e.target as HTMLFormElement).reset();
		} catch (err) {
			this.pinMessage.set((err as Error).message);
		}
	}
}
