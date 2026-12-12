import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { PhoneTop } from './layout-phone-top';
import { ScreenPage, type TitleButton } from './screen-page';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { PageAction } from '../kit/page-action';
import { Viewport } from '../kit/viewport';
import { CONSOLE_MENU } from '../menu/console-menu.data';

/**
 * Run › Layout's title row (layouts brief D1): Plan only with its icon and Save layout · device check, both drawn by
 * the title as the frame draws them; other screens keep the one button the frames repeat. The first test builds the
 * whole screen page for the first time (several seconds on a busy machine), so it has the heavy specs' 20 seconds.
 */
describe('the title row of Run › Layout', { timeout: 20_000 }, () => {
	it('draws every button a screen marks, with its icon, and otherwise the one main button', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: ConsoleApi, useValue: { productScreens: vi.fn(async () => ({})) } },
				{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
				{
					provide: ConsoleContext,
					useValue: {
						projectId: () => 'saha-textile',
						repoId: () => 'saha-textile',
						repoMenu: () => ({ ...CONSOLE_MENU, screens: {} }),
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
		fixture.componentRef.setInput('screen', 'layout');
		fixture.detectChanges();
		const page = fixture.debugElement.injector.get(PageAction);
		const plan = vi.fn();
		const actions: TitleButton[] = [
			{ t: 'Plan only', icon: 'tabler/list-check', title: true, run: plan },
			{ t: 'Save layout · device check', primary: true, title: true, run: vi.fn() },
			{ t: 'Not by the title', run: vi.fn() },
		];
		page.actions.set(actions);
		fixture.detectChanges();
		const buttons = [
			...(fixture.nativeElement as HTMLElement).querySelectorAll('.ph button'),
		] as HTMLButtonElement[];
		expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Plan only', 'Save layout · device check']);
		expect(buttons[0]?.querySelector('i.ic.s')).toBeTruthy();
		expect(buttons[1]?.className).toBe('btn p');
		buttons[0]?.click();
		expect(plan).toHaveBeenCalled();
		// E-D3: on the console's server, a grey "On the Mac only" chip just before the dimmed Save layout.
		expect((fixture.nativeElement as HTMLElement).querySelector('.ph .chipg')).toBeNull();
		page.actions.set([
			actions[0] as TitleButton,
			{ ...(actions[1] as TitleButton), disabled: true, mark: 'On the Mac only' },
		]);
		fixture.detectChanges();
		const chip = (fixture.nativeElement as HTMLElement).querySelector('.ph .chipg.m');
		expect(chip?.textContent?.trim()).toBe('On the Mac only');
		expect((chip?.nextElementSibling as HTMLButtonElement).textContent?.trim()).toBe('Save layout · device check');
		expect((chip?.nextElementSibling as HTMLButtonElement).disabled).toBe(true);
		page.actions.set([
			{ t: 'Start something', run: vi.fn() },
			{ t: 'Other', run: vi.fn() },
		]);
		fixture.detectChanges();
		expect(
			[...(fixture.nativeElement as HTMLElement).querySelectorAll('.ph button')].map((b) =>
				b.textContent?.trim(),
			),
		).toEqual(['Start something']);
	});

	it('gives a move on the phone the whole top, without the environment switch or the tabs (P3)', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{
					provide: ConsoleApi,
					useValue: {
						productScreens: vi.fn(async () => ({})),
						layout: vi.fn(async () => ({ state: 'not-connected', message: 'Not yet.' })),
					},
				},
				{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
				{
					provide: ConsoleContext,
					useValue: {
						projectId: () => 'saha-textile',
						repoId: () => 'saha-textile',
						repoMenu: () => CONSOLE_MENU,
						project: () => ({ name: 'Saha Textile' }),
						repo: () => ({ name: 'saha-textile', sourceCode: { vendor: 'github' }, environments: [] }),
						environments: () => [
							{ name: 'staging', label: 'Staging', cloudId: 'digitalocean' },
							{ name: 'production', label: 'Production', cloudId: 'digitalocean' },
						],
						projects: { isPending: () => false, isSuccess: () => true },
					},
				},
			],
		});
		TestBed.inject(Viewport).phone.set(true);
		const fixture = TestBed.createComponent(ScreenPage);
		fixture.componentRef.setInput('screen', 'layout');
		fixture.detectChanges();
		const top = () => {
			const el = fixture.nativeElement as HTMLElement;
			return {
				switch: !!el.querySelector('.pseg'),
				tabs: el.querySelectorAll('[role=tab]').length - el.querySelectorAll('.pseg [role=tab]').length,
			};
		};
		expect(top()).toEqual({ switch: true, tabs: 3 });
		fixture.debugElement.injector.get(PhoneTop).bare.set(true);
		fixture.detectChanges();
		expect(top()).toEqual({ switch: false, tabs: 0 });
	});
});
