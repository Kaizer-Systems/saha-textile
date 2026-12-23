import { describe, expect, it, vi } from 'vitest';

import { updateWalletRefundPolicy } from '../src/migrations/wallet-refund-policy';

/** Migration 0019 where the shipped pages hold nothing: no stored text can match, so nothing is rewritten. */
vi.mock('../src/migrations/legal-pages-as-shipped', () => ({ LEGAL_PAGES_AS_SHIPPED: {} }));

describe('migration 0019 without the shipped text to compare with', () => {
	it('rewrites nothing', async () => {
		const page = (slug: string) => ({
			slug,
			content: { en: '<h4><strong>Shipping Issues:</strong></h4>' },
			version: 1,
		});
		const save = vi.fn();
		const pages = { find: async (slug: string) => page(slug), save };
		expect(await updateWalletRefundPolicy(pages as never)).toBe(
			'refund-returns: left as edited; shipping-policy: left as edited',
		);
		expect(save).not.toHaveBeenCalled();
		// Nothing shipped and nothing stored: nothing to write either.
		const createIfMissing = vi.fn();
		const none = { find: async () => null, save, createIfMissing };
		expect(await updateWalletRefundPolicy(none as never)).toBe(
			'refund-returns: no page yet; shipping-policy: no page yet',
		);
		expect(createIfMissing).not.toHaveBeenCalled();
	});
});
