import { ApplicationRef, EnvironmentInjector, createComponent, inputBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { KitBars } from './bars';
import { type KitBlock, KitBlocks } from './blocks';
import { KitHex } from './hex';
import { KIT_COLOURS, KitRing, ringSvg } from './ring';
import { Viewport } from './viewport';

function draw<T>(type: new (...args: never[]) => T, inputs: Record<string, unknown>) {
	const ref = createComponent(type, {
		environmentInjector: TestBed.inject(EnvironmentInjector),
		bindings: Object.entries(inputs).map(([k, v]) => inputBinding(k, () => v)),
	});
	TestBed.inject(ApplicationRef).attachView(ref.hostView);
	ref.changeDetectorRef.detectChanges();
	return ref.location.nativeElement as HTMLElement;
}

afterEach(() => vi.unstubAllGlobals());

describe('the R2 pictures’ uses of the kit (round of 7 December, G-13 to G-24)', () => {
	it('writes a word in a ring’s middle instead of its share, at the size asked, never as markup', () => {
		const svg = ringSvg(58, 'g', 'LEFT', '52d', 40);
		expect(svg).toContain('width="40" height="40"');
		expect(svg).toContain('>52d</text>');
		expect(svg).not.toContain('>58</text>');
		expect(ringSvg(10, 'c', 'GB', '<i>')).toContain('>&lt;i&gt;</text>');
		// Without a word it is the D2 ring, 48 pixels.
		expect(ringSvg(10, 'c', 'RAM')).toContain('width="48" height="48"');
		const el = draw(KitRing, { pct: 12.5, tone: 'c', label: 'STEP', text: '1/8', size: 40 });
		expect(el.getAttribute('aria-label')).toBe('1/8 STEP');
		expect(el.querySelector('svg')?.getAttribute('width')).toBe('40');
		expect(el.textContent).toContain('1/8');
	});

	it('colours per-core bars by load when asked: red from 85%, amber from 60%, cyan below', () => {
		vi.stubGlobal('ResizeObserver', undefined);
		const el = draw(KitBars, { values: [84, 85, 59, 60], scale: 'load' });
		expect([...el.querySelectorAll('rect')].map((r) => r.getAttribute('fill'))).toEqual([
			KIT_COLOURS['a'],
			KIT_COLOURS['r'],
			KIT_COLOURS['c'],
			KIT_COLOURS['a'],
		]);
		// The D2 scale stays the default.
		const d2 = draw(KitBars, { values: [85, 60] });
		expect([...d2.querySelectorAll('rect')].map((r) => r.getAttribute('fill'))).toEqual([
			KIT_COLOURS['a'],
			KIT_COLOURS['c'],
		]);
	});

	it('lays a honeycomb’s cells out as many to a row as asked', () => {
		const cells = ['US', 'SG', 'NL', 'DE', 'IN', 'RU'].map((label, i) => ({ label, value: i * 10, title: label }));
		const six = draw(KitHex, { groups: [{ name: 'countries', cells }], perRow: 6 });
		const three = draw(KitHex, { groups: [{ name: 'countries', cells }] });
		const width = (el: HTMLElement) => Number(el.querySelector('svg')?.getAttribute('width'));
		const height = (el: HTMLElement) => Number(el.querySelector('svg')?.getAttribute('height'));
		expect(width(six)).toBeGreaterThan(width(three));
		expect(height(six)).toBeLessThan(height(three));
	});

	it('makes a table’s status chip glow in its tone when asked (G-18’s proxied records), on the desktop and the phone', () => {
		const blocks: KitBlock[] = [
			{
				k: 'card',
				title: 'DNS',
				items: [
					{
						k: 'table',
						head: ['Name', 'Proxy'],
						rows: [
							{ id: 'a', cells: [{ t: 'shop' }, { t: 'proxied', pill: 'a', glow: true }] },
							{ id: 'b', cells: [{ t: 'mail' }, { t: 'DNS only', pill: 'm' }] },
						],
					},
				],
			},
		];
		for (const phone of [false, true]) {
			TestBed.resetTestingModule();
			TestBed.inject(Viewport).phone.set(phone);
			const el = draw(KitBlocks, { blocks });
			const chips = [...el.querySelectorAll<HTMLElement>('.chipg.a, .chipg.m')];
			expect(chips.map((c) => c.style.boxShadow)).toEqual(['0 0 16px -4px var(--a)', '']);
		}
	});
});
