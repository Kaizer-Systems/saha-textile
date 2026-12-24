import { locks } from 'node:worker_threads';

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { Subject, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { StorefrontAuthGateway, type PendingSignupView } from '@core/auth/auth-gateway';
import { ProviderSdkLoader } from '@core/auth/provider-sdk.loader';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { Register } from './register';

import type { CountryListResponse } from '@saha-textile/contracts';

const lists = signal<CountryListResponse>({ version: '', countries: [], notOffered: [] });
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));

/**
 * What the screen does with the record the SERVER is holding.
 *
 * The defect this file is written against was singular and produced four symptoms at once: a
 * social round trip left a fully populated pending signup on the API — verified email, display
 * name, provider subject — and this screen had no way to ask for it. So it rendered an empty
 * form, with password fields a social origin does not need, an editable copy of an address
 * Google had just asserted, and the provider buttons still on offer inside the signup they had
 * begun.
 *
 * Every case below therefore starts from a server record and asserts what the form became. What
 * these cases do NOT prove is that a provider dialog opens or that a popup survives a user
 * gesture — no test in jsdom can, and reporting one as if it could is how this shipped. Those
 * belong in a browser, end to end, with the database read before and after.
 */

/** Google's answer: an address it asserts, hence verified and locked, and no phone. */
const GOOGLE_PENDING: PendingSignupView = {
	origin: 'google',
	email: {
		value: 'someone@example.com',
		verified: true,
		locked: true,
		sendsRemaining: 5,
		resendAvailableAt: null,
		codeSent: false,
	},
	phone: { value: null, verified: false, locked: false, sendsRemaining: 5, resendAvailableAt: null, codeSent: false },
	displayName: 'Someone Example',
	complete: false,
	expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
};

const PASSWORD_PENDING: PendingSignupView = {
	...GOOGLE_PENDING,
	origin: 'password',
	email: { ...GOOGLE_PENDING.email, verified: false, locked: false },
	phone: { ...GOOGLE_PENDING.phone, value: '+919876543210' },
};

interface Harness {
	component: Register;
	discard: ReturnType<typeof vi.fn>;
	finalise: ReturnType<typeof vi.fn>;
	navigate: ReturnType<typeof vi.fn>;
	/** Google grants handed back, by the account hint they were revoked for. */
	revoked: string[];
	signInFromSignup: ReturnType<typeof vi.fn>;
}

/**
 * The real template renders a breadcrumb, a `select2` picker and Google's own button, none of
 * which survives jsdom or says anything about which record the form adopted. The stand-in keeps
 * the component's own bindings reachable and nothing else.
 */
const TEMPLATE_STAND_IN = '<div></div>';

interface HarnessOptions {
	/** Replaces the first `GET`, for a test that needs to hold it in flight or change its answer. */
	currentSignup?: () => Observable<PendingSignupView | null>;
	/** What the store reports after a refused finalisation. */
	storeError?: string | null;
	/** What verifying a code reveals about an existing account. */
	verifyReveals?: { existingAccount: boolean; accountUsable: boolean };
}

function harness(pending: PendingSignupView | null, options: HarnessOptions = {}): Harness {
	const result = {
		discard: vi.fn(() => of(undefined)),
		finalise: vi.fn().mockResolvedValue(true),
		navigate: vi.fn().mockResolvedValue(true),
		revoked: [] as string[],
		signInFromSignup: vi.fn().mockResolvedValue(true),
	} as unknown as Harness;

	const loader = {
		revokeGoogleGrant: async (hint: string) => {
			result.revoked.push(hint);
			return true;
		},
	};

	const gateway = {
		currentSignup: options.currentSignup ?? (() => of(pending)),
		discardSignup: result.discard,
		startSignup: () => of(pending),
		updateSignupField: () => of(pending),
		requestSignupOtp: () => of(pending),
		verifySignupOtp: () =>
			of({ state: pending, ...(options.verifyReveals ?? { existingAccount: false, accountUsable: true }) }),
	};

	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [Register],
		providers: [
			{ provide: StorefrontAuthGateway, useValue: gateway },
			{ provide: ProviderSdkLoader, useValue: loader },
			{
				provide: AuthStore,
				useValue: {
					error: () => options.storeError ?? null,
					pending: () => false,
					finaliseSignup: result.finalise,
					signInFromSignup: result.signInFromSignup,
				},
			},
			{ provide: Router, useValue: { navigateByUrl: result.navigate } },
			{
				provide: TranslocoService,
				useValue: {
					selectTranslate: () => of('Sign in'),
					getActiveLang: () => 'en',
					translate: (key: string) => key,
				},
			},
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
		],
	});
	TestBed.overrideComponent(Register, { set: { template: TEMPLATE_STAND_IN } });

	const fixture = TestBed.createComponent(Register);
	fixture.detectChanges();
	result.component = fixture.componentInstance;
	return result;
}

/** Lets the resume promise settle before the assertions read the form. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the screen renders the signup the server is already holding', () => {
	it('prefills the name and the address a provider asserted', async () => {
		const h = harness(GOOGLE_PENDING);
		await settle();

		const raw = h.component.form.getRawValue();
		expect(raw.name).toBe('Someone Example');
		expect(raw.email).toBe('someone@example.com');
		expect(h.component.origin()).toBe('google');
	});

	/**
	 * Disabled, not merely hidden. Angular excludes disabled controls from validity, so this is
	 * what stops a field nobody can see from holding the submit button down with a `required`
	 * error the page has no way to display.
	 */
	it('drops the password fields for a social origin', async () => {
		const h = harness(GOOGLE_PENDING);
		await settle();

		expect(h.component.needsPassword()).toBe(false);
		expect(h.component.form.get('password')?.disabled).toBe(true);
		expect(h.component.form.get('password_confirmation')?.disabled).toBe(true);
	});

	it('locks the address the provider asserted', async () => {
		const h = harness(GOOGLE_PENDING);
		await settle();

		expect(h.component.emailLocked()).toBe(true);
		expect(h.component.form.get('email')?.disabled).toBe(true);
	});

	/**
	 * `POST /signup/start` REPLACES the record for this browser, so a provider button pressed
	 * inside a signup in progress discards whatever has already been proven. Hiding it is not
	 * tidiness.
	 */
	it('offers no provider buttons inside a signup already in flight', async () => {
		const h = harness(GOOGLE_PENDING);
		await settle();

		expect(h.component.showSocial()).toBe(false);
	});

	it('keeps the password form intact when the signup began with one', async () => {
		const h = harness(PASSWORD_PENDING);
		await settle();

		expect(h.component.needsPassword()).toBe(true);
		expect(h.component.form.get('password')?.enabled).toBe(true);
		expect(h.component.form.get('email')?.enabled).toBe(true);
		// The API stores one E.164 string; the form holds a dial-code picker and a digits field.
		// Matching the longest code first is what keeps `+91` from being read as `+9`.
		expect(h.component.form.getRawValue().country_code).toBe('91');
		expect(h.component.form.getRawValue().phone).toBe('9876543210');
	});

	it('renders the ordinary empty form when nothing is in flight', async () => {
		const h = harness(null);
		await settle();

		expect(h.component.signup()).toBeNull();
		expect(h.component.needsPassword()).toBe(true);
		expect(h.component.showSocial()).toBe(true);
	});
});

describe('finalisation sends only what the origin requires', () => {
	it('sends no password at all for a social origin', async () => {
		const h = harness({ ...GOOGLE_PENDING, complete: true });
		await settle();
		h.component.tnc.setValue(true);

		await h.component.submit();

		// `undefined`, not `''`. The API branches on whether a password is PRESENT, and an empty
		// string is present — it would be measured against the length policy and refused, for a
		// credential this flow never asked anybody to choose.
		expect(h.finalise).toHaveBeenCalledWith(expect.objectContaining({ password: undefined }));
	});

	it('sends the typed password when the signup began with one', async () => {
		const h = harness({ ...PASSWORD_PENDING, complete: true });
		await settle();
		h.component.tnc.setValue(true);
		h.component.form.get('password')?.setValue('a-very-long-password');

		await h.component.submit();

		expect(h.finalise).toHaveBeenCalledWith(expect.objectContaining({ password: 'a-very-long-password' }));
	});

	/**
	 * Consent brief (owner, 23 Dec 2026): the terms box (needed) and the ONE optional offers box go with Sign Up, read
	 * when it is pressed (the box used to go with the first Verify only, so a later tick was lost).
	 */
	it('sends the terms box, the offers box as it is when Sign Up is pressed, the language and one request key', async () => {
		const h = harness({ ...PASSWORD_PENDING, complete: true });
		await settle();
		h.component.tnc.setValue(true);
		h.component.form.get('password')?.setValue('a-very-long-password');
		expect(h.component.offers.value).toBe(false);
		h.component.offers.setValue(true);

		await h.component.submit();

		const sent = h.finalise.mock.lastCall?.[0] as Record<string, unknown>;
		expect(sent).toMatchObject({ termsAccepted: true, offers: true, locale: 'en' });
		expect(sent['requestKey']).toMatch(/^[0-9a-f-]{36}$/);
		expect(sent).not.toHaveProperty('email');
	});
});

describe('leaving abandons the signup; finishing does not', () => {
	it('discards the record on the way out', async () => {
		const h = harness(GOOGLE_PENDING);
		await settle();

		h.component.leaveSignup();

		expect(h.discard).toHaveBeenCalledTimes(1);
	});

	/**
	 * The grant is what makes Google's button read "Sign in as <name>", and Google gives no way
	 * to ask for the plain one while it stands. Abandonment is the single moment we know consent
	 * was given and no account came of it — so it is the single moment the grant goes back.
	 *
	 * `revoke` is scoped to this client: it hands back an approval, it does not sign anybody out
	 * of Google.
	 */
	it('hands back the Google grant, so the button stops claiming a customer', async () => {
		const h = harness(GOOGLE_PENDING);
		await settle();

		h.component.leaveSignup();
		await settle();

		expect(h.revoked).toEqual(['someone@example.com']);
	});

	it('leaves the grant alone when the signup did not come from Google', async () => {
		const h = harness(PASSWORD_PENDING);
		await settle();

		h.component.leaveSignup();
		await settle();

		expect(h.revoked).toEqual([]);
	});

	it('discards nothing when there was no signup to abandon', async () => {
		const h = harness(null);
		await settle();

		h.component.leaveSignup();

		expect(h.discard).not.toHaveBeenCalled();
	});

	/** The record was consumed at finalisation; a `DELETE` afterwards addresses nothing. */
	it('discards nothing after the account has been created', async () => {
		const h = harness({ ...GOOGLE_PENDING, complete: true });
		await settle();
		h.component.tnc.setValue(true);
		await h.component.submit();

		h.component.leaveSignup();

		expect(h.navigate).toHaveBeenCalledWith('/account/dashboard');
		expect(h.discard).not.toHaveBeenCalled();
		// And the grant stays: "Sign in as <name>" is true once the account exists.
		expect(h.revoked).toEqual([]);
	});
});

describe('a sign-up open in two tabs of one browser', () => {
	/** The browser's own locks, one manager for both pages: each page counts as a tab. */
	const twoTabs = async () => {
		vi.stubGlobal('navigator', { locks });
		const first = harness(GOOGLE_PENDING);
		await settle();
		const second = harness(GOOGLE_PENDING);
		await settle();
		vi.unstubAllGlobals();
		return { first, second };
	};

	it('goes on in the other tab when one is left, and ends with the last', async () => {
		const { first, second } = await twoTabs();

		first.component.leaveSignup();
		await settle();
		expect([first.discard.mock.calls.length, first.revoked]).toEqual([0, []]);

		second.component.leaveSignup();
		await vi.waitFor(() => expect(second.discard).toHaveBeenCalledTimes(1));
		expect(second.revoked).toEqual(['someone@example.com']);
	});

	it('ends when it is left after the other tab signed in with it', async () => {
		const { first, second } = await twoTabs();
		first.component.existingAccountField.set('email');
		await first.component.signInToExisting();
		first.component.leaveSignup();
		await settle();

		second.component.leaveSignup();

		await vi.waitFor(() => expect(second.discard).toHaveBeenCalledTimes(1));
		expect(first.discard).not.toHaveBeenCalled();
	});
});

describe('what the screen says, and when it offers the provider buttons', () => {
	/**
	 * Arming a provider button mints a state and initialises Google's SDK. Doing that before the
	 * first answer arrived spent both on buttons that vanished whenever a signup was in flight —
	 * which is every arrival from a provider button.
	 */
	it('holds the provider buttons back until it knows nothing is in flight', async () => {
		const answer = new Subject<PendingSignupView | null>();
		const h = harness(null, { currentSignup: () => answer });
		await settle();

		expect(h.component.showSocial()).toBe(false);

		answer.next(null);
		answer.complete();
		await settle();

		expect(h.component.showSocial()).toBe(true);
	});

	/** Meta asserts nothing about its address, so the screen must not claim it is verified. */
	it('asks a Facebook signup to confirm its email as well as its phone', async () => {
		const h = harness({
			...GOOGLE_PENDING,
			origin: 'facebook',
			email: { ...GOOGLE_PENDING.email, verified: false, locked: false },
		});
		await settle();

		expect(h.component.continueKey()).toBe('signup_continue_with_provider_confirm_email');
	});

	it('tells a Google signup its email is already verified', async () => {
		const h = harness(GOOGLE_PENDING);
		await settle();

		expect(h.component.continueKey()).toBe('signup_continue_with_provider');
	});
});

describe('a provider signup begun on this screen', () => {
	/**
	 * The provider button navigates to `/auth/register`, which the router ignores when that is
	 * already the URL — so the screen re-reads the record when the button says a signup began.
	 */
	it('is adopted when the button announces it', async () => {
		let answer: PendingSignupView | null = null;
		const h = harness(null, { currentSignup: () => of(answer) });
		await settle();
		expect(h.component.signup()).toBeNull();

		answer = GOOGLE_PENDING;
		await h.component.resume();

		expect(h.component.origin()).toBe('google');
		expect(h.component.emailLocked()).toBe(true);
		expect(h.component.showSocial()).toBe(false);
	});
});

describe('a refusal at the last step is explained on the form', () => {
	/**
	 * The store used to swallow the code into a generic key the screen never rendered, so the only
	 * trace of "an account already exists" was an English toast — and toasts no longer repeat
	 * domain refusals.
	 */
	it('shows why, and offers to sign in when the details are taken', async () => {
		const h = harness({ ...GOOGLE_PENDING, complete: true }, { storeError: 'signup_identifier_taken' });
		await settle();
		h.component.tnc.setValue(true);
		h.finalise.mockResolvedValue(false);

		await h.component.submit();

		expect(h.component.refusal()).toBe('signup_identifier_taken');
		expect(h.component.existingAccount()).toBe(true);
		expect(h.navigate).not.toHaveBeenCalled();
	});

	it('shows other refusals without the sign-in offer', async () => {
		const h = harness({ ...GOOGLE_PENDING, complete: true }, { storeError: 'signup_expired' });
		await settle();
		h.component.tnc.setValue(true);
		h.finalise.mockResolvedValue(false);

		await h.component.submit();

		expect(h.component.refusal()).toBe('signup_expired');
		expect(h.component.existingAccount()).toBe(false);
		// Nothing is open any more, so the next Verify begins a new sign-up.
		expect(h.component.signup()).toBeNull();
	});
});

describe('the code box and the resend wait follow what the server sent', () => {
	const sentTo = (resendInMs: number | null): PendingSignupView => ({
		...PASSWORD_PENDING,
		phone: {
			...PASSWORD_PENDING.phone,
			sendsRemaining: 4,
			codeSent: true,
			resendAvailableAt: resendInMs === null ? null : new Date(Date.now() + resendInMs).toISOString(),
		},
	});

	/** Typing into a box before anything was sent only ever earned "that code is not right". */
	it('offers no code box before a code has gone out', async () => {
		const h = harness(PASSWORD_PENDING);
		await settle();

		expect(h.component.codeSentFor('phone')).toBe(false);
		expect(h.component.codeSentFor('email')).toBe(false);
	});

	it('offers the code box once the server says a code went out for this value', async () => {
		const h = harness(sentTo(null));
		await settle();

		expect(h.component.codeSentFor('phone')).toBe(true);
	});

	/** The code was for the old number; showing its box beside a new one invites a wrong code. */
	it('withdraws the code box when the person edits the value afterwards', async () => {
		const h = harness(sentTo(null));
		await settle();

		h.component.form.patchValue({ phone: '9000000000' });

		expect(h.component.codeSentFor('phone')).toBe(false);
	});

	/** Seeded from the server, so a reload mid-wait shows the wait that is really left. */
	it("starts the resend wait from the server's own clock", async () => {
		const h = harness(sentTo(25_000));
		await settle();

		expect(h.component.resend.phone.waiting).toBe(true);
		expect(h.component.resend.phone.secondsRemaining()).toBeGreaterThan(20);
		expect(h.component.resend.email.waiting).toBe(false);
	});

	it('has no wait when the server says a resend is already available', async () => {
		const h = harness(sentTo(null));
		await settle();

		expect(h.component.resend.phone.waiting).toBe(false);
	});
});

describe('"Change" on a verified field', () => {
	const verifiedEmail: PendingSignupView = {
		...PASSWORD_PENDING,
		email: { ...PASSWORD_PENDING.email, verified: true, codeSent: true, sendsRemaining: 4 },
	};

	/**
	 * It used to call Verify with the unchanged value: the proof was cleared server-side and a code
	 * went to the same address, spending one of five sends on nothing.
	 */
	it('reopens the field without contacting the server', async () => {
		const updates = vi.fn(() => of(verifiedEmail));
		const h = harness(verifiedEmail);
		await settle();
		(TestBed.inject(StorefrontAuthGateway) as unknown as { updateSignupField: typeof updates }).updateSignupField =
			updates;

		h.component.changeField('email');

		expect(h.component.editing.email()).toBe(true);
		expect(updates).not.toHaveBeenCalled();
		// The server's proof stands until a new value is verified.
		expect(h.component.signup()?.email.verified).toBe(true);
	});
});

describe('a code that proves an address with an existing account', () => {
	const usable = { existingAccount: true, accountUsable: true };

	/** "Sign-in is granted directly, because the OTP already served as the proof." */
	it('offers sign-in to that account, by the field that was proven', async () => {
		const h = harness(PASSWORD_PENDING, { verifyReveals: usable });
		await settle();

		await h.component.submitCode('phone', '123456');

		expect(h.component.refusal()).toBe('signup_identifier_taken');
		expect(h.component.existingAccountField()).toBe('phone');
	});

	it('signs in with no second code and leaves for the dashboard', async () => {
		const h = harness(PASSWORD_PENDING, { verifyReveals: usable });
		await settle();
		await h.component.submitCode('phone', '123456');

		await h.component.signInToExisting();

		expect(h.signInFromSignup).toHaveBeenCalledWith('phone');
		expect(h.navigate).toHaveBeenCalledWith('/account/dashboard');
		// The record is spent; leaving must not try to abandon it.
		h.component.leaveSignup();
		expect(h.discard).not.toHaveBeenCalled();
	});

	it('explains a refused sign-in and withdraws the offer', async () => {
		const h = harness(PASSWORD_PENDING, { verifyReveals: usable, storeError: 'account_not_accessible' });
		await settle();
		await h.component.submitCode('phone', '123456');
		h.signInFromSignup.mockResolvedValue(false);

		await h.component.signInToExisting();

		expect(h.component.refusal()).toBe('account_not_accessible');
		expect(h.component.existingAccountField()).toBeNull();
		expect(h.navigate).not.toHaveBeenCalled();
	});

	/** A disabled or locked account is not offered a sign-in that would be refused. */
	it('offers nothing for an account that cannot be used', async () => {
		const h = harness(PASSWORD_PENDING, { verifyReveals: { existingAccount: true, accountUsable: false } });
		await settle();

		await h.component.submitCode('phone', '123456');

		expect(h.component.refusal()).toBe('account_not_accessible');
		expect(h.component.existingAccount()).toBe(false);
		expect(h.component.existingAccountField()).toBeNull();
	});

	it('lets the person keep signing up with different details instead', async () => {
		const h = harness(PASSWORD_PENDING, { verifyReveals: usable });
		await settle();
		await h.component.submitCode('phone', '123456');

		h.component.useDifferentDetails();

		expect(h.component.refusal()).toBeNull();
		expect(h.component.editing.phone()).toBe(true);
	});
});

describe('Google pressed here on an address that already has an account', () => {
	/** Nothing to sign up: hand over to the login card's code mode — in navigation state, not the URL. */
	it('hands the proven address to the login screen in navigation state', async () => {
		const h = harness(null);
		await settle();

		await h.component.continueWithCode('ada@example.test');

		expect(h.navigate).toHaveBeenCalledWith('/auth/login', { state: { existingAccountEmail: 'ada@example.test' } });
	});
});
