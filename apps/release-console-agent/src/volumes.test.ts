import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { Agent, VOLUMES_EVERY_MS, type AgentIo } from './agent.js';
import { DockerRefused, dockerGet, volumesOf } from './docker.js';
import { signer } from './sign.js';

const { privateKey } = generateKeyPairSync('ed25519');
const KEY = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

/** Docker's answer to /system/df?type=volume, as its API documents it. */
const DF = {
	Volumes: [
		{
			Name: 'saha-textile-production_mongo_data',
			Labels: {
				'com.docker.compose.volume': 'mongo_data',
				'com.docker.compose.project': 'saha-textile-production',
			},
			UsageData: { Size: 3_221_225_472.4, RefCount: 1 },
		},
		{ Name: 'bound', Labels: null, UsageData: { Size: -1, RefCount: 0 } },
		{ Name: 7 },
	],
};

describe('the volumes’ sizes (Run › Layout’s data sizes)', () => {
	it('reads each volume, its Compose name and its bytes; an unmeasured one has none', () => {
		expect(volumesOf(DF)).toEqual([
			{ name: 'saha-textile-production_mongo_data', compose: 'mongo_data', bytes: 3_221_225_472 },
			{ name: 'bound', compose: '', bytes: null },
			{ name: '', compose: '', bytes: null },
		]);
		expect(volumesOf(null)).toEqual([]);
		expect(volumesOf({ Volumes: 'no' })).toEqual([]);
	});

	it('is one of Docker’s fixed read-only calls, and nothing near it is', async () => {
		await expect(dockerGet('/nowhere.sock', '/system/df?type=volume', 50)).rejects.not.toBeInstanceOf(
			DockerRefused,
		);
		await expect(dockerGet('/nowhere.sock', '/system/df')).rejects.toBeInstanceOf(DockerRefused);
		await expect(dockerGet('/nowhere.sock', '/system/df?type=volume&x=1')).rejects.toBeInstanceOf(DockerRefused);
	});

	it('reads them every 10 minutes, keeps the last read meanwhile, and sends none when Docker never answered', async () => {
		let now = Date.parse('2026-12-07T10:00:00.000Z');
		let df: unknown = DF;
		let asked = 0;
		const io: AgentIo = {
			readFile: async () => '',
			disk: async () => null,
			docker: async (path) => {
				if (path !== '/system/df?type=volume') return [];
				asked += 1;
				if (df === null) throw new Error('Docker answered 500');
				return df;
			},
			now: () => now,
		};
		const cfg = { server: 'db-1', environment: 'production', hostProc: '/p', cgroupRoot: '/cg' };
		const agent = new Agent(cfg, io, signer(KEY));
		expect((await agent.frame()).volumes).toHaveLength(3);
		now += VOLUMES_EVERY_MS - 1;
		df = { Volumes: [] };
		expect((await agent.frame()).volumes).toHaveLength(3);
		expect(asked).toBe(1);
		now += 1;
		expect((await agent.frame()).volumes).toEqual([]);
		// A refused read keeps what was read last.
		now += VOLUMES_EVERY_MS;
		df = null;
		expect((await agent.frame()).volumes).toEqual([]);
		const never = new Agent(cfg, io, signer(KEY));
		expect((await never.frame()).volumes).toBeUndefined();
	});
});
