import { CREATE_STEPS, type DropletJob } from '@saha-textile/release-console-contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AGENT_AUD_NAME, agentDepsOf } from './agent-access.js';
import { DropletJobs, type JobDeps, LAYOUT_STEPS, agentTokenName } from './droplet-jobs.js';
import { AGENTS_APP, SEAL_LOGO, cfWrites } from '../vendors/cf-writes.js';

import type { ProjectsService } from '../projects/projects.service.js';
import type { RunnerClient } from '../runner/runner-client.js';
import type { ConsoleStore } from '../store/console-store.js';

/** Each server's agent gets its own Access token (F2 item 9): Cloudflare, Infisical and the helper stand in here. */

afterEach(() => vi.unstubAllGlobals());

describe('the agent-access step’s outside pieces', () => {
	it('takes the console’s public host, and saves the agents’ AUD tag in saha-textile-tools /tools', async () => {
		const post = vi.fn(async () => ({ results: [{ saved: true }] }));
		const deps = agentDepsOf({ url: () => 'https://console.example.test' }, post);
		expect(deps.host()).toBe('console.example.test');
		expect(agentDepsOf({ url: () => null }, post).host()).toBeNull();
		expect(await deps.saveAud('example-aud')).toBe(true);
		expect(post).toHaveBeenCalledWith('/secrets/save', {
			place: { project: 'saha-textile-tools', environment: 'prod', folder: '/tools' },
			changes: [{ folder: 'tools', name: AGENT_AUD_NAME, value: 'example-aud' }],
		});
		// Refused, answered oddly, or not answered: the step says what to save by hand.
		post.mockResolvedValueOnce({ results: [{ saved: false }] });
		expect(await deps.saveAud('a')).toBe(false);
		post.mockResolvedValueOnce({} as never);
		expect(await deps.saveAud('a')).toBe(false);
		post.mockRejectedValueOnce(new Error('the Mac helper is not answering'));
		expect(await deps.saveAud('a')).toBe(false);
	});
});

describe('the create job’s own agent pieces', () => {
	it('come from the console’s public address and the Mac helper', async () => {
		const runner = { call: vi.fn(async () => ({ results: [{ saved: true }] })) };
		const jobs = new DropletJobs(
			{} as ProjectsService,
			{ audit: vi.fn(), step: (work: () => unknown) => work() } as unknown as ConsoleStore,
			runner as unknown as RunnerClient,
			undefined,
			undefined,
			{ url: () => 'https://console.example.test' } as never,
		);
		expect(jobs.deps.agents?.host()).toBe('console.example.test');
		expect(await jobs.deps.agents?.saveAud('example-aud')).toBe(true);
		expect(runner.call).toHaveBeenCalledWith('POST', '/secrets/save', expect.anything(), 240_000);
		expect(
			new DropletJobs({} as ProjectsService, {} as ConsoleStore, {} as RunnerClient).deps.agents,
		).toBeUndefined();
	});
});

/**
 * A stand-in for Cloudflare Access with state: service tokens and applications, answered by method and path, so a
 * test sees what is left after several creates and destroys. Ids are made up; nothing leaves this test.
 */
function cloudflare(start: { tokens?: [string, string][]; apps?: Record<string, unknown>[] } = {}) {
	const tokens = new Map<string, string>(start.tokens ?? []);
	const apps: { id: string; domain: string; created_at: string; aud: string; include: string[] }[] = (
		start.apps ?? []
	).map((a) => ({ id: '', domain: '', created_at: '', aud: '', include: [], ...a }) as never);
	let n = 0;
	const sent: string[] = [];
	const bodies: unknown[] = [];
	const ok = (result: unknown) => Response.json({ success: true, result });
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			const method = init?.method ?? 'GET';
			const path = url.replace('https://api.cloudflare.com/client/v4/accounts/a1/access', '');
			sent.push(`${method} ${path}`);
			const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
			if (method !== 'GET' && method !== 'DELETE') bodies.push(body);
			const include = () =>
				(body['policies'] as { include: { service_token: { token_id: string } }[] }[])[0]?.include.map(
					(i) => i.service_token.token_id,
				) ?? [];
			if (path === '/service_tokens?per_page=100' && method === 'GET')
				return ok([...tokens].map(([id, name]) => ({ id, name })));
			if (path === '/service_tokens' && method === 'POST') {
				const id = `tok-${++n}`;
				tokens.set(id, String(body['name']));
				return ok({ id, client_id: `${id}.access`, client_secret: `secret-of-${id}` });
			}
			if (path.startsWith('/service_tokens/') && method === 'DELETE') {
				tokens.delete(path.slice('/service_tokens/'.length));
				return ok({});
			}
			if (path.startsWith('/apps?domain=')) {
				const domain = decodeURIComponent(path.slice('/apps?domain='.length));
				return ok(apps.filter((a) => a.domain === domain));
			}
			const app = apps.find((a) => path === `/apps/${a.id}`);
			if (app && method === 'GET')
				return ok({
					...app,
					policies: [{ include: app.include.map((t) => ({ service_token: { token_id: t } })) }],
				});
			if (app && method === 'PUT') {
				app.include = include();
				return ok(app);
			}
			if (path === '/apps' && method === 'POST') {
				const made = {
					id: `app-${++n}`,
					domain: String(body['domain']),
					created_at: `2026-12-07T10:00:0${n}Z`,
					aud: `aud-${n}`,
					include: include(),
				};
				apps.push(made);
				return ok(made);
			}
			return ok(null);
		}),
	);
	return { tokens, apps, sent, bodies };
}

describe('the agents’ Access application (stubbed Cloudflare)', () => {
	it('is made with the seal, hidden from the App Launcher, refusing with 401, letting in the server’s token', async () => {
		const cf = cloudflare();
		expect(
			await cfWrites.agentsApp('example-key', 'a1', { host: 'console.example.test', add: 'tok-1', drop: [] }),
		).toEqual({ id: 'app-1', aud: 'aud-1', made: true, others: [], tokens: 1 });
		expect(cf.sent).toEqual([
			'GET /apps?domain=console.example.test%2Fapi%2Fagent',
			'POST /apps',
			'GET /apps/app-1',
		]);
		expect(cf.bodies[0]).toEqual({
			name: AGENTS_APP,
			domain: 'console.example.test/api/agent',
			type: 'self_hosted',
			session_duration: '24h',
			app_launcher_visible: false,
			service_auth_401_redirect: true,
			logo_url: SEAL_LOGO,
			policies: [
				{
					name: 'Server agents',
					decision: 'non_identity',
					include: [{ service_token: { token_id: 'tok-1' } }],
					precedence: 1,
				},
			],
		});
		expect(SEAL_LOGO).toMatch(
			/^https:\/\/raw\.githubusercontent\.com\/Kaizer-Systems\/saha-textile\/b57e8a92222c7e3d7a23ea84e4c1371b871f768e\/.*saha-textile-seal-180\.png$/,
		);
	});

	it('keeps the other servers’ tokens when one joins, uses the oldest of two applications, never makes a second', async () => {
		const domain = 'console.example.test/api/agent';
		const cf = cloudflare({
			apps: [
				{ id: 'newer', domain, created_at: '2026-12-07T09:00:00Z', aud: 'aud-newer', include: ['x'] },
				{
					id: 'oldest',
					domain,
					created_at: '2026-12-01T09:00:00Z',
					aud: 'aud-oldest',
					include: ['web-1', 'db-1-old'],
				},
				{ id: 'elsewhere', domain: 'other.example.test/api/agent', created_at: '2026-11-01T00:00:00Z' },
			],
		});
		expect(
			await cfWrites.agentsApp('example-key', 'a1', {
				host: 'console.example.test',
				add: 'db-1-new',
				drop: ['db-1-old'],
			}),
		).toEqual({ id: 'oldest', aud: 'aud-oldest', made: false, others: ['newer'], tokens: 2 });
		expect(cf.apps.find((a) => a.id === 'oldest')?.include).toEqual(['web-1', 'db-1-new']);
		expect(cf.apps.find((a) => a.id === 'newer')?.include).toEqual(['x']);
		expect(cf.sent.filter((x) => x.startsWith('POST'))).toEqual([]);
		// Dropping the last token would leave a rule letting nothing in: it stays as it is. No application: nothing to drop.
		const last = cloudflare({ apps: [{ id: 'only', domain, created_at: 't', aud: 'a', include: ['gone'] }] });
		expect(
			await cfWrites.agentsApp('k', 'a1', { host: 'console.example.test', add: null, drop: ['gone'] }),
		).toMatchObject({ id: 'only', tokens: 0 });
		expect(last.sent.filter((x) => x.startsWith('PUT'))).toEqual([]);
		cloudflare();
		expect(
			await cfWrites.agentsApp('k', 'a1', { host: 'console.example.test', add: null, drop: ['x'] }),
		).toBeNull();
	});

	it('runs two changes one after the other, so neither drops the other’s token, and checks what Cloudflare kept', async () => {
		const cf = cloudflare();
		await Promise.all([
			cfWrites.agentsApp('k', 'a1', { host: 'console.example.test', add: 'staging-db-1', drop: [] }),
			cfWrites.agentsApp('k', 'a1', { host: 'console.example.test', add: 'production-db-1', drop: [] }),
		]);
		expect(cf.apps).toHaveLength(1);
		expect(cf.apps[0]?.include).toEqual(['staging-db-1', 'production-db-1']);
		// A rule read back without the token fails, and the next change still runs.
		cloudflare({
			apps: [{ id: 'app-x', domain: 'console.example.test/api/agent', created_at: 't', include: ['a'] }],
		});
		const forgetful = vi.mocked(fetch).getMockImplementation() as typeof fetch;
		vi.mocked(fetch).mockImplementation(async (url, init) =>
			init?.method === 'PUT' ? Response.json({ success: true, result: { id: 'app-x' } }) : forgetful(url, init),
		);
		await expect(
			cfWrites.agentsApp('k', 'a1', { host: 'console.example.test', add: 'b', drop: [] }),
		).rejects.toThrow("did not keep the agents' Access application's rule");
		await expect(
			cfWrites.agentsApp('k', 'a1', { host: 'console.example.test', add: 'a', drop: [] }),
		).resolves.toMatchObject({ tokens: 1 });
	});
});

describe('Create’s agent-access step', () => {
	type Step = (
		job: DropletJob,
		o: {
			cfKey: string;
			accountId: string;
			projectId: string;
			environment: string;
			target: string;
			server: string;
			left: DropletJob['left'];
		},
	) => Promise<void>;

	function make(
		over: {
			host?: string | null;
			agents?: boolean;
			layout?: boolean;
			saved?: boolean;
			tokens?: [string, string][];
			apps?: Record<string, unknown>[];
		} = {},
	) {
		const audit = vi.fn();
		const jobs = new DropletJobs(
			{} as ProjectsService,
			{ audit, step: (work: () => unknown) => work() } as unknown as ConsoleStore,
			{} as RunnerClient,
		);
		const cf = cloudflare({ tokens: over.tokens, apps: over.apps });
		const names = vi.fn(async (_environment: string, _server: string, _names: Record<string, string>) => undefined);
		const saveAud = vi.fn(async () => over.saved ?? true);
		jobs.deps = {
			...jobs.deps,
			...(over.agents === false
				? {}
				: { agents: { host: () => (over.host === undefined ? 'console.example.test' : over.host), saveAud } }),
			...(over.layout === false
				? {}
				: { layout: { target: vi.fn(), keys: vi.fn(), names } as unknown as NonNullable<JobDeps['layout']> }),
		};
		const create = (environment: string, droplet: string, server: string) => {
			const job = (jobs as unknown as { newJob: (...a: unknown[]) => DropletJob }).newJob(
				'saha-textile',
				'r',
				'create',
				environment,
				droplet,
				CREATE_STEPS,
			);
			const left: DropletJob['left'] = [];
			const run = () =>
				(jobs as unknown as { agentAccess: Step }).agentAccess(job, {
					cfKey: 'example-cf-key',
					accountId: 'a1',
					projectId: 'saha-textile',
					environment,
					target: environment,
					server,
					left,
				});
			return { run, left, step: () => job.steps.find((s) => s.key === 'agent-access') };
		};
		const destroy = (environment: string, droplet: string) =>
			(
				jobs as unknown as {
					dropAgentTokens: (k: string, a: string, p: string, e: string, d: string) => Promise<string>;
				}
			).dropAgentTokens('example-cf-key', 'a1', 'saha-textile', environment, droplet);
		const audited = () => audit.mock.calls.map((c) => `${c[1]}: ${c[2]}`);
		return { create, destroy, cf, names, saveAud, audited };
	}

	it('is a step of both creates, beside Access', () => {
		for (const steps of [CREATE_STEPS, LAYOUT_STEPS]) {
			const keys = steps.map(([k]) => k);
			expect(keys.indexOf('agent-access')).toBe(keys.indexOf('access') + 1);
		}
	});

	it('names each token for its project, environment and droplet, so production’s db-1 never touches staging’s', async () => {
		expect(agentTokenName('saha-textile', 'staging', 'saha-textile-staging-db-1')).toBe(
			'saha-textile · staging · saha-textile-staging-db-1 agent',
		);
		// Before 7 Dec's fix both were "db-1 agent": production's create deleted staging's token and dropped it.
		const m = make();
		const staging = m.create('staging', 'saha-textile-staging-db-1', 'db-1');
		await staging.run();
		const production = m.create('production', 'saha-textile-production-db-1', 'db-1');
		await production.run();
		expect([...m.cf.tokens.values()]).toEqual([
			'saha-textile · staging · saha-textile-staging-db-1 agent',
			'saha-textile · production · saha-textile-production-db-1 agent',
		]);
		expect(m.cf.apps[0]?.include).toEqual(['tok-1', 'tok-3']);
		expect(m.names.mock.calls.map((c) => [c[0], c[1]])).toEqual([
			['staging', 'db-1'],
			['production', 'db-1'],
		]);
		expect(production.step()).toMatchObject({
			state: 'done',
			detail: 'saha-textile · production · saha-textile-production-db-1 agent: saved as AGENT_ACCESS_CLIENT_ID and AGENT_ACCESS_CLIENT_SECRET in /servers/db-1 · added to the agents’ Access application · its AUD tag saved in /tools',
		});
		expect(staging.left).toEqual([
			{
				text: 'Run Deploy tools once, so the console on its server checks the agents’ new Access application.',
				blocking: false,
			},
		]);
		expect(production.left).toEqual([]);
		// A second droplet for an environment is a server of its own: the live one's token stays.
		await m.create('production', 'saha-textile-production-2', 'saha-textile-production').run();
		expect(m.cf.tokens.size).toBe(3);
		// Each token made, and each change to the application, is in the audit log; the secret never is.
		expect(m.audited()).toEqual([
			'agent-token-made: saha-textile · staging · saha-textile-staging-db-1 agent (tok-1)',
			`agents-access-changed: ${AGENTS_APP} made: saha-textile · staging · saha-textile-staging-db-1 agent (tok-1) let in`,
			'agent-token-made: saha-textile · production · saha-textile-production-db-1 agent (tok-3)',
			`agents-access-changed: ${AGENTS_APP}: saha-textile · production · saha-textile-production-db-1 agent (tok-3) let in`,
			'agent-token-made: saha-textile · production · saha-textile-production-2 agent (tok-4)',
			`agents-access-changed: ${AGENTS_APP}: saha-textile · production · saha-textile-production-2 agent (tok-4) let in`,
		]);
		expect(JSON.stringify(m.audited())).not.toContain('secret-of');
	});

	it('replaces the same server’s token only once the new one is saved and let in, then deletes the old one', async () => {
		const name = 'saha-textile · production · saha-textile-production agent';
		const m = make({
			tokens: [
				['old-1', name],
				['other', 'saha-textile · staging · saha-textile-staging agent'],
			],
			apps: [
				{
					id: 'app-0',
					domain: 'console.example.test/api/agent',
					created_at: 't',
					aud: 'aud-0',
					include: ['old-1', 'other'],
				},
			],
		});
		const c = m.create('production', 'saha-textile-production', 'saha-textile-production');
		await c.run();
		expect(m.cf.sent.filter((x) => !x.startsWith('GET'))).toEqual([
			'POST /service_tokens',
			'PUT /apps/app-0',
			'DELETE /service_tokens/old-1',
		]);
		expect(m.cf.apps[0]?.include).toEqual(['other', 'tok-1']);
		expect([...m.cf.tokens.keys()]).toEqual(['other', 'tok-1']);
		expect(m.audited().slice(1)).toEqual([
			`agents-access-changed: ${AGENTS_APP}: ${name} (tok-1) let in, old-1 dropped`,
			`agent-token-deleted: ${name} (old-1): replaced by tok-1`,
		]);
	});

	it('takes the new token back and leaves the old one working when it cannot be saved in /servers', async () => {
		const name = 'saha-textile · production · saha-textile-production agent';
		const m = make({ tokens: [['old-1', name]] });
		m.names.mockRejectedValueOnce(new Error('On the Mac only: the console on its server may only read Infisical.'));
		const c = m.create('production', 'saha-textile-production', 'saha-textile-production');
		await expect(c.run()).rejects.toThrow('On the Mac only');
		expect(c.step()?.state).toBe('failed');
		expect([...m.cf.tokens.keys()]).toEqual(['old-1']);
		expect(m.cf.apps).toEqual([]);
		expect(m.audited()).toEqual([
			`agent-token-made: ${name} (tok-1)`,
			`agent-token-deleted: ${name} (tok-1): not saved in Infisical, so taken back`,
		]);
	});

	it('says what to save by hand when /tools cannot be written, and names a second application for the path', async () => {
		const domain = 'console.example.test/api/agent';
		const m = make({
			saved: false,
			apps: [
				{ id: 'a-old', domain, created_at: '1', aud: 'aud-old', include: ['x'] },
				{ id: 'a-new', domain, created_at: '2', aud: 'aud-new', include: ['y'] },
			],
		});
		const c = m.create('production', 'saha-textile-production', 'saha-textile-production');
		await c.run();
		expect(c.step()?.detail).not.toContain('AUD tag saved');
		expect(c.left.map((l) => l.text)).toEqual([
			"Save the agents' Access application's AUD tag aud-old in Infisical saha-textile-tools · /tools as CONSOLE_ACCESS_AGENT_AUD, then run Deploy tools, so the console lets its agents in.",
			'Cloudflare holds more than one Access application for console.example.test/api/agent: the console used the oldest. Delete a-new in Zero Trust › Access › Applications.',
		]);
	});

	it('is skipped while the console has no public address, or cannot save in /servers here', async () => {
		for (const [over, words] of [
			[{ agents: false }, 'the console has no public address yet, so a server agent has nowhere to send'],
			[{ host: null }, 'the console has no public address yet, so a server agent has nowhere to send'],
			[{ layout: false }, 'the console cannot save in Infisical /servers here'],
		] as const) {
			const m = make(over);
			const c = m.create('production', 'saha-textile-production', 'saha-textile-production');
			await c.run();
			expect(c.step()).toMatchObject({ state: 'skipped', detail: words });
			expect(m.cf.sent).toEqual([]);
		}
	});

	it('destroying a server deletes its own agent token and drops it from the application, and no other', async () => {
		const m = make();
		await m.create('staging', 'saha-textile-staging-db-1', 'db-1').run();
		await m.create('production', 'saha-textile-production-db-1', 'db-1').run();
		expect(await m.destroy('staging', 'saha-textile-staging-db-1')).toBe(
			" · its agent's token deleted and dropped from the agents’ Access application",
		);
		expect([...m.cf.tokens.values()]).toEqual(['saha-textile · production · saha-textile-production-db-1 agent']);
		expect(m.cf.apps[0]?.include).toEqual(['tok-3']);
		expect(m.audited().slice(-2)).toEqual([
			`agents-access-changed: ${AGENTS_APP}: saha-textile · staging · saha-textile-staging-db-1 agent (tok-1) dropped`,
			'agent-token-deleted: saha-textile · staging · saha-textile-staging-db-1 agent (tok-1): its server was destroyed',
		]);
		// A server with no agent token: nothing to do. Without the console's address the token is still deleted.
		expect(await m.destroy('staging', 'never-made')).toBe('');
		const bare = make({ host: null, tokens: [['t-9', 'saha-textile · staging · s agent']] });
		expect(await bare.destroy('staging', 's')).toBe(" · its agent's token deleted");
		expect(bare.cf.tokens.size).toBe(0);
	});
});
