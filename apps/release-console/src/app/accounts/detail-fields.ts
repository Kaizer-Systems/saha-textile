import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';

import type { DetailErrors, DetailKey, DetailsTyped } from './details';

/** An account's name, email and login ID: the same three boxes at the first sign-in, on Profile and in Add an account. */
@Component({
	selector: 'rc-detail-fields',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	template: `
		@for (f of fields(); track f.key) {
			<div
				class="fld"
				style="text-align: left"
			>
				<label [attr.for]="prefix() + f.key">{{ f.label }}</label>
				<input
					#box
					spellcheck="false"
					[id]="prefix() + f.key"
					[class]="errors()[f.key] ? 'in e' : 'in'"
					[style.font-size.px]="large() ? 16 : null"
					[attr.type]="f.key === 'email' ? 'email' : 'text'"
					[attr.autocomplete]="own() ? f.autocomplete : 'off'"
					[attr.autocapitalize]="f.key === 'name' ? 'words' : 'none'"
					[value]="typed()[f.key]"
					(input)="type(f.key, box.value)"
				/>
				@if (errors()[f.key]; as e) {
					<span
						class="err"
						role="alert"
					>
						{{ e }}
					</span>
				}
			</div>
		}
	`,
})
export class DetailFields {
	/** The start of each box's id: one page may hold two of these. */
	readonly prefix = input.required<string>();
	/** The person's own details, which their browser may fill in. */
	readonly own = input(false);
	/** On the phone's lock screen: big enough that an iPhone does not zoom in on the box. */
	readonly large = input(false);
	readonly nameLabel = input('Name');
	readonly typed = model.required<DetailsTyped>();
	readonly errors = model<DetailErrors>({});
	protected readonly fields = computed<{ key: DetailKey; label: string; autocomplete: string }[]>(() => [
		{ key: 'name', label: this.nameLabel(), autocomplete: 'name' },
		{ key: 'email', label: 'Email', autocomplete: 'email' },
		{ key: 'login', label: 'Login ID', autocomplete: 'username' },
	]);

	protected type(key: DetailKey, value: string): void {
		this.typed.update((d) => ({ ...d, [key]: value }));
		this.errors.update((e) => ({ ...e, [key]: undefined }));
	}
}
