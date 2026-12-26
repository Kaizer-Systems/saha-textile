import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { FreezeWarning } from './freeze-warning';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { Viewport } from '../kit/viewport';
import { CONSOLE_MENU } from '../menu/console-menu.data';
import { ScreenPage } from '../screens/screen-page';

import type { RunningFreeze } from '@saha-textile/release-console-contracts';

const SALE: RunningFreeze = { env: 'Production', until: '2026-12-28T24:00', why: 'Sale event' };
const WORDS = 'Production is frozen until Mon, 28 Dec 2026, 24:00: Sale event. You can still go on.';
const REPO = {
	name: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'Kaizer-Systems/saha-textile' },
	environments: [
		{ name: 'local', label: 'Local', cloudId: null, branch: '' },
		{ name: 'production', label: 'Production', cloudId: 'do', branch: 'main' },
	],
};

function make<T>(component: Type<T>, freezes: (environment: string) => Promise<RunningFreeze[]>, phone = false) {
	const api = { freezes: vi.fn((_project: string, _repo: string, environment: string) => freezes(environment)) };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{
				provide: ConsoleApi,
				// Whatever else the page asks for never answers here.
				useValue: new Proxy(api, {
					get: (target, name) => Reflect.get(target, name) ?? (() => new Promise(() => undefined)),
				}),
			},
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => 'acme',
					repoId: () => 'shop',
					repoMenu: () => CONSOLE_MENU,
					project: () => ({ name: 'Acme' }),
					repo: () => REPO,
					environments: () => REPO.environments,
					projects: { isPending: () => false, isSuccess: () => true },
				},
			},
		],
	});
	TestBed.inject(Viewport).phone.set(phone);
	const fixture = TestBed.createComponent(component);
	const el = fixture.nativeElement as HTMLElement;
	return { api, client, fixture, el };
}
const texts = (el: HTMLElement) => [...el.querySelectorAll('rc-k-banner')].map((b) => b.textContent?.trim());

describe('the warning before a release into a freeze', () => {
	it('says each freeze that is on, and nothing once it has ended', async () => {
		let on = [SALE, { ...SALE, env: 'every environment', why: '' }];
		const { api, client, fixture, el } = make(FreezeWarning, async () => on);
		fixture.componentRef.setInput('environment', 'production');
		fixture.detectChanges();
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(texts(el)).toEqual([
				WORDS,
				'Every environment is frozen until Mon, 28 Dec 2026, 24:00. You can still go on.',
			]);
		});
		expect(api.freezes).toHaveBeenCalledWith('acme', 'shop', 'production');
		on = [];
		await client.refetchQueries({ queryKey: ['freezes'] });
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(texts(el)).toEqual([]);
		});
		fixture.destroy();
	});

	it('says so when the release calendar can’t be read, and asks about no place the repository hasn’t got', async () => {
		const { api, fixture, el } = make(FreezeWarning, () => Promise.reject(new Error('down')));
		fixture.componentRef.setInput('environment', 'moon');
		fixture.detectChanges();
		await fixture.whenStable();
		expect(api.freezes).not.toHaveBeenCalled();
		fixture.componentRef.setInput('environment', 'production');
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(texts(el)).toEqual([
				'The release calendar can’t be read, so a freeze that is on here is not shown.',
			]);
		});
		fixture.destroy();
	});
});

// The whole page loads cold here: a few seconds on a busy machine.
describe('Live deploy', { timeout: 30_000 }, () => {
	it.each([
		['local', false],
		['production', false],
		['production', true],
	])('says a freeze above everything else on %s (on a phone: %s)', async (environment, phone) => {
		const { fixture, el } = make(ScreenPage, async () => [SALE], phone);
		TestBed.inject(ConsoleState).environment.set(environment);
		fixture.componentRef.setInput('screen', 'deploy');
		fixture.componentRef.setInput('tab', environment);
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(el.querySelector('rc-freeze-warning')?.textContent?.trim()).toBe(WORDS);
		});
		const next = el.querySelector('rc-freeze-warning')?.nextElementSibling?.tagName.toLowerCase();
		expect(next).toBe(environment === 'local' ? 'rc-deploy-screen' : 'rc-server-deploy-screen');
		fixture.destroy();
	});
});
