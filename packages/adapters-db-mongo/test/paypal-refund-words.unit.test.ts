import type { LegalPage } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PAYPAL_REFUND_LINES, takePayPalShareOutOfPolicies } from '../src/migrations/paypal-refund-words';
import { WALLET_REFUND_POLICY } from '../src/migrations/wallet-refund-policy-text';

/** Migration 0146 with an in-memory page store: no database. */
vi.mock('../src/repositories/legal-page.repository', () => ({
	MongoLegalPageRepository: class {
		find = async () => null;
		save = async () => undefined;
	},
}));

const NOW = new Date('2026-12-26T09:00:00.000Z');
const { refund, international } = WALLET_REFUND_POLICY;

const page = (slug: LegalPage['slug'], content: LegalPage['content']): LegalPage => ({
	slug,
	title: { en: 'A page', bn: 'একটি পাতা' },
	content,
	metaTitle: {},
	metaDescription: {},
	metaImageAssetId: null,
	metaImageVersionId: null,
	version: 2,
	updatedAt: '2026-11-30T15:00:00.000Z',
	updatedBy: null,
});

/** The two pages as migration 0019 left them. */
const asWritten = () => [
	page('refund-returns', { en: refund.en, bn: refund.bn }),
	page('shipping-policy', { en: international.en.list, bn: international.bn.list }),
];

const store = (stored: LegalPage[]) => {
	const saved: Array<{ page: LegalPage; replaced: LegalPage | null }> = [];
	const bySlug = new Map(stored.map((row) => [row.slug, row]));
	return {
		saved,
		pages: {
			find: async (slug: LegalPage['slug']) => bySlug.get(slug) ?? null,
			save: async (next: LegalPage, replaced: LegalPage | null) => {
				saved.push({ page: next, replaced });
				bySlug.set(next.slug, next);
			},
		},
	};
};

describe('migration 0146: the policy pages no longer name the 6% in PayPal prices', () => {
	it('knows each line exactly as migration 0019 wrote it, once on its page', () => {
		const written = new Map(asWritten().map((row) => [row.slug, row.content]));
		for (const [slug, lines] of PAYPAL_REFUND_LINES) {
			for (const lang of ['en', 'bn'] as const) {
				for (const [was] of lines[lang]) expect(written.get(slug)?.[lang]?.split(was)).toHaveLength(2);
			}
		}
	});

	it('replaces the lines in both languages, keeps the version it replaces, and changes nothing when run again', async () => {
		const [refundPage, shippingPage] = asWritten();
		const { pages, saved } = store([refundPage!, shippingPage!]);
		expect(await takePayPalShareOutOfPolicies(pages, NOW)).toBe(
			'refund-returns: updated (en, bn); shipping-policy: updated (en, bn)',
		);
		expect(saved.map((row) => row.replaced)).toEqual([refundPage, shippingPage]);
		expect(saved[0]?.page).toMatchObject({ version: 3, updatedAt: NOW.toISOString(), title: refundPage!.title });
		expect(JSON.stringify(saved)).toContain('If the courier loses or damages your parcel, you get the full amount');
		expect(JSON.stringify(saved.map((row) => row.page.content))).not.toMatch(/6%|PayPal’s charges|চার্জের জন্য/);
		expect(saved[0]?.page.content['en']).toContain(
			'<li>Orders paid through PayPal: if you cancel by choice, you get back your order’s price in rupees. If we cancel the order, you get back everything you paid.</li>',
		);
		expect(await takePayPalShareOutOfPolicies(pages, NOW)).toBe(
			'refund-returns: nothing to change; shipping-policy: nothing to change',
		);
		expect(saved).toHaveLength(2);
	});

	it('keeps staff’s own words around a line, and says where theirs still name a 6%', async () => {
		const ours = `<p>Our own words.</p>${international.en.list}`;
		const { pages, saved } = store([
			page('refund-returns', { en: '<p>We keep the 6% of PayPal.</p>' }),
			page('shipping-policy', { en: ours, bn: '<p>আমাদের কথা।</p>' }),
		]);
		expect(await takePayPalShareOutOfPolicies(pages, NOW)).toBe(
			'refund-returns: nothing to change, still names a 6% (en); shipping-policy: updated (en)',
		);
		expect(saved).toHaveLength(1);
		expect(saved[0]?.page.content['en']).toMatch(/^<p>Our own words\.<\/p>/);
		expect(saved[0]?.page.content['bn']).toBe('<p>আমাদের কথা।</p>');
	});

	it('leaves a page that isn’t there yet, reading the stored pages itself when none are handed to it', async () => {
		expect(await takePayPalShareOutOfPolicies()).toBe('refund-returns: no page yet; shipping-policy: no page yet');
	});
});
