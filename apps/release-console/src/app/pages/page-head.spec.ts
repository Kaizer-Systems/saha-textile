import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { describe, expect, it, vi } from 'vitest';

import { PageHead } from './page-head';
import { Viewport } from '../kit/viewport';

const TABS: [string, string][] = [
	['connections', 'Connections'],
	['repositories', 'Repositories'],
	['environments', 'Environments'],
	['menus', 'Project menus'],
	['remove', 'Remove project'],
];

function make(inputs: Record<string, unknown>, phone = false) {
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: Router, useValue: router }] });
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(PageHead);
	for (const [name, value] of Object.entries({ title: 'Project settings', ...inputs }))
		fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const texts = (q: string) => [...el.querySelectorAll(q)].map((x) => x.textContent?.trim());
	return { el, fixture, router, texts };
}

describe('the page title (console and project pages)', () => {
	it('draws the desktop crumb, title, tabs and the page’s actions, as ScreenPage does', () => {
		const run = vi.fn();
		const { el, texts, router } = make({
			crumb: ['Saha Textile', 'Project settings'],
			icon: 'tabler/plug-connected',
			tabs: TABS,
			tab: 'repositories',
			actions: [
				{ t: 'Link and check', primary: true, run },
				{ t: 'Roll back', tone: 'w', run },
				{ t: 'Later', run, disabled: true },
			],
		});
		expect(el.querySelector('.crumb b')?.textContent).toBe('Project settings');
		expect(el.querySelector('.crumb')?.textContent).toContain('Saha Textile');
		expect(el.querySelector('.ph h1 i.ic.l')).not.toBeNull();
		expect(texts('.ph h1')).toEqual(['Project settings']);
		expect(texts('.tabsr span.on')).toEqual(['Repositories']);
		const buttons = [...el.querySelectorAll<HTMLButtonElement>('.ph button')];
		expect(buttons.map((b) => b.className)).toEqual(['btn p', 'btn w', 'btn']);
		expect(buttons[2]?.disabled).toBe(true);
		buttons[0]?.click();
		expect(run).toHaveBeenCalled();
		el.querySelectorAll<HTMLElement>('.tabsr span')[3]?.click();
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'menus' },
			queryParamsHandling: 'merge',
		});
	});

	it('leaves out the icon and tabs it is not given', () => {
		const { el } = make({ tabs: [['only', 'Only']] });
		expect(el.querySelector('.ph h1 i')).toBeNull();
		expect(el.querySelector('.tabsr')).toBeNull();
		expect(el.querySelector('.crumb')?.textContent?.trim()).toBe('');
	});

	it('on the phone: the large title, three tab chips around the open one, and +N opening the rest', () => {
		const { el, fixture, router, texts } = make({ tabs: TABS, tab: 'environments' }, true);
		expect(el.querySelector('.plt')?.textContent?.trim()).toBe('Project settings');
		expect((el.querySelector('.plt') as HTMLElement).style.fontSize).toBe('30px');
		expect(texts('[role=tab]')).toEqual(['Repositories', 'Environments', 'Project menus']);
		const more = el.querySelector<HTMLElement>('[role=button]');
		expect(more?.textContent?.trim()).toBe('+2');
		more?.click();
		fixture.detectChanges();
		expect(texts('.xpal .it').length).toBe(5);
		el.querySelectorAll<HTMLElement>('.xpal .it')[4]?.click();
		fixture.detectChanges();
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'remove' },
			queryParamsHandling: 'merge',
		});
		expect(el.querySelector('.xpal')).toBeNull();
		fixture.componentRef.setInput('title', 'A title longer than eighteen');
		fixture.detectChanges();
		expect((el.querySelector('.plt') as HTMLElement).style.fontSize).toBe('26px');
	});

	it('shows a wizard’s steps without opening any of them', () => {
		const { el, fixture, router } = make({ tabs: TABS, tab: 'connections', fixed: true }, true);
		el.querySelector<HTMLElement>('[role=tab]')?.click();
		el.querySelector<HTMLElement>('.chipg:last-child')?.click();
		fixture.detectChanges();
		expect(el.querySelector('.xpal')).toBeNull();
		expect(router.navigate).not.toHaveBeenCalled();
	});
});
