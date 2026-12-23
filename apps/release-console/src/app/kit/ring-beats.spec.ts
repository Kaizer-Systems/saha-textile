import { ApplicationRef, EnvironmentInjector, createComponent, inputBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { type Beat, KitBeats, beatShades } from './beats';
import { KIT_COLOURS, KitRing, ringSvg } from './ring';

function draw<T>(type: new (...args: never[]) => T, inputs: Record<string, unknown>) {
	const ref = createComponent(type, {
		environmentInjector: TestBed.inject(EnvironmentInjector),
		bindings: Object.entries(inputs).map(([k, v]) => inputBinding(k, () => v)),
	});
	TestBed.inject(ApplicationRef).attachView(ref.hostView);
	ref.changeDetectorRef.detectChanges();
	return ref.location.nativeElement as HTMLElement;
}

describe('the ring of the D2 pictures', () => {
	it('draws the share in its tone with its number and word, kept between 0 and 100', () => {
		const svg = ringSvg(87.4, 'a', 'RAM');
		expect(svg).toContain(`stroke="${KIT_COLOURS['a']}"`);
		expect(svg).toContain('>87</text>');
		expect(svg).toContain('>RAM</text>');
		expect(svg).toContain(`stroke-dasharray="${((2 * Math.PI * 19 * 87) / 100).toFixed(1)} `);
		expect(ringSvg(140, 'c', '')).toContain('>100</text>');
		expect(ringSvg(-5, 'c', '')).toContain('>0</text>');
	});

	it('never draws an unknown colour or markup from its word', () => {
		const svg = ringSvg(10, 'url(x)', '<b>&');
		expect(svg).toContain(`stroke="${KIT_COLOURS['c']}"`);
		expect(svg).not.toContain('url(x)');
		expect(svg).toContain('&lt;b&gt;&amp;');
	});

	it('is the kit’s .xring, named for screen readers', () => {
		const el = draw(KitRing, { pct: 41, tone: 'g', label: 'CPU' });
		expect(el.classList).toContain('xring');
		expect(el.getAttribute('aria-label')).toBe('CPU 41%');
		expect(el.querySelector('svg circle:last-of-type')?.getAttribute('stroke')).toBe(KIT_COLOURS['g']);
		expect(draw(KitRing, { pct: 5 }).getAttribute('aria-label')).toBe(' 5%');
	});
});

describe('the heartbeat bars of the D2 pictures', () => {
	it('shade each bar between 0.55 and 1, the same way for the same row', () => {
		const a = beatShades(30, 31);
		expect(a).toHaveLength(30);
		expect(a.every((v) => v >= 0.55 && v <= 1)).toBe(true);
		expect(beatShades(30, 31)).toEqual(a);
		expect(beatShades(30, 32)).not.toEqual(a);
	});

	it('draw one bar per check, amber when slow, red when failed, faint when not run, and say how many failed', () => {
		const beats: Beat[] = ['ok', 'slow', 'failed', 'none', 'ok'];
		const el = draw(KitBeats, { beats, seed: 7 });
		expect(el.classList).toContain('xbeats');
		expect([...el.querySelectorAll('i')].map((i) => i.className)).toEqual(['', 'a', 'r', 'e', '']);
		expect((el.querySelector('i') as HTMLElement).style.opacity).toBe(String(beatShades(5, 7)[0]));
		expect(el.getAttribute('aria-label')).toBe('5 checks: 1 failed, 1 slow');
		expect(draw(KitBeats, { beats: [] }).getAttribute('aria-label')).toBe('0 checks: 0 failed, 0 slow');
	});
});
