import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { KitArea, areaSvg } from './area';
import { KitBars } from './bars';
import { KitDonut } from './donut';
import { KIT_COLOURS } from './ring';

afterEach(() => vi.unstubAllGlobals());

describe('the D2 Server picture’s drawings', () => {
	it('stacks lines on each other, draws a limit line and release flags, with words never markup', () => {
		const svg = areaSvg(
			[
				{ colour: '#5ed6ff', values: [10, 20] },
				{ colour: '#9b7bff', values: [5, 5] },
			],
			200,
			100,
			100,
			false,
			{ stack: true, limit: { at: 90, label: '4 GB' }, marks: [{ at: 1, label: '<release>' }] },
		);
		expect(svg).toContain('stop-opacity="0.55"');
		// The second line sits on the first: its top at 25, its bottom along the first line.
		expect(svg).toContain('stroke-dasharray="4 4"');
		expect(svg).toContain('>4 GB</text>');
		expect(svg).toContain('&lt;release&gt;');
		expect(svg).not.toContain('<release>');
		expect(svg.match(/stroke-dasharray="2 3"/g)?.length).toBe(1);
		// A limit beyond the chart stays inside it; without extras nothing more is drawn.
		const line = (at: number) =>
			areaSvg([{ colour: '#5ed6ff', values: [1, 2] }], 200, 100, 100, false, { limit: { at, label: '' } });
		expect(line(500)).toContain('y1="6.0" y2="6.0" stroke="#ff4f6d"');
		expect(line(-500)).toContain('y1="99.0" y2="99.0" stroke="#ff4f6d"');
		expect(areaSvg([{ colour: '#5ed6ff', values: [1, 2] }], 200, 100, 100, false)).not.toContain(
			'stroke-dasharray',
		);
	});

	it('passes stack, limit and flags through the area chart', () => {
		TestBed.resetTestingModule();
		const f = TestBed.createComponent(KitArea);
		f.componentRef.setInput('series', [{ colour: '#5ed6ff', values: [1, 2] }]);
		f.componentRef.setInput('stack', true);
		f.componentRef.setInput('limit', { at: 50, label: 'limit' });
		f.componentRef.setInput('marks', [{ at: 0, label: 'r' }]);
		f.detectChanges();
		const html = (f.nativeElement as HTMLElement).innerHTML;
		expect(html).toContain('>limit</text>');
		expect(html).toContain('>r</text>');
	});

	it('draws a bar a core, amber above 80%, named with its share, at its box’s width', () => {
		let fire: () => void = () => undefined;
		const disconnect = vi.fn();
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(cb: () => void) {
					fire = cb;
				}
				observe = vi.fn();
				disconnect = disconnect;
			},
		);
		TestBed.resetTestingModule();
		const f = TestBed.createComponent(KitBars);
		f.componentRef.setInput('values', [31, 92.4]);
		f.detectChanges();
		fire();
		f.detectChanges();
		const el = f.nativeElement as HTMLElement;
		expect([...el.querySelectorAll('text')].map((t) => t.textContent?.trim())).toEqual([
			'core 1 · 31%',
			'core 2 · 92%',
		]);
		expect([...el.querySelectorAll('rect')].map((r) => r.getAttribute('fill'))).toEqual([
			KIT_COLOURS['c'],
			KIT_COLOURS['a'],
		]);
		f.componentRef.setInput('values', [-3, 140]);
		f.detectChanges();
		expect([...el.querySelectorAll('text')].map((t) => t.textContent?.trim())).toEqual([
			'core 1 · 0%',
			'core 2 · 100%',
		]);
		expect(el.getAttribute('aria-label')).toBe('core 1 -3%, core 2 140%');
		expect(el.querySelector('svg')?.getAttribute('width')).toBe('200');
		// Sixteen narrow bars share one line of words.
		f.componentRef.setInput(
			'values',
			Array.from({ length: 16 }, (_, i) => i * 2),
		);
		f.detectChanges();
		expect([...el.querySelectorAll('text')].map((t) => t.textContent?.trim())).toEqual([
			'16 cores · average 15% · busiest 30%',
		]);
		f.destroy();
		expect(disconnect).toHaveBeenCalled();
		vi.stubGlobal('ResizeObserver', undefined);
		const g = TestBed.createComponent(KitBars);
		g.componentRef.setInput('values', []);
		g.detectChanges();
		expect((g.nativeElement as HTMLElement).querySelectorAll('rect').length).toBe(0);
	});

	it('draws the disk donut: a slice a part, Free faint, the figure in the middle and the legend', () => {
		TestBed.resetTestingModule();
		const f = TestBed.createComponent(KitDonut);
		f.componentRef.setInput('parts', [
			{ label: 'Images', pct: 38, tone: 'c' },
			{ label: 'Volumes', pct: 120, tone: 'nope' },
			{ label: 'Free', pct: -2, tone: 'm' },
		]);
		f.componentRef.setInput('centre', '53%');
		f.componentRef.setInput('under', 'of 80 GB');
		f.detectChanges();
		const el = f.nativeElement as HTMLElement;
		const circles = [...el.querySelectorAll('circle')];
		expect(circles.map((c) => c.getAttribute('stroke-opacity'))).toEqual(['1', '1', '0.25']);
		expect(circles[1]?.getAttribute('stroke')).toBe(KIT_COLOURS['c']);
		expect(circles[1]?.getAttribute('stroke-dashoffset')).toBe(`-${((2 * Math.PI * 34 * 38) / 100).toFixed(1)}`);
		expect([...el.querySelectorAll('.xm')].map((x) => x.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'■ Images 38%',
			'■ Volumes 100%',
			'■ Free 0%',
		]);
		expect(el.querySelector('svg')?.getAttribute('aria-label')).toBe('53% of 80 GB');
	});
});

describe('which screens draw their own title row', () => {
	it('is the Fleet pages, on an environment on this computer only', async () => {
		const { drawsOwnTop } = await import('./env');
		const envs = [
			{ name: 'local', cloudId: null },
			{ name: 'production', cloudId: 'do-1' },
		];
		expect(drawsOwnTop('fleet', envs, 'local')).toBe(true);
		expect(drawsOwnTop('livemap', envs, 'local')).toBe(true);
		expect(drawsOwnTop('fleet', envs, 'production')).toBe(false);
		expect(drawsOwnTop('services', envs, 'local')).toBe(false);
		expect(drawsOwnTop('fleet', undefined, 'local')).toBe(true);
		// Live logs and Alerts read a server too: their own title row everywhere.
		expect(drawsOwnTop('tail', envs, 'production')).toBe(true);
		expect(drawsOwnTop('alerts', envs, 'production')).toBe(true);
	});
});
