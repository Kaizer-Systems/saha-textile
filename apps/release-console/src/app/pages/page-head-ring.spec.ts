import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { describe, expect, it, vi } from 'vitest';

import { PageHead } from './page-head';
import { Viewport } from '../kit/viewport';

function make(inputs: Record<string, unknown>, phone = false) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: Router, useValue: { navigate: vi.fn() } }] });
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(PageHead);
	for (const [name, value] of Object.entries({ title: 'Add a project', ...inputs }))
		fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return fixture.nativeElement as HTMLElement;
}

describe('the wizard’s progress ring (R2, G-22)', () => {
	it('sits before the icon and title as "1/8 STEP", 40 pixels, filled by the step’s share', () => {
		const el = make({ icon: 'tabler/square-rounded-plus', progress: { at: 1, of: 8 } });
		const h1 = el.querySelector('.ph h1') as HTMLElement;
		const ring = h1.firstElementChild as HTMLElement;
		expect(ring.tagName.toLowerCase()).toBe('rc-k-ring');
		expect(ring.getAttribute('aria-label')).toBe('1/8 STEP');
		expect(ring.querySelector('svg')?.getAttribute('width')).toBe('40');
		expect(ring.innerHTML).toContain(`${((2 * Math.PI * 19 * 13) / 100).toFixed(1)} `);
		expect(ring.nextElementSibling?.classList).toContain('ic');
	});

	it('sits before the title on the phone too, and is not drawn without a step', () => {
		const phone = make({ progress: { at: 8, of: 8 } }, true);
		expect(phone.querySelector('.plt rc-k-ring')?.getAttribute('aria-label')).toBe('8/8 STEP');
		expect(make({}).querySelector('rc-k-ring')).toBeNull();
	});
});
