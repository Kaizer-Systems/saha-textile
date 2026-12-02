import { Pipe, PipeTransform } from '@angular/core';

import { OwlOptions } from 'ngx-owl-carousel-o';

/** What the slider library does when a setting is left out (`OwlCarouselOConfig` in ngx-owl-carousel-o). */
const LIBRARY = {
	items: 3,
	loop: false,
	nav: false,
	dots: true,
	autoplay: false,
	mouseDrag: true,
	touchDrag: true,
	pullDrag: true,
} as const;

/** What only makes sense when there is more to see than fits. */
const MOVES = ['loop', 'nav', 'dots', 'autoplay', 'mouseDrag', 'touchDrag', 'pullDrag'] as const;

/**
 * Every card in a slider keeps the width its screen size gives it, however few cards there are (owner, 2 Dec 2026):
 * six across on a laptop stay six-across wide with two cards, as they are with twenty. The slider library otherwise
 * lowers "cards per view" to the number of cards, so two bestsellers each took half the row. Its own
 * `skip_validateItems` keeps the count; and where every card already fits, looping (which would repeat the cards to fill
 * the row), arrows, dots, autoplay and dragging are switched off, breakpoint by breakpoint, since there is nothing to
 * move to. The cards then sit at the row's start, as in a grid.
 */
export function fitSlides(options: OwlOptions, count: number): OwlOptions {
	const settle = (part: OwlOptions, items: number): OwlOptions => {
		const fits = count <= items;
		const settled: OwlOptions = { ...part };
		for (const key of MOVES) settled[key] = fits ? false : (part[key] ?? options[key] ?? LIBRARY[key]);
		return settled;
	};
	const base = options.items ?? LIBRARY.items;
	const responsive = Object.fromEntries(
		Object.entries(options.responsive ?? {}).map(([width, part]) => [width, settle(part, part.items ?? base)]),
	);
	return { ...settle(options, base), skip_validateItems: true, responsive };
}

/** `fitSlides` in a template: `[options]="slider | fitSlides: cards.length"`. */
@Pipe({ name: 'fitSlides' })
export class FitSlidesPipe implements PipeTransform {
	transform(options: OwlOptions, count: number): OwlOptions {
		return fitSlides(options, count);
	}
}
