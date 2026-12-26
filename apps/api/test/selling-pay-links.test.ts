import type { PaymentRequest } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { hashPayToken, PayLinks, payLinkToSend } from '../src/admin-orders/pay-links';

/** Our pay links through a planned change of the token key, and a request that goes while its link is being made. */

const links = (keys: { current?: string; previous?: string; refresh?: string; refreshPrevious?: string }) =>
	new PayLinks({
		cookies: { csrfSecret: keys.current, csrfSecretPrevious: keys.previous },
		jwt: { refreshSecret: keys.refresh ?? 'refresh-key', refreshSecretPrevious: keys.refreshPrevious },
		media: { shopOrigin: 'https://shop.example/' },
	} as never);
const requestOf = (tokenHash: string) => ({ id: 'req_1', tokenHash, ourUrl: null }) as unknown as PaymentRequest;

describe('a pay link through a change of the token key', () => {
	it('is built again under the previous key while that one is set, and new ones use today’s', () => {
		const before = links({ current: 'key-one' });
		const sent = requestOf(hashPayToken(before.token('req_1')));
		const changed = links({ current: 'key-two', previous: 'key-one' });
		expect(changed.linkOf(sent)).toBe(before.fresh('req_1'));
		expect(changed.fresh('req_1')).toBe(links({ current: 'key-two' }).fresh('req_1'));
		expect(changed.fresh('req_1')).not.toBe(before.fresh('req_1'));
		// The 30 days are over: the link already sent still opens by its hash, but can't be built again.
		expect(links({ current: 'key-two' }).linkOf(sent)).toBeNull();
	});

	it('follows the refresh key and its previous one where no token key is set, and tries one key once', () => {
		const sent = requestOf(hashPayToken(links({ refresh: 'old' }).token('req_1')));
		expect(links({ refresh: 'new', refreshPrevious: 'old' }).linkOf(sent)).toBe(
			links({ refresh: 'old' }).fresh('req_1'),
		);
		expect(links({ refresh: 'old', refreshPrevious: 'old' }).linkOf(sent)).toMatch(
			/^https:\/\/shop\.example\/pay\//,
		);
	});
});

describe('the link a message carries', () => {
	it('is none when the request went while its new link was being stored', async () => {
		const rekeyed: unknown[][] = [];
		const request = requestOf(hashPayToken('a random token from before'));
		const made = links({ current: 'key-one' });
		await expect(
			payLinkToSend(
				made,
				{
					rekeyToken: async (...args: unknown[]) => {
						rekeyed.push(args);
						return false;
					},
					findById: async () => null,
				} as never,
				request,
			),
		).resolves.toEqual({ request, link: null });
		expect(rekeyed).toEqual([['req_1', request.tokenHash, hashPayToken(made.token('req_1'))]]);
	});
});
