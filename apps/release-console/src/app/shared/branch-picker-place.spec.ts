import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { BranchPicker, floatingPlace } from './branch-picker';

describe('the floating branch list', () => {
	it('sits under its box, at most 320 px tall, and never past the window', () => {
		expect(floatingPlace({ top: 100, bottom: 140, left: 900, width: 280 }, 1000, 800)).toEqual({
			top: 144,
			bottom: null,
			left: 672,
			width: 320,
			maxHeight: 320,
		});
	});

	it('opens above its box when there is little room below', () => {
		const p = floatingPlace({ top: 600, bottom: 640, left: 100, width: 400 }, 1400, 760);
		expect(p.top).toBeNull();
		expect(p.bottom).toBe(164);
		expect(p.maxHeight).toBe(320);
	});
});

describe('the side a list does not hang from', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	/** The drawn list, opened from a box at this height in a window 760 px tall. */
	function listFrom(top: number): CSSStyleDeclaration {
		vi.stubGlobal('innerHeight', 760);
		vi.stubGlobal('innerWidth', 1400);
		// The test browser has no popovers: the list is drawn in its place in the page, its style is the one asked for.
		HTMLElement.prototype.showPopover ??= () => undefined;
		vi.spyOn(HTMLElement.prototype, 'showPopover').mockReturnValue(undefined);
		vi.spyOn(HTMLElement.prototype, 'matches').mockReturnValue(false);
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, top, 400, 40));
		TestBed.resetTestingModule();
		TestBed.overrideComponent(BranchPicker, { set: { imports: [] } });
		const fixture = TestBed.createComponent(BranchPicker);
		fixture.componentRef.setInput('branches', [{ name: 'main', onGitHub: true, onThisComputer: true }]);
		fixture.detectChanges();
		const page = fixture.nativeElement as HTMLElement;
		page.querySelector('input')?.dispatchEvent(new Event('focus'));
		fixture.detectChanges();
		return (page.querySelector('[role=listbox]') as HTMLElement).style;
	}

	it('is auto at the top when the list opens upwards, so it stays above its box', () => {
		const { top, bottom } = listFrom(600);
		expect([top, bottom]).toEqual(['auto', '164px']);
	});

	it('is auto at the bottom when the list opens downwards', () => {
		const { top, bottom } = listFrom(100);
		expect([top, bottom]).toEqual(['144px', 'auto']);
	});
});
