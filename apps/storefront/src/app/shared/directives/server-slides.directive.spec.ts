import { Component, Directive, ElementRef, inject, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { CarouselComponent, CarouselModule, OwlOptions } from 'ngx-owl-carousel-o';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ServerSlidesDirective } from './server-slides.directive';

/** The page as the server wrote it: the slider's element already holds a stage when Angular takes it over. */
const written = signal(true);
@Directive({ selector: 'owl-carousel-o' })
class WrittenByServerDirective {
	constructor() {
		const stage = document.createElement('div');
		stage.className = 'owl-stage';
		if (written()) inject<ElementRef<HTMLElement>>(ElementRef).nativeElement.append(stage);
	}
}

@Component({
	imports: [CarouselModule, WrittenByServerDirective, ServerSlidesDirective],
	template: `
		<owl-carousel-o
			[options]="options()"
			(initialized)="started()"
		>
			@for (card of cards; track card) {
				<ng-template
					carouselSlide
					[id]="card"
				>
					{{ card }}
				</ng-template>
			}
		</owl-carousel-o>
	`,
})
class Row {
	readonly options = signal<OwlOptions>({});
	readonly cards = ['a', 'b', 'c', 'd', 'e', 'f'];
	readonly carousel = viewChild.required(CarouselComponent);
	/** The list of slides the slider started with, before it followed its width. */
	first: string[] = [];
	started(): void {
		this.first = this.slides();
	}
	slides(): string[] {
		return this.carousel()
			.slidesData()
			.map((slide) => slide.id);
	}
}

/** A row in a 1240 px wide place, with `loop` outside the breakpoints (what the server draws by) and from 1180 px. */
function row(base: boolean, wide: boolean): Row {
	vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1240);
	const fixture = TestBed.createComponent(Row);
	fixture.componentInstance.options.set({
		items: 6,
		loop: base,
		responsive: { 0: { items: 2, loop: true }, 1180: { items: 6, loop: wide } },
	});
	fixture.detectChanges();
	TestBed.tick();
	return fixture.componentInstance;
}

const CARDS = ['a', 'b', 'c', 'd', 'e', 'f'];

describe('ServerSlidesDirective', () => {
	afterEach(() => {
		written.set(true);
		vi.restoreAllMocks();
	});

	it('starts from the slides the server wrote, then drops the copies its width does not need', () => {
		const shown = row(true, false);
		// Six cards with three copies on each side: what the slider writes for no width.
		expect(shown.first).toHaveLength(12);
		expect(shown.first.slice(3, 9)).toEqual(CARDS);
		expect(shown.slides()).toEqual(CARDS);
		expect(shown.carousel().carouselWindowWidth).toBe(1240);
	});

	it('starts from the server’s cards alone, then adds the copies its width needs around them', () => {
		const shown = row(false, true);
		expect(shown.first).toEqual(CARDS);
		expect(shown.slides()).toHaveLength(18);
		expect(shown.slides().slice(6, 12)).toEqual(CARDS);
	});

	it('leaves a slider the browser draws by itself to measure first', () => {
		written.set(false);
		const shown = row(true, false);
		expect(shown.first).toEqual(CARDS);
		expect(shown.slides()).toEqual(CARDS);
	});
});
