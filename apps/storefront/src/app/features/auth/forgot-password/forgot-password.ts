import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { everyCountry, phoneCodesFor } from '@saha-textile/core-domain/countries';
import { Select2 } from 'ng-select2-component';

import { injectCountryList } from '@core/geo/geo.gateway';
import { AuthStore } from '@core/state/auth.store';
import { SearchFromStartDirective } from '@shared/directives/search-from-start.directive';
import { Alert } from '@shared/ui/alert/alert';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';
import { Button } from '@shared/ui/button/button';
import { translatedBreadcrumb } from '@shared/util/breadcrumb-i18n';
import { phoneCodeOptions } from '@shared/util/phone-code-options';
import { typedPhone, typedPhoneValidator } from '@shared/util/typed-phone';

/** Which identifier the person is offering. */
type Channel = 'email' | 'phone';

/**
 * Password recovery request.
 *
 * The template this screen came from advanced to an OTP page next. That flow does not exist
 * here: recovery is a single-use, short-lived, hash-only **token delivered by email** and
 * redeemed at `/auth/update-password`, while OTP is a separate login method with its own
 * purpose-bound challenge. Keeping those purposes apart is exactly what the auth architecture
 * requires, so this screen no longer navigates onward — it acknowledges and stops.
 *
 * ## Phone is accepted, and delivery still goes to email
 *
 * Phone is a login credential (`DEC-SIGNUP-VERIFICATION`), and this store is phone-first — so a
 * customer who has forgotten their password may well not remember which address they signed up
 * with. Refusing to accept a number here would strand exactly that person at an email-only box.
 *
 * The identifier only LOOKS THE ACCOUNT UP. The token is sent to the address recorded on that
 * account, never to whatever was typed, so recovery can never be steered somewhere the account
 * does not already own. It is not carried by SMS: a single-use 64-character token is the wrong
 * thing to read off a text message, and somebody who has their phone has a better route anyway
 * — signing in with a one-time code and setting a new password from the account security
 * screen. That alternative is offered on this page rather than left to be discovered.
 *
 * The acknowledgement says nothing about the account on purpose. The API answers identically for
 * known and unknown identifiers; routing or wording differently here would rebuild the account
 * enumeration oracle that the generic response exists to remove. Only when no reset email can go
 * to anybody does it refuse, for every identifier alike, and the page says so.
 */
@Component({
	selector: 'app-forgot-password',
	templateUrl: './forgot-password.html',
	styleUrls: ['./forgot-password.scss'],
	imports: [
		Breadcrumb,
		Alert,
		ReactiveFormsModule,
		Button,
		TranslocoModule,
		Select2,
		SearchFromStartDirective,
		RouterLink,
	],
})
export class ForgotPassword {
	private authStore = inject(AuthStore);
	formBuilder = inject(FormBuilder);

	public form: FormGroup;
	public breadcrumb = translatedBreadcrumb('forgot_password');

	private readonly countries = injectCountryList();
	/**
	 * Every phone code, also of a country we don't offer: somebody whose country was put on that list after they signed
	 * up must still get in. The list only keeps such a code from a new entry.
	 */
	public readonly codes = computed(() =>
		phoneCodeOptions(phoneCodesFor({ countries: everyCountry(this.countries()), notOffered: [] }, ['91'])),
	);

	public readonly submitted = signal(false);
	public readonly pending = this.authStore.pending;
	public readonly error = this.authStore.error;
	public readonly channel = signal<Channel>('email');

	/**
	 * What the server looks the account up by — an address, or a phone in E.164.
	 *
	 * A method, not a `computed`: the form is not a signal, so a `computed` kept the first value
	 * and a corrected address was never sent.
	 */
	public identifier(): string {
		if (this.channel() === 'email') return String(this.form.value.email ?? '').trim();
		return typedPhone(this.form.value.country_code, this.form.value.phone) ?? '';
	}

	constructor() {
		this.form = this.formBuilder.group({
			email: new FormControl('', [Validators.required, Validators.email]),
			phone: new FormControl(''),
			country_code: new FormControl('91'),
		});
		this.applyChannelValidators('email');
		// The same digits can be right for one country and wrong for another.
		this.form.controls['country_code'].valueChanges
			.pipe(takeUntilDestroyed())
			.subscribe(() => this.form.controls['phone'].updateValueAndValidity());
	}

	private get identifierControl() {
		return this.form.controls[this.channel() === 'email' ? 'email' : 'phone'];
	}

	/**
	 * Only the ACTIVE identifier is required.
	 *
	 * Angular validates every control regardless of what is rendered, so leaving both required
	 * would make the form permanently invalid the moment one is hidden.
	 */
	private applyChannelValidators(channel: Channel): void {
		const email = this.form.controls['email'];
		const phone = this.form.controls['phone'];

		email.setValidators(channel === 'email' ? [Validators.required, Validators.email] : []);
		phone.setValidators(channel === 'phone' ? [Validators.required, typedPhoneValidator] : []);
		email.updateValueAndValidity();
		phone.updateValueAndValidity();
	}

	/** What the line under the phone box says, as the key of its words; null while nothing is wrong with the number. */
	get phoneWrong(): string | null {
		const box = this.form.controls['phone'];
		return (box.touched && (box.errors?.['phone'] as string | undefined)) || null;
	}

	selectChannel(channel: Channel): void {
		if (this.channel() === channel) return;
		this.channel.set(channel);
		this.applyChannelValidators(channel);
	}

	async submit(): Promise<void> {
		this.identifierControl.markAsTouched();
		if (this.identifierControl.invalid || this.pending()) return;

		this.submitted.set(await this.authStore.requestPasswordReset(this.identifier()));
	}
}
