import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { ProductViewPart } from '../product-parts';

import type { ProductView } from '@saha-textile/release-console-contracts';

interface Cells {
	blocks: () => Array<{ items?: Array<{ rows?: Array<{ cells: Array<{ t: string; beats?: string[] }> }> }> }>;
}

describe('a product table’s beats (Uptime, round of 7 Dec G-07)', () => {
	it('hands each row’s beats to the column the table names, and to no other', () => {
		TestBed.resetTestingModule();
		TestBed.overrideComponent(ProductViewPart, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ProductViewPart);
		const view: ProductView = {
			head: null,
			stats: [],
			notes: [],
			facts: [],
			links: [],
			actions: [],
			tables: [
				{
					title: 'Checked now from this Mac',
					columns: [
						{ key: 'env', label: 'Where', mono: false },
						{ key: 'url', label: 'Address', mono: true },
					],
					rows: [
						{
							id: 'a',
							name: 'a',
							cells: { env: 'Production', url: 'https://sahatextile.com/' },
							tone: 'ok',
							beats: ['ok', 'slow'],
						},
						{ id: 'b', name: 'b', cells: { env: 'Local', url: 'api-local…/health/ready' }, tone: null },
					],
					empty: '',
					opens: false,
					beatsUnder: 'url',
				},
			],
		};
		fixture.componentRef.setInput('view', view);
		fixture.detectChanges();
		const rows = (fixture.componentInstance as unknown as Cells).blocks()[0]?.items?.[0]?.rows ?? [];
		expect(rows.map((r) => r.cells.map((c) => c.beats ?? null))).toEqual([
			[null, ['ok', 'slow']],
			[null, null],
		]);
		expect('beats' in (rows[1]?.cells[1] ?? {})).toBe(false);
	});
});
