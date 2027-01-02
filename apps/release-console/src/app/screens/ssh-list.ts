import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { QueryClient } from '@tanstack/angular-query-experimental';

import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { type KitBlock, KitBlocks } from '../kit/blocks';
import { KitDialog } from '../kit/dialog';
import { CloudWaitView, injectCloudWait } from '../shared/cloud-wait';
import { PIN_LENGTH, PinBoxes } from '../shared/pin-boxes';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Who may sign in over SSH to the project's servers through Cloudflare Access (owner, 21 Nov: a
 * list, more people added when needed). Changing it rewrites every server's Access rule, after the PIN.
 */
@Component({
	selector: 'rc-ssh-list',
	imports: [PinBoxes, KitBlocks, KitDialog, CloudWaitView],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-k-blocks [blocks]="blocks()" />
		@if (editing()) {
			<rc-k-dialog
				title="Who may sign in over SSH"
				(closed)="editing.set(false)"
			>
				<form
					style="display: contents"
					(submit)="$event.preventDefault(); save()"
				>
					<div class="fld">
						<label>People</label>
						@if (draft().length) {
							<div
								class="row"
								style="flex-wrap: wrap"
							>
								@for (e of draft(); track e) {
									<span
										class="chipg c"
										role="button"
										tabindex="0"
										[attr.aria-label]="'Remove ' + e"
										(click)="remove(e)"
										(keydown.enter)="remove(e)"
									>
										{{ e }} ✕
									</span>
								}
							</div>
						}
						<input
							class="in"
							type="email"
							placeholder="an email, Enter"
							aria-label="Add a person who may sign in over SSH"
							(keydown.enter)="$event.preventDefault(); add($any($event.target))"
							(blur)="add($any($event.target))"
						/>
					</div>
					<!-- On the console's server: who is added or removed, then 5 seconds (round 7 Dec, part A). -->
					<rc-cloud-wait [wait]="wait" />
					<div class="fld">
						<label>PIN</label>
						<rc-pin-boxes
							label="Console PIN to change the SSH list"
							[autofocus]="false"
							[disabled]="busy()"
							(changed)="pin.set($event)"
						/>
						@if (message(); as m) {
							<span class="err">{{ m }}</span>
						}
					</div>
					<div
						class="row"
						style="justify-content: flex-end"
					>
						<button
							type="button"
							class="btn"
							(click)="editing.set(false)"
						>
							Cancel
						</button>
						<button
							type="submit"
							class="btn p"
							[disabled]="!draft().length || pin().length !== pinLength || busy() || !wait.ready()"
						>
							{{ busy() ? 'Saving…' : wait.label('Save') }}
						</button>
					</div>
				</form>
			</rc-k-dialog>
		}
	`,
})
export class SshList {
	private readonly api = inject(ConsoleApi);
	private readonly ctx = inject(ConsoleContext);
	private readonly queries = inject(QueryClient);
	protected readonly pinLength = PIN_LENGTH;
	protected readonly saved = computed(() => this.ctx.project()?.sshEmails ?? []);
	protected readonly editing = signal(false);
	protected readonly draft = signal<string[]>([]);
	/** The list as it was opened, sent with the save. */
	private readonly was = signal<string[]>([]);
	protected readonly pin = signal('');
	protected readonly busy = signal(false);
	protected readonly message = signal('');
	/** On the console's server, the list as it would be saved waits 5 s after it is shown (part A). */
	protected readonly wait = injectCloudWait(() =>
		this.editing() && this.draft().length
			? {
					method: 'PUT',
					path: `/api/projects/${this.ctx.projectId() ?? ''}/ssh-emails`,
					body: { emails: this.draft(), was: this.was() },
				}
			: null,
	);
	/** The approved frame: the card, its empty state until someone is added, and the way to change it. */
	protected readonly blocks = computed<KitBlock[]>(() => {
		const saved = this.saved();
		const change = { t: 'Change', run: () => this.open() };
		return [
			{
				k: 'card',
				title: `Who may sign in over SSH · ${saved.length}`,
				chips: saved.map((t) => ({ t })),
				empty: saved.length
					? undefined
					: { title: "Nobody yet: the first server's Create asks for at least one email.", act: change },
				items: [
					{
						k: 'note',
						t: "Each server's SSH goes through its Cloudflare tunnel; Access lets in the deploy job's own token and these people, with a one-time code sent to their email.",
					},
				],
				buttons: [change],
			},
		];
	});

	protected open(): void {
		this.was.set(this.saved());
		this.draft.set([...this.saved()]);
		this.message.set('');
		this.editing.set(true);
	}
	protected add(input: HTMLInputElement): void {
		const e = input.value.trim().toLowerCase();
		if (!EMAIL.test(e)) return;
		input.value = '';
		if (!this.draft().includes(e)) this.draft.set([...this.draft(), e]);
	}
	protected remove(e: string): void {
		this.draft.set(this.draft().filter((x) => x !== e));
	}
	protected async save(): Promise<void> {
		this.busy.set(true);
		try {
			const r = await this.api.setSshEmails(this.ctx.projectId() ?? '', {
				pin: this.pin(),
				emails: this.draft(),
				was: this.was(),
			});
			this.message.set(
				r.hosts.length ? `Saved; Access updated on ${r.hosts.join(', ')}.` : 'Saved; no server has SSH yet.',
			);
			this.editing.set(false);
		} catch (err) {
			this.message.set(err instanceof Error ? err.message : 'The console API did not answer.');
		} finally {
			// Read again after a refusal too: it may be that somebody else changed the list.
			await this.queries.invalidateQueries({ queryKey: ['projects'] });
			this.busy.set(false);
		}
	}
}
