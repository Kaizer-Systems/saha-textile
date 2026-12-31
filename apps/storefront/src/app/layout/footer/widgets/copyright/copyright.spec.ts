import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { Copyright } from './copyright';

import type { ISiteConfig } from '@data-access/interfaces/site-config.interface';

const shipped = (
	JSON.parse(
		readFileSync(resolve(__dirname, '../../../../../../public/assets/data/site-config.json'), 'utf8'),
	) as { options: ISiteConfig }
).options;

const shown = (data: unknown): string => {
	const line = TestBed.createComponent(Copyright);
	line.componentRef.setInput('data', data);
	line.detectChanges();
	return (line.nativeElement as HTMLElement).textContent.trim();
};

afterEach(() => vi.useRealTimers());

describe('the last line of the footer', () => {
	it('names the running year, and turns with the year in India', () => {
		vi.useFakeTimers({ now: new Date('2026-12-31T18:29:59Z') });
		expect(shown(shipped)).toBe('©2026 Saha Textile. All rights reserved');

		vi.setSystemTime(new Date('2026-12-31T18:30:00Z'));
		expect(shown(shipped)).toBe('©2027 Saha Textile. All rights reserved');
	});

	it('leaves a line that names its own year as it is', () => {
		expect(shown({ footer: { footer_copyright: true, copyright_content: '© 2020 Saha Textile' } })).toBe(
			'© 2020 Saha Textile',
		);
	});

	it('shows nothing until the site config is read, or while the line is switched off or missing', () => {
		expect(shown(null)).toBe('');
		expect(shown({ footer: { footer_copyright: false, copyright_content: '© Saha Textile' } })).toBe('');
		expect(shown({ footer: { footer_copyright: true } })).toBe('');
	});
});
