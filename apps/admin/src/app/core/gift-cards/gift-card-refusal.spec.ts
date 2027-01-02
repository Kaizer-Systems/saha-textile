import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { ErrorService } from '@data-access/services/error.service';

import { giftCardRefusal } from './gift-card-refusal';
import { GIFT_CARD_REFUSALS, refusedGiftCard } from './gift-card-refusals.testing';

/** A refused gift card step is said in the reader's language, on its page and in the general notice (S61). */

const PICTURE = { width: 900, height: 900, needWidth: 2048, needHeight: 1292 };

function words(lang: 'en' | 'bn') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: GIFT_CARD_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
	});
	const transloco = TestBed.inject(TranslocoService);
	transloco.setActiveLang(lang);
	return {
		page: (error: unknown) => giftCardRefusal(error, transloco),
		notice: (error: unknown) => TestBed.inject(ErrorService).getClientErrorMessage(error),
	};
}

describe('why a gift card step was refused', () => {
	it('says the refund to the buyer the payments can not carry, in both languages', () => {
		const codes = ['gift_card_refund_needs_gateway', 'gift_card_refund_more_than_paid'];
		for (const lang of ['en', 'bn'] as const) {
			const { page, notice } = words(lang);
			// These two are sent with their code as the text (`accountsRefusal`).
			const said = codes.map((code) => page(refusedGiftCard(code, {}, code)));
			expect(said).toEqual(codes.map((code) => GIFT_CARD_REFUSALS[lang][`gc_refusal_${code}`]));
			expect(said.every((sentence) => (sentence ?? '').length > 20)).toBe(true);
			expect(codes.map((code) => notice(refusedGiftCard(code, {}, code)))).toEqual(said);
		}
	});

	it('names what is wrong with a design’s picture and its size, only for an answer that names the size it needs', () => {
		const { page, notice } = words('bn');
		const shape = refusedGiftCard('wrong_shape', PICTURE);
		expect(page(shape)).toContain('900 × 900');
		expect(notice(shape)).toBe(page(shape));
		expect(page(refusedGiftCard('too_small', PICTURE))).toBe(page(shape));
		expect(page(refusedGiftCard('not_png_or_jpg', PICTURE))).toBe(GIFT_CARD_REFUSALS.bn['gd_refused_kind']);
		expect(page(refusedGiftCard('too_large', PICTURE))).toBe(GIFT_CARD_REFUSALS.bn['gd_refused_large']);
		// The same code from another area's upload is not a gift card's.
		expect(page(refusedGiftCard('too_large'))).toBeNull();
		expect(notice(refusedGiftCard('too_large'))).toBe('In English');
	});

	it('says a request check’s code, a card kept on a cancel and the books’ own refusal', () => {
		const { page } = words('en');
		const check = { error: { error: { issues: [{ path: 'maxINR', message: 'gift_card_min_below_max' }] } } };
		expect(page(check)).toBe('The lowest amount must be below the highest.');
		expect(page(refusedGiftCard('gift_card_kept_on_cancel'))).toBe(
			GIFT_CARD_REFUSALS.en['ord_problem_gift_card_kept_on_cancel'],
		);
		const older = { error: { error: { issues: [{ path: 'expectedUpdatedAt', code: 'stale_revision' }] } } };
		expect(page(older)).toBe('Someone else saved this first. Reload to see their changes.');
		const locked = 'voucher_problem:period_locked';
		expect(page(refusedGiftCard(locked, {}, locked))).toBe(GIFT_CARD_REFUSALS.en['accounts_problem_period_locked']);
	});

	it('has no words for a failure with no code, or a code nobody worded: the page says its own', () => {
		const { page } = words('en');
		expect(page(new Error('down'))).toBeNull();
		expect(page(refusedGiftCard('gift_card_something_new'))).toBeNull();
	});
});
