import { Directive, ElementRef, inject, input } from '@angular/core';

import { addressCaseWords, titleCaseWords } from '@saha-textile/core-domain/title-case';

/**
 * Brief 26 B10: a name or address field starts each word with a capital when it is left ("priya das" → "Priya Das");
 * the rest of each word stays as typed. It writes the field and fires `input`, so a reactive form, `ngModel` and a
 * plain `(input)` binding all take the new value. PIN codes, email, GSTIN and phone fields don't carry it.
 *
 * NC (owner, 5 Dec 2026): `appTitleCase="address"` on an address line (building, street, area, landmark, city) keeps
 * the linking words small ("near city centre mall" → "near City Centre Mall"); the bare attribute is the names rule.
 * Every field that carries it asks a phone's keyboard to start each word with a capital (`autocapitalize="words"`).
 */
@Directive({
	selector: 'input[appTitleCase], textarea[appTitleCase]',
	host: { '(blur)': 'capitalise()', autocapitalize: 'words' },
})
export class TitleCaseDirective {
	private readonly element = inject<ElementRef<HTMLInputElement | HTMLTextAreaElement>>(ElementRef);
	/** `address` for an address line; empty (the bare attribute) for a person's or a business's name. */
	readonly appTitleCase = input<'' | 'address'>('');

	capitalise(): void {
		const field = this.element.nativeElement;
		const next = this.appTitleCase() === 'address' ? addressCaseWords(field.value) : titleCaseWords(field.value);
		if (next === field.value) return;
		field.value = next;
		field.dispatchEvent(new Event('input', { bubbles: true }));
	}
}
