import type { LegalPage, LegalPageSlug } from '@saha-textile/contracts';
import type { LegalPageRepository } from '@saha-textile/core-domain';

import { MongoLegalPageRepository } from '../repositories/legal-page.repository';
import { LEGAL_PAGES_AS_SHIPPED } from './legal-pages-as-shipped';
import { WALLET_REFUND_POLICY } from './wallet-refund-policy-text';

type Lang = 'en' | 'bn';
const LANGS: readonly Lang[] = ['en', 'bn'];

/** What the shop shipped for a page in one language; '' when it shipped none, so nothing stored matches it. */
function shippedText(slug: 'refund-returns' | 'shipping-policy', lang: Lang): string {
	return LEGAL_PAGES_AS_SHIPPED[slug]?.content[lang] ?? '';
}

/** The shipping page's two headings P2 changes, as the shop shipped them. */
const SHIPPED_HEADINGS = {
	international: { en: 'International Shipping:', bn: 'বিদেশে ডেলিভারি:' },
	issues: { en: 'Shipping Issues:', bn: 'ডেলিভারির সমস্যা:' },
} as const;

/** A part of a page: its `<h4>` heading up to the next heading, or the end. */
export function part(html: string, heading: string): string | null {
	const start = html.indexOf(`<h4><strong>${heading}</strong></h4>`);
	if (start < 0) return null;
	const next = html.indexOf('<h4>', start + 4);
	return html.slice(start, next < 0 ? undefined : next);
}

/** The shipping page in one language with P2's two parts, or null when either part isn't as the shop shipped it. */
function newShipping(current: string, lang: Lang): string | null {
	let html = current;
	for (const key of ['international', 'issues'] as const) {
		const heading = SHIPPED_HEADINGS[key][lang];
		const now = part(html, heading);
		if (now === null || now !== part(shippedText('shipping-policy', lang), heading)) return null;
		const approved = WALLET_REFUND_POLICY[key][lang];
		html = html.replace(now, () => `<h4><strong>${approved.heading}</strong></h4>\n${approved.list}\n`);
	}
	return html;
}

/** A page as the shop shipped it (empty when it shipped none), a first version. */
function shippedPage(slug: LegalPageSlug, now: Date): LegalPage {
	const shipped = LEGAL_PAGES_AS_SHIPPED[slug] ?? { title: {}, content: {} };
	return {
		slug,
		title: { ...shipped.title },
		content: { ...shipped.content },
		metaTitle: {},
		metaDescription: {},
		metaImageAssetId: null,
		metaImageVersionId: null,
		version: 1,
		updatedAt: now.toISOString(),
		updatedBy: null,
	};
}

/** The page with each language that still reads as shipped rewritten; the languages it changed. */
function rewrite(
	page: LegalPage,
	next: (current: string, lang: Lang) => string | null,
): { page: LegalPage; langs: Lang[] } {
	const content = { ...page.content };
	const langs: Lang[] = [];
	for (const lang of LANGS) {
		const changed = next(content[lang] ?? '', lang);
		if (changed !== null) {
			content[lang] = changed;
			langs.push(lang);
		}
	}
	return { page: { ...page, content }, langs };
}

/**
 * Migration 0019 (wallet brief P1, P2; approved 29 and 30 Nov 2026): the refund page and the shipping page's part for
 * orders abroad say how refunds work now: PayPal-paid orders back to the wallet, and the 6% PayPal mark-up kept on a
 * cancel by choice and given back when the fault is ours or the courier's. A language is rewritten only while it still
 * reads exactly as the shop shipped it, so a page staff have edited in Admin › Pages is left as they wrote it; the
 * version it replaces is kept, as an edit there keeps it. Safe to run again. Says what it changed and what it left.
 */
export async function updateWalletRefundPolicy(
	pages: Pick<LegalPageRepository, 'find' | 'save' | 'createIfMissing'> = new MongoLegalPageRepository(),
	now = new Date(),
): Promise<string> {
	const plans: Array<[LegalPageSlug, (current: string, lang: Lang) => string | null]> = [
		[
			'refund-returns',
			(current, lang) =>
				current !== '' && current === shippedText('refund-returns', lang)
					? WALLET_REFUND_POLICY.refund[lang]
					: null,
		],
		['shipping-policy', newShipping],
	];
	const said: string[] = [];
	for (const [slug, next] of plans) {
		const stored = await pages.find(slug);
		if (!stored) {
			// A page missing from the database is written as the shop shipped it, with the approved text in place.
			const fresh = rewrite(shippedPage(slug, now), next);
			const written = fresh.langs.length > 0 && (await pages.createIfMissing(fresh.page));
			said.push(written ? `${slug}: written (${fresh.langs.join(', ')})` : `${slug}: no page yet`);
			continue;
		}
		const { page, langs } = rewrite(stored, next);
		if (!langs.length) {
			said.push(`${slug}: left as edited`);
			continue;
		}
		await pages.save(
			{ ...page, version: stored.version + 1, updatedAt: now.toISOString(), updatedBy: null },
			stored,
		);
		said.push(`${slug}: updated (${langs.join(', ')})`);
	}
	return said.join('; ');
}
