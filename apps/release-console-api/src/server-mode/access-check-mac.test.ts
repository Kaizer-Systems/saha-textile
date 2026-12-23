import { describe, expect, it } from 'vitest';

import { ACCESS_HEADER, AccessCheck, fromThisComputer } from './access-check.js';
import { readServerEnv } from './server-env.js';

const TEAM = 'example-team';
const AUD = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6';
const settings = (mode: 'mac' | 'server') =>
	readServerEnv({ CONSOLE_MODE: mode, CONSOLE_ACCESS_TEAM: TEAM, CONSOLE_ACCESS_AUD: AUD });

describe('the Access check on a Mac the tunnel reaches (pnpm console:tunnel)', () => {
	it('knows a request from the Mac itself: one of its own names, and no Cloudflare header', () => {
		expect(fromThisComputer({ host: 'localhost:4400' })).toBe(true);
		expect(fromThisComputer({ host: '127.0.0.1:4410' })).toBe(true);
		expect(fromThisComputer({ host: '[::1]:4400' })).toBe(true);
		expect(fromThisComputer({ host: 'LOCALHOST' })).toBe(true);
		// A local agent container, as Docker names the Mac.
		expect(fromThisComputer({ host: 'host.docker.internal:4400' })).toBe(true);
		// Through the tunnel: the public name, and Cloudflare's own headers.
		expect(fromThisComputer({ host: 'console.sahatextile.com' })).toBe(false);
		expect(fromThisComputer({ host: 'localhost:4400', 'cf-ray': '8f00-SIN' })).toBe(false);
		expect(fromThisComputer({ host: 'localhost', 'CF-Connecting-IP': '203.0.113.9' })).toBe(false);
		expect(fromThisComputer({ host: 'localhost.example.com' })).toBe(false);
		expect(fromThisComputer({})).toBe(false);
	});

	it('lets the Mac’s own browser and agents in, and checks everything that came through the tunnel', async () => {
		const mac = new AccessCheck(settings('mac'));
		expect(await mac.allows('/api/projects', { host: 'localhost:4400' })).toBe(true);
		expect(await mac.allows('/api/agent/stream', { host: 'host.docker.internal:4400' })).toBe(true);
		expect(await mac.allows('/api/projects', { host: 'console.sahatextile.com', 'cf-ray': 'x' })).toBe(false);
		expect(await mac.allows('/api/projects', { host: 'localhost:4400', [ACCESS_HEADER]: 'not-a-token' })).toBe(
			false,
		);
		// On its own server nothing is exempt.
		expect(await new AccessCheck(settings('server')).allows('/api/projects', { host: 'localhost:4400' })).toBe(
			false,
		);
	});
});
