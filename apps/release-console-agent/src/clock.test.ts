import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { Agent, type AgentIo } from './agent.js';
import { clockOf } from './clock.js';
import { signer } from './sign.js';

const { privateKey } = generateKeyPairSync('ed25519');
const KEY = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const CLOCK = '{"offsetMs":-612.500,"stratum":3,"leap":"Normal","at":"2026-12-19T05:00:00Z"}\n';

describe('the server’s clock (F-TIME)', () => {
	it('reads status/clock.json as the timer writes it, nulls included, and nothing that is not its shape', () => {
		expect(clockOf(CLOCK)).toEqual({
			clock: { offsetMs: -612.5, stratum: 3, leap: 'Normal', at: '2026-12-19T05:00:00Z' },
		});
		expect(clockOf('{"offsetMs":null,"stratum":null,"leap":null,"at":"2026-12-19T05:00:00Z"}')).toEqual({
			clock: { offsetMs: null, stratum: null, leap: null, at: '2026-12-19T05:00:00Z' },
		});
		expect(clockOf(null)).toEqual({ clockGap: 'missing' });
		expect(clockOf('{"offsetMs":')).toEqual({ clockGap: 'unreadable' });
		expect(clockOf('{"offsetMs":"fast"}')).toEqual({ clockGap: 'unreadable' });
	});

	it('sends it, or why there is none, in each frame where the status folder is mounted; nothing where it is not', async () => {
		const files: Record<string, string> = { '/host/status/clock.json': CLOCK };
		const io: AgentIo = {
			readFile: async (path) => {
				const text = files[path];
				if (text === undefined) throw new Error('ENOENT');
				return text;
			},
			disk: async () => null,
			docker: async () => [],
			now: () => Date.parse('2026-12-19T05:00:30.000Z'),
		};
		const cfg = { server: 'app-1', environment: 'production', hostProc: '/p', cgroupRoot: '/cg' };
		const mounted = new Agent({ ...cfg, statusDir: '/host/status' }, io, signer(KEY));
		const sent = async (agent: Agent) => {
			const { clock, clockGap } = await agent.frame();
			return { clock, clockGap };
		};
		expect(await sent(mounted)).toEqual({
			clock: { offsetMs: -612.5, stratum: 3, leap: 'Normal', at: '2026-12-19T05:00:00Z' },
		});
		files['/host/status/clock.json'] = '';
		expect(await sent(mounted)).toEqual({ clockGap: 'unreadable' });
		delete files['/host/status/clock.json'];
		expect(await sent(mounted)).toEqual({ clockGap: 'missing' });
		expect(await sent(new Agent(cfg, io, signer(KEY)))).toEqual({});
	});
});
