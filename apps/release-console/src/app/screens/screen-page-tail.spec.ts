import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { ScreenPage } from './screen-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { Viewport } from '../kit/viewport';
import { CONSOLE_MENU } from '../menu/console-menu.data';

/**
 * Live logs keeps its title and tabs on Scrolled back and Past hour, yesterday (approved frames d-86, d-88); its live
 * tabs are D2.5's own page, with its own title row.
 */
// The whole page loads cold here: under a second alone, past 5 s on a busy machine (the full coverage run, 7 Dec).
describe('the title row of Run › Live logs', { timeout: 30_000 }, () => {
	it('draws the page’s title and tabs on Docker’s kept log, and D2.5’s own row on the live tabs', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(
					new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } }),
				),
				{ provide: ConsoleApi, useValue: { productScreens: vi.fn(async () => ({})) } },
				{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
				{
					provide: ConsoleContext,
					useValue: {
						projectId: () => 'saha-textile',
						repoId: () => 'saha-textile',
						repoMenu: () => CONSOLE_MENU,
						project: () => ({ name: 'Saha Textile' }),
						repo: () => ({ name: 'saha-textile', sourceCode: { vendor: 'github' }, environments: [] }),
						environments: () => [],
						projects: { isPending: () => false, isSuccess: () => true },
					},
				},
			],
		});
		TestBed.inject(Viewport).phone.set(false);
		const fixture = TestBed.createComponent(ScreenPage);
		const el = fixture.nativeElement as HTMLElement;
		fixture.componentRef.setInput('screen', 'tail');
		fixture.componentRef.setInput('tab', 'history');
		fixture.detectChanges();
		expect(el.querySelector('.ph h1')?.textContent?.trim()).toBe('Live logs');
		expect([...el.querySelectorAll('.ph .tabsr [role="tab"]')].map((t) => t.textContent?.trim())).toEqual([
			'Following',
			'Scrolled back',
			'Errors only',
			'Past hour, yesterday',
			'One request',
		]);
		fixture.componentRef.setInput('tab', 'follow');
		fixture.detectChanges();
		expect(el.querySelector('.ph')).toBeNull();
	});
});
