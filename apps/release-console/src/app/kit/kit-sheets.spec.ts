import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it } from 'vitest';

import { KitDialog, zoomOf } from './dialog';
import { Viewport } from './viewport';

/**
 * The phone sheets found while drawing the droplet brief's phone pictures (approved 16 Dec 2026): a kit sheet opened
 * inside the phone frame keeps its height inside the screen, and the six PIN boxes share a sheet's width instead of
 * pushing it sideways.
 */
afterEach(() => {
	delete (HTMLElement.prototype as { currentCSSZoom?: number }).currentCSSZoom;
});

function sheet(zoom: number | undefined) {
	delete (HTMLElement.prototype as { currentCSSZoom?: number }).currentCSSZoom;
	if (zoom !== undefined)
		Object.defineProperty(HTMLElement.prototype, 'currentCSSZoom', { configurable: true, get: () => zoom });
	TestBed.resetTestingModule();
	TestBed.inject(Viewport).phone.set(true);
	const f = TestBed.createComponent(KitDialog);
	f.componentRef.setInput('title', 'Save the scaling settings');
	f.detectChanges();
	TestBed.tick();
	return (f.nativeElement as HTMLElement).querySelector('.xsheet') as HTMLElement;
}

describe('a kit sheet on the phone', () => {
	it('divides its height limit by the zoom the page draws it at', () => {
		// The browser works the sum out: 88dvh / 1.41305 is 62.28dvh, so the sheet drawn 1.41305 times is 88dvh tall.
		expect(sheet(1.41305).style.maxHeight).toBe('calc(62.2766dvh)');
		expect(sheet(undefined).style.maxHeight).toBe('calc(88dvh)');
		expect(sheet(0).style.maxHeight).toBe('calc(88dvh)');
	});

	it('reads the zoom where the browser says it, and 1 where it cannot', () => {
		const el = document.createElement('div');
		expect(zoomOf(null)).toBe(1);
		expect(zoomOf(el)).toBe(1);
		Object.defineProperty(el, 'currentCSSZoom', { value: 2 });
		expect(zoomOf(el)).toBe(2);
	});
});

describe('the PIN boxes', () => {
	it('are 46 px where there is room and shrink together inside a narrower sheet', () => {
		const css = readFileSync(join(process.cwd(), 'src/kit.css'), 'utf8');
		const rule = /\.pinbox i \{([^}]*)\}/.exec(css)?.[1] ?? '';
		expect(rule).toContain('flex: 0 1 46px;');
		expect(rule).toContain('width: auto;');
		expect(rule).toContain('min-width: 0;');
		expect(rule).not.toMatch(/\swidth: 46px/);
	});
});
