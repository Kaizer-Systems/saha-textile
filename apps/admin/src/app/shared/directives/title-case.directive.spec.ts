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
			id="name"
			appTitleCase
			(input)="seen.push($any($event.target).value)"
		/>
		<input
			id="street"
			appTitleCase="address"
			(input)="seen.push($any($event.target).value)"
		/>
		<textarea
			id="line"
			appTitleCase="address"
			(input)="seen.push($any($event.target).value)"
		></textarea>
	`,
})
class Host {
	readonly seen: string[] = [];
}

function leave(fixture: { nativeElement: HTMLElement }, id: string, value: string): HTMLInputElement {
	const field = fixture.nativeElement.querySelector(`#${id}`) as HTMLInputElement;
	field.value = value;
	field.dispatchEvent(new Event('blur'));
	return field;
}

describe('TitleCaseDirective (brief 26 B10)', () => {
	it('capitalises each word when the field is left and tells the form, once, and leaves a capitalised one alone', () => {
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		const input = leave(fixture, 'name', "12 lake road, d'souza McDonald");
		expect(input.value).toBe("12 Lake Road, D'souza McDonald");
		expect(fixture.componentInstance.seen).toEqual(["12 Lake Road, D'souza McDonald"]);
		input.dispatchEvent(new Event('blur'));
		expect(fixture.componentInstance.seen).toHaveLength(1);
	});

	it('NC: an address line keeps the linking words small, in an input or a text area, and a name keeps B10', () => {
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		expect(leave(fixture, 'street', 'Near city centre mall, opp SBI ATM').value).toBe(
			'near City Centre Mall, opp SBI ATM',
		);
		expect(leave(fixture, 'line', 'flat 2b,\nnext to the post office').value).toBe(
			'Flat 2b,\nnext to the Post Office',
		);
		expect(leave(fixture, 'name', 'near the lake').value).toBe('Near The Lake');
		expect(fixture.componentInstance.seen).toEqual([
			'near City Centre Mall, opp SBI ATM',
			'Flat 2b,\nnext to the Post Office',
			'Near The Lake',
		]);
	});

	it('NC: every field that carries it asks a phone keyboard to start each word with a capital', () => {
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		const fields = [...fixture.nativeElement.querySelectorAll('input, textarea')] as HTMLElement[];
		expect(fields.map((field) => field.getAttribute('autocapitalize'))).toEqual(['words', 'words', 'words']);
	});
});
