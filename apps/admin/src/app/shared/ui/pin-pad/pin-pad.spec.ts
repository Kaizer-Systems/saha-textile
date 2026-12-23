import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PinPad } from './pin-pad';

/** Set a PIN and Confirm PIN, as Security › PIN and accepting an invitation show them. */
@Component({
	imports: [PinPad],
	template: `
		<app-pin-pad
			[length]="3"
			[(value)]="first"
		/>
		<app-pin-pad
			[length]="3"
			[(value)]="second"
		/>
	`,
})
class TwoPads {
	readonly first = signal('');
	readonly second = signal('');
}

function mount() {
	TestBed.configureTestingModule({
		imports: [
			TwoPads,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
	});
	const fixture = TestBed.createComponent(TwoPads);
	fixture.detectChanges();
	const host = fixture.componentInstance;
	const [first, second] = fixture.debugElement
		.queryAll(By.directive(PinPad))
		.map((el) => el.componentInstance as PinPad) as [PinPad, PinPad];
	const type = (...keys: string[]) => {
		for (const key of keys) document.dispatchEvent(new KeyboardEvent('keydown', { key }));
	};
	const values = () => [host.first(), host.second()];
	return { fixture, first, second, type, values };
}

/** Owner, 19 Dec 2026: typing the PIN also typed it into Confirm PIN. The keyboard reaches one keypad only. */
describe('two PIN keypads on one screen', () => {
	afterEach(() => {
		vi.useRealTimers();
		document.querySelectorAll('ngb-modal-window').forEach((popup) => popup.remove());
	});

	it('fills the first keypad, then the second, and nothing once both are full', () => {
		vi.useFakeTimers();
		const { type, values } = mount();
		type('5', '3', '3');
		expect(values()).toEqual(['533', '']);
		type('7', '5', '3');
		expect(values()).toEqual(['533', '753']);
		type('9', 'a');
		expect(values()).toEqual(['533', '753']);
	});

	it('takes Backspace and Escape off the keypad last used, else the last holding digits, else the first', () => {
		vi.useFakeTimers();
		const { first, second, type, values } = mount();
		// Nothing typed yet: Escape and Backspace land on the first, harmlessly.
		type('Escape', 'Backspace');
		expect(values()).toEqual(['', '']);
		// The page order holds whichever keypad is asked first.
		expect([first.order(second) < 0, second.order(first) > 0]).toEqual([true, true]);
		type('1', '2', '3', '4');
		type('Backspace');
		expect(values()).toEqual(['123', '']);
		// A key clicked on the first makes it the one Backspace and Escape act on.
		first.backspace();
		type('Backspace');
		expect(values()).toEqual(['1', '']);
		type('Escape');
		expect(values()).toEqual(['', '']);
		// Clicked on the second first, typing goes there.
		second.append('8');
		type('9');
		expect(values()).toEqual(['', '89']);
		// Emptied by clicks, the second hands Backspace to the last keypad still holding digits.
		first.append('4');
		second.clear();
		type('Backspace');
		expect(values()).toEqual(['', '']);
	});

	it('gives the keys to a keypad in an open pop-up ahead of the page behind it', () => {
		vi.useFakeTimers();
		const { first, second, type, values } = mount();
		type('1');
		const popup = document.createElement('ngb-modal-window');
		document.body.appendChild(popup);
		popup.appendChild((second as unknown as { host: HTMLElement }).host);
		expect([first.inPopup(), second.inPopup()]).toEqual([false, true]);
		type('4', '2');
		expect(values()).toEqual(['1', '42']);
	});
});
