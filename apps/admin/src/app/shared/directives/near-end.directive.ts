import { afterRenderEffect, DestroyRef, Directive, DOCUMENT, ElementRef, inject, input, output } from '@angular/core';

/**
 * A list that loads its next part as its end comes near: `[appNearEnd]` is how many rows it shows while there is more to
 * load, and null while a part is on its way or nothing is left. `nearEnd` fires when the list ends less than one screen
 * below what is seen, whatever box scrolls it, and by itself when a list is shorter than the screen. The same rows ask
 * once by themselves, so a part that can't be loaded waits for the next scroll instead of being asked for without end.
 */
@Directive({ selector: '[appNearEnd]' })
export class NearEndDirective {
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
	private readonly page = inject(DOCUMENT);
	readonly appNearEnd = input.required<number | null>();
	readonly nearEnd = output<void>();
	private asked: number | null = null;

	constructor() {
		const check = () => this.check();
		// A scroll doesn't bubble: heard on its way down, one listener hears every box on the page.
		const heard = { capture: true, passive: true };
		this.page.addEventListener('scroll', check, heard);
		this.page.defaultView?.addEventListener('resize', check);
		inject(DestroyRef).onDestroy(() => {
			this.page.removeEventListener('scroll', check, heard);
			this.page.defaultView?.removeEventListener('resize', check);
		});
		afterRenderEffect(() => {
			const rows = this.appNearEnd();
			if (rows !== null && rows !== this.asked) this.check();
		});
	}

	private check(): void {
		const rows = this.appNearEnd();
		const screen = this.page.documentElement.clientHeight;
		if (rows === null || this.host.getBoundingClientRect().bottom > 2 * screen) return;
		this.asked = rows;
		this.nearEnd.emit();
	}
}
