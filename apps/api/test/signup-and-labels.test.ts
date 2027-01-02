import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';

import { phoneToSave } from '../src/auth/account-phone';
import type { CodeSendOutcome } from '../src/auth/auth.service';
import { labelFromUserAgent, shouldBackfillDeviceLabel } from '../src/auth/device-label';
import { SignupError, SignupService } from '../src/auth/signup.service';

const field = (overrides: Record<string, unknown> = {}) => ({
	value: 'a@example.test',
	verified: false,
	locked: false,
	sends: 0,
	lastSentAt: null,
	...overrides,
});

const record = (overrides: Record<string, unknown> = {}) =>
	({
		id: 'ps1',
		sessionKey: 'psk_1',
		origin: 'password',
		email: field(),
		phone: field({ value: '+919830012345' }),
		displayName: 'A',
		expiresAt: '2099-01-01T00:00:00.000Z',
		absoluteExpiresAt: '2099-06-01T00:00:00.000Z',
		...overrides,
	}) as never;

const harness = () => {
	const pending = {
		open: vi.fn(async (row: unknown) => row),
		start: vi.fn(async (row: unknown) => row),
		findBySessionKey: vi.fn(async () => null as unknown),
		setFieldValue: vi.fn(async () => 'set' as unknown),
		claimSend: vi.fn(async () => 'sent' as unknown),
		returnSend: vi.fn(async () => {}),
		markVerified: vi.fn(async () => 'verified' as unknown),
		consume: vi.fn(async () => 'consumed' as unknown),
	};
	const customers = {
		findById: vi.fn(async () => ({ status: 'active' }) as unknown),
		findByPhone: vi.fn(async () => null as unknown),
	};
	const customerAuth = { findAuthStateByEmail: vi.fn(async () => null as unknown) };
	const giveBack = vi.fn(async () => {});
	const auth = {
		normalizeEmail: (value: string) => value.trim().toLowerCase(),
		phoneToSave: (typed: string, path: string) => phoneToSave(new LibphonenumberPhoneCodes(), typed, path),
		reserveCodeSend: vi.fn(async () => ({ decision: { allowed: true }, giveBack })),
		issueOtp: vi.fn(async (): Promise<CodeSendOutcome> => 'sent'),
		tryOtp: vi.fn(async () => ({ userId: null }) as unknown),
	};
	const service = new SignupService(
		{} as never,
		pending as never,
		customers as never,
		customerAuth as never,
		auth as never,
		{ refuseMobile: async () => undefined },
	);
	return { service, pending, customers, customerAuth, auth, giveBack };
};

/** The caller's network. */
const IP = '203.0.113.9';

let h: ReturnType<typeof harness>;

beforeEach(() => {
	h = harness();
});

describe('starting', () => {
	it('mints a key', () => {
		expect(h.service.newSessionKey()).toMatch(/^psk_/);
	});

	it('fills what it is given, and leaves the rest empty', async () => {
		const full = (await h.service.start({
			sessionKey: 'k',
			origin: 'password',
			email: ' A@Example.test ',
			phone: '+919830012345',
			displayName: 'A',
			marketingOptIn: false,
			guestCartId: 'g',
		} as never)) as unknown as Record<string, { value: unknown }>;
		expect(full['email']?.value).toBe('a@example.test');
		expect(full['phone']?.value).toBe('+919830012345');
		// What the form names is all in the record it began, so nothing is written after it.
		expect(h.pending.setFieldValue).not.toHaveBeenCalled();
		expect(h.pending.start).not.toHaveBeenCalled();
		const bare = (await h.service.start({
			sessionKey: 'k',
			origin: 'google',
			marketingOptIn: false,
		} as never)) as unknown as Record<string, unknown>;
		expect(bare).toMatchObject({
			email: { value: null },
			phone: { value: null },
			displayName: null,
			guestCartId: null,
			provider: null,
			providerSubject: null,
		});
	});

	it('writes a provider’s identity with the address it asserted, in the one write', async () => {
		await h.service.start({
			sessionKey: 'k',
			origin: 'google',
			email: 'a@example.test',
			marketingOptIn: false,
			emailPreVerified: true,
			emailLocked: true,
			identity: { provider: 'google', subject: 'g-1' },
		});
		expect(h.pending.start).toHaveBeenCalledWith(
			expect.objectContaining({
				email: expect.objectContaining({ value: 'a@example.test', verified: true, locked: true }),
				provider: 'google',
				providerSubject: 'g-1',
			}),
		);
		expect(h.pending.open).not.toHaveBeenCalled();
	});

	describe('with a sign-up open in this browser', () => {
		const from = (typed: { email?: string; phone?: string }) =>
			h.service.start({ sessionKey: 'psk_1', origin: 'password', marketingOptIn: false, ...typed });
		const proved = field({ value: 'a@example.test', verified: true, sends: 1 });

		it('goes on with it as it stands when it names the same email and phone, or leaves one out', async () => {
			const open = record({ email: proved });
			h.pending.open.mockResolvedValue(open);
			expect(await from({ email: ' A@Example.test ', phone: ' +91 98300 12345 ' })).toBe(open);
			expect(await from({ email: 'a@example.test' })).toBe(open);
			expect(await from({ phone: '+919830012345' })).toBe(open);
			expect(h.pending.setFieldValue).not.toHaveBeenCalled();
			expect(h.pending.start).not.toHaveBeenCalled();
		});

		it('sets only the one that differs, so only that one is proved again', async () => {
			h.pending.open.mockResolvedValue(record({ email: proved }));
			await from({ email: 'a@example.test', phone: '+919830054321' });
			expect(h.pending.setFieldValue.mock.calls).toEqual([['ps1', 'phone', '+919830054321']]);
			h.pending.setFieldValue.mockClear();
			h.pending.setFieldValue.mockResolvedValue(record({ email: field({ value: 'b@example.test' }) }));
			await from({ email: 'b@example.test', phone: '+919830012345' });
			expect(h.pending.setFieldValue.mock.calls).toEqual([['ps1', 'email', 'b@example.test']]);
		});

		it('goes on with a provider’s sign-up for its own address, and begins anew for another', async () => {
			const google = record({ origin: 'google', email: field({ verified: true, locked: true }) });
			h.pending.open.mockResolvedValue(google);
			expect(await from({ email: 'a@example.test' })).toBe(google);
			expect(await from({ phone: '+919830012345' })).toBe(google);
			expect(h.pending.start).not.toHaveBeenCalled();
			expect(await from({ email: 'b@example.test' })).toMatchObject({
				origin: 'password',
				email: { value: 'b@example.test', verified: false },
				provider: null,
			});
			expect(h.pending.start).toHaveBeenCalledTimes(1);
		});
	});
});

describe('requiring a record', () => {
	it('refuses when there is none', async () => {
		await expect(h.service.require(null)).rejects.toBeInstanceOf(SignupError);
	});
});

describe('setting a field', () => {
	it('leaves a locked field alone', async () => {
		const locked = record({ email: field({ locked: true }) });
		expect(await h.service.setField(locked, 'email', 'x')).toBe(locked);
	});

	it('normalises each kind, and answers with what is there now if the write missed', async () => {
		await h.service.setField(record(), 'email', ' B@Example.test ');
		expect(h.pending.setFieldValue).toHaveBeenLastCalledWith('ps1', 'email', 'b@example.test');
		await h.service.setField(record(), 'phone', ' +91 98300 12345 ');
		expect(h.pending.setFieldValue).toHaveBeenLastCalledWith('ps1', 'phone', '+919830012345');
		h.pending.setFieldValue.mockResolvedValue(null);
		await expect(h.service.setField(record(), 'email', 'x')).rejects.toMatchObject({ code: 'signup_expired' });
		const lockedMeanwhile = record({ email: field({ locked: true }) });
		h.pending.findBySessionKey.mockResolvedValue(lockedMeanwhile);
		expect(await h.service.setField(record(), 'email', 'x')).toBe(lockedMeanwhile);
	});
});

describe('sending a code', () => {
	it('sends none for a field that is proved already, and answers that it is', async () => {
		const proved = record({ email: field({ verified: true, sends: 5 }) });
		expect(await h.service.requestOtp(proved, 'email', IP)).toBe(proved);
		expect(h.pending.claimSend).not.toHaveBeenCalled();
		expect(h.auth.issueOtp).not.toHaveBeenCalled();
	});

	it('needs a value and budget', async () => {
		await expect(
			h.service.requestOtp(record({ email: field({ value: null }) }), 'email', IP),
		).rejects.toMatchObject({ code: 'otp_invalid' });
		await expect(h.service.requestOtp(record({ email: field({ sends: 99 }) }), 'email', IP)).rejects.toMatchObject({
			code: 'otp_send_limit_reached',
		});
		expect(h.pending.claimSend).not.toHaveBeenCalled();
	});

	it('respects the wait since the last send', async () => {
		const recent = record({ email: field({ sends: 1, lastSentAt: new Date().toISOString() }) });
		await expect(h.service.requestOtp(recent, 'email', IP)).rejects.toMatchObject({ code: 'otp_just_sent' });
		const old = record({ email: field({ sends: 1, lastSentAt: '2000-01-01T00:00:00.000Z' }) });
		await expect(h.service.requestOtp(old, 'email', IP)).resolves.toBe('sent');
	});

	it('counts the send first, then sends on the right channel', async () => {
		await h.service.requestOtp(record(), 'email', IP);
		expect(h.pending.claimSend).toHaveBeenLastCalledWith(
			'ps1',
			'email',
			expect.objectContaining({ value: 'a@example.test', sendsBefore: 0 }),
		);
		expect(h.auth.reserveCodeSend).toHaveBeenLastCalledWith({
			destination: 'a@example.test',
			ip: IP,
			signUpChannel: 'email',
		});
		expect(h.auth.issueOtp).toHaveBeenLastCalledWith(expect.objectContaining({ channel: 'email' }));
		await h.service.requestOtp(record(), 'phone', IP);
		expect(h.auth.issueOtp).toHaveBeenLastCalledWith(expect.objectContaining({ channel: 'sms' }));
		expect(h.pending.returnSend).not.toHaveBeenCalled();
	});

	it('sends nothing when another press claimed the send, or the sign-up ended', async () => {
		h.pending.claimSend.mockResolvedValue(null);
		h.pending.findBySessionKey.mockResolvedValue(record());
		await expect(h.service.requestOtp(record(), 'email', IP)).rejects.toMatchObject({ code: 'otp_just_sent' });
		h.pending.findBySessionKey.mockResolvedValue(null);
		await expect(h.service.requestOtp(record(), 'email', IP)).rejects.toMatchObject({ code: 'signup_expired' });
		expect(h.auth.reserveCodeSend).not.toHaveBeenCalled();
		expect(h.auth.issueOtp).not.toHaveBeenCalled();
	});

	it('gives the send back when a limit refuses it, or when nothing was sent', async () => {
		h.auth.reserveCodeSend.mockResolvedValueOnce({ decision: { allowed: false }, giveBack: h.giveBack });
		await expect(h.service.requestOtp(record(), 'email', IP)).rejects.toMatchObject({
			code: 'otp_send_limit_reached',
		});
		expect(h.auth.issueOtp).not.toHaveBeenCalled();
		const back = { value: 'a@example.test', sendsBefore: 0, lastSentBefore: null };
		expect(h.pending.returnSend).toHaveBeenLastCalledWith('ps1', 'email', back);
		h.auth.issueOtp.mockResolvedValue('notTried');
		await expect(h.service.requestOtp(record(), 'email', IP)).rejects.toMatchObject({ code: 'otp_not_sent' });
		expect(h.giveBack).toHaveBeenCalledTimes(1);
		expect(h.pending.returnSend).toHaveBeenCalledTimes(2);
	});
});

describe('verifying a code', () => {
	it('needs a value and a right code', async () => {
		await expect(
			h.service.verifyOtp(record({ email: field({ value: null }) }), 'email', '1', IP),
		).rejects.toMatchObject({ code: 'otp_invalid' });
		h.auth.tryOtp.mockResolvedValue(null);
		await expect(h.service.verifyOtp(record(), 'email', '1', IP)).rejects.toMatchObject({ code: 'otp_invalid' });
	});

	it('reports no owner for a fresh address', async () => {
		expect(await h.service.verifyOtp(record(), 'email', '1', IP)).toEqual({
			record: 'verified',
			existingCustomerId: null,
			accountUsable: true,
		});
	});

	it('names an owner, and says if the account can be used', async () => {
		h.customerAuth.findAuthStateByEmail.mockResolvedValue({ id: 'cus_1' });
		expect(await h.service.verifyOtp(record(), 'email', '1', IP)).toMatchObject({
			existingCustomerId: 'cus_1',
			accountUsable: true,
		});
		h.customers.findById.mockResolvedValue({ status: 'deleted' });
		expect((await h.service.verifyOtp(record(), 'email', '1', IP)).accountUsable).toBe(false);
		h.customers.findById.mockResolvedValue(null);
		expect((await h.service.verifyOtp(record(), 'email', '1', IP)).accountUsable).toBe(false);
	});

	it('marks the value the code was sent to, and finds a phone owner', async () => {
		h.customers.findByPhone.mockResolvedValue({ id: 'cus_2' });
		const result = await h.service.verifyOtp(record(), 'phone', '1', IP);
		expect(h.pending.markVerified).toHaveBeenCalledWith('ps1', 'phone', '+919830012345', expect.any(String));
		expect(result).toMatchObject({ record: 'verified', existingCustomerId: 'cus_2' });
	});

	it('refuses a right code when the field holds another value by then', async () => {
		h.pending.markVerified.mockResolvedValue(null);
		await expect(h.service.verifyOtp(record(), 'email', '1', IP)).rejects.toMatchObject({ code: 'otp_invalid' });
		expect(h.customerAuth.findAuthStateByEmail).not.toHaveBeenCalled();
	});
});

describe('resolving and consuming', () => {
	const verified = () =>
		record({ email: field({ verified: true }), phone: field({ value: '+919830012345', verified: true }) });

	it('needs both fields proven', async () => {
		await expect(h.service.resolve(record())).rejects.toMatchObject({ code: 'signup_incomplete' });
		await expect(h.service.resolve(record({ email: field({ verified: true }) }))).rejects.toMatchObject({
			code: 'signup_incomplete',
		});
	});

	it('resolves a fresh signup', async () => {
		expect((await h.service.resolve(verified())).kind).toBeDefined();
	});

	it('spends the proof once, naming the values it is about', async () => {
		expect(await h.service.consume(verified())).toBe('consumed');
		expect(h.pending.consume).toHaveBeenLastCalledWith('ps1', { email: 'a@example.test', phone: '+919830012345' });
		expect(await h.service.consumeField(verified(), 'email')).toBe('consumed');
		expect(h.pending.consume).toHaveBeenLastCalledWith('ps1', { email: 'a@example.test' });
		expect(await h.service.consumeField(verified(), 'phone')).toBe('consumed');
		expect(h.pending.consume).toHaveBeenLastCalledWith('ps1', { phone: '+919830012345' });
		h.pending.consume.mockResolvedValue(null);
		await expect(h.service.consume(verified())).rejects.toMatchObject({ code: 'signup_expired' });
	});

	it('spends nothing that is not proven, or that changed after it was checked', async () => {
		await expect(h.service.consumeField(record(), 'email')).rejects.toMatchObject({ code: 'signup_incomplete' });
		expect(h.pending.consume).not.toHaveBeenCalled();
		h.pending.consume.mockResolvedValue(null);
		h.pending.findBySessionKey.mockResolvedValue(record());
		await expect(h.service.consume(verified())).rejects.toMatchObject({ code: 'signup_incomplete' });
	});

	it('names the owner of a proven field only', async () => {
		await expect(h.service.provenOwner(record(), 'email')).rejects.toMatchObject({ code: 'signup_incomplete' });
		expect(
			await h.service.provenOwner(record({ email: field({ verified: true, value: null }) }), 'email'),
		).toBeNull();
	});
});

describe('the browser view', () => {
	it('shows a wait after a recent send, and none before', () => {
		const state = h.service.toState(
			record({
				email: field({ sends: 1, lastSentAt: new Date().toISOString() }),
				phone: field({ sends: 1, lastSentAt: '2000-01-01T00:00:00.000Z' }),
			}),
		);
		expect(state.email.resendAvailableAt).toEqual(expect.any(String));
		expect(state.phone.resendAvailableAt).toBeNull();
		expect(state.email.codeSent).toBe(true);
		expect(h.service.toState(record()).email.resendAvailableAt).toBeNull();
	});
});

describe('device labels', () => {
	it.each([
		['Mozilla/5.0 (X11; Linux x86_64) Chrome/120 OPR/100', 'Opera on Linux'],
		['Mozilla/5.0 (Windows NT 10.0; rv:120) Gecko Firefox/120.0', 'Firefox'],
		['Mozilla/5.0 (iPhone) CriOS/120 Mobile', 'Chrome'],
		['Mozilla/5.0 (iPhone) FxiOS/120 Mobile', 'Firefox'],
		['Mozilla/5.0 (X11; Ubuntu; Linux x86_64) Chromium/120', 'Chromium'],
		['Mozilla/5.0 (Linux; Android 13; SM-S901) SamsungBrowser/20 Mobile', 'Samsung Internet'],
		['Mozilla/5.0 (iPad; CPU OS 16) Version/16 Safari/605', 'iPad'],
		['Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile', 'Phone'],
		['Mozilla/5.0 (Linux; Android 13) Chrome/120', 'Tablet'],
		['Mozilla/5.0 (X11; CrOS x86_64) Chrome/120', 'ChromeOS'],
	])('reads %s', (agent, expected) => {
		expect(labelFromUserAgent(agent, 'abcdef0123')).toContain(expected);
	});

	it('leaves the suffix off when there is no hash', () => {
		expect(labelFromUserAgent('Mozilla/5.0 (X11; Linux x86_64) Firefox/120', null)).toBe(
			'Firefox on Linux (Desktop)',
		);
		expect(labelFromUserAgent(undefined, '!!!')).toBe('Unknown browser');
	});

	it('knows when to rewrite a label', () => {
		expect(shouldBackfillDeviceLabel('Chrome on Mac', ' ')).toBe(false);
	});
});
