import { EDocUnavailableError, type EDocSession, type EDocSessionShare } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { accountKey, sessionKeyOf, SignIns } from '../src/sign-ins';

const session = (token: string, expiresAt = 10_000_000): EDocSession => ({ token, secret: 'c2Vr', expiresAt });

describe('an adapter’s sign-ins', () => {
	it('asks the shared sign-in when the API gives one, naming a refused token, and keeps nothing itself', async () => {
		const share = { session: vi.fn(async () => session('shared')) } satisfies EDocSessionShare;
		const signIns = new SignIns(share, () => 0);
		const signIn = vi.fn();
		await expect(signIns.get('irp:19A:x', signIn, 600_000)).resolves.toMatchObject({ token: 'shared' });
		await signIns.get('irp:19A:x', signIn, 600_000, 'old');
		expect(share.session).toHaveBeenNthCalledWith(1, 'irp:19A:x', signIn, { marginMs: 600_000 });
		expect(share.session).toHaveBeenNthCalledWith(2, 'irp:19A:x', signIn, { marginMs: 600_000, stale: 'old' });
		signIns.remember('irp:19A:x', session('tested'));
		await signIns.get('irp:19A:x', signIn, 600_000);
		expect(signIn).not.toHaveBeenCalled();
	});

	it('keeps its own session without a share, renews it near its end, and forces a fresh one after a refusal', async () => {
		let now = 0;
		const signIns = new SignIns(undefined, () => now);
		const signIn = vi.fn(async (force: boolean) => session(force ? 'forced' : `plain-${now}`, now + 1_000_000));
		await expect(signIns.get('k', signIn, 600_000)).resolves.toMatchObject({ token: 'plain-0' });
		await expect(signIns.get('k', signIn, 600_000)).resolves.toMatchObject({ token: 'plain-0' });
		now = 400_001;
		await expect(signIns.get('k', signIn, 600_000)).resolves.toMatchObject({ token: 'plain-400001' });
		await expect(signIns.get('k', signIn, 600_000, 'plain-400001')).resolves.toMatchObject({ token: 'forced' });
		signIns.remember('k', session('tested', now + 1_000_000));
		await expect(signIns.get('k', signIn, 600_000)).resolves.toMatchObject({ token: 'tested' });
		expect(signIn).toHaveBeenCalledTimes(3);
	});

	it('names an account by host and user, and refuses a session without NIC’s key', () => {
		expect(accountKey('https://irp.example', 'api-user')).toMatch(/^[0-9a-f]{16}$/);
		expect(accountKey('https://irp.example', 'api-user')).not.toBe(
			accountKey('https://sandbox.example', 'api-user'),
		);
		expect(sessionKeyOf(session('t'))).toEqual(Buffer.from('c2Vr', 'base64'));
		expect(() => sessionKeyOf({ token: 't', secret: null, expiresAt: 0 })).toThrow(EDocUnavailableError);
	});
});
