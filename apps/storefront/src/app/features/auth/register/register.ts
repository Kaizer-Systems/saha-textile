import { isPlatformBrowser } from '@angular/common';
import { Component, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormControl, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { phoneCodesFor, splitPhone as readPhone, type CountryLists } from '@saha-textile/core-domain/countries';
import { lostCodeOf } from '@saha-textile/http-transport';
import { Select2 } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { StorefrontAuthGateway, type PendingSignupView, type StartSignupInput } from '@core/auth/auth-gateway';
import { OpenSignupTab } from '@core/auth/open-signup-tab';
import { ProviderSdkLoader } from '@core/auth/provider-sdk.loader';
import { refusalCode } from '@core/auth/refusal-code';
import { ResendCountdown } from '@core/auth/resend-countdown';
import { ACCOUNT_LINK_REFUSALS, accountLinkWords, consentLocale, newRequestKey } from '@core/consent/consent-words';
import { injectCountryList } from '@core/geo/geo.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { SearchFromStartDirective } from '@shared/directives/search-from-start.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';
import { Button } from '@shared/ui/button/button';
import { SocialSignIn } from '@shared/ui/social-sign-in/social-sign-in';
import { translatedBreadcrumb } from '@shared/util/breadcrumb-i18n';
import { refusedCountry } from '@shared/util/country-rows';
import { phoneCodeOptions } from '@shared/util/phone-code-options';
import { typedPhone } from '@shared/util/typed-phone';
import { englishLetters } from '@shared/validators/english-letters';
import { CustomValidators } from '@shared/validators/password-match';
import { phoneDigits } from '@shared/validators/phone-digits';

import type { ActivationReadResponse } from '@saha-textile/contracts';

/** Owner lock: minimum 12 characters for storefront and admin alike. */
const PASSWORD_MIN_LENGTH = 12;
/** The longest password the API takes. */
const PASSWORD_MAX_LENGTH = 256;

/** The API's answer when it holds no sign-up for this browser any more. */
const SIGNUP_ENDED = 'signup_expired';

/**
 * Splits an E.164 number back into the two controls that produced it.
 *
 * The API stores one string; the form holds a phone-code picker and a digits field. Resuming a
 * signup after a reload therefore has to undo the join, by the codes of the list the picker shows
 * (the calling codes themselves while that list has not come).
 *
 * An unrecognised prefix keeps the whole value in the digits field rather than guessing. Wrong
 * and visible beats wrong and plausible: the person can see what it is holding and correct it,
 * and the number is re-verified before it can mean anything.
 */
function splitPhone(e164: string, lists: CountryLists): { country_code: string; phone: string } {
	const split = readPhone(e164, lists);
	return split
		? { country_code: split.phoneCode, phone: split.number }
		: { country_code: '91', phone: e164.replace('+', '') };
}

/** What a text control holds, or empty when it holds nothing (a reset control holds null). */
function typedText(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

/**
 * Verified-before-creation registration (`DEC-SIGNUP-VERIFICATION`).
 *
 * ## What this screen does and does not know
 *
 * It RENDERS the server's view of the signup and never asserts one. `pending()` is what the
 * API says has been proven; the form's own controls are only what the person has typed. That
 * split is the security property in UI form — a screen that could claim "verified" would be a
 * screen that could claim somebody else's address.
 *
 * No account exists until both identifiers are proven, so "submit" is the LAST step rather
 * than the only one, and it sends no email or phone at all. It does send the name, as it stands in
 * the box then: a name proves nothing, and it may be typed after everything else.
 *
 * ## The screen asks what is already in flight, before it renders anything
 *
 * A Google or Facebook round trip does not begin a signup HERE — it begins one on the server and
 * then hands the browser to this route. The record is keyed to an httpOnly cookie, so the only
 * way to learn about it is to ask, which is what `GET /auth/storefront/signup` exists for.
 *
 * Without that ask this screen rendered an empty form on top of a complete record: no name, no
 * email, a password field a social origin does not require, an invitation to re-type an address
 * Google had just asserted — and the provider buttons still on display INSIDE the signup they had
 * started. Nothing was lost; nothing could be read. Every one of those defects is the same
 * missing question.
 *
 * ## What the origin decides
 *
 * `password` collects one and shows the provider buttons. `google` and `facebook` show neither:
 * a social signup has no password until the customer sets one from their account page, and
 * offering another provider inside a signup already begun by one is an invitation to throw the
 * first one away — clicking it would replace the pending record, and with it the proof already
 * earned.
 *
 * ## Consent (consent brief, approved by the owner on 23 Dec 2026)
 *
 * A plain line says account and order messages come by SMS and email (part of the service, no consent needed), and
 * ONE optional, unticked box asks for offers by email and SMS. Both boxes are read when Sign Up is pressed: the terms
 * box (needed) and the offers box go with the finalise call.
 *
 * ## Activation mode (`/auth/activate?token=`)
 *
 * A customer staff created activates on this same form: every field filled in from the link and disabled, the address
 * the link came to shown Verified, the terms box (needed), the line and the offers box, and an OPTIONAL password typed
 * twice (owner's question 6 note). Activate Account signs them in and lands on the home page with the success toast;
 * a used, expired or broken link lands on the home page with the toast saying which, and changes nothing.
 */
@Component({
	selector: 'app-register',
	templateUrl: './register.html',
	styleUrls: ['./register.scss'],
	imports: [
		Breadcrumb,
		ReactiveFormsModule,
		Select2,
		SearchFromStartDirective,
		Button,
		RouterLink,
		TranslocoModule,
		NgbTooltip,
		SocialSignIn,
		TitleCaseDirective,
	],
})
export class Register {
	private authStore = inject(AuthStore);
	private gateway = inject(StorefrontAuthGateway);
	private loader = inject(ProviderSdkLoader);
	private router = inject(Router);
	private formBuilder = inject(FormBuilder);
	private platformId = inject<Object>(PLATFORM_ID);
	private transloco = inject(TranslocoService);
	private notifications = inject(NotificationService);
	private route = inject(ActivatedRoute, { optional: true });

	/** The activation page (`/auth/activate`, its page file says so in the route's data), not a new signup. */
	public readonly activation = this.route?.snapshot.data['activation'] === true;

	public form: FormGroup;
	public breadcrumb = translatedBreadcrumb(this.activation ? 'activate_account' : 'sign_in');

	private readonly countries = injectCountryList();
	/** The code of a number the server already holds (a signup being resumed, an activation link): always in the list. */
	private readonly savedCode = signal('91');
	/** The phone codes of the countries we offer (Settings, Countries we don't offer). */
	public readonly codes = computed(() => phoneCodeOptions(phoneCodesFor(this.countries(), [this.savedCode()])));

	public tnc = new FormControl(false, [Validators.requiredTrue]);
	/** The one optional offers box: unticked, read when Sign Up (or Activate Account) is pressed. */
	public offers = new FormControl(false);
	public isBrowser: boolean;

	public readonly error = this.authStore.error;
	public readonly pending = this.authStore.pending;
	public readonly passwordMinLength = PASSWORD_MIN_LENGTH;

	/** The server's answer, or null before a signup has been started. */
	public readonly signup = signal<PendingSignupView | null>(null);
	/** Which field is mid-request, so only that control shows a busy state. */
	public readonly busyField = signal<'email' | 'phone' | null>(null);
	/** Stable refusal code from the API, rendered as a translated message. */
	public readonly refusal = signal<string | null>(null);
	/** The country a refusal names ("We don't offer …"). */
	public readonly refusalWords = signal<{ country?: string }>({});
	/** Set when a verified identifier turned out to already have an account. */
	public readonly existingAccount = signal(false);
	/**
	 * Which proven field the existing account was found by, when it can be signed in to.
	 *
	 * Set only by a code verification — the moment the proof is fresh and names one field. A refusal
	 * at final submit leaves it null: by then either field could be the owner's, so the screen falls
	 * back to the ordinary sign-in link rather than guessing which account to open.
	 */
	public readonly existingAccountField = signal<'email' | 'phone' | null>(null);
	/** True while the first `GET` is in flight, so the form is not rendered and then rewritten. */
	public readonly loading = signal(false);
	/** What the activation link shows, once read; null before (and on the signup page). */
	public readonly activationView = signal<ActivationReadResponse | null>(null);
	/** One key per screen, so a double press or a retry is saved once. */
	private readonly requestKey = newRequestKey();

	public readonly emailState = computed(() => this.signup()?.email ?? null);
	public readonly phoneState = computed(() => this.signup()?.phone ?? null);

	/**
	 * The resend wait for each field, the same helper the one-time-code login uses.
	 *
	 * Seeded from the server's `resendAvailableAt` rather than counted locally, so a reload in the
	 * middle of a wait shows the wait that is really left. The backoff belongs to the FIELD, not to
	 * the value in it: changing the number does not buy a fresh send, which is the cost control.
	 */
	public readonly resend = { email: new ResendCountdown(), phone: new ResendCountdown() };

	/**
	 * A verified field the person has reopened with "Change".
	 *
	 * "Change" used to call `verify` directly: it re-submitted the UNCHANGED value, which clears the
	 * proof server-side, and sent a code to the same address — one of the field's five sends, and a
	 * longer wait for the next, spent on nothing. Reopening is now local; the record changes only
	 * when the person presses Verify with the value they actually want.
	 */
	public readonly editing = { email: signal(false), phone: signal(false) };
	public readonly canSubmit = computed(() => this.signup()?.complete === true);

	/** How this signup began. Absent one, the screen behaves as the password form it always was. */
	public readonly origin = computed(() => this.signup()?.origin ?? 'password');

	/**
	 * A social signup collects no password, because `finaliseSignup` does not require one.
	 *
	 * Showing the fields anyway made two required controls the person could not satisfy without
	 * inventing a credential nobody asked them for — and the API would have ignored it.
	 */
	public readonly needsPassword = computed(() => this.origin() === 'password');

	/**
	 * The provider buttons belong on an EMPTY registration page and nowhere else.
	 *
	 * Not merely incoherent inside a signup in progress — destructive. A provider's round trip
	 * REPLACES the record for this browser, so a Google click halfway through a signup discards
	 * whatever has already been proven, including a phone number the person waited for a code on.
	 *
	 * And only once the page KNOWS it is empty. Rendering them while the first `GET` was still in
	 * flight armed both providers — a state minted for each, and a `google.accounts.id.initialize()`
	 * — for buttons that vanished a moment later whenever a signup was in progress, which is every
	 * arrival from a provider button. That was the stray state rows and Google's "initialize() is
	 * called multiple times" warning on the next screen.
	 */
	public readonly showSocial = computed(() => !this.activation && !this.loading() && this.signup() === null);

	/** Google asserted this address, so the form displays it and will not invite a re-entry. */
	public readonly emailLocked = computed(() => this.emailState()?.locked === true);

	/** The provider's own name, through the keys the account screen already translates. */
	public readonly providerKey = computed(() => `provider_${this.origin()}`);

	/**
	 * What the banner says is left to do.
	 *
	 * It used to tell every social signup "your email is already verified", which is true for
	 * Google — Google asserts its address — and false for Facebook, whose address arrives unproven
	 * and still needs a code. Read from the server's state, so it also becomes true for Facebook
	 * once that code has been entered.
	 */
	public readonly continueKey = computed(() =>
		this.emailState()?.verified ? 'signup_continue_with_provider' : 'signup_continue_with_provider_confirm_email',
	);

	/**
	 * The account has been created, so the pending record is already spent.
	 *
	 * Read on the way out: leaving this screen normally means abandoning a signup, and leaving it
	 * because the signup SUCCEEDED must not send a `DELETE` for a record the server consumed.
	 */
	private finalised = false;

	/** Says to this browser's other tabs that the sign-up is open here too, so none of them ends it by being left. */
	private readonly tab = new OpenSignupTab();

	constructor() {
		this.isBrowser = isPlatformBrowser(this.platformId);
		this.form = this.formBuilder.group(
			{
				name: new FormControl('', [Validators.required, englishLetters('name')]),
				email: new FormControl('', [Validators.required, Validators.email]),
				// Phone is now collected AND verified at registration — the earlier
				// collect-at-checkout lock was superseded by `DEC-SIGNUP-VERIFICATION`, because
				// every account carrying two proven channels is what makes recovery robust and
				// disconnecting a social login safe.
				phone: new FormControl('', [Validators.required, phoneDigits]),
				country_code: new FormControl('91'),
				// Mirrors the server policy so the failure is visible before a round trip. The
				// server remains the authority — this validator is convenience only.
				password: new FormControl('', [
					Validators.required,
					Validators.minLength(PASSWORD_MIN_LENGTH),
					Validators.maxLength(PASSWORD_MAX_LENGTH),
				]),
				password_confirmation: new FormControl('', [Validators.required]),
			},
			{ validator: CustomValidators.MatchValidator('password', 'password_confirmation') },
		);

		if (this.activation) {
			this.applyActivationRules();
			// Read in the browser only: the page sends the link after it opens, so a mail system
			// that merely fetches links reads nothing, and a server render has no session to set.
			if (this.isBrowser) void this.readActivationLink();
			return;
		}

		// SSR renders the empty form; only a browser holds the `st_signup` cookie that this
		// question is answered against, so asking on the server would answer "none" every time
		// and then be overwritten on hydration.
		if (this.isBrowser) void this.resume();
	}

	/**
	 * The activation form: the details come from the link and are not edited here, and the password is optional —
	 * left empty, or typed twice under sign-up's rules (the group's match check catches one field filled alone).
	 */
	private applyActivationRules(): void {
		for (const field of ['name', 'email', 'phone', 'country_code'])
			this.form.get(field)?.disable({ emitEvent: false });
		const password = this.form.get('password');
		const confirmation = this.form.get('password_confirmation');
		password?.setValidators([Validators.minLength(PASSWORD_MIN_LENGTH), Validators.maxLength(PASSWORD_MAX_LENGTH)]);
		confirmation?.clearValidators();
		password?.updateValueAndValidity({ emitEvent: false });
		confirmation?.updateValueAndValidity({ emitEvent: false });
	}

	/**
	 * Asks what the activation link shows. Opening it changes nothing; a bad link goes home with the toast. When no answer
	 * came, nothing is known about the link: the page stays and says so, and opens it again when it is loaded again.
	 */
	async readActivationLink(): Promise<void> {
		const token = this.activationToken();
		if (!token) return this.leaveActivation('link_invalid');
		try {
			const view = await firstValueFrom(this.gateway.readActivation(token));
			this.activationView.set(view);
			this.form.patchValue({ name: view.displayName ?? '', email: view.email ?? '' });
			if (view.phone) this.showPhone(view.phone);
		} catch (error) {
			const lost = lostCodeOf(error);
			if (lost) this.refusal.set(lost);
			else await this.leaveActivation(refusalCode(error, 'link_invalid'));
		}
	}

	/** The address the activation link came to is proven by opening it; the other is proven if it already was. */
	activationVerified(field: 'email' | 'phone'): boolean {
		const view = this.activationView();
		if (!view) return false;
		return field === 'email'
			? view.proves === 'email' || view.emailVerified
			: view.proves === 'sms' || view.phoneVerified;
	}

	private activationToken(): string {
		return this.route?.snapshot.queryParamMap.get('token') ?? '';
	}

	/** A link that did nothing: the home page, with the shop's toast saying why. */
	private async leaveActivation(code: string): Promise<void> {
		this.notifications.showError(this.transloco.translate(accountLinkWords(code)));
		await this.router.navigateByUrl('/');
	}

	/**
	 * Activate Account: the terms box (needed), the offers box and the optional password, then signed in and home with
	 * the success toast. A link refusal goes home with its toast; anything else stays on the form, said beside it.
	 */
	private async activate(): Promise<void> {
		const view = this.activationView();
		if (this.tnc.invalid || this.form.invalid || !view || this.pending()) return;

		this.clearRefusal();
		const raw = this.form.getRawValue();
		const password = typedText(raw.password);
		const activated = await this.authStore.activateAccount({
			token: this.activationToken(),
			termsAccepted: true,
			offers: this.offers.value === true,
			termsVersions: view.terms,
			// Both typed, so the API checks the pair again under sign-up's rules.
			...(password ? { password, passwordConfirm: typedText(raw.password_confirmation) } : {}),
			locale: consentLocale(this.transloco.getActiveLang()),
			requestKey: this.requestKey,
		});
		if (activated) {
			this.notifications.showSuccess(this.transloco.translate('account_ready_welcome'));
			await this.router.navigateByUrl('/');
			return;
		}
		const code = this.error() ?? 'link_invalid';
		if (ACCOUNT_LINK_REFUSALS.includes(code)) return this.leaveActivation(code);
		this.refusal.set(code);
	}

	/**
	 * Asks the server what is already in flight, and renders it.
	 *
	 * Runs on every arrival, including a reload, which is what makes the flow survive one. The
	 * alternative — carrying the state across the navigation from the social button — looks
	 * simpler and loses everything the moment anybody presses F5.
	 *
	 * Also run when a provider button ON this screen begins a signup (`signupStarted`): that
	 * button's navigation to this same URL is ignored by the router, so arrival never happens.
	 */
	async resume(): Promise<void> {
		this.loading.set(true);
		try {
			const pending = await firstValueFrom(this.gateway.currentSignup());
			if (pending) this.adopt(pending);
		} finally {
			this.loading.set(false);
		}
	}

	/**
	 * Renders a server record into the form.
	 *
	 * One direction only: server to form. Nothing here tells the API what is verified, and the
	 * controls it disables are disabled because the SERVER said so — a locked email is Google's
	 * assertion, and the password fields are absent because the origin says they are not
	 * required. A screen that could decide either of those could decide them wrongly.
	 */
	private adopt(pending: PendingSignupView): void {
		this.signup.set(pending);
		this.tab.hold();

		// `patchValue`, not `setValue`: the person may already have typed something into a field
		// the server has nothing for, and the answer to a partial record is not an empty form.
		// A typed name always stays: the record knows only the one the sign-up began with.
		this.form.patchValue({
			name: typedText(this.form.getRawValue().name) || (pending.displayName ?? ''),
			email: pending.email.value ?? this.form.getRawValue().email ?? '',
		});
		// The name may be left for last, with nothing pressed beside it: once both are proven, its box says when it is
		// missing or can't be used, since Sign Up waits for it.
		if (pending.complete) this.form.get('name')?.markAsTouched();
		if (pending.phone.value) this.showPhone(pending.phone.value);

		for (const field of ['email', 'phone'] as const) {
			const availableAt = pending[field].resendAvailableAt;
			if (availableAt) this.resend[field].start(availableAt);
			else this.resend[field].reset();
		}

		this.applyOriginRules(pending.origin, pending.email.locked);
	}

	/**
	 * The server holds no sign-up for this page any more: its time ran out, or another tab finished it.
	 *
	 * The page goes back to its start with what was typed, so the next Verify begins a new sign-up, and the provider
	 * buttons can begin one too.
	 */
	private ended(): void {
		this.signup.set(null);
		void this.tab.release();
		for (const field of ['email', 'phone'] as const) {
			this.resend[field].reset();
			this.editing[field].set(false);
		}
		this.applyOriginRules('password', false);
	}

	/** Shows why something was refused; a sign-up that has ended is let go as well. */
	private showRefusal(code: string): void {
		if (code === SIGNUP_ENDED) this.ended();
		this.refusal.set(code);
	}

	/**
	 * Whether there is a code to type for this field, right now.
	 *
	 * The code box used to show from the first moment a signup existed, before anything had been
	 * sent, so a person could type into it and be told the code was wrong. It now appears once the
	 * server says a code went out — and goes away again if the person edits the field afterwards,
	 * because that code was for the old value.
	 */
	/** Reopens a verified field for editing. Nothing is sent and the proof stands until another value is verified. */
	changeField(field: 'email' | 'phone'): void {
		this.editing[field].set(true);
	}

	codeSentFor(field: 'email' | 'phone'): boolean {
		const state = this.signup()?.[field];
		if (!state?.codeSent || state.verified || !state.value) return false;
		const current = field === 'email' ? this.emailValue().trim().toLowerCase() : this.phoneValue();
		return current === state.value;
	}

	/**
	 * Enables or disables the controls the ORIGIN decides, rather than hiding them in the
	 * template alone.
	 *
	 * A hidden-but-enabled required control is a form that can never be valid and never says
	 * why: the submit button stays dead and the page offers no explanation, because the field
	 * doing the refusing is not on screen. Angular excludes disabled controls from validity, so
	 * disabling is what makes the template's `@if` truthful.
	 */
	private applyOriginRules(origin: PendingSignupView['origin'], emailLocked: boolean): void {
		const password = this.form.get('password');
		const confirmation = this.form.get('password_confirmation');
		if (origin === 'password') {
			password?.enable({ emitEvent: false });
			confirmation?.enable({ emitEvent: false });
		} else {
			password?.disable({ emitEvent: false });
			confirmation?.disable({ emitEvent: false });
		}

		// A locked address is one the provider asserted and we cannot re-verify. Disabling the
		// control is the same statement the `locked` flag makes on the server, in the one place
		// somebody could otherwise type over it.
		const email = this.form.get('email');
		if (emailLocked) email?.disable({ emitEvent: false });
		else email?.enable({ emitEvent: false });
	}

	/**
	 * Abandons the signup on the way out of this screen.
	 *
	 * Called by the route's `canDeactivate`, so it fires on an in-app navigation away and NOT on
	 * a reload — Angular runs no teardown when the browser tears the page down itself, which is
	 * exactly the distinction wanted. Refreshing resumes; leaving discards.
	 *
	 * Never blocks the navigation. Somebody who has decided to leave is not asked to wait for a
	 * request they did not make, and the record TTLs out regardless — the `DELETE` only makes the
	 * ending prompt, so that a half-finished signup does not resume days later on a shared
	 * machine showing somebody else's verified address.
	 *
	 * While another tab of this browser has the same sign-up on screen, leaving this one ends nothing:
	 * the last tab to be left does.
	 */
	leaveSignup(): void {
		const pending = this.signup();
		if (!pending) return;
		if (this.finalised) {
			void this.tab.release();
			return;
		}
		this.signup.set(null);
		void this.tab.leave(() => {
			void firstValueFrom(this.gateway.discardSignup());
			void this.revokeAbandonedGoogleGrant(pending);
		});
	}

	/**
	 * Hands Google's consent back when a Google signup is abandoned.
	 *
	 * ## The button that says something untrue
	 *
	 * After a person approves this site, Google's own button stops reading "Sign in with Google"
	 * and starts reading "Sign in as <their name>". Google's documentation gives two conditions
	 * for that: an active Google session, and "a corresponding account on your website who has
	 * signed in using Sign In With Google before". The second one is the problem — the grant is
	 * made when they press the button, and the account is only made when they FINISH. Abandon in
	 * between and the button claims a returning customer who does not exist here.
	 *
	 * There is no way to ask for the plain button while the grant stands. The documented
	 * suppressions are all disfigurements — an icon-only button, `size: 'small'`, a width under
	 * 200px — and this button is deliberately sized to match Meta's beside it.
	 *
	 * ## So the grant goes back, and only in the one case that earned it
	 *
	 * Abandonment is the only moment we know both halves for certain: consent WAS given, and no
	 * account came of it. Finishing keeps the grant, because then "Sign in as…" is simply true.
	 *
	 * `revoke` is scoped to this client. It does NOT sign anybody out of Google — not here, not
	 * in the tab they left open on Gmail. The whole cost is that the next press asks them to pick
	 * an account and approve Saha Textile again, which the owner has weighed and accepted.
	 *
	 * Fire-and-forget: the person has already left, and a failure here leaves a button that
	 * overstates rather than a flow that breaks. The loader configures GIS first if nothing on
	 * this page has — and on this page nothing has, because a resumed social signup hides the
	 * very button that would have done it. Revoking without that step is refused outright, which
	 * is how the first version of this failed: silently, on the only path it exists for.
	 */
	private async revokeAbandonedGoogleGrant(pending: PendingSignupView): Promise<void> {
		if (pending.origin !== 'google' || !pending.email.value) return;
		await this.loader.revokeGoogleGrant(pending.email.value);
	}

	/**
	 * Starts a new attempt with no refusal on screen.
	 *
	 * The "sign in instead" link belongs to the refusal that offered it. Clearing only the message
	 * left the link behind, so it went on trailing every later, unrelated error — "That code is not
	 * right. Log In" — long after the person had changed the number that matched an account.
	 */
	private clearRefusal(): void {
		this.refusal.set(null);
		this.existingAccount.set(false);
		this.existingAccountField.set(null);
	}

	/**
	 * Signs in to the account the code just proved is theirs (`DEC-SIGNUP-VERIFICATION`: "sign-in is
	 * granted directly, because the OTP already served as the proof"). No second code; nothing from
	 * this signup is carried into the account.
	 */
	async signInToExisting(): Promise<void> {
		const field = this.existingAccountField();
		if (!field || this.pending()) return;

		const signedIn = await this.authStore.signInFromSignup(field);
		if (!signedIn) {
			this.existingAccountField.set(null);
			this.existingAccount.set(false);
			this.showRefusal(this.error() ?? 'registration_failed');
			return;
		}
		// The record is spent, so leaving this screen must not try to abandon it.
		this.finalised = true;
		await this.router.navigateByUrl('/account/dashboard');
	}

	/**
	 * Google proved an address that already has an account: there is nothing to sign up, so hand
	 * over to the login card's one-time-code mode with that address filled in. In navigation state,
	 * never the URL.
	 */
	async continueWithCode(email: string): Promise<void> {
		await this.router.navigateByUrl('/auth/login', { state: { existingAccountEmail: email } });
	}

	/** The other choice: keep signing up, with a different value in the field that matched. */
	useDifferentDetails(): void {
		const field = this.existingAccountField();
		this.clearRefusal();
		if (field) this.changeField(field);
	}

	/** The server's reason beside the form; "We don't offer …" with the country in the page's language. */
	private refuse(error: unknown): void {
		this.refusalWords.set(refusedCountry(error, this.transloco.getActiveLang()));
		this.showRefusal(refusalCode(error, 'registration_failed'));
	}

	/** A number the server holds, in the two boxes it was typed in. */
	private showPhone(e164: string): void {
		const split = splitPhone(e164, this.countries());
		this.savedCode.set(split.country_code);
		this.form.patchValue(split);
	}

	/** Sign Up stays off while the password is short, so the line under its box says why. */
	get passwordTooShort(): boolean {
		const box = this.form.controls['password'];
		return box.touched && !!box.errors?.['minlength'];
	}

	/** And a password longer than the API takes: said, never cut short. */
	get passwordTooLong(): boolean {
		const box = this.form.controls['password'];
		return box.touched && !!box.errors?.['maxlength'];
	}

	get passwordMatchError() {
		return this.form.getError('mismatch') && this.form.get('password_confirmation')?.touched;
	}

	/**
	 * E.164 for the API; the picker holds the dial code separately from the digits. The server reads the number of its
	 * country from it and answers with that, which the box then shows.
	 *
	 * `getRawValue`, not `value`: a disabled control is absent from `value`, and this screen
	 * disables controls the server has locked. Reading `value` would silently send an empty
	 * identifier the moment locking started applying to a field.
	 */
	private phoneValue(): string {
		const raw = this.form.getRawValue();
		const code = String(raw.country_code ?? '91');
		const typed = String(raw.phone ?? '');
		return typedPhone(code, typed) ?? `+${code}${typed}`;
	}

	/** Same reasoning: a Google email is locked, and locked controls are disabled. */
	private emailValue(): string {
		return String(this.form.getRawValue().email ?? '');
	}

	/**
	 * What the first Verify sends: only what is filled in.
	 *
	 * The fields are verified one at a time, so the other box is often still empty, or shows an error of
	 * its own. It is left out then, never sent as empty text or a bare dial code, and its own Verify
	 * brings it.
	 */
	private filledIn(): StartSignupInput {
		const { email, phone } = this.form.controls;
		return {
			email: email.valid ? this.emailValue() : undefined,
			phone: phone.valid ? this.phoneValue() : undefined,
			displayName: typedText(this.form.getRawValue().name).trim() || undefined,
		};
	}

	/**
	 * The open sign-up holding this field's value, or a new one: there is none yet, or it has ended meanwhile.
	 *
	 * One begun with Google or Facebook is never begun again from here: it would lose the identity it was for without a
	 * word. The page says it has ended, and offers the provider's button again.
	 */
	private async signupHolding(field: 'email' | 'phone'): Promise<PendingSignupView> {
		const open = this.signup();
		if (open) {
			// Another value clears that field's proof server-side, which is why the value is sent
			// before the code rather than alongside it. The same value keeps it.
			const value = field === 'email' ? this.emailValue() : this.phoneValue();
			try {
				return await firstValueFrom(this.gateway.updateSignupField(field, value));
			} catch (error) {
				if (open.origin !== 'password' || refusalCode(error, 'registration_failed') !== SIGNUP_ENDED)
					throw error;
				this.ended();
			}
		}
		return firstValueFrom(this.gateway.startSignup(this.filledIn()));
	}

	/**
	 * Starts or resumes the signup, then sends a code for one field.
	 *
	 * The server keys the pending record on a cookie, so a second tab continues the same signup: the
	 * email or phone it shares with the first keeps its proof and its wait, and a different one is
	 * verified anew. A field proved in the other tab comes back verified, and no code is sent.
	 */
	async verify(field: 'email' | 'phone'): Promise<void> {
		const control = this.form.get(field);
		control?.markAsTouched();
		if (control?.invalid || this.busyField()) return;

		this.busyField.set(field);
		this.clearRefusal();
		try {
			this.adopt(await this.signupHolding(field));
			this.adopt(await firstValueFrom(this.gateway.requestSignupOtp(field)));
			// Reopened for editing and now re-sent: the field is waiting on its code, not being edited.
			this.editing[field].set(false);
		} catch (error) {
			this.refuse(error);
		} finally {
			this.busyField.set(null);
		}
	}

	/**
	 * Submits a code for one field.
	 *
	 * A successful verification may reveal that the identifier already belongs to an account —
	 * safe to say only because the person just proved they control it. The screen offers sign-in
	 * rather than letting them finish the form and be refused at the end.
	 */
	async submitCode(field: 'email' | 'phone', code: string): Promise<void> {
		if (this.busyField()) return;
		this.busyField.set(field);
		this.clearRefusal();
		try {
			const result = await firstValueFrom(this.gateway.verifySignupOtp(field, code));
			this.adopt(result.state);
			if (result.existingAccount) {
				// Only a usable account is offered: a disabled or locked one gets the support message
				// and nothing to press, because any sign-in it offered would be refused.
				this.existingAccount.set(result.accountUsable);
				this.existingAccountField.set(result.accountUsable ? field : null);
				// A disabled or locked account is not enterable even by its owner, so the screen
				// must not offer a sign-in that would be refused.
				this.refusal.set(result.accountUsable ? 'signup_identifier_taken' : 'account_not_accessible');
			}
		} catch (error) {
			this.refuse(error);
		} finally {
			this.busyField.set(null);
		}
	}

	/**
	 * Creates the account.
	 *
	 * Sends the name as it stands now, the password, the terms box and the offers box: no identifier. Every identifier comes
	 * from what the server verified, so there is nothing here for a tampered form to substitute at
	 * the moment an account is minted. On the activation page, activates instead.
	 */
	async submit(): Promise<void> {
		this.form.markAllAsTouched();
		if (this.activation) return this.activate();
		if (this.tnc.invalid || !this.canSubmit() || this.pending()) return;
		const box = this.form.get('name');
		const displayName = typedText(box?.value).trim();
		// Spaces alone are no name: emptied, the box says that one is required.
		if (!displayName) box?.setValue('');
		if (box?.invalid) return;

		this.clearRefusal();
		// Undefined rather than an empty string for a social origin: the API branches on whether
		// a password is PRESENT, and `''` is present. Sending one would fail the length policy
		// for a credential the flow never asked anybody to choose.
		const password = this.needsPassword() ? String(this.form.getRawValue().password ?? '') : undefined;
		const created = await this.authStore.finaliseSignup({
			displayName,
			password,
			termsAccepted: true,
			offers: this.offers.value === true,
			locale: consentLocale(this.transloco.getActiveLang()),
			requestKey: this.requestKey,
		});
		if (!created) {
			// The store keeps the API's stable code; showing it here, beside the form, is the only
			// place a refusal at this last step is ever explained.
			const code = this.error() ?? 'registration_failed';
			this.existingAccount.set(code === 'signup_identifier_taken');
			this.showRefusal(code);
			return;
		}

		// The record is spent, so leaving this screen must not try to abandon it.
		this.finalised = true;
		await this.router.navigateByUrl('/account/dashboard');
	}
}
