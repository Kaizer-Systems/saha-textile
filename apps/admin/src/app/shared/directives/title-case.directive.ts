import { Directive, ElementRef, inject } from '@angular/core';

import { titleCaseWords } from '@saha-textile/core-domain/title-case';

/**
 * Brief 26 B10: a name or address field starts each word with a capital when it is left ("priya das" → "Priya Das");
 * the rest of each word stays as typed. It writes the field and fires `input`, so a reactive form, `ngModel` and a
 * plain `(input)` binding all take the new value. PIN codes, email and GSTIN fields don't carry it.
 */
@Directive({
	selector: 'input[appTitleCase]',
	host: { '(blur)': 'capitalise()' },
})
export class TitleCaseDirective {
	private readonly element = inject<ElementRef<HTMLInputElement>>(ElementRef);

	capitalise(): void {
		const input = this.element.nativeElement;
		const next = titleCaseWords(input.value);
		if (next === input.value) return;
		input.value = next;
		input.dispatchEvent(new Event('input', { bubbles: true }));
	}
}
