import { isPlatformBrowser } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { everyCountry, phoneCodesFor } from '@saha-textile/core-domain/countries';
import { Select2 } from 'ng-select2-component';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { ResendCountdown } from '@core/auth/resend-countdown';
import { clearNotifyIntent, readNotifyIntent } from '@core/catalog/notify-intent';
import { injectCountryList } from '@core/geo/geo.gateway';
import { AuthStore } from '@core/state/auth.store';
import { AuthService } from '@data-access/services/auth.service';
import { SearchFromStartDirective } from '@shared/directives/search-from-start.directive';
import { Alert } from '@shared/ui/alert/alert';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';
import { Button } from '@shared/ui/button/button';
import { Loader } from '@shared/ui/loader/loader';
import { SocialSignIn } from '@shared/ui/social-sign-in/social-sign-in';
import { translatedBreadcrumb } from '@shared/util/breadcrumb-i18n';
import { phoneCodeOptions } from '@shared/util/phone-code-options';
import { typedPhone, typedPhoneValidator } from '@shared/util/typed-phone';

import { environment } from '../../../../../public/environments/environment';

/** Owner lock: six-digit CSPRNG code, 10-minute expiry, five attempts. */
const OTP_CODE_LENGTH = 6;

/** Which credential the person is signing in WITH. */
type Channel = 'email' | 'phone';
/** Which proof they are offering. `code` is a two-step view; `password` is one step. */
type Method = 'password' | 'code';

/**
 * Storefront sign-in.
 *
 * ## Phone is a credential, not a profile field
 *
 * `DEC-SIGNUP-VERIFICATION` proves BOTH identifiers before an account exists, so either one
 * can open the door. The channel toggle picks which is sent; the API resolves whichever column
 * the value is shaped like. It never queries both — typing a phone number into the email box
 * would otherwise reveal that the number is registered.
 *
 * ## One refusal for every failure
 *
 * Wrong password, unknown identifier, inactive account and operator-only address all answer
 * the same, and the screen shows a single fixed message. Rendering the API's per-case reason
 * would hand back exactly the signal the API is being careful not to give.
 *
 * ## The one-time code is a login method
 *
 * Not a recovery step. The challenge is purpose-bound (`login`) with its own expiry and attempt
 * cap, and it travels by email or SMS according to the identifier — so somebody who typed a
 * phone number is never told an address exists on the account.
 */
@Component({
	selector: 'app-login',
	templateUrl: './login.html',
	styleUrls: ['./login.scss'],
	imports: [
		Breadcrumb,
		Alert,
		Loader,
		ReactiveFormsModule,
		RouterLink,
		Button,
		TranslocoModule,
		SocialSignIn,
		Select2,
		SearchFromStartDirective,
	],
})
export class Login {
	private authStore = inject(AuthStore);
	private http = inject(HttpClient);
	private router = inject(Router);
	private formBuilder = inject(FormBuilder);
	private authService = inject(AuthService);

	public form: FormGroup;
	public breadcrumb = translatedBreadcrumb('log_in');

	private readonly countries = injectCountryList();
	/**
	 * Every phone code, also of a country we don't offer: somebody whose country was put on that list after they signed
	 * up must still get in. The list only keeps such a code from a new entry.
	 */
	public readonly codes = computed(() =>
		phoneCodeOptions(phoneCodesFor({ countries: everyCountry(this.countries()), notOffered: [] }, ['91'])),
	);

	/**
	 * Drawn by the server in place of a page for signed-in shoppers (checkout, account). The server never knows who is
	 * asking (the session cookie stays with the API), so it draws a loader: Log In would show for a moment to somebody
	 * who is signed in. The browser knows before it draws, and shows the page asked for or this form.
	 */
	public readonly asking = computed(() => this.authStore.isResolving() && !!this.authService.redirectUrl);

	/** Bound by the template so a failed sign-in is visible instead of silent. */
	public readonly error = this.authStore.error;
	public readonly pending = this.authStore.pending;
	public readonly codeLength = OTP_CODE_LENGTH;

	public readonly channel = signal<Channel>('email');
	public readonly method = signal<Method>('password');

	/**
	 * "Remember me" — asked once, and it governs BOTH proofs.
	 *
	 * It lives outside the form group because it belongs to the sign-in rather than to the
	 * credential: switching between password and one-time code must not silently discard the
	 * answer. The API turns it into a dated cookie plus the long idle TTL, or a session cookie
	 * plus a short one; this screen only carries the intent.
	 */
	public readonly rememberMe = new FormControl(false);
	/** Only meaningful while `method() === 'code'`: has a code been sent yet. */
	public readonly codeSent = signal(false);

	/**
	 * How long until another code may be requested.
	 *
	 * A code is sent the moment this view opens, so the resend starts disabled rather than
	 * inviting a second send that the server would refuse anyway.
	 */
	public readonly resend = new ResendCountdown();

	/**
	 * Shown when Google proved an address that already has an account.
	 *
	 * The card has switched to its one-time-code mode with that address filled in; this line says
	 * why, and that Google can be connected once signed in. Nothing is sent until Send is pressed.
	 */
	public readonly existingAccountNotice = signal(false);

	/**
	 * The day everyone was signed out after a key leak, when this browser's session was one of them
	 * (the API answers for 30 days). Shown as `dd/mm/yyyy` (Release Path brief, 2026-11-23).
	 */
	private readonly signedOutAt = signal<string | null>(null);
	public readonly signedOutDay = computed(() => this.signedOutAt()?.split('-').reverse().join('/') ?? null);

	/**
	 * What the API is asked about — an address, or a phone in E.164.
	 *
	 * A method, not a `computed`: the form is not a signal, so a `computed` kept the first value
	 * and a corrected address was never sent.
	 */
	public identifier(): string {
		if (this.channel() === 'email') return String(this.form.value.email ?? '').trim();
		return typedPhone(this.form.value.country_code, this.form.value.phone) ?? '';
	}

	constructor() {
		// Empty, not pre-filled. The demo pair that used to sit here made the form look
		// like a working login while the store faked the session; worse, a copied demo
		// credential is exactly the kind of thing that survives into a deployed build.
		this.form = this.formBuilder.group({
			email: new FormControl('', [Validators.required, Validators.email]),
			phone: new FormControl(''),
			country_code: new FormControl('91'),
			password: new FormControl('', [Validators.required]),
			code: new FormControl('', [
				Validators.minLength(OTP_CODE_LENGTH),
				Validators.maxLength(OTP_CODE_LENGTH),
				Validators.pattern(/^\d*$/),
			]),
		});
		this.applyChannelValidators('email');
		// The same digits can be right for one country and wrong for another.
		this.form.controls['country_code'].valueChanges
			.pipe(takeUntilDestroyed())
			.subscribe(() => this.form.controls['phone'].updateValueAndValidity());

		// Arriving from the registration screen, where the Google button found an existing account.
		// Carried in navigation state, never the URL: an address does not belong in a query string.
		if (isPlatformBrowser(inject(PLATFORM_ID))) {
			// A quiet question: any failure just leaves the line out.
			inject(StorefrontAuthGateway)
				.sessionNotice()
				.subscribe((day) => this.signedOutAt.set(day));
			const state = history.state as { existingAccountEmail?: unknown } | null;
			if (typeof state?.existingAccountEmail === 'string') {
				this.useCodeFor(state.existingAccountEmail);
				// A reload restores history.state; consume it so the offer is not replayed.
				history.replaceState({ ...state, existingAccountEmail: undefined }, '');
			}
		}
	}

	/**
	 * Offers a one-time code to an address Google proved already has an account.
	 *
	 * Uses the card's existing code mode, prefilled — the code, not Google's word, is what signs the
	 * person in, because Google's verified flag can be stale for addresses outside its own domains.
	 */
	useCodeFor(email: string): void {
		this.selectChannel('email');
		this.selectMethod('code');
		this.form.patchValue({ email });
		this.existingAccountNotice.set(true);
	}

	/** The control the current channel actually uses, for touch/validity checks. */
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

	selectChannel(channel: Channel): void {
		this.existingAccountNotice.set(false);
		if (this.channel() === channel) return;
		this.channel.set(channel);
		this.applyChannelValidators(channel);
		// A code was sent to the OTHER identifier, so it cannot verify this one.
		this.resetCode();
	}

	selectMethod(method: Method): void {
		this.existingAccountNotice.set(false);
		if (this.method() === method) return;
		this.method.set(method);
		this.resetCode();
	}

	/** What the line under the phone box says, as the key of its words; null while nothing is wrong with the number. */
	get phoneWrong(): string | null {
		const box = this.form.controls['phone'];
		return (box.touched && (box.errors?.['phone'] as string | undefined)) || null;
	}

	/** The code box was left, or its button pressed, before every digit was typed. */
	get codeShort(): boolean {
		const box = this.form.controls['code'];
		return box.touched && (box.value as string).length !== OTP_CODE_LENGTH;
	}

	/** Drops a half-finished challenge whenever the thing it was bound to changes. */
	private resetCode(): void {
		this.codeSent.set(false);
		this.resend.reset();
		this.form.controls['code'].reset('');
	}

	/** Asks for a one-time code, then opens the code box when the server took the request. */
	async requestCode(): Promise<void> {
		this.identifierControl.markAsTouched();
		if (this.identifierControl.invalid || this.pending()) return;

		// The API accepts the request identically for a registered and an unregistered identifier, so
		// advancing says nothing about which it is; somebody who is not registered simply never
		// receives a code. It refuses, for every identifier alike, only when no code can go now: then
		// the page says that and stays, instead of asking for a code that will not come.
		if (!(await this.authStore.requestLoginOtp(this.identifier(), 'login'))) return;
		this.codeSent.set(true);
		// No server timestamp on purpose — see `ResendCountdown` for why this path cannot have one.
		this.resend.start();
	}

	async submit(): Promise<void> {
		if (this.method() === 'code') {
			await (this.codeSent() ? this.submitCode() : this.requestCode());
			return;
		}
		await this.submitPassword();
	}

	private async submitPassword(): Promise<void> {
		this.identifierControl.markAsTouched();
		this.form.controls['password'].markAsTouched();
		if (this.identifierControl.invalid || this.form.controls['password'].invalid || this.pending()) return;

		const signedIn = await this.authStore.loginWithPassword({
			identifier: this.identifier(),
			password: this.form.value.password as string,
			rememberMe: this.rememberMe.value === true,
		});
		// Navigate only after the API confirms the session. The previous version routed to
		// the account dashboard immediately, so a rejected login still looked successful.
		if (!signedIn) return;
		await this.goToDestination();
	}

	private async submitCode(): Promise<void> {
		this.form.controls['code'].markAsTouched();
		const code = (this.form.value.code as string) ?? '';
		if (code.length !== OTP_CODE_LENGTH || this.pending()) return;

		const signedIn = await this.authStore.verifyLoginOtp({
			identifier: this.identifier(),
			code,
			rememberMe: this.rememberMe.value === true,
		});
		if (!signedIn) return;
		await this.goToDestination();
	}

	/** Honours wherever the guard interrupted them, defaulting to the account dashboard. */
	private async goToDestination(): Promise<void> {
		const intent = readNotifyIntent(sessionStorage);
		if (intent) {
			clearNotifyIntent(sessionStorage);
			this.http
				.post(
					`${environment.apiUrl}/catalog/products/${encodeURIComponent(intent.slug)}/stock-alerts`,
					{ variantSku: intent.variant },
					{ withCredentials: true },
				)
				.subscribe();
		}
		const redirectUrl = this.authService.redirectUrl || '/account/dashboard';
		this.authService.redirectUrl = undefined;
		await this.router.navigateByUrl(redirectUrl);
	}
}
