import { Directive, ElementRef, Injector, OnInit, afterNextRender, inject } from '@angular/core';

import { CarouselComponent } from 'ngx-owl-carousel-o';

/**
 * A slider drawn by the server starts in the browser from the server's own slides, and only then follows its width.
 *
 * The slider library writes as many looped copies as the row's width asks for. The server has no width, so its list of
 * slides is the one for no width at all, and a browser that measures first makes another list: six products fit a
 * computer's row, which needs no copies, where the server can have written six cards and six copies, and scroll on a
 * phone, which needs copies the server did not write. Angular takes the server's slides over one by one, in order, so
 * with two different lists each card is drawn again inside another card's slide, and slides the browser has no use for
 * stay on the page. Started without a width, the browser makes the server's very list; every card keeps its own slide,
 * and the width then only adds or removes copies around them.
 *
 * It does nothing for a slider the browser draws by itself. Every component whose slider of cards the server may draw
 * imports it beside `CarouselModule`; the product gallery does not need it (the same list at every width).
 */
@Directive({ selector: 'owl-carousel-o' })
export class ServerSlidesDirective implements OnInit {
	private readonly carousel = inject(CarouselComponent);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	private readonly injector = inject(Injector);

	/** Runs after the slider has measured itself and before it makes its slides. */
	ngOnInit(): void {
		// The server's slides stand in the element before the slider has drawn any of its own.
		if (!this.host.nativeElement.querySelector('.owl-stage')) return;
		const width = this.carousel.carouselWindowWidth;
		this.carousel.carouselWindowWidth = Number.NaN;
		// In the same turn, before the browser paints: what the library does itself when the window changes size.
		afterNextRender(
			() => {
				this.carousel.carouselWindowWidth = width;
				this.carousel['carouselService'].onResize(width);
			},
			{ injector: this.injector },
		);
	}
}
