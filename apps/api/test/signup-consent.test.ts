import { describe, expect, it, vi } from 'vitest';

import { StorefrontAuthController } from '../src/auth/storefront-auth.controller';
import { cookieNames } from '../src/common/cookies';
import { loadConfig } from '../src/config/app-config';
import { LanguageStore } from '../src/languages/language-store';

/**
 * Sign-up takes the terms box and the one optional offers box when Sign Up is pressed (consent brief, approved 23 Dec
 * 2026), and saves them in the account's own commit. The terms versions and the box's words are checked before the
 * one-shot proof is spent.
 */
const config = loadConfig({ JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) });

function harness() {
	const record = {
		id: 'psu_1',
		origin: 'google',
		email: { value: 'proven@example.test', verified: true },
		phone: { value: '+919900000001', verified: true },
		displayName: 'Ada',
		guestCartId: null,
		provider: null,
		providerSubject: null,
	};
	const consumed = vi.fn(async () => record);
	const signup = { require: async () => record, resolve: async () => ({ kind: 'create' }), consume: consumed };
	const auth = {
		normalizeEmail: (value: string) => value,
		customerRepository: { save: async (customer: object) => ({ ...customer, id: 'cus_new' }) },
		customerAuthRepository: {
			findAuthStateById: async () => ({ id: 'cus_new', status: 'active', tokenVersion: 0 }),
		},
		publicCustomer: async () => ({ id: 'cus_new' }),
	};
	const sessions = {
		establish: async () => ({ session: { audience: 'storefront', expiresAt: 'e', absoluteExpiresAt: 'a' } }),
	};
	const consents = {
		termsShown: vi.fn(async (shown?: object) => shown ?? { terms: 3, privacy: 2 }),
		wording: vi.fn(),
		afterAccountCreated: vi.fn(async () => {}),
	};
	const controller = new StorefrontAuthController(
		auth as never,
		sessions as never,
		{ mergeGuestCartForUser: async () => {} } as never,
		signup as never,
		{ link: async () => undefined } as never,
		{ withTransaction: async <T>(work: () => Promise<T>) => work() } as never,
		config,
		LanguageStore.fixed(['en', 'bn']),
		consents as never,
	);
	const request = {
		cookies: { [cookieNames(config).signup]: 'psk_1' },
		ip: '127.0.0.1',
		headers: { 'user-agent': 'Browser' },
		query: { locale: 'bn' },
	} as never;
	const reply = { setCookie: () => {} } as never;
	return { controller, consents, consumed, request, reply };
}

describe('sign-up saves the terms and the offers box', () => {
	it('saves the terms row and the ticked box in the account’s commit, in the page’s language', async () => {
		const h = harness();
		await h.controller.finaliseSignup(
			{
				termsAccepted: true,
				offers: true,
				offersWording: { date: '2026-12-23' },
				termsVersions: { terms: 3, privacy: 1 },
			},
			h.request,
			h.reply,
		);
		expect(h.consents.wording).toHaveBeenCalledWith('offers_box', 'bn', '2026-12-23');
		expect(h.consents.afterAccountCreated).toHaveBeenCalledWith({
			customer: expect.objectContaining({ id: 'cus_new', email: 'proven@example.test', phone: '+919900000001' }),
			source: 'signup',
			terms: { terms: 3, privacy: 1 },
			offers: true,
			offersWording: { date: '2026-12-23' },
			meta: expect.objectContaining({ locale: 'bn', ip: '127.0.0.1', userAgent: 'Browser' }),
		});
	});

	it('saves an empty box as nothing, and checks no words for it', async () => {
		const h = harness();
		await h.controller.finaliseSignup({ termsAccepted: true, offers: false } as never, h.request, h.reply);
		expect(h.consents.wording).not.toHaveBeenCalled();
		expect(h.consents.afterAccountCreated).toHaveBeenCalledWith(expect.objectContaining({ offers: false }));
	});

	it('refuses unknown terms versions or words before the proof is spent', async () => {
		const h = harness();
		h.consents.termsShown.mockRejectedValueOnce(new Error('terms_version_unknown'));
		await expect(
			h.controller.finaliseSignup({ termsAccepted: true, offers: false } as never, h.request, h.reply),
		).rejects.toThrow('terms_version_unknown');
		h.consents.wording.mockImplementationOnce(() => {
			throw new Error('consent_wording_unknown');
		});
		await expect(
			h.controller.finaliseSignup({ termsAccepted: true, offers: true } as never, h.request, h.reply),
		).rejects.toThrow('consent_wording_unknown');
		expect(h.consumed).not.toHaveBeenCalled();
	});
});
