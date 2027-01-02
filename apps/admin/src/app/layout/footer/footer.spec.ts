import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { SettingStore } from '@core/state/setting.store';

import { Footer } from './footer';

const shipped = JSON.parse(readFileSync(resolve(__dirname, '../../../../public/assets/data/setting.json'), 'utf8')) as {
	values: { general: { copyright: string } };
};

const shown = (values: unknown): string => {
	TestBed.configureTestingModule({
		providers: [{ provide: SettingStore, useValue: { setting: signal(values) } }],
	});
	const footer = TestBed.createComponent(Footer);
	footer.detectChanges();
	return (footer.nativeElement as HTMLElement).textContent.trim();
};

afterEach(() => vi.useRealTimers());

describe('the line under every page', () => {
	it('names the running year, and turns with the year in India', () => {
		vi.useFakeTimers({ now: new Date('2026-12-31T18:29:59Z') });
		expect(shown(shipped.values)).toBe('Copyright 2026 © Moulik Patra');

		TestBed.resetTestingModule();
		vi.setSystemTime(new Date('2026-12-31T18:30:00Z'));
		expect(shown(shipped.values)).toBe('Copyright 2027 © Moulik Patra');
	});

	it('leaves a line that names its own year as it is', () => {
		expect(shown({ general: { copyright: '© 2020 Saha Textile' } })).toBe('© 2020 Saha Textile');
	});

	it('has a line before the settings are read', () => {
		expect(shown(null)).toBe('© Pixelstrap');
	});
});
