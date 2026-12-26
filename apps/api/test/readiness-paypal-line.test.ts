import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';

import type { ReadinessProbe } from '../src/health/readiness-probe';
import { PersistenceModule } from '../src/infra/persistence.module';
import { ProviderSignIns } from '../src/infra/provider-sign-ins';
import { READINESS_PROBES } from '../src/infra/tokens';

/** What `/health/ready` reports: PayPal has a line only where it is on, so nobody reads about a provider we don't use. */

const probesWith = (paypal: Record<string, string>) => {
	const providers = Reflect.getMetadata('providers', PersistenceModule) as {
		provide: unknown;
		useFactory?: (...args: unknown[]) => ReadinessProbe[];
	}[];
	const build = providers.find((row) => row.provide === READINESS_PROBES)?.useFactory;
	const queue = { isReachable: vi.fn(async () => true) };
	const search = { indexStatus: vi.fn(async () => ({ up: true, detail: '3 products' })) };
	const signIns = new ProviderSignIns({ error: vi.fn(), log: vi.fn() });
	return build!(queue, search, null, signIns, { deployEnv: 'development', payments: { paypal } });
};

describe('the lines of /health/ready', () => {
	it('names PayPal, never as required, once its keys are set', async () => {
		const probes = probesWith({ clientId: 'client-test', clientSecret: 'secret-test', env: 'sandbox' });
		expect(probes.map(({ name, required }) => [name, required])).toEqual([
			['redis', true],
			['search', false],
			['paypal', false],
		]);
		await expect(probes[2]?.check()).resolves.toEqual({ up: true, detail: 'not signed in yet' });
	});

	it('says nothing about PayPal where it is off', () => {
		expect(probesWith({}).map(({ name }) => name)).toEqual(['redis', 'search']);
	});
});
