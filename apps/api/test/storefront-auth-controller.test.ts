import { HttpException, UnauthorizedException } from '@nestjs/common';
import {
	DuplicateIdentifierError,
	OAuthProviderUnavailableError,
	OAuthTokenInvalidError,
} from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cookieNames } from '../src/common/cookies';
import type { CodeSendOutcome } from '../src/auth/auth.service';
import { OAuthIdentityConflictError, OAuthStateInvalidError } from '../src/auth/oauth.service';
import { SignupError } from '../src/auth/signup.service';
import { StorefrontAuthController } from '../src/auth/storefront-auth.controller';
import { LanguageStore } from '../src/languages/language-store';

const SESSION = 's1';
const principal = { userId: 'cus_1', sessionId: SESSION } as never;
const config = {
	cookies: {
		accessName: 'st_access',
		refreshName: 'st_refresh',
		csrfName: 'st_csrf',
		guestName: 'st_guest',
		signupName: 'st_signup',
		secure: false,
	},
	nodeEnv: 'test',
	cookieDomain: undefined,
	sessions: {},
};
const session = { audience: 'storefront', expiresAt: 'e', absoluteExpiresAt: 'a', userId: 'cus_1' };
const activeUser = {
	id: 'cus_1',
	status: 'active',
	tokenVersion: 3,
	email: 'a@example.test',
	emailVerified: false,
	passwordHash: 'h',
};

const harness = () => {
	const repo = {
		findAuthStateById: vi.fn(async () => activeUser as unknown),
		findAuthStateByEmail: vi.fn(async () => null as unknown),
		setPasswordHash: vi.fn(async () => {}),
		recordSuccessfulLogin: vi.fn(async () => {}),
	};
	const giveBack = vi.fn(async () => {});
	const auth = {
		normalizeEmail: (value: string) => value.toLowerCase(),
		/** The one name the limits count an address or number under, marked here so a test sees who was asked for it. */
		countedName: (typed: string) => `counted:${typed.toLowerCase()}`,
		customerAuthRepository: repo,
		customerRepository: { save: vi.fn(async (row: { id: string }) => row) },
		publicCustomer: vi.fn(
			async () =>
				({
					id: 'cus_1',
					email: 'a@example.test',
					phone: '+91',
					emailVerified: true,
					phoneVerified: true,
				}) as unknown,
		),
		hashPassword: vi.fn(async () => 'hashed'),
		consumeRateLimit: vi.fn(async () => ({ allowed: true }) as unknown),
		checkRateLimit: vi.fn(async () => ({ allowed: true }) as unknown),
		recordRateLimitFailure: vi.fn(async () => {}),
		clearRateLimitIdentifier: vi.fn(async () => {}),
		reserveRateLimitAttempt: vi.fn(async () => true),
		reserveCodeSend: vi.fn(async () => ({ decision: { allowed: true } as unknown, giveBack })),
		queueSignInCode: vi.fn(),
		queuePasswordReset: vi.fn(),
		issueOtp: vi.fn(async (): Promise<CodeSendOutcome> => 'sent'),
		canSend: vi.fn(async () => true),
		tryOtp: vi.fn(async () => ({ userId: 'cus_1' }) as unknown),
		assertStepUp: vi.fn(async () => {}),
		findCustomerByIdentifier: vi.fn(async () => activeUser as unknown),
		verifyPassword: vi.fn(async () => true),
		completePasswordReset: vi.fn(async () => ({ userId: 'cus_1' }) as unknown),
		activateCustomer: vi.fn(async () => ({ userId: 'cus_1' }) as unknown),
		completeEmailVerification: vi.fn(async () => true),
		issueEmailVerification: vi.fn(async () => {}),
	};
	const sessions = {
		establish: vi.fn(async (input: { alongside?: () => Promise<void> }) => {
			await input.alongside?.();
			return { session };
		}),
		refresh: vi.fn(async () => ({ session })),
		resolveLiveSessionFromRequest: vi.fn(async () => session as unknown),
		findByRefreshCookie: vi.fn(async () => session as unknown),
		revoke: vi.fn(async () => {}),
		revokeAllForUser: vi.fn(async () => {}),
		clearCookies: vi.fn(),
		revokeOtherSessions: vi.fn(async () => 2),
		listOwnSessions: vi.fn(async () => ({ items: [] })),
		revokeOwnSession: vi.fn(async () => ({ wasCurrent: false })),
	};
	const carts = { mergeGuestCartForUser: vi.fn(async () => {}) };
	const record = {
		id: 'ps1',
		origin: 'password',
		email: { value: 'a@example.test', verified: true },
		phone: { value: '+91', verified: true },
		displayName: 'A',
		guestCartId: null,
		provider: null,
		providerSubject: null,
	};
	const signup = {
		find: vi.fn(async () => record as unknown),
		toState: vi.fn(() => 'state'),
		discard: vi.fn(async () => {}),
		newSessionKey: vi.fn(() => 'new-key'),
		start: vi.fn(async () => record),
		require: vi.fn(async () => record as unknown),
		setField: vi.fn(async () => record),
		requestOtp: vi.fn(async () => record),
		verifyOtp: vi.fn(async () => ({ record, existingCustomerId: null as string | null, accountUsable: true })),
		provenOwner: vi.fn(async () => 'cus_1' as string | null),
		consume: vi.fn(async () => record as unknown),
		consumeField: vi.fn(async () => record as unknown),
		resolve: vi.fn(async () => ({ kind: 'new' }) as { kind: string }),
	};
	const oauth = {
		start: vi.fn(async () => 'started'),
		verify: vi.fn(async () => ({
			identity: {
				provider: 'google',
				subject: 's',
				email: 'g@example.test',
				emailVerified: true,
				displayName: 'G',
			} as Record<string, unknown>,
			guestCartId: null,
		})),
		signInCustomerIdFor: vi.fn(async () => null as string | null),
		link: vi.fn(async () => {}),
		unlink: vi.fn(async () => {}),
		listIdentities: vi.fn(async () => [] as unknown[]),
	};
	const transactions = { withTransaction: vi.fn(async (work: () => Promise<unknown>) => work()) };
	const controller = new StorefrontAuthController(
		auth as never,
		sessions as never,
		carts as never,
		signup as never,
		oauth as never,
		transactions as never,
		config as never,
		LanguageStore.fixed(['en', 'bn']),
	);
	return { controller, auth, giveBack, repo, sessions, carts, signup, oauth, transactions, record };
};

const names = cookieNames(config as never);
const request = (cookies: Record<string, string> = {}) => ({ cookies, ip: '1.2.3.4' }) as never;
const reply = () => ({ setCookie: vi.fn(), header: vi.fn() });

const code = async (work: Promise<unknown>) => {
	const error = (await work.catch((caught: unknown) => caught)) as HttpException;
	return (
		(error.getResponse() as { reason?: string; code?: string; message?: string }).reason ??
		JSON.stringify(error.getResponse())
	);
};

let h: ReturnType<typeof harness>;

beforeEach(() => {
	h = harness();
});

describe('signup steps', () => {
	it('reads the signup in flight, or none', async () => {
		expect(await h.controller.currentSignup(request())).toEqual({ pending: 'state' });
		h.signup.find.mockResolvedValue(null);
		expect(await h.controller.currentSignup(request())).toEqual({ pending: null });
	});

	it('drops the signup and its cookie', async () => {
		const response = reply();
		await h.controller.discardSignup(request(), response as never);
		expect(h.signup.discard).toHaveBeenCalledWith(null);
		expect(response.setCookie).toHaveBeenCalledTimes(1);
	});

	it('starts with a new key, or the key already on the browser', async () => {
		const body = { email: 'a@example.test', phone: '+91', displayName: 'A', marketingOptIn: false };
		await h.controller.startSignup({ ...body, guestCartId: 'g1' } as never, request(), reply() as never);
		expect(h.signup.start).toHaveBeenLastCalledWith(
			expect.objectContaining({ sessionKey: 'new-key', guestCartId: 'g1' }),
		);
		await h.controller.startSignup(body as never, request({ [names.signup]: 'kept' }), reply() as never);
		expect(h.signup.newSessionKey).toHaveBeenCalledTimes(1);
		expect(h.signup.start).toHaveBeenLastCalledWith(expect.objectContaining({ guestCartId: null }));
	});

	it('says in words that the sign-up ended while it was being gone on with, and hands out no key', async () => {
		h.signup.start.mockRejectedValue(new SignupError('signup_expired'));
		const answer = reply();
		expect(
			await code(h.controller.startSignup({ marketingOptIn: false } as never, request(), answer as never)),
		).toContain('signup_expired');
		expect(answer.setCookie).not.toHaveBeenCalled();
	});

	it('sets a field, sends a code, and verifies it', async () => {
		expect(await h.controller.updateSignupField({ field: 'email', value: 'x' } as never, request())).toBe('state');
		expect(await h.controller.requestSignupOtp({ field: 'email' } as never, request())).toBe('state');
		expect(
			await h.controller.verifySignupOtp({ field: 'email', code: '1' } as never, request(), reply() as never),
		).toEqual({
			state: 'state',
			existingAccount: false,
			accountUsable: true,
		});
		h.signup.verifyOtp.mockResolvedValue({ record: h.record, existingCustomerId: 'cus_9', accountUsable: false });
		expect(
			(await h.controller.verifySignupOtp({ field: 'email', code: '1' } as never, request(), reply() as never))
				.existingAccount,
		).toBe(true);
	});

	it('states a network limit before a sign-up is started, or a code is looked at', async () => {
		const refused = { allowed: false, scope: 'ip', retryAfterSeconds: 5 };
		h.auth.consumeRateLimit.mockResolvedValue(refused);
		h.auth.checkRateLimit.mockResolvedValue(refused);
		const body = { email: 'a@example.test', marketingOptIn: false } as never;
		await expect(h.controller.startSignup(body, request(), reply() as never)).rejects.toMatchObject({
			status: 429,
		});
		await expect(
			h.controller.verifySignupOtp({ field: 'email', code: '1' } as never, request(), reply() as never),
		).rejects.toMatchObject({ status: 429 });
		expect(h.auth.consumeRateLimit).toHaveBeenCalledWith('storefront_register', { ip: expect.any(String) });
		expect(h.signup.start).not.toHaveBeenCalled();
		expect(h.signup.verifyOtp).not.toHaveBeenCalled();
	});

	it.each([
		[
			'field',
			(c: StorefrontAuthController) => c.updateSignupField({ field: 'email', value: 'x' } as never, request()),
		],
		['otp request', (c: StorefrontAuthController) => c.requestSignupOtp({ field: 'email' } as never, request())],
		[
			'otp verify',
			(c: StorefrontAuthController) =>
				c.verifySignupOtp({ field: 'email', code: '1' } as never, request(), reply() as never),
		],
	])('turns a signup error into a coded refusal on %s', async (_label, call) => {
		h.signup.require.mockRejectedValue(new SignupError('signup_expired' as never));
		expect(await code(call(h.controller))).toContain('signup_expired');
	});
});

describe('refusals', () => {
	it.each([
		['state', new OAuthStateInvalidError(), 'oauth_state_invalid'],
		['conflict', new OAuthIdentityConflictError(), 'oauth_identity_conflict'],
		['provider', new OAuthProviderUnavailableError('google'), 'oauth_provider_unavailable'],
		['token', new OAuthTokenInvalidError('google', 'bad'), 'oauth_token_invalid'],
		['duplicate', new DuplicateIdentifierError('email'), 'signup_identifier_taken'],
	])('codes %s', async (_label, error, expected) => {
		h.oauth.start.mockRejectedValue(error);
		expect(await code(h.controller.startOAuth({ provider: 'google' } as never))).toContain(expected);
	});

	it('passes on anything else', async () => {
		h.oauth.start.mockRejectedValue(new Error('disk full'));
		await expect(h.controller.startOAuth({ provider: 'google', guestCartId: 'g' } as never)).rejects.toThrow(
			'disk full',
		);
		h.oauth.start.mockRejectedValue('text');
		await expect(h.controller.startOAuth({ provider: 'google' } as never)).rejects.toBe('text');
	});

	it('starts a provider round trip', async () => {
		expect(await h.controller.startOAuth({ provider: 'google', guestCartId: 'g' } as never)).toBe('started');
		expect(h.oauth.start).toHaveBeenLastCalledWith({ provider: 'google', guestCartId: 'g' });
		await h.controller.startOAuth({ provider: 'google' } as never);
		expect(h.oauth.start).toHaveBeenLastCalledWith({ provider: 'google', guestCartId: null });
	});
});

describe('signing in from a signup', () => {
	const body = { field: 'email' } as never;

	it('needs a proven owner on an active account', async () => {
		h.signup.provenOwner.mockResolvedValue(null);
		expect(await code(h.controller.signInFromSignup(body, request(), reply() as never))).toContain(
			'signup_no_existing_account',
		);
		h.signup.provenOwner.mockResolvedValue('cus_1');
		h.repo.findAuthStateById.mockResolvedValue(null);
		expect(await code(h.controller.signInFromSignup(body, request(), reply() as never))).toContain(
			'account_not_accessible',
		);
		h.repo.findAuthStateById.mockResolvedValue({ ...activeUser, status: 'disabled' });
		expect(await code(h.controller.signInFromSignup(body, request(), reply() as never))).toContain(
			'account_not_accessible',
		);
	});

	it('spends the proof and opens a session', async () => {
		const result = await h.controller.signInFromSignup(body, request(), reply() as never);
		expect(result.session).toEqual({ audience: 'storefront', expiresAt: 'e', refreshExpiresAt: 'a' });
		expect(h.signup.consumeField).toHaveBeenCalledExactlyOnceWith(h.record, 'email');
		expect(h.carts.mergeGuestCartForUser).toHaveBeenCalledWith('cus_1', null);
	});

	it('opens no account, and keeps the sign-up, when the record that was spent names another or none', async () => {
		const spent = { ...h.record, id: 'spent' };
		h.signup.consumeField.mockResolvedValue(spent);
		for (const [owner, state, refusal] of [
			['cus_2', { ...activeUser, id: 'cus_2' }, 'account_not_accessible'],
			['cus_1', { ...activeUser, status: 'disabled' }, 'account_not_accessible'],
			[null, null, 'signup_no_existing_account'],
		] as const) {
			const response = reply();
			h.signup.provenOwner.mockResolvedValueOnce('cus_1').mockResolvedValueOnce(owner);
			h.repo.findAuthStateById.mockResolvedValueOnce(activeUser);
			if (state) h.repo.findAuthStateById.mockResolvedValueOnce(state);
			expect(await code(h.controller.signInFromSignup(body, request(), response as never))).toContain(refusal);
			expect(h.signup.provenOwner).toHaveBeenLastCalledWith(spent, 'email');
			expect(response.setCookie).not.toHaveBeenCalled();
		}
		expect(h.carts.mergeGuestCartForUser).not.toHaveBeenCalled();
	});
});

describe('guest cart adoption', () => {
	it('clears the guest cookie after a merge', async () => {
		const response = reply();
		await h.controller.login(
			{ identifier: 'a@example.test', password: 'p' } as never,
			request({ [names.guest]: 'token' }),
			response as never,
		);
		expect(h.carts.mergeGuestCartForUser).toHaveBeenCalledWith('cus_1', 'token');
		expect(response.setCookie).toHaveBeenCalledTimes(1);
	});

	it('never fails a sign-in because a merge failed, and leaves the browser its guest cookie for as long as the session', async () => {
		h.carts.mergeGuestCartForUser.mockRejectedValue(new Error('cart down'));
		const signIn = async (cookies: Record<string, string>) => {
			const response = reply();
			await expect(
				h.controller.login(
					{ identifier: 'a@example.test', password: 'p' } as never,
					request(cookies),
					response as never,
				),
			).resolves.toBeDefined();
			return response.setCookie.mock.calls;
		};
		// A session that ends with the browser takes the waiting bag along; a remembered one keeps it as long as itself.
		const [[name, value, options]] = (await signIn({ [names.guest]: 'token' })) as [[string, string, object]];
		expect([name, value, 'maxAge' in options]).toEqual([names.guest, 'token', false]);
		const expiresAt = new Date(Date.now() + 90_500).toISOString();
		h.sessions.establish.mockResolvedValueOnce({ session: { ...session, persistent: true, expiresAt } } as never);
		expect(await signIn({ [names.guest]: 'token' })).toEqual([
			[names.guest, 'token', expect.objectContaining({ maxAge: 90 })],
		]);
		expect(await signIn({})).toEqual([]);
	});

	it('takes a bag left beside an earlier session only for that session’s own person', async () => {
		const signIn = async () => {
			const response = reply();
			const left = request({ [names.guest]: 'token', [names.refresh]: 'an ended one' });
			await h.controller.login({ identifier: 'a@example.test', password: 'p' } as never, left, response as never);
			return response.setCookie.mock.calls;
		};
		const gone = [[names.guest, '', expect.objectContaining({ maxAge: 0 })]];
		expect(await signIn()).toEqual(gone);
		expect(h.carts.mergeGuestCartForUser.mock.calls).toEqual([['cus_1', 'token']]);

		// Somebody else's, one nobody knows any more, or a store that did not say whose: it goes out of reach.
		h.carts.mergeGuestCartForUser.mockClear();
		h.sessions.findByRefreshCookie
			.mockResolvedValueOnce({ ...session, userId: 'cus_2' })
			.mockResolvedValueOnce(null)
			.mockRejectedValueOnce(new Error('the database did not answer'));
		for (let times = 0; times < 3; times += 1) expect(await signIn()).toEqual(gone);
		expect(h.carts.mergeGuestCartForUser).not.toHaveBeenCalled();
	});

	it('copes with a request that has no cookies at all', async () => {
		await expect(
			h.controller.login(
				{ email: 'A@Example.test', password: 'p' } as never,
				{ ip: '1.2.3.4' } as never,
				reply() as never,
			),
		).resolves.toBeDefined();
		expect(h.auth.findCustomerByIdentifier).toHaveBeenCalledWith('a@example.test');
		await expect(h.controller.currentSignup({ ip: '1' } as never)).resolves.toBeDefined();
	});
});

describe('finalising a signup', () => {
	const body = { password: 'Strong-Pass-123!' } as never;

	it('needs a strong password on a password signup, before spending the proof', async () => {
		expect(await code(h.controller.finaliseSignup({} as never, request(), reply() as never))).toContain(
			'signup_incomplete',
		);
		await expect(
			h.controller.finaliseSignup({ password: 'x' } as never, request(), reply() as never),
		).rejects.toBeDefined();
		expect(h.signup.consume).not.toHaveBeenCalled();
	});

	it('refuses a clash without spending the proof', async () => {
		h.signup.resolve.mockResolvedValue({ kind: 'conflict' });
		expect(await code(h.controller.finaliseSignup(body, request(), reply() as never))).toContain(
			'signup_identifier_conflict',
		);
		h.signup.resolve.mockResolvedValue({ kind: 'existing' });
		expect(await code(h.controller.finaliseSignup(body, request(), reply() as never))).toContain(
			'signup_identifier_taken',
		);
		expect(h.signup.consume).not.toHaveBeenCalled();
	});

	it('creates the account with its password', async () => {
		const result = await h.controller.finaliseSignup(body, request(), reply() as never);
		expect(result.user).toBeDefined();
		expect(h.repo.setPasswordHash).toHaveBeenCalledTimes(1);
		expect(h.oauth.link).not.toHaveBeenCalled();
	});

	it('gives the account the name typed last, or the one the first Verify brought', async () => {
		const saved = () => h.auth.customerRepository.save.mock.lastCall?.[0];
		const named = { password: 'Strong-Pass-123!', displayName: 'Asha Sen' } as never;
		await h.controller.finaliseSignup(named, request(), reply() as never);
		expect(saved()).toMatchObject({ displayName: 'Asha Sen' });
		await h.controller.finaliseSignup(body, request(), reply() as never);
		expect(saved()).toMatchObject({ displayName: 'A' });
		// Who registers finished by it.
		expect(saved()).toMatchObject({ status: 'active', activatedAt: expect.any(String) });
	});

	it('refuses to finish without any name, and keeps the proof for when one is typed', async () => {
		h.signup.require.mockResolvedValue({ ...h.record, displayName: null });
		expect(await code(h.controller.finaliseSignup(body, request(), reply() as never))).toContain(
			'signup_name_needed',
		);
		expect(h.signup.consume).not.toHaveBeenCalled();
		expect(h.auth.customerRepository.save).not.toHaveBeenCalled();
	});

	it('links the provider on a social signup, with no password needed', async () => {
		h.signup.require.mockResolvedValue({ ...h.record, origin: 'google' });
		h.signup.consume.mockResolvedValue({
			...h.record,
			origin: 'google',
			displayName: null,
			provider: 'google',
			providerSubject: 'sub',
		});
		h.repo.findAuthStateById.mockResolvedValue(null);
		await h.controller.finaliseSignup({} as never, request(), reply() as never);
		expect(h.oauth.link).toHaveBeenCalledWith(expect.any(String), {
			provider: 'google',
			subject: 'sub',
			email: 'a@example.test',
		});
		expect(h.repo.setPasswordHash).not.toHaveBeenCalled();
		expect(h.sessions.establish).toHaveBeenCalledWith(
			expect.objectContaining({ user: expect.objectContaining({ tokenVersion: 0 }) }),
		);
	});

	it('skips the link when only half the provider is known', async () => {
		h.signup.consume.mockResolvedValue({ ...h.record, provider: 'google', providerSubject: null });
		await h.controller.finaliseSignup(body, request(), reply() as never);
		expect(h.oauth.link).not.toHaveBeenCalled();
	});
});

describe('provider sign-in', () => {
	it('signs in a known subject', async () => {
		h.oauth.signInCustomerIdFor.mockResolvedValue('cus_1');
		const result = await h.controller.verifyGoogle(
			{ stateId: 's', credential: 'c', nonce: 'n' } as never,
			request(),
			reply() as never,
		);
		expect(result).toMatchObject({ outcome: 'signed_in', pendingSignup: null });
		expect(h.oauth.verify).toHaveBeenCalledWith({ provider: 'google', stateId: 's', credential: 'c', nonce: 'n' });
	});

	it('opens nothing and shows nothing for a known subject whose account is gone or off', async () => {
		h.oauth.signInCustomerIdFor.mockResolvedValue('cus_1');
		for (const state of [null, { status: 'disabled' }, { status: 'pending' }, { status: 'deleted' }]) {
			h.repo.findAuthStateById.mockResolvedValue(state);
			expect(
				await code(
					h.controller.verifyFacebook(
						{ stateId: 's', accessToken: 'c' } as never,
						request(),
						reply() as never,
					),
				),
			).toContain('account_not_accessible');
		}
		expect(h.oauth.verify).toHaveBeenCalledWith(expect.objectContaining({ nonce: null }));
		expect(h.sessions.establish).not.toHaveBeenCalled();
		expect(h.auth.publicCustomer).not.toHaveBeenCalled();
	});

	it('offers a code when a verified address has an account', async () => {
		h.repo.findAuthStateByEmail.mockResolvedValue({ status: 'active', email: 'stored@example.test' });
		expect(
			await h.controller.verifyGoogle({ stateId: 's', credential: 'c' } as never, request(), reply() as never),
		).toMatchObject({
			outcome: 'account_exists',
			existingAccountEmail: 'stored@example.test',
		});
		h.repo.findAuthStateByEmail.mockResolvedValue({ status: 'active', email: null });
		expect(
			(await h.controller.verifyGoogle({ stateId: 's', credential: 'c' } as never, request(), reply() as never))
				.existingAccountEmail,
		).toBe('g@example.test');
	});

	it('refuses an account that cannot be used', async () => {
		h.repo.findAuthStateByEmail.mockResolvedValue({ status: 'disabled' });
		expect(
			await code(
				h.controller.verifyGoogle({ stateId: 's', credential: 'c' } as never, request(), reply() as never),
			),
		).toContain('account_not_accessible');
	});

	it('begins a signup for a new person', async () => {
		const response = reply();
		const result = await h.controller.verifyGoogle(
			{ stateId: 's', credential: 'c' } as never,
			request({ [names.signup]: 'kept' }),
			response as never,
		);
		expect(result).toMatchObject({ outcome: 'signup_required', pendingSignup: 'state' });
		expect(h.signup.start).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				sessionKey: 'kept',
				email: 'g@example.test',
				emailLocked: true,
				identity: expect.objectContaining({ provider: 'google', subject: 's' }),
			}),
		);
	});

	it('treats a Facebook address as a suggestion, and copes with nothing supplied', async () => {
		h.oauth.verify.mockResolvedValue({
			identity: { provider: 'facebook', subject: 's', email: null, emailVerified: false, displayName: null },
			guestCartId: null,
		});
		await h.controller.verifyFacebook({ stateId: 's', accessToken: 't' } as never, request(), reply() as never);
		expect(h.repo.findAuthStateByEmail).not.toHaveBeenCalled();
		expect(h.signup.start).toHaveBeenCalledWith(
			expect.objectContaining({ sessionKey: 'new-key', email: undefined, displayName: undefined }),
		);
		h.oauth.verify.mockResolvedValue({
			identity: {
				provider: 'facebook',
				subject: 's',
				email: 'f@example.test',
				emailVerified: false,
				displayName: 'F',
			},
			guestCartId: null,
		});
		await h.controller.verifyFacebook({ stateId: 's', accessToken: 't' } as never, request(), reply() as never);
		expect(h.repo.findAuthStateByEmail).not.toHaveBeenCalled();
	});

	it('skips the lookup for a verified identity with no address', async () => {
		h.oauth.verify.mockResolvedValue({
			identity: { provider: 'google', subject: 's', email: null, emailVerified: true, displayName: null },
			guestCartId: null,
		});
		await h.controller.verifyGoogle({ stateId: 's', credential: 'c' } as never, request(), reply() as never);
		expect(h.repo.findAuthStateByEmail).not.toHaveBeenCalled();
	});

	it('codes a verification failure', async () => {
		h.oauth.verify.mockRejectedValue(new OAuthTokenInvalidError('google', 'bad'));
		expect(
			await code(
				h.controller.verifyGoogle({ stateId: 's', credential: 'c' } as never, request(), reply() as never),
			),
		).toContain('oauth_token_invalid');
	});
});

describe('sign-in methods', () => {
	it('needs a session everywhere', async () => {
		await expect(h.controller.loginMethods(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
		await expect(
			h.controller.requestStepUp({ channel: 'email' } as never, undefined, reply() as never, request()),
		).rejects.toBeInstanceOf(UnauthorizedException);
		await expect(h.controller.connectIdentity({} as never, undefined)).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		await expect(h.controller.disconnectIdentity({} as never, undefined)).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		await expect(h.controller.setPassword({} as never, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
		expect(() => h.controller.listSessions(undefined)).toThrow(UnauthorizedException);
		await expect(h.controller.revokeSession('s', undefined, request(), reply() as never)).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		await expect(h.controller.revokeOtherSessions(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
		await expect(h.controller.resendVerification(undefined, request())).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
	});

	it('lists both providers and the step-up method', async () => {
		h.oauth.listIdentities.mockResolvedValue([
			{ provider: 'google', email: 'g@example.test', linkedAt: 'l' },
			{ provider: 'facebook' },
		]);
		const methods = await h.controller.loginMethods(principal);
		expect(methods.passwordSet).toBe(true);
		expect(methods.identities).toEqual([
			{ provider: 'google', connected: true, email: 'g@example.test', linkedAt: 'l' },
			{ provider: 'facebook', connected: true, email: null, linkedAt: null },
		]);
	});

	it('reads an account with no password or state', async () => {
		h.repo.findAuthStateById.mockResolvedValue(null);
		const methods = await h.controller.loginMethods(principal);
		expect(methods.passwordSet).toBe(false);
		expect(methods.identities[0]).toEqual({ provider: 'google', connected: false, email: null, linkedAt: null });
	});

	it('sends a step-up code to the chosen channel', async () => {
		await h.controller.requestStepUp({ channel: 'sms' } as never, principal, reply() as never, request());
		expect(h.auth.issueOtp).toHaveBeenLastCalledWith(
			expect.objectContaining({ identifier: '+91', channel: 'sms' }),
		);
		await h.controller.requestStepUp({ channel: 'email' } as never, principal, reply() as never, request());
		expect(h.auth.issueOtp).toHaveBeenLastCalledWith(
			expect.objectContaining({ identifier: 'a@example.test', channel: 'email' }),
		);
	});

	it('refuses a channel the account lacks, and a spent budget', async () => {
		h.auth.publicCustomer.mockResolvedValue({ email: null, phone: null });
		expect(
			await code(
				h.controller.requestStepUp({ channel: 'email' } as never, principal, reply() as never, request()),
			),
		).toContain('step_up_required');
		h.auth.publicCustomer.mockResolvedValue({ email: 'a@example.test', phone: null });
		h.auth.reserveCodeSend.mockResolvedValueOnce({
			decision: { allowed: false, retryAfterSeconds: 5 },
			giveBack: h.giveBack,
		});
		const response = reply();
		await expect(
			h.controller.requestStepUp({ channel: 'email' } as never, principal, response as never, request()),
		).rejects.toBeInstanceOf(HttpException);
		expect(h.auth.issueOtp).not.toHaveBeenCalled();
	});

	it('says when a step-up code could not be sent, and gives its budget back', async () => {
		h.auth.issueOtp.mockResolvedValue('notTried');
		expect(
			await code(
				h.controller.requestStepUp({ channel: 'email' } as never, principal, reply() as never, request()),
			),
		).toContain('otp_not_sent');
		expect(h.giveBack).toHaveBeenCalledTimes(1);
	});

	it('connects after step-up, with or without a nonce', async () => {
		const body = { provider: 'google', stateId: 's', credential: 'c', password: 'p', otpCode: '1' };
		await h.controller.connectIdentity({ ...body, nonce: 'n' } as never, principal);
		expect(h.auth.assertStepUp).toHaveBeenCalledWith('cus_1', { password: 'p', otpCode: '1' });
		expect(h.oauth.verify).toHaveBeenLastCalledWith(expect.objectContaining({ nonce: 'n' }));
		await h.controller.connectIdentity(body as never, principal);
		expect(h.oauth.verify).toHaveBeenLastCalledWith(expect.objectContaining({ nonce: null }));
		expect(h.oauth.link).toHaveBeenCalledTimes(2);
	});

	it('codes a failed connect', async () => {
		h.oauth.verify.mockRejectedValue(new OAuthIdentityConflictError());
		expect(await code(h.controller.connectIdentity({ provider: 'google' } as never, principal))).toContain(
			'oauth_identity_conflict',
		);
	});

	it('disconnects, unless it is the last way in', async () => {
		await h.controller.disconnectIdentity({ provider: 'google' } as never, principal);
		expect(h.oauth.unlink).toHaveBeenCalledWith('cus_1', 'google');
		h.repo.findAuthStateById.mockResolvedValue(null);
		h.auth.publicCustomer.mockResolvedValue({ emailVerified: false, phoneVerified: false });
		h.oauth.listIdentities.mockResolvedValue([{ provider: 'google' }]);
		await expect(
			h.controller.disconnectIdentity({ provider: 'google' } as never, principal),
		).rejects.toBeInstanceOf(HttpException);
		expect(h.oauth.unlink).toHaveBeenCalledTimes(1);
	});

	it('sets a password and signs other devices out', async () => {
		await h.controller.setPassword({ newPassword: 'Strong-Pass-123!' } as never, principal);
		expect(h.repo.setPasswordHash).toHaveBeenCalledWith('cus_1', 'hashed');
		expect(h.sessions.revokeOtherSessions).toHaveBeenCalledWith(principal);
	});

	it('codes a failed password change', async () => {
		h.auth.assertStepUp.mockRejectedValue(new SignupError('signup_expired' as never));
		expect(await code(h.controller.setPassword({ newPassword: 'Strong-Pass-123!' } as never, principal))).toContain(
			'signup_expired',
		);
	});
});

describe('password login', () => {
	const body = { identifier: 'A@Example.test', password: 'p' } as never;

	it('states a network limit, and hides an account limit', async () => {
		h.auth.checkRateLimit.mockResolvedValue({ allowed: false, scope: 'ip', retryAfterSeconds: 5 });
		const limited = await h.controller.login(body, request(), reply() as never).catch((caught: unknown) => caught);
		expect((limited as HttpException).getStatus()).toBe(429);
		h.auth.checkRateLimit.mockResolvedValue({ allowed: true });
		h.auth.reserveRateLimitAttempt.mockResolvedValue(false);
		await expect(h.controller.login(body, request(), reply() as never)).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		expect(h.auth.verifyPassword).toHaveBeenCalledTimes(1);
	});

	it.each([
		['an unknown address', { user: null, valid: false }],
		['a wrong password', { user: activeUser, valid: false }],
		['a disabled account', { user: { ...activeUser, status: 'disabled' }, valid: true }],
	])('gives one answer for %s', async (_label, { user, valid }) => {
		h.auth.findCustomerByIdentifier.mockResolvedValue(user);
		h.auth.verifyPassword.mockResolvedValue(valid);
		await expect(h.controller.login(body, request(), reply() as never)).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		expect(h.auth.recordRateLimitFailure).toHaveBeenCalledTimes(1);
		// Counted for the account once one is found, and under the address's one name while there is none.
		expect(h.auth.reserveRateLimitAttempt).toHaveBeenCalledExactlyOnceWith(
			'storefront_login',
			user ? user.id : 'counted:a@example.test',
		);
	});

	it('takes a phone number as typed, and honours remember me', async () => {
		await h.controller.login(
			{ identifier: ' +91 ', password: 'p', rememberMe: true } as never,
			request(),
			reply() as never,
		);
		expect(h.auth.findCustomerByIdentifier).toHaveBeenCalledWith('+91');
		expect(h.sessions.establish).toHaveBeenCalledWith(expect.objectContaining({ persistent: true }));
		await h.controller.login({ password: 'p' } as never, request(), reply() as never);
		expect(h.sessions.establish).toHaveBeenLastCalledWith(expect.objectContaining({ persistent: false }));
	});
});

describe('code login', () => {
	it('answers alike whatever happens', async () => {
		h.auth.reserveCodeSend.mockResolvedValueOnce({ decision: { allowed: false }, giveBack: h.giveBack });
		const refused = await h.controller.requestOtp({ identifier: 'a@example.test', purpose: 'login' }, request());
		expect(h.auth.queueSignInCode).not.toHaveBeenCalled();
		const accepted = await h.controller.requestOtp({ identifier: 'a@example.test', purpose: 'login' }, request());
		expect(refused).toEqual(accepted);
		// Whether an account answers to the address is looked up after the request has been answered.
		expect(h.auth.queueSignInCode).toHaveBeenCalledExactlyOnceWith('a@example.test');
		expect(h.auth.findCustomerByIdentifier).not.toHaveBeenCalled();
	});

	const verify = { identifier: 'a@example.test', code: '1' } as never;

	it('states a network limit before the code is looked at', async () => {
		h.auth.checkRateLimit.mockResolvedValue({ allowed: false, scope: 'ip', retryAfterSeconds: 5 });
		expect(
			(
				(await h.controller
					.verifyOtp(verify, request(), reply() as never)
					.catch((caught: unknown) => caught)) as HttpException
			).getStatus(),
		).toBe(429);
		expect(h.auth.tryOtp).not.toHaveBeenCalled();
	});

	it('refuses a wrong code, and one that was sent for no account, alike', async () => {
		for (const answer of [null, { userId: null }]) {
			h.auth.tryOtp.mockResolvedValue(answer);
			await expect(h.controller.verifyOtp(verify, request(), reply() as never)).rejects.toBeInstanceOf(
				UnauthorizedException,
			);
		}
		expect(h.sessions.establish).not.toHaveBeenCalled();
	});

	it.each([
		['is gone', null],
		['is disabled', { ...activeUser, status: 'disabled' }],
		['holds the address now, but is not the one the code was for', { ...activeUser, id: 'cus_2' }],
	])('refuses an account that %s', async (_label, holder) => {
		h.auth.findCustomerByIdentifier.mockResolvedValue(holder);
		await expect(h.controller.verifyOtp(verify, request(), reply() as never)).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		expect(h.sessions.establish).not.toHaveBeenCalled();
	});

	it('signs in, honouring remember me', async () => {
		await h.controller.verifyOtp(
			{ identifier: 'a@example.test', code: '1', rememberMe: true } as never,
			request(),
			reply() as never,
		);
		expect(h.sessions.establish).toHaveBeenLastCalledWith(expect.objectContaining({ persistent: true }));
		await h.controller.verifyOtp(verify, request(), reply() as never);
		expect(h.sessions.establish).toHaveBeenLastCalledWith(expect.objectContaining({ persistent: false }));
	});
});

describe('session and password routes', () => {
	it('refreshes and logs out', async () => {
		expect((await h.controller.refresh(request(), reply() as never)).session.audience).toBe('storefront');
		await h.controller.logout(request(), reply() as never);
		await h.controller.logout({ ip: '1.2.3.4' } as never, reply() as never);
		expect(h.sessions.revoke).toHaveBeenCalledTimes(2);
	});

	it('hands a guest’s bag to the account that signs out, and never keeps a person for it', async () => {
		const leaving = (cookie: string) => request({ [cookie]: 'theirs', [names.guest]: 'token' });
		const signOut = async (from: never) => {
			const response = reply();
			await h.controller.logout(from, response as never);
			return response.setCookie.mock.calls;
		};
		const gone = [[names.guest, '', expect.anything()]];
		expect(await signOut(leaving(names.refresh))).toEqual(gone);
		expect(await signOut(leaving(names.access))).toEqual(gone);
		expect(h.carts.mergeGuestCartForUser.mock.calls).toEqual([
			['cus_1', 'token'],
			['cus_1', 'token'],
		]);

		// A session that ended already joins nothing, and neither does a store that is away; the person leaves all the same.
		h.carts.mergeGuestCartForUser.mockClear();
		h.sessions.resolveLiveSessionFromRequest.mockResolvedValueOnce(null);
		expect(await signOut(leaving(names.refresh))).toEqual(gone);
		expect(h.carts.mergeGuestCartForUser).not.toHaveBeenCalled();
		h.carts.mergeGuestCartForUser.mockRejectedValueOnce(new Error('cart down'));
		expect(await signOut(leaving(names.refresh))).toEqual(gone);

		// Nobody was signed in, or the session could not be ended: the bag stays where it is.
		expect(await signOut(request({ [names.guest]: 'token' }) as never)).toEqual([]);
		h.sessions.revoke.mockRejectedValueOnce(new Error('the database did not answer'));
		const response = reply();
		await expect(h.controller.logout(leaving(names.refresh) as never, response as never)).rejects.toThrow();
		expect(response.setCookie).not.toHaveBeenCalled();
	});

	it('starts a reset only within budget, and answers alike', async () => {
		h.auth.canSend.mockResolvedValueOnce(false);
		// Said before the address is looked up, the same for every one.
		expect(await code(h.controller.forgotPassword({ identifier: 'a@example.test' } as never, request()))).toContain(
			'email_not_sent',
		);
		expect(h.auth.consumeRateLimit).not.toHaveBeenCalled();
		const sent = await h.controller.forgotPassword({ identifier: 'a@example.test' } as never, request());
		h.auth.consumeRateLimit.mockResolvedValue({ allowed: false });
		const refused = await h.controller.forgotPassword({ identifier: 'a@example.test' } as never, request());
		expect(sent).toEqual(refused);
		expect(h.auth.queuePasswordReset).toHaveBeenCalledExactlyOnceWith('a@example.test');
		for (const call of h.auth.consumeRateLimit.mock.calls as unknown[][])
			expect(call).toEqual(['password_reset', expect.objectContaining({ identifier: 'counted:a@example.test' })]);
	});

	it('completes a reset and clears this browser’s cookies', async () => {
		const response = reply();
		const reset = (cookies: Record<string, string>) =>
			h.controller.resetPassword({ token: 't', newPassword: 'n' } as never, request(cookies), response as never);
		// A guest who forgot the password keeps the bag for the sign-in that follows.
		await reset({ [names.guest]: 'token' });
		expect(response.setCookie).not.toHaveBeenCalled();
		expect(h.auth.completePasswordReset).toHaveBeenCalledWith('t', 'n', 'storefront');
		expect(h.sessions.clearCookies).toHaveBeenCalledTimes(1);

		// Somebody signed in here takes a bag that still waits along to their account.
		await reset({ [names.guest]: 'token', [names.refresh]: 'theirs' });
		expect(h.carts.mergeGuestCartForUser.mock.calls).toEqual([['cus_1', 'token']]);
		expect(response.setCookie.mock.calls).toEqual([[names.guest, '', expect.anything()]]);
	});

	it('refuses a bad reset token', async () => {
		h.auth.completePasswordReset.mockResolvedValue(null);
		await expect(
			h.controller.resetPassword({ token: 't', newPassword: 'n' } as never, request(), reply() as never),
		).rejects.toBeInstanceOf(UnauthorizedException);
	});
});

describe('account links: activation and "verify your email" (consent brief, 23 Dec 2026)', () => {
	const withLinks = () => {
		const activation = {
			read: vi.fn(async () => ({ proves: 'email' })),
			activate: vi.fn(async () => ({ userId: 'cus_1' })),
			verifyEmail: vi.fn(async () => ({ userId: 'cus_1' })),
		};
		const controller = new StorefrontAuthController(
			h.auth as never,
			h.sessions as never,
			h.carts as never,
			h.signup as never,
			h.oauth as never,
			h.transactions as never,
			config as never,
			LanguageStore.fixed(['en', 'bn']),
			null,
			activation as never,
		);
		return { controller, activation };
	};

	it('reads an activation link and activates, signing the customer in', async () => {
		const { controller, activation } = withLinks();
		expect(await controller.readActivation({ token: 't' }, request(), reply() as never)).toEqual({
			proves: 'email',
		});
		const body = { token: 't', termsAccepted: true as const, offers: true, locale: 'bn' as const };
		const answer = await controller.activate(
			body,
			{ ...(request() as object), headers: {} } as never,
			reply() as never,
		);
		expect(answer.session.audience).toBe('storefront');
		expect(activation.activate).toHaveBeenCalledWith(
			body,
			expect.objectContaining({ locale: 'bn', ip: '1.2.3.4' }),
		);
		expect(h.sessions.establish).toHaveBeenCalledWith(expect.objectContaining({ persistent: true }));
	});

	it('signs in from a verify-email link only an account that may sign in', async () => {
		const { controller } = withLinks();
		const signedIn = await controller.verifyEmail(
			{ token: 't' },
			request({ [names.guest]: 'token' }),
			reply() as never,
		);
		expect(signedIn.session?.audience).toBe('storefront');
		expect(h.carts.mergeGuestCartForUser.mock.calls).toEqual([['cus_1', 'token']]);
		h.repo.findAuthStateById.mockResolvedValueOnce({ ...activeUser, status: 'pending' });
		expect(await controller.verifyEmail({ token: 't' }, request(), reply() as never)).toEqual({
			user: null,
			session: null,
		});
		h.repo.findAuthStateById.mockResolvedValueOnce({ ...activeUser, tokenVersion: undefined } as never);
		h.repo.findAuthStateById.mockResolvedValueOnce(null);
		await controller.verifyEmail({ token: 't' }, request(), reply() as never);
	});

	it('counts link tries in the shared limit, from one address', async () => {
		const { controller, activation } = withLinks();
		h.auth.consumeRateLimit.mockResolvedValue({ allowed: false, scope: 'ip', retryAfterSeconds: 60 });
		const out = reply();
		await expect(controller.readActivation({ token: 't' }, request(), out as never)).rejects.toMatchObject({
			status: 429,
		});
		expect(out.header).toHaveBeenCalledWith('retry-after', '60');
		expect(activation.read).not.toHaveBeenCalled();
	});
});

describe('who is signed in', () => {
	it('reads who is signed in', async () => {
		expect(await h.controller.me(undefined)).toEqual({ user: null });
		expect((await h.controller.me(principal)).user).toBeDefined();
	});

	it('lists and revokes own sessions, clearing cookies for the current one', async () => {
		expect(await h.controller.listSessions(principal)).toEqual({ items: [] });
		const response = reply();
		const waiting = request({ [names.guest]: 'token', [names.refresh]: 'theirs' });
		await h.controller.revokeSession('another', principal, waiting, response as never);
		expect(h.sessions.clearCookies).not.toHaveBeenCalled();
		expect([h.carts.mergeGuestCartForUser.mock.calls, response.setCookie.mock.calls]).toEqual([[], []]);
		h.sessions.revokeOwnSession.mockResolvedValue({ wasCurrent: true });
		await h.controller.revokeSession(SESSION, principal, request(), response as never);
		expect(h.sessions.clearCookies).toHaveBeenCalledTimes(1);
		expect(response.setCookie).not.toHaveBeenCalled();
		// This device's own session, with a bag that still waits to join: it joins before the session ends.
		await h.controller.revokeSession(SESSION, principal, waiting, response as never);
		expect(h.carts.mergeGuestCartForUser.mock.calls).toEqual([['cus_1', 'token']]);
		expect(response.setCookie.mock.calls).toEqual([[names.guest, '', expect.anything()]]);
		expect(await h.controller.revokeOtherSessions(principal)).toEqual({ revoked: 2 });
	});

	it('resends a verification only when it is needed and within budget', async () => {
		await h.controller.resendVerification(principal, request());
		expect(h.auth.issueEmailVerification).toHaveBeenCalledTimes(1);
		h.auth.reserveCodeSend.mockResolvedValueOnce({ decision: { allowed: false }, giveBack: h.giveBack });
		await h.controller.resendVerification(principal, request());
		expect(h.auth.issueEmailVerification).toHaveBeenCalledTimes(1);
		h.repo.findAuthStateById.mockResolvedValue({ ...activeUser, emailVerified: true });
		await h.controller.resendVerification(principal, request());
		h.repo.findAuthStateById.mockResolvedValue({ ...activeUser, email: null });
		await h.controller.resendVerification(principal, request());
		h.repo.findAuthStateById.mockResolvedValue(null);
		await h.controller.resendVerification(principal, request());
		expect(h.auth.issueEmailVerification).toHaveBeenCalledTimes(1);
	});
});
