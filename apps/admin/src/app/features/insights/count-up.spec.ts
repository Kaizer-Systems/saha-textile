import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COUNT_UP_MS, InsCountUpDirective } from './count-up';

/** Count-up numbers on the tiles (brief "Genuinely custom" 8). */

@Component({
	selector: 'app-count-up-host',
	imports: [InsCountUpDirective],
	template: `
		<b
			[insCountUp]="value()"
			[format]="format()"
		></b>
	`,
})
class Host {
	readonly value = signal(100);
	readonly format = signal<(value: number) => string>((value) => `₹${Math.round(value)}`);
}

@Component({
	selector: 'app-count-up-plain-host',
	imports: [InsCountUpDirective],
	template: `
		<b [insCountUp]="value()"></b>
	`,
})
class PlainHost {
	readonly value = signal(7);
}

let reduced = false;
let frames: Array<(now: number) => void> = [];
const cancel = vi.fn();

beforeEach(() => {
	reduced = false;
	frames = [];
	cancel.mockClear();
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: reduced })),
	);
	// Angular's own scheduler asks for frames too; only the directive's steps are kept, numbered from 1.
	vi.stubGlobal(
		'requestAnimationFrame',
		vi.fn((callback: (now: number) => void) => (callback.name === 'step' ? frames.push(callback) : 0)),
	);
	vi.stubGlobal('cancelAnimationFrame', cancel);
	vi.spyOn(performance, 'now').mockReturnValue(1000);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function mount() {
	const fixture = TestBed.createComponent(Host);
	fixture.detectChanges();
	const element = fixture.nativeElement.querySelector('b') as HTMLElement;
	return { fixture, element, host: fixture.componentInstance };
}

describe('InsCountUpDirective', () => {
	it('shows the first value at once, in plain digits without a format', () => {
		const fixture = TestBed.createComponent(PlainHost);
		fixture.detectChanges();
		expect((fixture.nativeElement as HTMLElement).textContent).toBe('7');
		expect(frames).toHaveLength(0);
	});

	it('shows the first value at once with its format', () => {
		const { element } = mount();
		expect(element.textContent).toBe('₹100');
		expect(frames).toHaveLength(0);
	});

	it('runs a new value up from the old one, easing out, until it lands', () => {
		const { fixture, element, host } = mount();
		host.value.set(200);
		fixture.detectChanges();
		expect(element.textContent).toBe('₹100');
		expect(frames).toHaveLength(1);

		(frames[0] as (now: number) => void)(1000 + COUNT_UP_MS / 2);
		expect(element.textContent).toBe('₹188');
		expect(frames).toHaveLength(2);

		(frames[1] as (now: number) => void)(1000 + COUNT_UP_MS * 2);
		expect(element.textContent).toBe('₹200');
		expect(frames).toHaveLength(2);
	});

	it('shows a value that has not changed at once, even in a new format', () => {
		const { fixture, element, host } = mount();
		host.format.set((value) => `${value} pcs`);
		fixture.detectChanges();
		expect(element.textContent).toBe('100 pcs');
		expect(frames).toHaveLength(0);
	});

	it('shows every value at once for people who ask for less motion', () => {
		const { fixture, element, host } = mount();
		reduced = true;
		host.value.set(250);
		fixture.detectChanges();
		expect(element.textContent).toBe('₹250');
		expect(frames).toHaveLength(0);
		expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
	});

	it('stops a running count when the tile goes', () => {
		const { fixture, host } = mount();
		host.value.set(300);
		fixture.detectChanges();
		expect(frames).toHaveLength(1);
		cancel.mockClear();
		fixture.destroy();
		expect(cancel).toHaveBeenCalledWith(1);
	});
});
