import { describe, expect, it } from 'vitest';

import { productSlider6ItemMarginNav } from '@shared/data/owl-carousel';

import { FitSlidesPipe, fitSlides } from './fit-slides.pipe';

describe('fitSlides (cards keep their width however few there are, owner 2 Dec 2026)', () => {
	it('never lowers cards per view to the number of cards', () => {
		expect(fitSlides(productSlider6ItemMarginNav, 2).skip_validateItems).toBe(true);
		expect(fitSlides(productSlider6ItemMarginNav, 2).responsive?.[1180]?.items).toBe(6);
	});

	it('stops looping, arrows, dots, autoplay and dragging only at the widths where every card already fits', () => {
		// Two across on a phone, three from 560 px, four from 760, five from 980, six from 1180: four cards fill a phone
		// and scroll there, and fit from 760 px up.
		const four = fitSlides(productSlider6ItemMarginNav, 4);
		const moves = (width: number) => {
			const part = four.responsive?.[width];
			return [
				part?.loop,
				part?.nav,
				part?.dots,
				part?.autoplay,
				part?.mouseDrag,
				part?.touchDrag,
				part?.pullDrag,
			];
		};
		expect(moves(0)).toEqual([true, true, false, false, true, true, true]);
		expect(moves(560)).toEqual([true, true, false, false, true, true, true]);
		for (const width of [760, 980, 1180])
			expect(moves(width)).toEqual([false, false, false, false, false, false, false]);
		// The base settings follow the base count (six).
		expect([four.loop, four.nav, four.mouseDrag]).toEqual([false, false, false]);
		// The breakpoint's own sizes stay as they were.
		expect(four.responsive?.[0]).toMatchObject({ items: 2, margin: 16 });
	});

	it('keeps everything as set when there are more cards than fit anywhere', () => {
		const many = fitSlides(productSlider6ItemMarginNav, 24);
		expect(many.responsive?.[1180]).toMatchObject({ items: 6, loop: true, nav: true, dots: false });
		expect([many.loop, many.nav, many.items]).toEqual([true, true, 6]);
	});

	it('falls back to the library’s own defaults and the base count where a setting is left out', () => {
		const bare = fitSlides({ responsive: { 0: {}, 900: { items: 1 } } }, 2);
		// Three per view by default, so two cards fit; one per view from 900 px, so two cards scroll there.
		expect(bare.responsive?.[0]).toMatchObject({ loop: false, dots: false, mouseDrag: false });
		expect(bare.responsive?.[900]).toMatchObject({
			items: 1,
			loop: false,
			nav: false,
			dots: true,
			autoplay: false,
			mouseDrag: true,
			touchDrag: true,
			pullDrag: true,
		});
		expect(fitSlides({}, 1)).toMatchObject({ skip_validateItems: true, responsive: {}, dots: false });
	});

	it('works in a template as a pipe', () => {
		expect(new FitSlidesPipe().transform({ items: 4, loop: true }, 9)).toMatchObject({ loop: true, nav: false });
	});
});
