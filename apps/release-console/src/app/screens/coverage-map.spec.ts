import { TestBed } from '@angular/core/testing';

import { describe, expect, it, vi } from 'vitest';

import { CoverageMap } from './coverage-map';

import type { CoverageNode } from '@saha-textile/release-console-contracts';

const ROOT: CoverageNode = {
	n: 'saha-textile',
	c: [60, 100, 0, 0, 0, 0, 60, 100],
	k: [
		{
			n: 'apps',
			c: [50, 80, 0, 0, 0, 0, 50, 80],
			k: [
				{ n: 'admin', c: [40, 60, 0, 0, 0, 0, 40, 60], k: [{ n: 'a.ts', c: [40, 60, 0, 0, 0, 0, 40, 60] }] },
				{ n: 'b.ts', c: [10, 20, 0, 0, 0, 0, 10, 20] },
			],
		},
		{ n: 'tiny.ts', c: [10, 10, 0, 0, 0, 0, 10, 10] },
		{ n: 'README.md', c: null },
		{ n: 'empty.ts', c: [0, 0, 0, 0, 0, 0, 0, 0] },
	],
};

function render(at = '', root: CoverageNode = ROOT) {
	const fixture = TestBed.createComponent(CoverageMap);
	fixture.componentRef.setInput('focusPath', at);
	fixture.componentRef.setInput('root', root);
	fixture.detectChanges();
	const host = { focus: vi.fn(), open: vi.fn() };
	fixture.componentInstance.focus.subscribe(host.focus);
	fixture.componentInstance.open.subscribe(host.open);
	const el = fixture.nativeElement as HTMLElement;
	const groups = () =>
		[...el.querySelectorAll('.xhexg')].map((g) => [
			g.querySelector('b')?.textContent?.trim(),
			[...g.querySelectorAll('g')].map((c) => [
				c.querySelector('text')?.textContent?.trim(),
				c.querySelector('title')?.textContent,
			]),
		]);
	const gaps = () => [...el.querySelectorAll<HTMLElement>('.xp .xm[role="button"]')];
	return { fixture, el, host, groups, gaps };
}

describe('the map', () => {
	it('draws the R2 honeycomb: each folder’s contents as a group, coloured by the lines not yet covered', () => {
		const { el, groups } = render();
		expect(groups()).toEqual([
			[
				'apps',
				[
					['admin', 'apps/admin · 66.6% of 60 lines covered'],
					['b', 'apps/b.ts · 50.0% of 20 lines covered'],
				],
			],
			['saha-textile', [['tiny', 'tiny.ts · 100% of 10 lines covered']]],
		]);
		const xh = el.querySelector('.xp .xh') as HTMLElement;
		expect([...xh.children].map((c) => c.textContent?.trim()).filter(Boolean)).toEqual([
			'saha-textile',
			'colour = lines not yet covered',
		]);
	});

	it('lists the biggest gaps as the picture’s bars, the biggest amber', () => {
		const { el, gaps } = render();
		expect(gaps().map((g) => g.textContent?.trim())).toEqual(['apps/b.ts · 50% uncovered', 'apps/admin · 33.4%']);
		const meters = [...el.querySelectorAll<HTMLElement>('.xmeter')];
		expect(
			meters.map((m) => [m.classList.contains('a'), (m.firstElementChild as HTMLElement).style.width]),
		).toEqual([
			[true, '50%'],
			[false, '33.4%'],
		]);
	});

	it('goes inside a folder cell, opens a file cell, and walks back along the trail', () => {
		const { el, host, fixture, gaps } = render('apps');
		const hex = el.querySelector('rc-k-hex') as HTMLElement;
		const polygons = [...hex.querySelectorAll('polygon')];
		polygons[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(host.open).toHaveBeenCalledWith('apps/admin/a.ts');
		polygons[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(host.open).toHaveBeenLastCalledWith('apps/b.ts');
		// a press between the cells or on a group's name picks nothing
		hex.querySelector('.xhexg b')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(host.open).toHaveBeenCalledTimes(2);
		expect(host.focus).not.toHaveBeenCalled();
		// the gaps open what they name, by press or by Enter
		expect(gaps().map((g) => g.textContent?.trim())).toEqual([
			'apps/b.ts · 50% uncovered',
			'apps/admin/a.ts · 33.4%',
		]);
		gaps()[1]?.click();
		expect(host.open).toHaveBeenLastCalledWith('apps/admin/a.ts');
		const trail = el.querySelector<HTMLElement>('.xh [role="button"]') as HTMLElement;
		expect(trail.textContent?.trim()).toBe('saha-textile');
		trail.click();
		expect(host.focus).toHaveBeenLastCalledWith('');
		trail.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(host.focus).toHaveBeenCalledTimes(2);
		fixture.componentRef.setInput('focusPath', '');
		fixture.detectChanges();
		el.querySelector('rc-k-hex polygon')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(host.focus).toHaveBeenLastCalledWith('apps/admin');
		gaps()[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		expect(host.focus).toHaveBeenLastCalledWith('apps/admin');
	});

	it('shows the whole codebase for a folder that is gone, and says when a folder has nothing measured or no gaps', () => {
		const gone = render('apps/nowhere');
		expect(gone.groups().map((g) => g[0])).toEqual(['apps', 'saha-textile']);
		TestBed.resetTestingModule();
		// a trail that ends at a file shows nothing inside it
		const file = render('tiny.ts');
		expect(file.el.textContent).toContain('Nothing in this folder has code the tests run.');
		expect(file.el.textContent).toContain('No gaps here: every line the tests can run ran.');
		expect(file.el.querySelector('rc-k-hex')).toBeNull();
		TestBed.resetTestingModule();
		const bare = render('', { n: 'r', c: null, k: [{ n: 'README.md', c: null }] });
		expect(bare.el.textContent).toContain('Nothing in this folder has code the tests run.');
	});
});
