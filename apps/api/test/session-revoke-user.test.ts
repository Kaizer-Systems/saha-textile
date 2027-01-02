import { describe, expect, it, vi } from 'vitest';

import { SessionService } from '../src/auth/session.service';
import { cookieNames } from '../src/common/cookies';

/** Brief 26 N10: revoking by the refresh cookie says whose session it was, for the sign-out record. */

const config = {
	nodeEnv: 'test',
	jwt: { refreshSecret: 'refresh-pepper', accessTtlSeconds: 900 },
	cookies: {
		csrfSecret: 'pepper',
		secure: false,
		domain: undefined,
		accessName: 'st_access',
		refreshName: 'st_refresh',
		csrfName: 'st_csrf',
		guestName: 'st_guest',
		signupName: 'st_signup',
	},
} as never;
const names = cookieNames(config, 'storefront');

const harness = (found: unknown) => {
	const auth = { verifyToken: vi.fn(async () => ({ sid: 's_access', sub: 'adm_from_access' }) as unknown) };
	const sessions = {
		findByRefreshTokenHash: vi.fn(async () => found),
		revoke: vi.fn(async () => {}),
	};
	const service = new SessionService(config, auth as never, sessions as never, {} as never, {} as never, {} as never);
	return { service, auth, sessions };
};
const request = (cookies: Record<string, string>) =>
	({ cookies, headers: {}, ip: '1.2.3.4', url: '/auth/admin/logout' }) as never;
const reply = () => {
	const value = { setCookie: vi.fn(), clearCookie: vi.fn(), header: vi.fn() };
	value.setCookie.mockReturnValue(value);
	value.clearCookie.mockReturnValue(value);
	value.header.mockReturnValue(value);
	return value as never;
};

describe('revoking by the refresh cookie', () => {
	it('says the session’s person, and never reads the access token for it', async () => {
		const h = harness({ id: 's_refresh', userId: 'adm_1' });
		await expect(
			h.service.revoke(request({ [names.refresh]: 'r', [names.access]: 'jwt' }), reply(), 'logout'),
		).resolves.toBe('adm_1');
		expect(h.sessions.revoke).toHaveBeenCalledWith('s_refresh', 'logout', expect.any(String));
		expect(h.auth.verifyToken).not.toHaveBeenCalled();
	});

	it('says nobody when the refresh cookie finds no session, and revokes nothing', async () => {
		const h = harness(null);
		await expect(
			h.service.revoke(request({ [names.refresh]: 'r', [names.access]: 'jwt' }), reply()),
		).resolves.toBeNull();
		expect(h.sessions.revoke).not.toHaveBeenCalled();
		expect(h.auth.verifyToken).not.toHaveBeenCalled();
	});
});
