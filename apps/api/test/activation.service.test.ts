import type { EmailVerificationToken, PasswordResetToken } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ActivationService, linkProblem } from '../src/auth/activation.service';
import { consentHarness, customerFixture } from './consent-memory';

const NOW = Date.now();
const iso = (offsetHours: number) => new Date(NOW + offsetHours * 3_600_000).toISOString();
const meta = { ip: '1.2.3.4', userAgent: 'Browser', locale: 'en' as const, requestKey: null };
const code = async (work: Promise<unknown>) =>
	((await work.catch((error: unknown) => error)) as { response?: { issues?: Array<{ code: string }> } }).response
		?.issues?.[0]?.code;

const link = (token: string, over: Partial<PasswordResetToken> = {}): PasswordResetToken => ({
	id: `prt_${token}`,
	userId: 'cus_1',
	tokenHash: `h:${token}`,
	audience: 'storefront',
	ipHash: null,
	userAgentHash: null,
	createdAt: iso(-1),
	expiresAt: iso(24 * 31),
	consumedAt: null,
	purpose: 'activation',
	channel: 'email',
	sentTo: over.channel === 'sms' ? '+919876543210' : 'riya@example.com',
	usableUntil: iso(47),
	...over,
});

function harness(rows: PasswordResetToken[] = [link('e'), link('s', { channel: 'sms' })]) {
	const consent = consentHarness();
	consent.customers.add(customerFixture({ status: 'pending', emailVerified: false, phoneVerified: false }));
	const store = new Map(rows.map((row) => [row.tokenHash, { ...row }]));
	const resets = {
		findByHash: vi.fn(async (hash: string) => store.get(hash) ?? null),
		claimActivation: vi.fn(async (hash: string, at: string) => {
			const row = store.get(hash);
			if (!row || row.consumedAt) return null;
			row.consumedAt = at;
			return { ...row };
		}),
		endActivations: vi.fn(async (userId: string, at: string, _how: string, exceptId?: string) => {
			for (const row of store.values()) if (row.userId === userId && row.id !== exceptId) row.consumedAt ??= at;
			return 1;
		}),
	};
	const verifications = {
		findByHash: vi.fn(async (_hash: string): Promise<EmailVerificationToken | null> => null),
	};
	const customerAuth = {
		activatePending: vi.fn(async (id: string, activatedAt: string) => {
			const customer = consent.customers.rows.get(id);
			if (customer?.status !== 'pending') return false;
			consent.customers.add({ ...customer, status: 'active', activatedAt });
			return true;
		}),
		markEmailVerified: vi.fn(async () => true),
		markPhoneVerified: vi.fn(async () => true),
		setPasswordHash: vi.fn(async () => {}),
	};
	const auth = {
		findByHash: vi.fn(async (token: string, lookup: (hash: string) => Promise<unknown>) => lookup(`h:${token}`)),
		normalizeEmail: (email: string) => email.toLowerCase(),
		hashPassword: vi.fn(async (plain: string) => `argon:${plain}`),
		completeEmailVerification: vi.fn(async (): Promise<'verified' | 'used' | 'not_held'> => 'verified'),
	};
	const service = new ActivationService(
		auth as never,
		consent.service,
		resets as never,
		verifications as never,
		customerAuth as never,
		consent.customers as never,
		consent.transactions as never,
	);
	return { service, consent, store, resets, verifications, customerAuth, auth };
}

describe('activating an account staff created (consent brief, 23 Dec 2026)', () => {
	it('reads the filled form without using the link: the address it came to shows Verified', async () => {
		const h = harness();
		expect(await h.service.read('e')).toEqual({
			displayName: 'Riya Sen',
			email: 'riya@example.com',
			phone: '+919876543210',
			proves: 'email',
			emailVerified: true,
			phoneVerified: false,
			terms: { terms: 3, privacy: 2 },
		});
		expect((await h.service.read('s')).proves).toBe('sms');
		expect(h.store.get('h:e')?.consumedAt).toBeNull();
		// A link written before links had a channel proves the email; nothing missing is invented.
		const old = harness([link('old', { channel: null, sentTo: null })]);
		old.consent.customers.add(
			customerFixture({
				status: 'pending',
				displayName: undefined,
				email: null,
				phone: null,
				emailVerified: false,
				phoneVerified: true,
			}),
		);
		expect(await old.service.read('old')).toMatchObject({
			displayName: null,
			email: null,
			phone: null,
			proves: 'email',
			phoneVerified: true,
		});
	});

	it('activates in one step: claimed, others used, active, proven, terms and offers; then the optional password', async () => {
		const h = harness();
		const result = await h.service.activate(
			{
				token: 'e',
				termsAccepted: true,
				offers: true,
				password: 'a-long-password-1',
				passwordConfirm: 'a-long-password-1',
			},
			meta,
		);
		expect(result).toEqual({ userId: 'cus_1' });
		// The moment the link was used is the moment the customer finished.
		const activatedAt = h.store.get('h:e')?.consumedAt;
		expect(h.consent.customers.rows.get('cus_1')).toMatchObject({ status: 'active', activatedAt });
		expect(h.customerAuth.markEmailVerified).toHaveBeenCalledWith('cus_1', 'riya@example.com');
		expect(h.customerAuth.markPhoneVerified).not.toHaveBeenCalled();
		expect(h.store.get('h:s')?.consumedAt).not.toBeNull();
		expect(h.consent.terms.rows[0]).toMatchObject({ source: 'activation', customerId: 'cus_1' });
		expect((await h.consent.store.findByCustomer('cus_1'))?.sms.state).toBe('on');
		expect(h.customerAuth.setPasswordHash).toHaveBeenCalledWith('cus_1', 'argon:a-long-password-1');
		// The copy sent by the other channel, after activating.
		expect(await code(h.service.read('s'))).toBe('link_used');
		expect(await code(h.service.activate({ token: 's', termsAccepted: true, offers: false }, meta))).toBe(
			'link_used',
		);
	});

	it('proves only the mobile from an SMS link, and needs no password', async () => {
		const h = harness();
		await h.service.activate({ token: 's', termsAccepted: true, offers: false }, meta);
		expect(h.customerAuth.markPhoneVerified).toHaveBeenCalledWith('cus_1', '+919876543210');
		expect(h.customerAuth.markEmailVerified).not.toHaveBeenCalled();
		expect(h.customerAuth.setPasswordHash).not.toHaveBeenCalled();
		expect(await h.consent.store.findByCustomer('cus_1')).toBeNull();
	});

	it('changes nothing for a blocked account, an expired or ended link, a reset link or an unknown one', async () => {
		const blocked = harness();
		blocked.consent.customers.add(customerFixture({ status: 'disabled' }));
		expect(await code(blocked.service.read('e'))).toBe('link_invalid');
		expect(await code(blocked.service.activate({ token: 'e', termsAccepted: true, offers: false }, meta))).toBe(
			'link_invalid',
		);
		// The claim rolled back with the refusal: nothing changed.
		expect(blocked.consent.terms.rows).toEqual([]);
		const gone = harness();
		gone.consent.customers.rows.clear();
		expect(await code(gone.service.read('e'))).toBe('link_invalid');

		const h = harness([
			link('late', { usableUntil: iso(-1) }),
			link('reset', { purpose: 'password_reset' }),
			link('admin', { audience: 'admin' }),
		]);
		expect(await code(h.service.read('late'))).toBe('link_expired');
		expect(await code(h.service.read('reset'))).toBe('link_invalid');
		expect(await code(h.service.read('admin'))).toBe('link_invalid');
		expect(await code(h.service.read('nothing'))).toBe('link_invalid');
	});

	it('activates nothing for an address the account no longer holds', async () => {
		const moved = customerFixture({ status: 'pending', email: 'right@example.com', phone: '+919800000001' });
		for (const token of ['e', 's']) {
			const h = harness();
			h.consent.customers.add(moved);
			expect(await code(h.service.read(token))).toBe('link_invalid');
			expect(await code(h.service.activate({ token, termsAccepted: true, offers: false }, meta))).toBe(
				'link_invalid',
			);
			expect(h.customerAuth.markEmailVerified).not.toHaveBeenCalled();
			expect(h.customerAuth.markPhoneVerified).not.toHaveBeenCalled();
		}
		// The address moved in the very moment of activating: the write itself finds it gone.
		const h = harness();
		h.customerAuth.markEmailVerified.mockResolvedValue(false);
		expect(await code(h.service.activate({ token: 'e', termsAccepted: true, offers: false }, meta))).toBe(
			'link_invalid',
		);
	});

	it('checks the password, the terms versions and the offers words before touching the link', async () => {
		const h = harness();
		await expect(
			h.service.activate({ token: 'e', termsAccepted: true, offers: false, password: 'password' }, meta),
		).rejects.toBeDefined();
		expect(
			await code(
				h.service.activate(
					{ token: 'e', termsAccepted: true, offers: false, termsVersions: { terms: 9, privacy: 2 } },
					meta,
				),
			),
		).toBe('terms_version_unknown');
		expect(
			await code(
				h.service.activate(
					{ token: 'e', termsAccepted: true, offers: true, offersWording: { date: '2020-01-01' } },
					meta,
				),
			),
		).toBe('consent_wording_unknown');
		expect(h.resets.claimActivation).not.toHaveBeenCalled();
	});

	it('answers "already used" when another press claimed the link first', async () => {
		const h = harness();
		h.resets.claimActivation.mockResolvedValueOnce(null);
		expect(await code(h.service.activate({ token: 'e', termsAccepted: true, offers: false }, meta))).toBe(
			'link_used',
		);
	});
});

describe('the "verify your email" link', () => {
	const row = (over: Partial<EmailVerificationToken> = {}): EmailVerificationToken => ({
		id: 'evt_1',
		userId: 'cus_1',
		emailNormalized: 'riya@example.com',
		tokenHash: 'h:v',
		createdAt: iso(-1),
		expiresAt: iso(24 * 31),
		consumedAt: null,
		usableUntil: iso(23),
		...over,
	});

	it('confirms the email, or says why it did nothing', async () => {
		const h = harness();
		h.verifications.findByHash.mockResolvedValueOnce(row());
		expect(await h.service.verifyEmail('v')).toEqual({ userId: 'cus_1' });
		expect(await code(h.service.verifyEmail('v'))).toBe('link_invalid');
		h.verifications.findByHash.mockResolvedValueOnce(row({ consumedAt: iso(-0.5) }));
		expect(await code(h.service.verifyEmail('v'))).toBe('link_used');
		h.verifications.findByHash.mockResolvedValueOnce(row({ usableUntil: iso(-0.5) }));
		expect(await code(h.service.verifyEmail('v'))).toBe('link_expired');
		h.verifications.findByHash.mockResolvedValueOnce(row());
		h.auth.completeEmailVerification.mockResolvedValueOnce('used');
		expect(await code(h.service.verifyEmail('v'))).toBe('link_used');
		// The account has another email by now, so the link proves nothing about it.
		h.verifications.findByHash.mockResolvedValueOnce(row());
		h.auth.completeEmailVerification.mockResolvedValueOnce('not_held');
		expect(await code(h.service.verifyEmail('v'))).toBe('link_invalid');
	});

	it('reads a row with no usable time by its removal time', () => {
		expect(linkProblem({ consumedAt: null, expiresAt: iso(1), usableUntil: null }, iso(0))).toBeNull();
		expect(linkProblem({ consumedAt: null, expiresAt: iso(-1), usableUntil: null }, iso(0))).toBe('link_expired');
	});
});
