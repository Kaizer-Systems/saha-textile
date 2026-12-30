import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { refusedDay } from '@core/date-rules/day-limits.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { PurchasingGateway, type PostPreview } from '@core/purchasing/purchasing.gateway';

import { PostConfirm } from './post-confirm';

import type { PurchaseCountMet, PurchaseEntry } from '@saha-textile/contracts';

/**
 * A bill entered after a stock count, in the posting window (developer, 26 Dec 2026): what the count had of its goods
 * already, what it didn't see, and the gain turned back, in the words of the approved picture.
 */

const line = (lineId: string, variantId: string, accepted: number, soldBy: 'piece' | 'metre' = 'piece') => ({
	lineId,
	variantId,
	sku: variantId.toUpperCase(),
	accepted,
	soldBy,
});
const entry = (lines: ReturnType<typeof line>[]) =>
	({
		id: 'pe_1',
		version: 4,
		supplierName: 'Bishnupur Weavers',
		billNumber: 'BW/88',
		lines,
	}) as unknown as PurchaseEntry;
const met = (over: Partial<PurchaseCountMet>): PurchaseCountMet => ({
	variantId: 'tant-1',
	sku: 'TANT-1',
	soldBy: 'piece',
	units: 10,
	number: 'SC-9',
	day: '2026-12-10',
	found: 0,
	takes: 0,
	unseen: 0,
	gainINR: null,
	asks: false,
	...over,
});

function shown(
	lines: ReturnType<typeof line>[],
	counts: PurchaseCountMet[],
	{ lang = 'en', counted = null, refused }: { lang?: 'en' | 'bn'; counted?: boolean | null; refused?: unknown } = {},
) {
	const post = vi.fn(() => (refused ? throwError(() => refused) : of({ id: 'pe_1', status: 'posted' })));
	const close = vi.fn();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [PostConfirm, TranslocoTestingModule.forRoot({ langs: {} })],
		providers: [
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: NgbModal, useValue: {} },
			{ provide: PurchasingGateway, useValue: { post } },
		],
	});
	speak(lang);
	const fixture = TestBed.createComponent(PostConfirm);
	const preview: PostPreview = {
		numberPreview: 'PE/26-27/00041',
		intoStock: '',
		skus: 1,
		damaged: '',
		missing: '',
		costIntoStockINR: 12_000,
		itcClaimable: true,
		dueOn: '2027-01-09',
		paymentTermsDays: 30,
		hasDamaged: false,
		hasMissing: false,
		warnings: [],
		totalINR: 12_600,
		counts,
	};
	fixture.componentInstance.start(entry(lines), preview, counted);
	fixture.detectChanges();
	const page = fixture.nativeElement as HTMLElement;
	const words = (selector: string) =>
		[...page.querySelectorAll(selector)].map((of) => of.textContent?.replace(/\s+/g, ' ').trim());
	return {
		popup: fixture.componentInstance,
		post,
		close,
		/** What each row of the table answers, by its heading. */
		rows: () =>
			[...page.querySelectorAll('tr')].map((row) =>
				[...row.querySelectorAll('td')].map((of) => of.textContent?.replace(/\s+/g, ' ').trim()),
			),
		notes: () => words('[role="note"] > div'),
		paragraphs: () => words('[role="note"] p'),
		yes: () => (page.querySelector('#post_confirm_yes') as HTMLButtonElement).click(),
	};
}

afterEach(() => setDateLanguage('en'));

describe('the posting window of a bill entered after a stock count', () => {
	it('goods the count had all of: not again in stock, whose place they take, and the gain turned back', () => {
		const all = shown([line('l1', 'tant-1', 10)], [met({ found: 10, takes: 10, gainINR: 9_000 })]);
		expect(all.rows().slice(0, 2)).toEqual([
			['Stock goes up', 'Not again: 10 pieces are in stock since the count'],
			['Stock count', 'SC-9 of 10 Dec 2026 found 10 over'],
		]);
		expect(all.rows()).toContainEqual(["Count's gain turned back", '₹9,000']);
		expect(all.notes()).toEqual([
			"These are the 10 pieces the count found over on 10 Dec 2026. This bill takes their place, so they are counted once, at the bill's cost.",
		]);
	});

	it('says it in Bengali', () => {
		const all = shown([line('l1', 'tant-1', 10)], [met({ found: 10, takes: 10, gainINR: 9_000 })], { lang: 'bn' });
		expect(all.rows()[1]?.[1]).toBe('10 ডিসেঃ 2026-এর SC-9-এ 10টি বেশি পাওয়া গেছে');
		expect(all.notes()[0]).toMatch(/^10 ডিসেঃ 2026-এর গণনায় যে .*10.* বেশি পাওয়া গিয়েছিল, এগুলো সেই মাল।/);
	});

	it('goods the count didn’t see come into stock, nothing is written off, and the item is counted again', () => {
		const none = shown([line('l1', 'tant-1', 10)], [met({ unseen: 10 })]);
		expect(none.rows().slice(0, 2)).toEqual([
			['Stock goes up', '10 pieces across 1 SKU'],
			['Stock count', 'SC-9 of 10 Dec 2026 found none over'],
		]);
		expect(none.notes()).toEqual([
			"The count of 10 Dec 2026 didn't see these 10 pieces. They come into stock and nothing is written off. TANT-1 goes on the list to count again.",
		]);
		// Nothing was found over, so no gain is turned back.
		expect(none.rows().flat()).not.toContain("Count's gain turned back");
	});

	it('a part of each, on several lines and by the metre, from two counts', () => {
		const some = shown(
			[
				line('l1', 'tant-1', 6),
				line('l2', 'tant-1', 4),
				line('l3', 'linen-2', 250, 'metre'),
				line('l4', 'silk-3', 0),
			],
			[
				met({ found: 7, takes: 7, gainINR: null }),
				met({
					variantId: 'linen-2',
					sku: 'LINEN-2',
					soldBy: 'metre',
					units: 250,
					found: 125,
					takes: 125,
					unseen: 125,
				}),
				met({ number: 'SC-11', day: '2026-12-15', unseen: 3 }),
			],
		);
		// 10 pieces less 7, and 25 m less 12.5 m.
		expect(some.popup.goesUp()).toEqual({ skus: 2, what: '3 pieces and 12.5 m' });
		expect(some.popup.already()).toBe('7 pieces and 12.5 m');
		expect(
			some.popup
				.counts()
				.map((count) => [count.number, count.said, count.over, count.taken, count.unseen, count.skus]),
		).toEqual([
			['SC-9', 'pc_count_found_qty', '7 pieces and 12.5 m', '7 pieces and 12.5 m', '12.5 m', 'LINEN-2'],
			['SC-11', 'pc_count_none', '0 pieces', null, '3 pieces', 'TANT-1'],
		]);
		expect(some.popup.gainBack()).toBe(0);
		expect(some.notes()).toHaveLength(3);
		// The theme gives every paragraph its own size: the note is small, as drawn, only without one.
		expect(some.paragraphs()).toEqual([]);
	});

	it('goods no count met say what they always said', () => {
		const plain = shown([line('l1', 'tant-1', 10)], []);
		expect(plain.rows()[0]).toEqual(['Stock goes up', '10 pieces across 1 SKU']);
		expect(plain.notes()).toEqual([]);
		// A bill with nothing good on it can't be posted; the window still reads.
		expect(shown([line('l1', 'tant-1', 0)], []).popup.goesUp()).toEqual({ skus: 0, what: '0 pieces' });
	});

	it('sends the person’s answer for goods of the count’s own day with the posting', async () => {
		const asked = shown([line('l1', 'tant-1', 10)], [met({ found: 10, takes: 10 })], { counted: true });
		asked.yes();
		await vi.waitFor(() => expect(asked.close).toHaveBeenCalledWith({ id: 'pe_1', status: 'posted' }));
		expect(asked.post).toHaveBeenCalledWith('pe_1', expect.objectContaining({ counted: true, bookOn: null }));
	});

	it.each([
		['en', 'You can date this back to 13 Nov 2026. For an earlier day, ask Asha, Owner.'],
		['bn', 'আপনি 13 নভেঃ 2026 পর্যন্ত পুরোনো তারিখ দিতে পারেন। তার আগের দিনের জন্য Asha, Owner-কে বলুন।'],
	] as const)('goods older than staff may post: who may post them, in %s', async (lang, said) => {
		const limit = { first: '2026-11-13', last: '2026-11-20', boundary: '2026-11-13', ask: 'Asha, Owner' };
		const refused = refusedDay('purchase.goodsReceivedOn', '2026-11-10', 'past_role_limit', limit);
		const old = shown([line('l1', 'tant-1', 10)], [], { lang, refused });
		await old.popup.post();
		expect(old.popup.error()).toBe(said);
		expect(old.close).not.toHaveBeenCalled();
	});
});
