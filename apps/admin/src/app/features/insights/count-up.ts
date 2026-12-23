import { DestroyRef, Directive, ElementRef, effect, inject, input } from '@angular/core';

/** How long a number takes to move to its new value. */
export const COUNT_UP_MS = 700;

/**
 * Count-up numbers on the tiles (brief "Genuinely custom" 8): when the dates change, a tile's number
 * runs from its old value to the new one instead of jumping. The first value, and every value for
 * people who ask for less motion, is shown at once.
 */
@Directive({ selector: '[insCountUp]' })
export class InsCountUpDirective {
	readonly insCountUp = input.required<number>();
	readonly format = input<(value: number) => string>(String);

	private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
	private shown: number | null = null;
	private frame = 0;

	constructor() {
		effect(() => this.run(this.insCountUp(), this.format()));
		inject(DestroyRef).onDestroy(() => cancelAnimationFrame(this.frame));
	}

	private run(to: number, format: (value: number) => string): void {
		cancelAnimationFrame(this.frame);
		const from = this.shown;
		const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (from === null || still || from === to) {
			this.show(to, format);
			return;
		}
		const start = performance.now();
		const step = (now: number) => {
			const progress = Math.min(1, (now - start) / COUNT_UP_MS);
			this.show(from + (to - from) * (1 - (1 - progress) ** 3), format);
			if (progress < 1) this.frame = requestAnimationFrame(step);
		};
		this.frame = requestAnimationFrame(step);
	}

	private show(value: number, format: (value: number) => string): void {
		this.shown = value;
		this.element.nativeElement.textContent = format(value);
	}
}
