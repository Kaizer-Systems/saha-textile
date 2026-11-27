import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { TitleCaseDirective } from './title-case.directive';

/** Brief 26 B10: a name or address field starts each word with a capital when it is left. */
@Component({
	selector: 'app-title-case-host',
	imports: [TitleCaseDirective],
	template: `
		<input
			appTitleCase
			(input)="seen.push($any($event.target).value)"
		/>
	`,
})
class Host {
	readonly seen: string[] = [];
}

describe('TitleCaseDirective (brief 26 B10)', () => {
	it('capitalises each word when the field is left and tells the form, once, and leaves a capitalised one alone', () => {
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
		input.value = "12 lake road, d'souza McDonald";
		input.dispatchEvent(new Event('blur'));
		expect(input.value).toBe("12 Lake Road, D'souza McDonald");
		expect(fixture.componentInstance.seen).toEqual(["12 Lake Road, D'souza McDonald"]);
		input.dispatchEvent(new Event('blur'));
		expect(fixture.componentInstance.seen).toHaveLength(1);
	});
});
