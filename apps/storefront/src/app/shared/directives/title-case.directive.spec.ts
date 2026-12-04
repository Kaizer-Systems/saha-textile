import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { describe, expect, it } from 'vitest';

import { TitleCaseDirective } from './title-case.directive';

/** Brief 26 B10 and NC: the shop's names start each word with a capital when the field is left. */
@Component({
	selector: 'app-title-case-host',
	imports: [TitleCaseDirective, ReactiveFormsModule],
	template: `
		<input
			id="name"
			appTitleCase
			[formControl]="name"
		/>
		<textarea
			id="line"
			appTitleCase="address"
			[formControl]="line"
		></textarea>
	`,
})
class Host {
	readonly name = new FormControl('', { nonNullable: true });
	readonly line = new FormControl('', { nonNullable: true });
}

function leave(fixture: { nativeElement: HTMLElement }, id: string, value: string): HTMLInputElement {
	const field = fixture.nativeElement.querySelector(`#${id}`) as HTMLInputElement;
	field.value = value;
	field.dispatchEvent(new Event('input'));
	field.dispatchEvent(new Event('blur'));
	return field;
}

describe('TitleCaseDirective (shop, brief 26 B10 and NC)', () => {
	it('capitalises a name when the field is left and the form takes it; a capitalised name is left alone', () => {
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		expect(leave(fixture, 'name', "priya d'souza McDonald").value).toBe("Priya D'souza McDonald");
		expect(fixture.componentInstance.name.value).toBe("Priya D'souza McDonald");
		expect(leave(fixture, 'name', 'Priya Das').value).toBe('Priya Das');
		expect(fixture.componentInstance.name.value).toBe('Priya Das');
	});

	it('keeps the linking words small in an address line, and every field asks the phone keyboard for capitals', () => {
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		expect(leave(fixture, 'line', 'Near city centre mall').value).toBe('near City Centre Mall');
		expect(fixture.componentInstance.line.value).toBe('near City Centre Mall');
		const fields = [...fixture.nativeElement.querySelectorAll('input, textarea')] as HTMLElement[];
		expect(fields.map((field) => field.getAttribute('autocapitalize'))).toEqual(['words', 'words']);
	});
});
