import { Directive, ElementRef, HostListener, inject, input } from '@angular/core';

/**
 * A number as a box may hold it: digits, and when `places` is above 0 one decimal point with at most that many decimals
 * after it. Everything else goes ("₹1,250.505" → "1250.50" at two places, "12 pcs" → "12" at none). Keeping a prefix
 * of a text gives a prefix of what the whole text keeps, which is what lets the caret stay where it was.
 */
export function keepNumber(text: string, places: number): string {
	let kept = '';
	let decimals = -1;
	for (const ch of text) {
		if (ch >= '0' && ch <= '9') {
			if (decimals >= places) continue;
			kept += ch;
			if (decimals >= 0) decimals++;
		} else if (ch === '.' && places > 0 && decimals < 0) {
			kept += ch;
			decimals = 0;
		}
	}
	return kept;
}

/** The digits after the first point. */
function decimalsOf(text: string): number {
	const point = text.indexOf('.');
	return point < 0 ? 0 : text.slice(point + 1).replace(/\D/g, '').length;
}

/**
 * Number boxes take numbers only (owner, 23 Dec 2026, B11-ED3T: "wherever they have an entry for numbers, make sure only
 * numbers is allowed and upto two decimal places only. no other characters like alphabets or any other symbols
 * allowed"). `numbersOnly` on its own takes digits only (whole pieces, counts, days, codes); `numbersOnly="2"` takes
 * digits and one decimal point with at most two decimals (money); `[numbersOnly]="1"` a length in tenths of a metre.
 *
 * A key that would add anything else does nothing, and neither does a second point or a decimal past the limit. A paste
 * keeps only its digits and first point. It works on a text box and on a `type="number"` box, which on its own lets
 * "e", "+", "-" and any number of decimals through. The box is cleaned in the capture phase, before the form's own
 * listeners on it read the value, so a form never sees what was taken out.
 */
@Directive({
	selector: 'input[numbersOnly]',
	standalone: true,
})
export class NumberDirective {
	/** Decimal places the box takes: none when the attribute has no value. */
	readonly numbersOnly = input<number | string>('');
	private readonly box: HTMLInputElement = inject(ElementRef).nativeElement;

	constructor() {
		this.box.addEventListener('input', () => this.clean(), true);
	}

	private places(): number {
		return Math.max(0, Math.floor(Number(this.numbersOnly()) || 0));
	}

	@HostListener('beforeinput', ['$event'])
	onBeforeInput(event: InputEvent): void {
		const data = event.data;
		if (!data || !event.inputType.startsWith('insert')) return;
		const places = this.places();
		const kept = keepNumber(data, places);
		const start = this.box.selectionStart;
		const end = this.box.selectionEnd;
		if (kept !== data) {
			event.preventDefault();
			if (!kept || !/^insertFrom(Paste|Drop)$/.test(event.inputType)) return;
			// A paste or a drop keeps its digits and first point, where it was put; a number box has no caret to put it at.
			if (start === null || end === null) this.box.value = kept;
			else this.box.setRangeText(kept, start, end, 'end');
			this.box.dispatchEvent(new Event('input', { bubbles: true }));
			return;
		}
		if (start === null || end === null) {
			// A number box: a second point is all that can be told before the browser takes it.
			if (data.includes('.') && (this.box.value.includes('.') || this.box.validity.badInput))
				event.preventDefault();
			return;
		}
		const value = this.box.value;
		const next = value.slice(0, start) + data + value.slice(end);
		// A second point, or a decimal past the limit (a value that came with more keeps them until it is typed over).
		const twoPoints = next.indexOf('.') !== next.lastIndexOf('.');
		if (twoPoints || (decimalsOf(next) > places && decimalsOf(next) > decimalsOf(value))) event.preventDefault();
	}

	/** Whatever got in all the same (a number box's decimals, a value set some other way): taken out, the caret kept. */
	private clean(): void {
		const places = this.places();
		const value = this.box.value;
		const kept = keepNumber(value, places);
		if (kept === value) return;
		const caret = this.box.selectionStart;
		this.box.value = kept;
		if (caret === null) return;
		const at = keepNumber(value.slice(0, caret), places).length;
		this.box.setSelectionRange(at, at);
	}
}
