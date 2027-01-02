import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, type WritableSignal, effect, inject, signal } from '@angular/core';

import { DetailFields } from './detail-fields';
import { type DetailErrors, type DetailsTyped, checkDetails } from './details';
import { squareOf } from './photo-file';
import { ConsoleApi } from '../data/console-api';
import { injectMe } from '../data/me';
import { ConsoleSession } from '../data/session';
import { KitPanel } from '../kit/panel';
import { Viewport } from '../kit/viewport';
import { PageHead } from '../pages/page-head';
import { CONSOLE_PAGE_ICONS } from '../shared/icons';
import { Picture } from '../shared/picture';

/** A form's field by its name. */
const valueOf = (form: HTMLFormElement, name: string): string => String(new FormData(form).get(name));
const PIN = /^\d{6}$/;

/**
 * Profile (brief "Console Sign-in and Access", 25 Dec 2026): the person's own picture, their name, email and login ID,
 * their PIN, and whether the sign-in asks for the PIN or a password. Each change asks for the PIN.
 */
@Component({
	selector: 'rc-profile-page',
	imports: [NgTemplateOutlet, DetailFields, KitPanel, PageHead, Picture],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		<rc-page-head
			title="Profile"
			[icon]="icon"
		/>
		@if (person(); as me) {
			<div
				[class]="vp.phone() ? '' : 'g2'"
				[style.display]="vp.phone() ? 'contents' : null"
			>
				<rc-k-panel
					title="Your picture"
					icon="tabler/photo"
				>
					@if (!me.photo) {
						<span
							k-ch
							class="chipg c"
						>
							default
						</span>
					}
					<div
						class="row"
						style="gap: 20px; align-items: center; flex-wrap: nowrap"
					>
						<rc-picture
							style="margin: 6px"
							[person]="me"
							[size]="96"
							[ring]="true"
						/>
						<div style="display: grid; gap: 8px; min-width: 0">
							<span style="font: 600 15px var(--f-body)">
								{{ me.photo ? 'Your own photo' : 'Your default picture' }}
							</span>
							<div
								class="t m"
								style="font-size: 13px"
							>
								{{
									me.photo
										? 'Shown at sign-in, in the top bar, in Accounts and in Audit.'
										: 'Made from your account, so everyone gets a different one. It stays until you upload a photo.'
								}}
							</div>
						</div>
					</div>
					<div
						class="t m"
						style="font-size: 13px"
					>
						JPG, PNG or WebP, up to 10 MB. The middle square is kept, at 256 × 256, in the console’s own
						database.
					</div>
					@if (photoMessage(); as m) {
						<div
							class="t"
							style="font-size: 13px"
							role="status"
						>
							{{ m }}
						</div>
					}
					<input
						#file
						type="file"
						hidden
						accept="image/jpeg,image/png,image/webp"
						aria-label="Photo file"
						(change)="choosePhoto(file)"
					/>
					@if (!vp.phone()) {
						<div
							class="row"
							style="flex-wrap: wrap"
						>
							<ng-container [ngTemplateOutlet]="photoButtons" />
						</div>
					}
				</rc-k-panel>
				@if (vp.phone()) {
					<ng-container [ngTemplateOutlet]="photoButtons" />
				}
				<ng-template #photoButtons>
					<button
						type="button"
						class="btn p"
						[style.justify-content]="vp.phone() ? 'center' : null"
						[disabled]="photoBusy()"
						(click)="file.click()"
					>
						{{ photoBusy() ? 'Saving…' : me.photo ? 'Change the photo…' : 'Upload a photo…' }}
					</button>
					@if (me.photo) {
						<button
							type="button"
							class="btn"
							[style.justify-content]="vp.phone() ? 'center' : null"
							[disabled]="photoBusy()"
							(click)="useDefault()"
						>
							Use the default picture
						</button>
					}
				</ng-template>
				<form
					style="display: contents"
					(submit)="saveDetails($event)"
				>
					<rc-k-panel
						title="Your details"
						icon="tabler/id"
					>
						<rc-detail-fields
							prefix="rc-me-"
							[own]="true"
							[(typed)]="details"
							[(errors)]="errors"
						/>
						<div class="fld">
							<label for="rc-me-pin">PIN, to confirm</label>
							<input
								id="rc-me-pin"
								name="pin"
								class="in"
								type="password"
								inputmode="numeric"
								maxlength="6"
								autocomplete="off"
							/>
						</div>
						@if (detailsMessage(); as m) {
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
									[disabled]="busy()"
								>
									Save
								</button>
							</div>
						}
					</rc-k-panel>
					@if (vp.phone()) {
						<button
							type="submit"
							class="btn p"
							style="justify-content: center"
							[disabled]="busy()"
						>
							Save
						</button>
					}
				</form>
			</div>
			<div
				[class]="vp.phone() ? '' : 'g2'"
				[style.display]="vp.phone() ? 'contents' : null"
			>
				<form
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
									[disabled]="busy()"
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
							[disabled]="busy()"
						>
							Change PIN
						</button>
					}
				</form>
				@if (mine.query.data(); as l) {
					<form
						style="display: contents"
						(submit)="savePassword($event)"
					>
						<rc-k-panel
							title="Sign in with a PIN or a password"
							icon="tabler/password"
						>
							<dl
								class="xkv"
								style="font-size: 12.5px; gap: 8px 16px"
							>
								<dt>PIN</dt>
								<dd>set</dd>
								<dt>Password</dt>
								<dd>{{ l.passwordSet ? 'set' : 'not set' }}</dd>
								<dt>Sign-in opens with</dt>
								<dd>{{ l.preferred === 'password' ? 'the password' : 'the PIN' }}</dd>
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
						</rc-k-panel>
						@if (vp.phone()) {
							<ng-container [ngTemplateOutlet]="signInButtons" />
						}
						<ng-template #signInButtons>
							<button
								type="submit"
								[class]="vp.phone() ? 'btn' : 'btn p'"
								[style.justify-content]="vp.phone() ? 'center' : null"
								[disabled]="busy()"
							>
								{{ l.passwordSet ? 'Change password' : 'Set password' }}
							</button>
							@if (l.passwordSet) {
								<button
									type="button"
									class="btn"
									[style.justify-content]="vp.phone() ? 'center' : null"
									[attr.aria-pressed]="l.preferred === 'pin'"
									[disabled]="busy()"
									(click)="choose('pin', signInPin())"
								>
									Open with the PIN
								</button>
								<button
									type="button"
									class="btn"
									[style.justify-content]="vp.phone() ? 'center' : null"
									[attr.aria-pressed]="l.preferred === 'password'"
									[disabled]="busy()"
									(click)="choose('password', signInPin())"
								>
									Open with the password
								</button>
								<button
									type="button"
									class="btn d"
									[style.justify-content]="vp.phone() ? 'center' : null"
									[disabled]="busy()"
									(click)="removePassword(signInPin())"
								>
									Remove password
								</button>
							}
						</ng-template>
					</form>
				}
			</div>
		} @else {
			<rc-k-panel
				title="Your picture"
				icon="tabler/photo"
			>
				<div
					class="t m"
					style="font-size: 13px"
				>
					{{ mine.query.isError() ? 'The console API is not answering.' : 'Reading your profile…' }}
				</div>
			</rc-k-panel>
		}
	`,
})
export class ProfilePage {
	private readonly api = inject(ConsoleApi);
	private readonly session = inject(ConsoleSession);
	protected readonly vp = inject(Viewport);
	protected readonly icon = CONSOLE_PAGE_ICONS['profile'] as string;
	protected readonly mine = injectMe();
	protected readonly person = this.mine.person;

	protected readonly photoBusy = signal(false);
	protected readonly photoMessage = signal('');
	protected readonly details = signal<DetailsTyped>({ name: '', email: '', login: '' });
	protected readonly errors = signal<DetailErrors>({});
	protected readonly detailsMessage = signal('');
	protected readonly pinMessage = signal('');
	protected readonly signInMessage = signal('');
	/** The PIN typed on the sign-in card, for its buttons that are not the form's own submit. */
	protected readonly signInPin = signal('');
	/** One of the three cards is being saved: their buttons are off until it is answered. */
	protected readonly busy = signal(false);
	/** Whose details the boxes hold: they are filled once, so a later read never undoes what is being typed. */
	private filled = '';

	constructor() {
		effect(() => {
			const me = this.person();
			if (!me || this.filled === me.id) return;
			this.filled = me.id;
			this.details.set({ name: me.name, email: me.email, login: me.login });
		});
	}

	/* ----- the picture ----- */

	protected async choosePhoto(box: HTMLInputElement): Promise<void> {
		const file = box.files?.[0];
		// The same file may be chosen again after a refusal.
		box.value = '';
		if (file) await this.photo(async () => void (await this.api.savePhoto(await squareOf(file))), 'Photo saved.');
	}
	protected async useDefault(): Promise<void> {
		await this.photo(async () => void (await this.api.defaultPhoto()), 'Your default picture is back.');
	}
	private async photo(work: () => Promise<void>, done: string): Promise<void> {
		this.photoBusy.set(true);
		this.photoMessage.set('');
		try {
			await work();
			this.photoMessage.set(done);
			await this.mine.changed();
		} catch (err) {
			this.photoMessage.set((err as Error).message);
		} finally {
			this.photoBusy.set(false);
		}
	}

	/* ----- name, email and login ID ----- */

	protected async saveDetails(e: Event): Promise<void> {
		e.preventDefault();
		const form = e.target as HTMLFormElement;
		const pin = valueOf(form, 'pin');
		const checked = checkDetails(this.details());
		if ('errors' in checked) return this.errors.set(checked.errors);
		if (!PIN.test(pin)) return this.detailsMessage.set('Type your 6-digit PIN to confirm.');
		await this.save(this.detailsMessage, async () => {
			const me = await this.api.saveProfile({ ...checked.details, pin });
			this.details.set({ name: me.name, email: me.email, login: me.login });
			// Only the PIN: resetting the form would empty the other boxes too.
			(form.querySelector('input[name=pin]') as HTMLInputElement).value = '';
			// The sign-in fills in the login ID as it is now, not the one that opens nothing any more.
			this.session.belongsTo({ id: me.id, typed: me.login });
			this.session.keepId(me.login);
			await this.mine.changed();
			return 'Saved.';
		});
	}

	/** Saves one card: a second press while a first is under way does nothing, and its answer is said on the card. */
	private async save(message: WritableSignal<string>, work: () => Promise<string>): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		try {
			message.set(await work());
		} catch (err) {
			message.set((err as Error).message);
		} finally {
			this.busy.set(false);
		}
	}

	/* ----- the PIN and the password (as they were on Console settings) ----- */

	protected async changePin(e: Event, current: string, next: string): Promise<void> {
		e.preventDefault();
		if (!PIN.test(current) || !PIN.test(next)) {
			this.pinMessage.set('Both PINs are 6 digits.');
			return;
		}
		const form = e.target as HTMLFormElement;
		await this.save(this.pinMessage, async () => {
			await this.api.changePin(current, next);
			form.reset();
			return 'PIN changed.';
		});
	}

	protected async savePassword(e: Event): Promise<void> {
		e.preventDefault();
		const form = e.target as HTMLFormElement;
		const [pin, password, again] = [valueOf(form, 'pin'), valueOf(form, 'password'), valueOf(form, 'again')];
		if (password.length < 12) return this.signInMessage.set('Use 12 or more characters.');
		if (password !== again) return this.signInMessage.set('The two passwords differ.');
		await this.signIn(() => this.api.setPassword(pin, password), 'Password saved.', form);
	}
	protected async removePassword(pin: string): Promise<void> {
		await this.signIn(() => this.api.removePassword(pin), 'Password removed; the PIN stays the way in.');
	}
	protected async choose(method: 'pin' | 'password', pin: string): Promise<void> {
		await this.signIn(
			() => this.api.setPreferred(pin, method),
			`Your sign-in now opens with the ${method === 'pin' ? 'PIN' : 'password'}.`,
		);
	}
	private async signIn(work: () => Promise<unknown>, done: string, form?: HTMLFormElement): Promise<void> {
		await this.save(this.signInMessage, async () => {
			await work();
			form?.reset();
			if (form) this.signInPin.set('');
			await this.mine.changed();
			return done;
		});
	}
}
