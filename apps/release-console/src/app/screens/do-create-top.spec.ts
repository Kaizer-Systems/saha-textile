import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { ScreenPage } from './screen-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { Viewport } from '../kit/viewport';
import { CONSOLE_MENU } from '../menu/console-menu.data';

import type { ConsoleMenu } from '../menu/menu.types';

/** The droplets screen of the real menu: Create droplet is one tab now (DO plans brief D2). */
const MENU: ConsoleMenu = {
	...CONSOLE_MENU,
	menu: [{ label: 'Cloud', vendor: 'digitalocean', subs: [{ label: 'Compute', items: ['droplets', 'fleet'] }] }],
};

function page(screen: string, tab: string, phone: boolean) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: { productScreens: vi.fn(async () => ({})) } },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => 'p',
					repoId: () => 'r',
					repoMenu: () => MENU,
					project: () => ({ name: 'Saha Textile' }),
					repo: () => ({ name: 'r', sourceCode: { vendor: 'github' }, environments: [] }),
					environments: () => [],
					projects: { isPending: () => false, isSuccess: () => true },
				},
			},
		],
	});
	TestBed.overrideComponent(ScreenPage, { set: { imports: [], template: '' } });
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(ScreenPage);
	fixture.componentRef.setInput('screen', screen);
	fixture.componentRef.setInput('tab', tab);
	fixture.detectChanges();
	return fixture.componentInstance as unknown as {
		ownTop: () => boolean;
		tabs: () => Array<{ key: string; label: string }>;
	};
}

describe('Droplets › Create droplet, in the page around it', () => {
	it('is one tab, Create droplet, where the seven steps were', () => {
		const tabs = page('droplets', 'region', false).tabs();
		expect(tabs.slice(0, 3).map((t) => t.label)).toEqual(['Droplets', 'Create droplet', 'PIN']);
		expect(tabs.map((t) => t.key)).not.toContain('size');
		expect(tabs.map((t) => t.key)).not.toContain('v5');
	});

	it('draws its own title and step chips on the phone only, and only on its own tabs', () => {
		expect(page('droplets', 'region', true).ownTop()).toBe(true);
		expect(page('droplets', 'confirm', true).ownTop()).toBe(true);
		expect(page('droplets', 'region', false).ownTop()).toBe(false);
		expect(page('droplets', 'list', true).ownTop()).toBe(false);
		expect(page('fleet', 'list', false).ownTop()).toBe(true);
		expect(page('nowhere', 'list', true).ownTop()).toBe(false);
		TestBed.inject(Viewport).phone.set(false);
	});
});
