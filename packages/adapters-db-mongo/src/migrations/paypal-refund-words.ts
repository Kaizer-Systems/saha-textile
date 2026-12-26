import type { LegalPageSlug } from '@saha-textile/contracts';
import type { LegalPageRepository } from '@saha-textile/core-domain';

import { MongoLegalPageRepository } from '../repositories/legal-page.repository';

type Lang = 'en' | 'bn';
/** A line of a page as migration 0019 wrote it, and as it reads now. */
type Line = readonly [was: string, now: string];

/**
 * The lines about orders paid through PayPal on the refund page and the shipping page (developer, 26 Dec 2026): they say
 * what a customer gets back and no longer name the 6% in PayPal prices. The rule itself has not changed.
 */
export const PAYPAL_REFUND_LINES: ReadonlyArray<readonly [LegalPageSlug, Record<Lang, readonly Line[]>]> = [
	[
		'refund-returns',
		{
			en: [
				[
					'Our prices for orders paid through PayPal include 6% for PayPal’s charges. If you cancel by choice, that 6% isn’t refunded; if we cancel the order, you get everything back, including it.',
					'Orders paid through PayPal: if you cancel by choice, you get back your order’s price in rupees. If we cancel the order, you get back everything you paid.',
				],
				[
					'If the fault is ours or the courier’s, it includes the 6% for PayPal’s charges. You can use it on anything in our shop',
					'If the fault is ours or the courier’s, you get back everything you paid for the piece. You can use the refund on anything in our shop',
				],
			],
			bn: [
				[
					'PayPal-এ পেমেন্ট করা অর্ডারের দামে PayPal-এর চার্জের জন্য 6% ধরা থাকে। আপনি নিজে বাতিল করলে ওই 6% ফেরত হয় না; আমরা অর্ডার বাতিল করলে ওই 6% সহ পুরো টাকা ফেরত পাবেন।',
					'PayPal-এ পেমেন্ট করা অর্ডার: আপনি নিজে বাতিল করলে অর্ডারের দাম টাকায় ফেরত পাবেন। আমরা অর্ডার বাতিল করলে আপনি যা দিয়েছেন তার পুরোটাই ফেরত পাবেন।',
				],
				[
					'ভুল আমাদের বা কুরিয়ারের হলে PayPal-এর চার্জের 6%-ও তার মধ্যে থাকে। শপের যেকোনো জিনিস কিনতে এটি ব্যবহার করতে পারেন',
					'ভুল আমাদের বা কুরিয়ারের হলে পিসটির জন্য যা দিয়েছেন তার পুরোটাই ফেরত পাবেন। শপের যেকোনো জিনিস কিনতে এই রিফান্ড ব্যবহার করতে পারেন',
				],
			],
		},
	],
	[
		'shipping-policy',
		{
			en: [
				[
					'it goes to your wallet in rupees, including the 6% for PayPal’s charges, to use on anything in our shop.',
					'it goes to your wallet in rupees, to use on anything in our shop.',
				],
			],
			bn: [['তা PayPal-এর চার্জের 6% সহ টাকায় আপনার ওয়ালেটে জমা হয়', 'তা টাকায় আপনার ওয়ালেটে জমা হয়']],
		},
	],
];

/**
 * Migration 0146: puts those lines on the stored pages. Only a line that still reads as migration 0019 wrote it is
 * replaced, so the rest of a page staff have edited in Admin › Pages stays as they wrote it; the version it replaces is
 * kept, as an edit there keeps it. A language whose own words still name a 6% is said, for a person to read. Safe to
 * run again.
 */
export async function takePayPalShareOutOfPolicies(
	pages: Pick<LegalPageRepository, 'find' | 'save'> = new MongoLegalPageRepository(),
	now = new Date(),
): Promise<string> {
	const said: string[] = [];
	for (const [slug, lines] of PAYPAL_REFUND_LINES) {
		const stored = await pages.find(slug);
		if (!stored) {
			said.push(`${slug}: no page yet`);
			continue;
		}
		const content = { ...stored.content };
		const changed: Lang[] = [];
		const toRead: Lang[] = [];
		for (const lang of ['en', 'bn'] as const) {
			const before = content[lang] ?? '';
			const after = lines[lang].reduce((html, [was, line]) => html.replace(was, () => line), before);
			if (after !== before) {
				content[lang] = after;
				changed.push(lang);
			}
			if (after.includes('6%')) toRead.push(lang);
		}
		if (changed.length) {
			await pages.save(
				{ ...stored, content, version: stored.version + 1, updatedAt: now.toISOString(), updatedBy: null },
				stored,
			);
		}
		said.push(
			(changed.length ? `${slug}: updated (${changed.join(', ')})` : `${slug}: nothing to change`) +
				(toRead.length ? `, still names a 6% (${toRead.join(', ')})` : ''),
		);
	}
	return said.join('; ');
}
