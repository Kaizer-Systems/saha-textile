import { Directive, ElementRef, inject, input } from '@angular/core';

import { addressCaseWords, titleCaseWords } from '@saha-textile/core-domain/title-case';

/**
 * Brief 26 B10 and NC (owner, 5 Dec 2026), the admin's `appTitleCase` for the shop's reactive forms: a name starts each
 * word with a capital when the field is left ("priya das" → "Priya Das"); `appTitleCase="address"` on an address line
 * keeps the linking words small ("near City Centre Mall"). It writes the field and fires `input`, so the form takes the
 * new value, and asks a phone's keyboard to start each word with a capital. Email, PIN, GSTIN and phone fields don't
 * carry it.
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
