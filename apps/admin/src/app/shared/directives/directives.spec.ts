import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';

import { describe, expect, it } from 'vitest';

import { AuthStore } from '@core/state/auth.store';

import { HasPermissionDirective } from './has-permission.directive';
import { keepNumber, NumberDirective } from './numbers-only.directive';
import { ClickOutsideDirective } from './out-side-directive';

describe('HasPermissionDirective', () => {
	@Component({
		imports: [HasPermissionDirective],
		template: `
			<p *hasPermission="need()">shown</p>
		`,
	})
	class Host {
		readonly need = signal<string | string[] | undefined>('a');
	}

	const render = (held: string[]) => {
		const permissions = signal(held);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: AuthStore, useValue: { permissions } }] });
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		const shown = () => {
			fixture.detectChanges();
			return (fixture.nativeElement as HTMLElement).querySelector('p') !== null;
		};
		return { fixture, permissions, shown };
	};

	it('shows content for a held permission, and removes it when lost', () => {
		const { permissions, shown } = render(['a']);
		expect(shown()).toBe(true);
		permissions.set([]);
		expect(shown()).toBe(false);
		permissions.set(['a']);
		expect(shown()).toBe(true);
	});

	it('needs every permission in a list, and refuses an empty list', () => {
		const { fixture, shown, permissions } = render(['a', 'b']);
		fixture.componentInstance.need.set(['a', 'b']);
		expect(shown()).toBe(true);
		permissions.set(['a']);
		expect(shown()).toBe(false);
		fixture.componentInstance.need.set([]);
		expect(shown()).toBe(false);
	});

	it('shows content that needs nothing, and stays hidden without the permission', () => {
		const { fixture, shown } = render([]);
		expect(shown()).toBe(false);
		fixture.componentInstance.need.set(undefined);
		expect(shown()).toBe(true);
		fixture.componentInstance.need.set(undefined);
		expect(shown()).toBe(true);
	});
});

describe('NumberDirective', () => {
	@Component({
		imports: [NumberDirective, FormsModule],
		template: `
			<input
				id="whole"
				numbersOnly
				[(ngModel)]="whole"
			/>
			<input
				id="money"
				numbersOnly="2"
				[(ngModel)]="money"
			/>
			<input
				id="metres"
				[numbersOnly]="1"
			/>
			<input
				id="odd"
				numbersOnly="x"
			/>
			<input
				id="count"
				type="number"
				numbersOnly="2"
				[(ngModel)]="count"
			/>
		`,
	})
	class Host {
		whole = '';
		money = '';
		count: number | null = null;
	}

	const render = async () => {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		await fixture.whenStable();
		const box = (id: string) => (fixture.nativeElement as HTMLElement).querySelector(`#${id}`) as HTMLInputElement;
		return { fixture, box };
	};
	/** A key or paste on its way in: true when the box let it through. */
	const before = (box: HTMLInputElement, data: string | null, inputType = 'insertText') => {
		const event = new InputEvent('beforeinput', { data, inputType, cancelable: true });
		box.dispatchEvent(event);
		return !event.defaultPrevented;
	};
	/** What the box holds after `value` lands in it with the caret at `caret`. */
	const land = (box: HTMLInputElement, value: string, caret?: number) => {
		box.value = value;
		if (caret !== undefined) box.setSelectionRange(caret, caret);
		box.dispatchEvent(new Event('input', { bubbles: true }));
		return box.value;
	};

	it('keeps digits, and one point with up to the decimals allowed', () => {
		expect(keepNumber('₹1,250.505', 2)).toBe('1250.50');
		expect(keepNumber('12 pcs', 0)).toBe('12');
		expect(keepNumber('1.2.5', 1)).toBe('1.2');
		expect(keepNumber('-3e5.', 0)).toBe('35');
		expect(keepNumber('.5', 2)).toBe('.5');
	});

	it('lets digits in, and stops letters, symbols and a point in a whole-number box', async () => {
		const { box } = await render();
		const whole = box('whole');
		expect(['7', 'e', '-', '+', '.', ','].map((key) => before(whole, key))).toEqual([
			true,
			false,
			false,
			false,
			false,
			false,
		]);
		// Deleting and keys that insert nothing are never stopped.
		expect([before(whole, null, 'deleteContentBackward'), before(whole, '5', 'historyUndo')]).toEqual([true, true]);
	});

	it('takes one point and two decimals in a money box, wherever the caret is', async () => {
		const { box } = await render();
		const money = box('money');
		land(money, '12', 2);
		expect(before(money, '.')).toBe(true);
		land(money, '12.5', 4);
		expect([before(money, '.'), before(money, '0'), before(money, '05')]).toEqual([false, true, false]);
		land(money, '12.50', 5);
		expect(before(money, '1')).toBe(false);
		// Before the point there is always room; over a selection the point it replaces does not count.
		money.setSelectionRange(1, 1);
		expect(before(money, '9')).toBe(true);
		money.setSelectionRange(2, 3);
		expect(before(money, '.')).toBe(true);
		// A value that came with more decimals is not made worse, but still takes a digit before the point.
		money.value = '1.234';
		money.setSelectionRange(5, 5);
		expect(before(money, '5')).toBe(false);
		money.setSelectionRange(0, 0);
		expect(before(money, '5')).toBe(true);
	});

	it('pastes only the digits and first point, where the caret is, and tells the form', async () => {
		const { fixture, box } = await render();
		const money = box('money');
		land(money, '10', 1);
		expect(before(money, '₹2,5', 'insertFromPaste')).toBe(false);
		expect(money.value).toBe('1250');
		await fixture.whenStable();
		expect(fixture.componentInstance.money).toBe('1250');
		expect(before(money, 'abc', 'insertFromPaste')).toBe(false);
		expect(money.value).toBe('1250');
		// A typed key with junk in it (an input method's word) is stopped, not cleaned in.
		expect(before(money, '4x', 'insertText')).toBe(false);
		expect(money.value).toBe('1250');
		// A clean paste goes in as the browser puts it.
		expect(before(money, '33', 'insertFromPaste')).toBe(true);
	});

	it('cleans whatever got in anyway before the form reads it, keeping the caret', async () => {
		const { fixture, box } = await render();
		const whole = box('whole');
		expect(land(whole, 'a1b2', 4)).toBe('12');
		expect(whole.selectionStart).toBe(2);
		expect(land(whole, '12', 2)).toBe('12');
		await fixture.whenStable();
		expect(fixture.componentInstance.whole).toBe('12');
		expect(land(box('money'), '₹1,250.505', 10)).toBe('1250.50');
		expect(land(box('metres'), '2.55 m')).toBe('2.5');
		// An unreadable number of places counts as none.
		expect(land(box('odd'), '4.5')).toBe('45');
	});

	it('stops e, signs and a second point in a type="number" box, and cuts its decimals to two', async () => {
		const { fixture, box } = await render();
		const count = box('count');
		expect(['e', '-', '+', '5', '.'].map((key) => before(count, key))).toEqual([false, false, false, true, true]);
		count.value = '4.5';
		expect(before(count, '.')).toBe(false);
		// "4." reads as nothing to the page, but the browser knows the box holds a half-typed number.
		count.value = '';
		Object.defineProperty(count, 'validity', { value: { badInput: true }, configurable: true });
		expect(before(count, '.')).toBe(false);
		Object.defineProperty(count, 'validity', { value: { badInput: false }, configurable: true });
		expect(land(count, '1.239')).toBe('1.23');
		await fixture.whenStable();
		expect(fixture.componentInstance.count).toBe(1.23);
		// A paste with junk in it replaces the number with what it keeps.
		expect(before(count, '₹1,250.505', 'insertFromPaste')).toBe(false);
		expect(count.value).toBe('1250.50');
	});
});

describe('ClickOutsideDirective', () => {
	@Component({
		imports: [ClickOutsideDirective],
		template: `
			<div
				id="inside"
				(clickOutside)="seen = seen + 1"
			></div>
		`,
	})
	class Host {
		seen = 0;
		readonly directive = viewChild(ClickOutsideDirective);
	}

	it('fires for a click elsewhere only, and ignores a non-element target', () => {
		TestBed.resetTestingModule();
		const fixture = TestBed.createComponent(Host);
		fixture.detectChanges();
		(fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('#inside')?.click();
		expect(fixture.componentInstance.seen).toBe(0);
		document.body.click();
		expect(fixture.componentInstance.seen).toBe(1);
		fixture.componentInstance.directive()?.onClick({ target: document } as never);
		expect(fixture.componentInstance.seen).toBe(1);
		fixture.destroy();
	});
});
