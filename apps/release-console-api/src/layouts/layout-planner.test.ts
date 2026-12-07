import { resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { type LayoutCode, LayoutPlanner, layoutCodePath } from './layout-planner.js';
import { HelperError } from '../runner/runner-client.js';

/** Run › Layout's planner in the API's own process: the deploy's layout code, on the Mac and on the server alike. */

const CHECKOUT = resolve(process.cwd(), '../../scripts/release-console/layout-screen.mjs');

function planner(server = false, writes = true) {
	const helper = {
		call: vi.fn(async (_m: string, path: string) =>
			path.startsWith('/secrets?') ? { folders: [], errors: [] } : { ok: path },
		),
	};
	const identity = {
		available: () => server,
		writesServers: () => writes,
		serverFolders: vi.fn(async () => ({ folders: [], errors: [] })),
		writeLayoutName: vi.fn(async () => ({ folder: 'servers/web-1' })),
	};
	return { p: new LayoutPlanner(helper as never, identity as never), helper, identity };
}

afterEach(() => {
	delete process.env['CONSOLE_LAYOUT_CODE'];
});

describe('the layout code the API loads', () => {
	it('is the image’s copy when CONSOLE_LAYOUT_CODE says so, else this checkout’s', () => {
		expect(
			layoutCodePath({ CONSOLE_LAYOUT_CODE: '/app/layout-code/scripts/release-console/layout-screen.mjs' }),
		).toBe('/app/layout-code/scripts/release-console/layout-screen.mjs');
		expect(layoutCodePath({}, '/repo/apps/release-console-api')).toBe(
			'/repo/scripts/release-console/layout-screen.mjs',
		);
		expect(layoutCodePath()).toBe(CHECKOUT);
	});

	it('loads once, plans with it, and turns its refusals into the owner’s 400', async () => {
		const { p, helper } = planner();
		const answer = (await p.plan({ environment: 'production', text: null, folders: true })) as {
			source: string;
			firewall: unknown[];
		};
		expect(answer.source).toBe('default');
		// The /servers folders came from the Mac helper, in the environment's own project.
		expect(helper.call.mock.calls[0]?.[1]).toMatch(/^\/secrets\?project=.+&environment=.+&folder=%2Fservers$/);
		await expect(p.plan({ environment: 'nowhere' })).rejects.toMatchObject({
			status: 400,
			message: expect.stringMatching(/^Name the environment/),
		});
		expect(await p.loaded()).toBe(await p.loaded());
		// The layout code's own refusal (a LayoutError) is the owner's 400 too.
		class LayoutError extends Error {}
		const code = await p.loaded();
		p.load = vi.fn(async () => ({
			...code,
			LayoutError,
			layoutPlan: async () => Promise.reject(new LayoutError('A move takes a data part between two servers.')),
		}));
		const fresh = new LayoutPlanner({} as never, { available: () => false } as never);
		fresh.load = p.load;
		await expect(fresh.plan({})).rejects.toMatchObject({
			status: 400,
			message: 'A move takes a data part between two servers.',
		});
	});

	it('makes a server’s firewall body, and says so when Cloudflare’s ranges are short', async () => {
		const { p } = planner();
		const plan = { server: 'web-1', name: 'n', tag: 't', inbound: [{ port: 443, from: { cloudflare: true } }] };
		const ranges = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18'];
		expect(await p.firewallBody(plan, ranges)).toMatchObject({ name: 'n', tags: ['t'] });
		await expect(p.firewallBody(plan, [])).rejects.toMatchObject({ status: 502 });
		await expect(p.firewallBody(null, ranges)).rejects.toBeInstanceOf(TypeError);
	});

	it('says where it looked when the code is not there, and tries again next time', async () => {
		process.env['CONSOLE_LAYOUT_CODE'] = '/nowhere/layout-screen.mjs';
		const { p } = planner();
		await expect(p.plan({})).rejects.toEqual(
			new HelperError(
				'The layout code is not where the console looks (/nowhere/layout-screen.mjs): set CONSOLE_LAYOUT_CODE.',
				503,
			),
		);
		const odd: LayoutCode = {
			layoutPlan: vi.fn(async () => Promise.reject(new RangeError('odd'))),
			infisicalPlace: () => null,
			digitalOceanFirewall: () => ({}),
			LayoutError: class extends Error {},
			LayoutScreenError: class extends Error {},
		};
		p.load = vi.fn(async () => odd);
		await expect(p.plan({})).rejects.toThrow(RangeError);
	});
});

describe('the /servers names, where the console runs', () => {
	it('reads and writes them through the Mac helper on the Mac', async () => {
		const { p, helper, identity } = planner();
		await p.saveNames('production', 'web-1', { PRIVATE_IP: '10.0.0.11' });
		expect(helper.call).toHaveBeenLastCalledWith('POST', '/layout/server-names', {
			environment: 'production',
			server: 'web-1',
			names: { PRIVATE_IP: '10.0.0.11' },
		});
		expect(identity.writeLayoutName).not.toHaveBeenCalled();
		const body = { project: 'saha-textile', environment: 'production', server: 'db-3', zone: 'example.test' };
		expect(await p.serverKeys(body)).toEqual({ ok: '/layout/server-keys' });
		expect(helper.call).toHaveBeenLastCalledWith('POST', '/layout/server-keys', body, 190_000);
	});

	it('uses the console’s machine identity on its server, in the environment’s own project', async () => {
		const { p, helper, identity } = planner(true);
		await p.plan({ environment: 'production', text: null, folders: true });
		expect(identity.serverFolders).toHaveBeenCalledWith(expect.any(String), expect.any(String));
		await p.saveNames('production', 'web-1', { PRIVATE_IP: '10.0.0.11', SSH_HOST: 'ssh-x' });
		expect(identity.writeLayoutName.mock.calls.map((c) => c.slice(2))).toEqual([
			['web-1', 'PRIVATE_IP', '10.0.0.11'],
			['web-1', 'SSH_HOST', 'ssh-x'],
		]);
		await expect(p.saveNames('tools', 'web-1', { PRIVATE_IP: 'x' })).rejects.toMatchObject({ status: 409 });
		// The name list's place for an environment (the agents' link on the server reads it).
		expect(await p.infisicalPlace('production')).toMatchObject({ project: 'saha-textile-production' });
		expect(await p.infisicalPlace('qa')).toBeNull();
		// Infisical Free: the console's identity reads only, so /servers is written from the Mac.
		const viewer = planner(true, false);
		await expect(viewer.p.saveNames('production', 'web-1', { PRIVATE_IP: 'x' })).rejects.toMatchObject({
			status: 409,
			message: expect.stringMatching(/^On the Mac only: /),
		});
		expect(viewer.identity.writeLayoutName).not.toHaveBeenCalled();
		// A server's keys are made only on the owner's Mac.
		await expect(
			p.serverKeys({ project: 'p', environment: 'production', server: 'db-3', zone: 'example.test' }),
		).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/on the owner's Mac/) });
		expect(helper.call).not.toHaveBeenCalled();
	});
});
