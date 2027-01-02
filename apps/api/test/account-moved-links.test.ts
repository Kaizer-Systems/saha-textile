import { describe, expect, it, vi } from 'vitest';

import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { AuthService } from '../src/auth/auth.service';
import { type CheckoutGateways, gatewayNamed } from '../src/infra/payment-gateway-factory';

/** What ends when an account moves to another email or mobile, whether a code can go at all, and which gateway took a payment. */

const AT = '2026-12-26T06:30:00.000Z';

function build(notifications: object = {}) {
	const resets = { revokeAllForUser: vi.fn(async () => 1) };
	const verifications = { revokeAllForUser: vi.fn(async () => 1) };
	const otps = { revokeOpenFor: vi.fn(async () => 2) };
	const none = {} as never;
	const service = new AuthService(
		none,
		none,
		none,
		none,
		none,
		none,
		otps as never,
		resets as never,
		verifications as never,
		none,
		notifications as never,
		none,
		none,
		none,
		new LibphonenumberPhoneCodes(),
	);
	return { service, resets, verifications, otps };
}

describe('an account moved to another email or mobile', () => {
	it('ends every reset link, verify link and open code already sent for it, all at the one moment', async () => {
		const { service, resets, verifications, otps } = build();
		await service.endLinksAndCodes('cus_ada', AT);
		expect(resets.revokeAllForUser).toHaveBeenCalledExactlyOnceWith('cus_ada', AT);
		expect(verifications.revokeAllForUser).toHaveBeenCalledExactlyOnceWith('cus_ada', AT);
		expect(otps.revokeOpenFor).toHaveBeenCalledExactlyOnceWith({ userId: 'cus_ada', identifiers: [] }, AT);
	});

	it('does not count as moved while one of them could not be ended', async () => {
		const { service, verifications } = build();
		verifications.revokeAllForUser.mockRejectedValue(new Error('write conflict'));
		await expect(service.endLinksAndCodes('cus_ada', AT)).rejects.toThrow('write conflict');
	});
});

describe('whether a code or a link can go at all', () => {
	it('is what the sender says of that message on that channel', async () => {
		const canGo = vi.fn(async ({ channel }: { channel: string }) => channel === 'email');
		const { service } = build({ canGo });
		expect(await service.canSend('otp_login', 'email')).toBe(true);
		expect(await service.canSend('otp_login', 'sms')).toBe(false);
		expect(canGo).toHaveBeenLastCalledWith({
			channel: 'sms',
			category: 'transactional',
			templateKey: 'otp_login',
		});
	});

	it('is yes where the sender keeps no switches', async () => {
		expect(await build().service.canSend('password_reset', 'email')).toBe(true);
	});
});

describe('the gateway that took a payment', () => {
	it('is found by its name while it is on, and is none when it is off or unknown', () => {
		const inr = { gateway: 'ccavenue' };
		const paypal = { gateway: 'paypal' };
		const both = { inr, paypal } as unknown as CheckoutGateways;
		expect(gatewayNamed(both, 'ccavenue')).toBe(inr);
		expect(gatewayNamed(both, 'paypal')).toBe(paypal);
		expect(gatewayNamed(both, 'razorpay')).toBeNull();
		const off: CheckoutGateways = { inr: null, paypal: null };
		expect([gatewayNamed(off, 'ccavenue'), gatewayNamed(off, 'paypal')]).toEqual([null, null]);
	});
});
