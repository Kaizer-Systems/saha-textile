import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DoJobsScreen } from './do-jobs';
import { ServerDeployScreen } from './server-deploy-screen';
import { SshList } from './ssh-list';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { PageAction } from '../kit/page-action';

import type { ConsoleMode } from '@saha-textile/release-console-contracts';

/**
 * Round 7 December, part A: on the console's server, each dialog that changes the cloud asks the API what its exact
 * request changes (its body without the PIN or the typed name) while it is open, and waits 5 seconds.
 */

const SERVER: ConsoleMode = {
	mode: 'server',
	helper: false,
	infisical: false,
	infisicalWrites: false,
	access: true,
	fleetFromServer: false,
};
function setUp(more: Record<string, unknown> = {}, ids = true) {
	const api = {
		consoleMode: vi.fn(async () => SERVER),
		cloudChange: vi.fn(async () => ({ applies: false })),
		...more,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			PageAction,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			{ provide: ActivatedRoute, useValue: { queryParamMap: of(convertToParamMap({})) } },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (ids ? 'proj_1' : null),
					repoId: () => (ids ? 'shop' : null),
					repo: () => ({
						sourceCode: { repository: 'own/shop' },
						cloud: [{ id: 'c1', vendor: 'digitalocean' }],
						environments: [{ name: 'staging', label: 'Staging', cloudId: 'c1' }],
					}),
					project: () => ({ name: 'Saha Textile', sshEmails: ['owner@example.test'] }),
				},
			},
		],
	});
	return api;
}
const asked = (api: ReturnType<typeof setUp>, request: unknown) =>
	vi.waitFor(() => {
		TestBed.tick();
		expect(api.cloudChange).toHaveBeenCalledWith(request);
	});

afterEach(() => vi.unstubAllGlobals());

describe('the dialogs that change the cloud', () => {
	it('Who may sign in over SSH: the list as it would be saved', async () => {
		const api = setUp();
		TestBed.overrideComponent(SshList, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(SshList);
		fixture.detectChanges();
		const c = fixture.componentInstance as unknown as { open(): void; draft: { set(v: string[]): void } };
		c.open();
		await asked(api, {
			method: 'PUT',
			path: '/api/projects/proj_1/ssh-emails',
			body: { emails: ['owner@example.test'], was: ['owner@example.test'] },
		});
		c.draft.set([]);
		TestBed.tick();
		expect(api.cloudChange).toHaveBeenCalledTimes(1);
	});

	it('Destroy a droplet: its id', async () => {
		const api = setUp({
			droplets: vi.fn(async () => ({ state: 'ok', data: [] })),
			deployTokens: vi.fn(async () => []),
		});
		TestBed.overrideComponent(DoJobsScreen, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(DoJobsScreen);
		fixture.componentRef.setInput('tab', 'destroy');
		fixture.detectChanges();
		const c = fixture.componentInstance as unknown as { pick(d: { id: number; name: string }): void };
		c.pick({ id: 42, name: 'saha-textile-staging' });
		await asked(api, {
			method: 'POST',
			path: '/api/projects/proj_1/repos/shop/cloud/c1/droplet-jobs/destroy',
			body: { dropletId: 42 },
		});
	});

	it('Turn origin pulls on again: for the environment on screen; a rollback waits for nothing here', async () => {
		const api = setUp({
			serverDeploy: vi.fn(async () => ({ state: 'error', message: 'x' })),
			secrets: vi.fn(async () => ({ folders: [] })),
			rotation: vi.fn(async () => ({ state: { pending: [] } })),
			reachable: vi.fn(async () => ({ checks: [] })),
			repositoryBranches: vi.fn(async () => ({ defaultBranch: 'main', current: null, branches: [], note: '' })),
		});
		TestBed.overrideComponent(ServerDeployScreen, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ServerDeployScreen);
		fixture.componentRef.setInput('environment', 'staging');
		fixture.detectChanges();
		const c = fixture.componentInstance as unknown as { ask(what: 'fix' | 'rollback'): void };
		c.ask('rollback');
		TestBed.tick();
		c.ask('fix');
		await asked(api, {
			method: 'POST',
			path: '/api/projects/proj_1/repos/shop/cloud/c1/droplet-jobs/reachable/staging/fix',
			body: { fix: 'origin-pulls' },
		});
		expect(api.cloudChange).toHaveBeenCalledTimes(1);
	});

	it('Turn origin pulls on again with no project open yet asks with empty ids', async () => {
		const api = setUp(
			{
				serverDeploy: vi.fn(async () => ({ state: 'error', message: 'x' })),
				secrets: vi.fn(async () => ({ folders: [] })),
				rotation: vi.fn(async () => ({ state: { pending: [] } })),
				reachable: vi.fn(async () => ({ checks: [] })),
				repositoryBranches: vi.fn(async () => ({
					defaultBranch: 'main',
					current: null,
					branches: [],
					note: '',
				})),
			},
			false,
		);
		TestBed.overrideComponent(ServerDeployScreen, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(ServerDeployScreen);
		fixture.componentRef.setInput('environment', 'staging');
		fixture.detectChanges();
		(fixture.componentInstance as unknown as { ask(what: 'fix'): void }).ask('fix');
		await asked(api, {
			method: 'POST',
			path: '/api/projects//repos//cloud/c1/droplet-jobs/reachable/staging/fix',
			body: { fix: 'origin-pulls' },
		});
	});
});
