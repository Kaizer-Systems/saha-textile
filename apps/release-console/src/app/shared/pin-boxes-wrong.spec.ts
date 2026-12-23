import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PinBoxes, SHAKE, WRONG_MS } from './pin-boxes';
import { ConsoleApi } from '../data/console-api';
import { Viewport } from '../kit/viewport';

/** The lock screen's six boxes, drawn for real on a desktop or a phone. */
function make(phone = false) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: ConsoleApi, useValue: {} },
			{ provide: Viewport, useValue: { phone: () => phone } },
		],
	});
	const fixture = TestBed.createComponent(PinBoxes);
	fixture.componentRef.setInput('passkey', false);
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const render = () => {
		fixture.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	const boxes = () => [...el.querySelectorAll<HTMLElement>('.pinbox i')];
	const type = (i: number, digit: string) => {
		const input = boxes()[i]?.querySelector('input') as HTMLInputElement;
		input.value = digit;
		input.dispatchEvent(new Event('input'));
		render();
	};
	return { fixture, el, render, boxes, type };
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(HTMLElement.prototype, 'animate');
});

describe('the PIN boxes of the R2 lock screen (G-21, G-P3)', () => {
	it('glow once filled and pulse on the newest digit while the PIN is typed', () => {
		const { boxes, type } = make();
		expect(boxes().some((b) => b.classList.contains('xpulse'))).toBe(false);
		type(0, '1');
		type(1, '3');
		expect(boxes().map((b) => b.classList.contains('f'))).toEqual([true, true, false, false, false, false]);
		expect(boxes().map((b) => b.classList.contains('xpulse'))).toEqual([false, true, false, false, false, false]);
	});

	it('turn red with red dots and shake once on a desktop when the PIN is wrong, then empty and take the keyboard', async () => {
		vi.useFakeTimers();
		const animate = vi.fn();
		Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
		vi.stubGlobal('matchMedia', () => ({ matches: false }));
		const { fixture, boxes, type, render } = make();
		for (const [i, d] of [...'135791'].entries()) type(i, d);
		fixture.componentInstance.wrong();
		render();
		expect(animate).toHaveBeenCalledWith(SHAKE, { duration: 300, easing: 'ease-in-out' });
		const red = boxes()[0] as HTMLElement;
		expect(red.style.borderColor).toBe('var(--r)');
		expect(red.style.color).toBe('var(--r)');
		expect(red.style.boxShadow).toContain('var(--r)');
		// No box pulses while the boxes say the PIN was wrong.
		expect(boxes().some((b) => b.classList.contains('xpulse'))).toBe(false);
		const changed = vi.fn();
		fixture.componentInstance.changed.subscribe(changed);
		vi.advanceTimersByTime(WRONG_MS);
		render();
		expect(boxes().every((b) => !b.classList.contains('f') && b.style.borderColor === '')).toBe(true);
		expect(changed).toHaveBeenCalledWith('');
	});

	it('keep their cyan dots on the phone, and do not move with reduced motion or a browser without animations', () => {
		vi.useFakeTimers();
		vi.stubGlobal('matchMedia', () => ({ matches: true }));
		const animate = vi.fn();
		Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
		const phone = make(true);
		phone.fixture.componentInstance.wrong();
		phone.render();
		expect((phone.boxes()[0] as HTMLElement).style.borderColor).toBe('var(--r)');
		expect((phone.boxes()[0] as HTMLElement).style.color).toBe('');
		expect(animate).not.toHaveBeenCalled();
		// Without matchMedia or Element.animate the boxes still turn red, unmoved.
		vi.unstubAllGlobals();
		Reflect.deleteProperty(HTMLElement.prototype, 'animate');
		const bare = make();
		bare.fixture.componentInstance.wrong();
		bare.render();
		expect((bare.boxes()[0] as HTMLElement).style.borderColor).toBe('var(--r)');
		vi.advanceTimersByTime(WRONG_MS);
	});

	it('do nothing once their dialog has closed, and stay still where no boxes are drawn', () => {
		vi.useFakeTimers();
		const { fixture } = make();
		fixture.destroy();
		expect(() => fixture.componentInstance.wrong()).not.toThrow();
		// Nor is anything emptied after it closed (F4's guard: a render after destroy throws NG0911).
		expect(() => fixture.componentInstance.clear()).not.toThrow();
		// A passkey sheet draws no boxes: nothing to shake, the red state still clears.
		const sheet = make();
		const host = sheet.el;
		host.querySelector('.pinbox')?.remove();
		sheet.fixture.componentInstance.wrong();
		vi.advanceTimersByTime(WRONG_MS);
		expect(host.querySelector('.pinbox')).toBeNull();
	});
});

describe('a new try over the red boxes', () => {
	it('ends them at once and starts again in the first box with what was typed', () => {
		vi.useFakeTimers();
		const { fixture, boxes, render } = make();
		const changed = vi.fn();
		const complete = vi.fn();
		fixture.componentInstance.changed.subscribe(changed);
		fixture.componentInstance.complete.subscribe(complete);
		const input = (i: number) => boxes()[i]?.querySelector('input') as HTMLInputElement;
		for (const [i, d] of [...'135791'].entries()) {
			input(i).value = d;
			input(i).dispatchEvent(new Event('input'));
		}
		render();
		fixture.componentInstance.wrong();
		render();
		// The sixth box held "1"; the owner types "5" into it.
		input(5).value = '15';
		input(5).dispatchEvent(new Event('input'));
		render();
		expect(boxes().map((b) => b.classList.contains('f'))).toEqual([true, false, false, false, false, false]);
		expect((boxes()[0] as HTMLElement).style.borderColor).toBe('');
		expect(changed).toHaveBeenLastCalledWith('5');
		// The red boxes' timer no longer empties the new try.
		vi.advanceTimersByTime(WRONG_MS);
		render();
		expect(boxes()[0]?.classList.contains('f')).toBe(true);
		// A whole PIN pasted into an empty box over the red boxes is a try of its own.
		complete.mockClear();
		fixture.componentInstance.wrong();
		input(1).value = '135790';
		input(1).dispatchEvent(new Event('input'));
		expect(complete).toHaveBeenCalledWith('135790');
	});
});
