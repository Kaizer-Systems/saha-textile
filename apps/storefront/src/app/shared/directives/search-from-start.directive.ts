import { Directive } from '@angular/core';

/**
 * A theme dropdown with a search box shows what was found from its first line. The list opens scrolled to the chosen
 * line (+91 stands far down the phone codes) and the library leaves it there while the list gets shorter, so a search
 * showed its middle or its end. `input` comes before the library's own search (on `keyup`) and only when the words
 * change: the arrow keys, which scroll the list to the marked line, are left alone. Standalone, so each component with
 * such a dropdown imports it beside `Select2`.
 */
@Directive({ selector: 'select2', host: { '(input)': 'toStart($event)' } })
export class SearchFromStartDirective {
	toStart(event: Event): void {
		const list = (event.currentTarget as HTMLElement).querySelector('.select2-results__options');
		if (list) list.scrollTop = 0;
	}
}
