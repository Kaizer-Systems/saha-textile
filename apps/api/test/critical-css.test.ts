import 'reflect-metadata';

import { randomBytes } from 'node:crypto';

import { HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { CRITICAL_CSS_MAX_SAMPLES } from '@saha-textile/contracts';
import type { CriticalCssRecord, CriticalCssStorePort } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../src/config/app-config';
import { MongoCriticalCssStore } from '@saha-textile/adapters-db-mongo';

import { CriticalCssController } from '../src/critical-css/critical-css.controller';
import { CriticalCssModule } from '../src/critical-css/critical-css.module';
import { CRITICAL_CSS_STORE } from '../src/critical-css/critical-css.tokens';
import {
	CRITICAL_CSS_LEASE_MS,
	CriticalCssService,
	criticalCssLeaseName,
} from '../src/critical-css/critical-css.service';
import { ShopServerTokenGuard } from '../src/critical-css/shop-server-token.guard';
import { MemoryLeases } from './cluster-memory-ports';

const ID = 'c'.repeat(64);
const gz = (text: string) => Buffer.from(text).toString('base64');

/** A store in memory with the MongoDB store's rules: new shapes only, up to the most, answers from more samples only. */
class MemoryStore implements CriticalCssStorePort {
	rows = new Map<
		string,
		{
			key: string;
			css: string;
			answerShape: string[];
			cssSamples: number;
			samples: Uint8Array[];
			allShape: Set<string>;
		}
	>();

	async read(id: string): Promise<CriticalCssRecord | null> {
		const row = this.rows.get(id);
		return row ? { id, ...row, allShape: [...row.allShape] } : null;
	}

	async addSample(input: Parameters<CriticalCssStorePort['addSample']>[0]) {
		const row = this.rows.get(input.id) ?? {
			key: input.key,
			css: '',
			answerShape: [],
			cssSamples: 0,
			samples: [],
			allShape: new Set<string>(),
		};
		this.rows.set(input.id, row);
		const isNew = input.shape.some((part) => !row.allShape.has(part));
		const added = isNew && row.samples.length < input.maxSamples;
		if (added) {
			row.samples.push(input.body);
			for (const part of input.shape) row.allShape.add(part);
		}
		return { added, samples: row.samples.length, cssSamples: row.cssSamples };
	}

	async saveAnswer(input: Parameters<CriticalCssStorePort['saveAnswer']>[0]) {
		const row = this.rows.get(input.id);
		if (!row || row.cssSamples >= input.from) return false;
		Object.assign(row, { css: input.css, answerShape: [...input.shape], cssSamples: input.from });
		return true;
	}
}

const setup = () => {
	const store = new MemoryStore();
	const leases = new MemoryLeases();
	return { store, leases, service: new CriticalCssService(store, leases) };
};
const sample = (shape: string[], holder = 'shop-1') => ({
	key: 'product:en|/a.css|fixed',
	shape,
	body: gz(shape.join()),
	holder,
});

describe('shared critical CSS answers (F-SHARED-CSS)', () => {
	it('has no answer until a copy sends a first sample, and hands that copy the work', async () => {
		const { service, leases } = setup();
		expect(await service.answer(ID)).toBeNull();
		const first = await service.addSample(ID, sample(['div', '.a']));
		expect(first.added).toBe(true);
		expect(first.run).toEqual({ token: expect.any(String), from: 1, samples: [gz('div,.a')] });
		expect((await leases.read(criticalCssLeaseName(ID)))?.holder).toBe('shop-1');
		expect(await service.answer(ID)).toEqual({ css: '', shape: [], samples: 1, full: false });
	});

	it('lets only one copy work an answer out at a time; the others only add their samples', async () => {
		const { service } = setup();
		const first = await service.addSample(ID, sample(['div'], 'shop-1'));
		const other = await service.addSample(ID, sample(['.b'], 'shop-2'));
		expect(other).toEqual({ added: true, run: null });
		// The first copy's answer is kept, and as a sample came meanwhile it gets the next run at once.
		const saved = await service.saveResult(ID, {
			token: first.run?.token ?? '',
			holder: 'shop-1',
			css: 'div{}',
			shape: ['div'],
			from: 1,
		});
		expect(saved.stored).toBe(true);
		expect(saved.next).toEqual({ token: expect.any(String), from: 2, samples: [gz('div'), gz('.b')] });
		const done = await service.saveResult(ID, {
			token: saved.next?.token ?? '',
			holder: 'shop-1',
			css: 'div{}.b{}',
			shape: ['div', '.b'],
			from: 2,
		});
		expect(done).toEqual({ stored: true, next: null });
		expect(await service.answer(ID)).toEqual({ css: 'div{}.b{}', shape: ['div', '.b'], samples: 2, full: false });
		// A page it covers adds nothing and starts no work.
		expect(await service.addSample(ID, sample(['.b'], 'shop-2'))).toEqual({ added: false, run: null });
	});

	it('refuses an answer whose lease was lost, and gives the lease back after a failed run without running again', async () => {
		const { service, leases } = setup();
		const first = await service.addSample(ID, sample(['div']));
		expect(
			await service.saveResult(ID, { token: 'stale', holder: 'shop-1', css: 'x{}', shape: [], from: 1 }),
		).toEqual({
			stored: false,
			next: null,
		});
		expect(
			await service.saveResult(ID, {
				token: first.run?.token ?? '',
				holder: 'shop-1',
				css: '',
				shape: [],
				from: 1,
			}),
		).toEqual({ stored: false, next: null });
		expect((await leases.read(criticalCssLeaseName(ID)))?.holder).toBe('');
		// Nobody's lease at all: refused too.
		expect(
			await service.saveResult('d'.repeat(64), { token: 't', holder: 'h', css: 'x{}', shape: [], from: 1 }),
		).toEqual({
			stored: false,
			next: null,
		});
	});

	it('takes work over from a copy that stopped once its lease lapsed, and hands none when nothing is left', async () => {
		let now = 1_000_000;
		const store = new MemoryStore();
		const leases = new MemoryLeases(() => now);
		const service = new CriticalCssService(store, leases);
		await service.addSample(ID, sample(['div'], 'shop-1'));
		expect((await service.addSample(ID, sample(['.b'], 'shop-2'))).run).toBeNull();
		now += CRITICAL_CSS_LEASE_MS;
		const taken = await service.addSample(ID, sample(['.c'], 'shop-2'));
		expect(taken.run?.from).toBe(3);
		await service.saveResult(ID, {
			token: taken.run?.token ?? '',
			holder: 'shop-2',
			css: 'all{}',
			shape: ['div', '.b', '.c'],
			from: 3,
		});
		// A copy that took the lease after the work was done gives it straight back.
		store.rows.get(ID)?.samples.push(new Uint8Array());
		const row = store.rows.get(ID);
		if (row) row.cssSamples = row.samples.length;
		expect((await service.addSample(ID, sample(['.c'], 'shop-3'))).run).toBeNull();
		expect(await service['claim'](ID, 'shop-3')).toBeNull();
		expect(await service['claim']('e'.repeat(64), 'shop-3')).toBeNull();
	});

	it('says an answer is full once it holds the most samples and covers them all', async () => {
		const { service } = setup();
		let run = null;
		for (let index = 0; index < CRITICAL_CSS_MAX_SAMPLES; index += 1) {
			const result = await service.addSample(ID, sample([`.s${index}`], 'shop-1'));
			run = result.run ?? run;
		}
		const shape = Array.from({ length: CRITICAL_CSS_MAX_SAMPLES }, (_, index) => `.s${index}`);
		await service.saveResult(ID, {
			token: run?.token ?? '',
			holder: 'shop-1',
			css: 'a{}',
			shape,
			from: CRITICAL_CSS_MAX_SAMPLES,
		});
		expect((await service.answer(ID))?.full).toBe(true);
		expect((await service.addSample(ID, sample(['.more']))).added).toBe(false);
	});
});

describe('the module', () => {
	it('keeps the answers in MongoDB behind the API', () => {
		const providers = Reflect.getMetadata('providers', CriticalCssModule) as Array<{
			provide?: unknown;
			useClass?: unknown;
		}>;
		expect(providers.find((row) => row.provide === CRITICAL_CSS_STORE)?.useClass).toBe(MongoCriticalCssStore);
	});
});

describe('the internal routes', () => {
	it('answer 404 for an answer the store does not hold, and pass the rest to the service', async () => {
		const service = {
			answer: vi.fn(async (id: string) =>
				id === ID ? { css: 'a{}', shape: [], samples: 1, full: false } : null,
			),
			addSample: vi.fn(async () => ({ added: true, run: null })),
			saveResult: vi.fn(async () => ({ stored: true, next: null })),
		};
		const controller = new CriticalCssController(service as never);
		expect(await controller.answer(ID)).toEqual({ css: 'a{}', shape: [], samples: 1, full: false });
		await expect(controller.answer('f'.repeat(64))).rejects.toBeInstanceOf(NotFoundException);
		expect(await controller.sample(ID, sample(['div']))).toEqual({ added: true, run: null });
		const result = { token: 't', holder: 'h', css: 'a{}', shape: [], from: 1 };
		expect(await controller.result(ID, result)).toEqual({ stored: true, next: null });
		expect(service.saveResult).toHaveBeenCalledWith(ID, result);
	});
});

describe('the shop server key', () => {
	const context = (headers: Record<string, unknown>, ip: string | null = '10.0.0.5') =>
		({ switchToHttp: () => ({ getRequest: () => (ip === null ? { headers } : { headers, ip }) }) }) as never;
	const allowed = { take: vi.fn(async () => ({ allowed: true, remaining: 1, retryAfterMs: 0 })) };

	it('makes the routes not exist without a configured key', async () => {
		const guard = new ShopServerTokenGuard({ shopServer: {} }, allowed);
		await expect(guard.canActivate(context({}))).rejects.toBeInstanceOf(NotFoundException);
	});

	it('lets the right key through, refuses any other, and counts every call per address', async () => {
		const guard = new ShopServerTokenGuard({ shopServer: { token: 'shop-key' } }, allowed);
		await expect(guard.canActivate(context({ authorization: 'Bearer shop-key' }))).resolves.toBe(true);
		await expect(guard.canActivate(context({ authorization: 'Bearer wrong' }))).rejects.toBeInstanceOf(
			UnauthorizedException,
		);
		await expect(guard.canActivate(context({}, null))).rejects.toBeInstanceOf(UnauthorizedException);
		expect(allowed.take).toHaveBeenCalledWith('shop-server:10.0.0.5', 1200, 60_000);
		expect(allowed.take).toHaveBeenCalledWith('shop-server:unknown', 1200, 60_000);
	});

	it('answers 429 past the shared limit', async () => {
		const refused = { take: vi.fn(async () => ({ allowed: false, remaining: 0, retryAfterMs: 1000 })) };
		const guard = new ShopServerTokenGuard({ shopServer: { token: 'shop-key' } }, refused);
		await expect(guard.canActivate(context({ authorization: 'Bearer shop-key' }))).rejects.toMatchObject({
			status: 429,
		});
		await expect(guard.canActivate(context({}))).rejects.toBeInstanceOf(HttpException);
	});

	it('is read from SHOP_SERVER_TOKEN, and absent when blank', () => {
		const key = randomBytes(48).toString('hex');
		expect(loadConfig({ NODE_ENV: 'test', SHOP_SERVER_TOKEN: key }).shopServer.token).toBe(key);
		expect(loadConfig({ NODE_ENV: 'test', SHOP_SERVER_TOKEN: '' }).shopServer).toEqual({});
	});
});
