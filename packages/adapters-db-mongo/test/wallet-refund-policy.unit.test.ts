import type { LegalPage } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LEGAL_PAGES_AS_SHIPPED } from '../src/migrations/legal-pages-as-shipped';
import { part, updateWalletRefundPolicy } from '../src/migrations/wallet-refund-policy';
import { WALLET_REFUND_POLICY } from '../src/migrations/wallet-refund-policy-text';

/** Migration 0019 with an in-memory page store: no database. */
vi.mock('../src/repositories/legal-page.repository', () => ({
	MongoLegalPageRepository: class {
		find = async () => null;
		save = async () => undefined;
		createIfMissing = async () => true;
	},
}));

const NOW = new Date('2026-11-30T15:00:00.000Z');

const shipped = (slug: 'refund-returns' | 'shipping-policy', version = 1): LegalPage => ({
	slug,
	title: { ...LEGAL_PAGES_AS_SHIPPED[slug]!.title },
	content: { ...LEGAL_PAGES_AS_SHIPPED[slug]!.content },
	metaTitle: {},
	metaDescription: {},
	metaImageAssetId: null,
	metaImageVersionId: null,
	version,
	updatedAt: '2026-11-16T00:00:00.000Z',
	updatedBy: null,
});

const store = (pages: LegalPage[]) => {
	const saved: Array<{ page: LegalPage; replaced: LegalPage | null }> = [];
	const bySlug = new Map(pages.map((page) => [page.slug, page]));
	return {
		saved,
		pages: {
			find: async (slug: string) => bySlug.get(slug as LegalPage['slug']) ?? null,
			save: async (page: LegalPage, replaced: LegalPage | null) => {
				saved.push({ page, replaced });
				bySlug.set(page.slug, page);
			},
			createIfMissing: async (page: LegalPage) => {
				if (bySlug.has(page.slug)) return false;
				saved.push({ page, replaced: null });
				bySlug.set(page.slug, page);
				return true;
			},
		},
	};
};

describe('migration 0019: the refund and shipping pages say how refunds work now (wallet brief P1, P2)', () => {
	it('writes the approved refund page and the shipping page’s part for orders abroad, keeping the version replaced', async () => {
		const refund = shipped('refund-returns');
		const shipping = shipped('shipping-policy', 3);
		const { pages, saved } = store([refund, shipping]);
		expect(await updateWalletRefundPolicy(pages, NOW)).toBe(
			'refund-returns: updated (en, bn); shipping-policy: updated (en, bn)',
		);
		const [newRefund, newShipping] = saved;
		expect(newRefund?.replaced).toBe(refund);
		expect(newRefund?.page).toMatchObject({
			version: 2,
			updatedAt: NOW.toISOString(),
			updatedBy: null,
			title: refund.title,
			content: { en: WALLET_REFUND_POLICY.refund.en, bn: WALLET_REFUND_POLICY.refund.bn },
		});
		expect(newShipping?.page.version).toBe(4);
		const en = newShipping?.page.content['en'] ?? '';
		expect(en).toContain(WALLET_REFUND_POLICY.international.en.list);
		expect(en).toContain(WALLET_REFUND_POLICY.issues.en.list);
		// The rest of the page stays as it was.
		expect(en).toContain('<h4><strong>Order Tracking:</strong></h4>');
		expect(en).toContain('<h4><strong>Changes to Shipping Policy:</strong></h4>');
		expect(en).not.toContain('However, international customers are responsible');
		const bn = newShipping?.page.content['bn'] ?? '';
		expect(bn).toContain('<h4><strong>ডেলিভারিতে সমস্যা:</strong></h4>');
		expect(bn).toContain(WALLET_REFUND_POLICY.international.bn.list);
		expect(bn).not.toContain('<h4><strong>ডেলিভারির সমস্যা:</strong></h4>');
		// The approved words: the wallet, never the shop wallet, and the 6% mark-up rule.
		expect(WALLET_REFUND_POLICY.refund.en).toContain('If you cancel by choice, that 6% isn’t refunded');
		expect(JSON.stringify(WALLET_REFUND_POLICY)).not.toMatch(/shop wallet|শপ ওয়ালেট/);
		// Run again: nothing reads as shipped any more, so nothing changes.
		expect(await updateWalletRefundPolicy(pages, NOW)).toBe(
			'refund-returns: left as edited; shipping-policy: left as edited',
		);
		expect(saved).toHaveLength(2);
	});

	it('leaves a language staff have edited, rewrites the other, and says when a page isn’t there yet', async () => {
		const refund = shipped('refund-returns');
		refund.content = { ...refund.content, en: '<p>Our own words.</p>' };
		const shipping = shipped('shipping-policy');
		shipping.content = {
			en: shipping.content['en']!.replace('Customs processing times may vary', 'Customs can take a while'),
		};
		const { pages, saved } = store([refund, shipping]);
		expect(await updateWalletRefundPolicy(pages, NOW)).toBe(
			'refund-returns: updated (bn); shipping-policy: left as edited',
		);
		expect(saved[0]?.page.content).toEqual({ en: '<p>Our own words.</p>', bn: WALLET_REFUND_POLICY.refund.bn });
		// A page missing from the database is written as shipped, with the approved text in place.
		const empty = store([]);
		expect(await updateWalletRefundPolicy(empty.pages, NOW)).toBe(
			'refund-returns: written (en, bn); shipping-policy: written (en, bn)',
		);
		expect(empty.saved.map(({ page }) => [page.slug, page.version, page.title['en']])).toEqual([
			['refund-returns', 1, 'Refund & Returns Policy'],
			['shipping-policy', 1, 'Shipping Policy'],
		]);
		expect(empty.saved[1]?.page.content['en']).toContain(WALLET_REFUND_POLICY.issues.en.list);
		// Someone wrote the page meanwhile: nothing more is written.
		const raced = { ...store([]).pages, createIfMissing: async () => false };
		expect(await updateWalletRefundPolicy(raced, NOW)).toBe(
			'refund-returns: no page yet; shipping-policy: no page yet',
		);
	});

	it('finds a part up to the next heading or the page’s end, and none without its heading', () => {
		const html = '<h4><strong>A:</strong></h4><p>a</p><h4><strong>B:</strong></h4><p>b</p>';
		expect(part(html, 'A:')).toBe('<h4><strong>A:</strong></h4><p>a</p>');
		expect(part(html, 'B:')).toBe('<h4><strong>B:</strong></h4><p>b</p>');
		expect(part(html, 'C:')).toBeNull();
	});

	it('reads the stored pages itself when none are handed to it', async () => {
		expect(await updateWalletRefundPolicy()).toBe(
			'refund-returns: written (en, bn); shipping-policy: written (en, bn)',
		);
	});
});
