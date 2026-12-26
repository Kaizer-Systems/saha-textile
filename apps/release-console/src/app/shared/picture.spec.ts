import { TestBed } from '@angular/core/testing';

import { describe, expect, it } from 'vitest';

import { Picture, patternOf } from './picture';

import type { Person } from '@saha-textile/release-console-contracts';

function draw(person: Person, more: Record<string, unknown> = {}) {
	const fixture = TestBed.createComponent(Picture);
	fixture.componentRef.setInput('person', person);
	for (const [name, value] of Object.entries(more)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { fixture, el: fixture.nativeElement as HTMLElement };
}

describe('a person’s round picture', () => {
	it('draws the pattern of the account: mirrored, in one of five colours, the same every time', () => {
		const one = patternOf('asha-asha-asha-asha');
		expect(patternOf('asha-asha-asha-asha')).toEqual(one);
		const at = new Set(one.cells.map((c) => `${c.x},${c.y}`));
		// 20 to 68: five columns of 12; the mirror of column x is 88 − x.
		for (const c of one.cells) expect(at.has(`${88 - c.x},${c.y}`)).toBe(true);
		const many = Array.from({ length: 60 }, (_, i) => patternOf(`account-number-${i}`));
		expect(new Set(many.map((p) => p.ink)).size).toBe(5);
		expect(new Set(many.map((p) => JSON.stringify(p.cells))).size).toBeGreaterThan(55);
	});

	it('names whose it is, and glows only where asked', () => {
		const { el } = draw({ id: 'asha-asha-asha-asha', name: 'Asha Roy', photo: null });
		expect(el.getAttribute('aria-label')).toBe("Asha Roy's picture");
		expect(el.querySelectorAll('g rect')).toHaveLength(patternOf('asha-asha-asha-asha').cells.length);
		expect(el.style.width).toBe('30px');
		expect(el.style.boxShadow).not.toContain('34px');
		const unnamed = draw({ id: null, name: '', photo: null }, { ring: true, size: 96 });
		expect(unnamed.el.getAttribute('aria-label')).toBe('Your picture');
		expect(unnamed.el.style.width).toBe('96px');
		expect(unnamed.el.style.boxShadow).toContain('34px');
	});

	it('shows the person’s own photo, and the pattern when it does not load', () => {
		const { fixture, el } = draw({ id: 'asha-asha-asha-asha', name: 'Asha Roy', photo: 'v2' });
		const photo = el.querySelector('img') as HTMLImageElement;
		expect(photo.getAttribute('src')).toMatch(/\/api\/accounts\/asha-asha-asha-asha\/photo\/v2$/);
		photo.dispatchEvent(new Event('error'));
		fixture.detectChanges();
		expect(el.querySelector('img')).toBeNull();
		expect(el.querySelector('svg')).not.toBeNull();
		// A new photo is tried again.
		fixture.componentRef.setInput('person', { id: 'asha-asha-asha-asha', name: 'Asha Roy', photo: 'v3' });
		fixture.detectChanges();
		expect(el.querySelector('img')).not.toBeNull();
	});
});
