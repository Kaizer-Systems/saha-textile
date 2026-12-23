import { ApplicationRef, EnvironmentInjector, type Type, createComponent, inputBinding } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { areaSvg } from './area';
import { type KitBlock, KitBlocks, rowBeats } from './blocks';
import { Viewport } from './viewport';

function draw<T>(type: Type<T>, inputs: Record<string, unknown>) {
	const ref = createComponent(type, {
		environmentInjector: TestBed.inject(EnvironmentInjector),
		bindings: Object.entries(inputs).map(([k, v]) => inputBinding(k, () => v)),
	});
	TestBed.inject(ApplicationRef).attachView(ref.hostView);
	ref.changeDetectorRef.detectChanges();
	return ref.location.nativeElement as HTMLElement;
}

afterEach(() => vi.unstubAllGlobals());

describe('the kit’s pieces for the round of 7 December, part G (G1)', () => {
	it('draws a cell’s beats under its words on the desktop, and under the row’s line on the phone (G-07)', () => {
		const blocks: KitBlock[] = [
			{
				k: 'card',
				title: 'Checked now from this Mac',
				items: [
					{
						k: 'table',
						head: ['Where', 'Address', 'Answer'],
						rows: [
							{
								id: 'a',
								cells: [
									{ t: 'Production' },
									{ t: 'https://sahatextile.com/', beats: ['ok', 'slow'] },
									{ t: '200' },
								],
							},
							{
								id: 'b',
								cells: [{ t: 'Local' }, { t: 'api-local…/health/ready' }, { t: 'not running' }],
							},
						],
					},
				],
			},
		];
		for (const phone of [false, true]) {
			TestBed.resetTestingModule();
			TestBed.inject(Viewport).phone.set(phone);
			const el = draw(KitBlocks, { blocks });
			const beats = [...el.querySelectorAll('rc-k-beats')];
			expect(beats).toHaveLength(1);
			expect(beats[0]?.querySelectorAll('i')).toHaveLength(2);
			expect(beats[0]?.querySelector('i.a')).toBeTruthy();
		}
		expect(rowBeats({ id: 'x', cells: [{ t: 'a' }, { t: 'b', beats: ['failed'] }] })).toEqual(['failed']);
		expect(rowBeats({ id: 'x', cells: [{ t: 'a' }] })).toBeUndefined();
	});

	it('puts violet flags on a card’s chart, none when it names none (G-05)', () => {
		vi.stubGlobal('ResizeObserver', undefined);
		const chart = (marks?: { at: number; label: string; title?: string }[]): KitBlock[] => [
			{
				k: 'card',
				title: 'Latency',
				items: [
					{ k: 'chart', series: [{ colour: '#5ed6ff', values: [1, 2, 3] }], ...(marks ? { marks } : {}) },
				],
			},
		];
		TestBed.resetTestingModule();
		const flagged = draw(KitBlocks, {
			blocks: chart([{ at: 1, label: 'local-20261207-0430', title: 'a pipeline passed' }]),
		});
		expect(flagged.querySelector('rc-k-area svg title')?.textContent).toBe('a pipeline passed');
		const plain = draw(KitBlocks, { blocks: chart() });
		expect(plain.querySelector('rc-k-area svg rect')).toBeNull();
	});

	it('names a flag on hover only as text: escaped, cut at 300 characters, the same drawing without a title', () => {
		const series = [{ colour: '#9b7bff', values: [1, 2, 3, 4] }];
		const bare = areaSvg(series, 300, 80, 10, false, { marks: [{ at: 2, label: 'staging-20261206-2214' }] });
		expect(bare).not.toContain('<title>');
		expect(bare).not.toContain('<g>');
		const hostile = `1 commit: <script>alert("x")</script> & 'quotes' ${'y'.repeat(400)}`;
		const titled = areaSvg(series, 300, 80, 10, false, {
			marks: [{ at: 2, label: 'staging-20261206-2214', title: hostile }],
		});
		const title = /<title>(.*?)<\/title>/.exec(titled)?.[1] ?? '';
		expect(title).not.toContain('<script>');
		expect(title).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;');
		expect(title.length).toBeLessThan(400);
		// The flag itself is drawn exactly as without the hover.
		const ids = (svg: string) => svg.replace(/ka\d+/g, 'ka');
		expect(ids(titled.replace(/<g><title>.*?<\/title>/, '').replace('</g>', ''))).toBe(ids(bare));
		const box = document.createElement('div');
		box.innerHTML = titled;
		expect(box.querySelector('script')).toBeNull();
		expect(
			box.querySelector('title')?.textContent?.startsWith('1 commit: <script>alert("x")</script> & \'quotes\''),
		).toBe(true);
	});
});
