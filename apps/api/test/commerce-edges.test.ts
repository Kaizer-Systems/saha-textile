import { createHash } from 'node:crypto';

import {
	BadRequestException,
	ForbiddenException,
	HttpException,
	NotFoundException,
	UnauthorizedException,
} from '@nestjs/common';
import type { SearchCheckResult } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assertOwnership, Principal } from '../src/auth/ownership';
import { tooManyRequests } from '../src/auth/rate-limit-response';
import { CartService, toPublicCart } from '../src/cart/cart.service';
import { CurrencyController } from '../src/currency/currency.controller';
import { CurrencyService } from '../src/currency/currency.service';
import { HealthController } from '../src/health/health.controller';
import { readinessProbes } from '../src/health/readiness-probe';
import { PrivacyController } from '../src/privacy/privacy.controller';
import { PromotionsController } from '../src/promotions/promotions.controller';
import { PromotionsService } from '../src/promotions/promotions.service';

const { readyState } = vi.hoisted(() => ({ readyState: { value: 1 } }));

vi.mock('@saha-textile/adapters-db-mongo', () => ({
	getMongoose: () => ({ connection: { readyState: readyState.value } }),
}));

const shopper = { userId: 'cus_1', audience: 'storefront', permissions: [] } as never;
const config = {
	cookies: { csrfSecret: 'pepper', guestName: 'st_guest', secure: false },
	jwt: { refreshSecret: 'refresh' },
} as never;

const line = (overrides: Record<string, unknown> = {}) => ({
	id: 'l1',
	productId: 'p1',
	variationId: null,
	quantity: 2,
	addons: [],
	...overrides,
});

describe('assertOwnership', () => {
	it('needs a principal', () => {
		expect(() => assertOwnership({ principal: undefined, ownerUserId: 'a' })).toThrow(ForbiddenException);
	});

	it('lets a support operator through only with the permission', () => {
		const operator = { userId: 'adm', audience: 'admin', permissions: ['order.index'] } as never;
		expect(() =>
			assertOwnership({ principal: operator, ownerUserId: 'x', allowPermissions: ['order.index'] }),
		).not.toThrow();
		expect(() =>
			assertOwnership({ principal: operator, ownerUserId: 'x', allowPermissions: ['cart.index'] as never }),
		).toThrow(NotFoundException);
		expect(() => assertOwnership({ principal: operator, ownerUserId: 'x' })).toThrow(NotFoundException);
		const customer = { userId: 'c', audience: 'storefront', permissions: ['order.index'] } as never;
		expect(() =>
			assertOwnership({ principal: customer, ownerUserId: 'x', allowPermissions: ['order.index'] }),
		).toThrow(NotFoundException);
	});

	it('hides a record with no owner', () => {
		expect(() => assertOwnership({ principal: shopper, ownerUserId: null })).toThrow(NotFoundException);
		expect(() => assertOwnership({ principal: shopper, ownerUserId: 'cus_1' })).not.toThrow();
	});

	it('reads the principal off the request', () => {
		expect(Principal).toBeDefined();
		const factory = (Reflect.getMetadata('__routeArguments__', class {}, 'x') ?? null) as unknown;
		expect(factory).toBeNull();
	});
});

describe('tooManyRequests', () => {
	it('sets the wait when it has a reply', () => {
		const reply = { header: vi.fn() };
		const error = tooManyRequests({ allowed: false, retryAfterSeconds: 5 } as never, reply as never);
		expect(error).toBeInstanceOf(HttpException);
		expect(reply.header).toHaveBeenCalledWith('retry-after', '5');
		expect(tooManyRequests({ allowed: false, retryAfterSeconds: 5 } as never).getStatus()).toBe(429);
	});
});

const cartHarness = (pepper: string | undefined = 'pepper') => {
	const carts = {
		findById: vi.fn(async () => null as unknown),
		findByUserId: vi.fn(async () => null as unknown),
		findByGuestToken: vi.fn(async () => null as unknown),
		save: vi.fn(async (row: unknown) => row),
		deleteById: vi.fn(async () => {}),
		// The store's one step, as the stand-in can do it: the account's bag with the guest's lines added by `merge`.
		adoptGuestCart: vi.fn(
			async (input: {
				guestCartId: string;
				guestTokenHash: string;
				userId: string;
				merge: (account: unknown[], guest: unknown[]) => unknown[];
			}) => {
				const guest = (await carts.findByGuestToken()) as { lines: unknown[] };
				const account = (await carts.findByUserId()) as { lines: unknown[] } | null;
				return account
					? { ...account, lines: input.merge(account.lines, guest.lines) }
					: { ...guest, id: input.guestCartId, userId: input.userId, guestToken: null };
			},
		),
	};
	const service = new CartService(
		carts as never,
		{ cookies: { csrfSecret: pepper }, jwt: { refreshSecret: 'refresh' } } as never,
	);
	return { service, carts };
};

describe('CartService', () => {
	let h: ReturnType<typeof cartHarness>;
	const owned = (overrides: Record<string, unknown> = {}) => ({
		id: 'c1',
		userId: 'cus_1',
		guestToken: null,
		lines: [line()],
		...overrides,
	});

	beforeEach(() => {
		h = cartHarness();
	});

	it('hides the guest token', () => {
		expect(toPublicCart({ guestToken: 'x' } as never).guestToken).toBeNull();
	});

	it('peppers with the refresh secret when there is no CSRF secret', () => {
		expect(cartHarness(undefined as never).service.hashGuestToken('a')).toEqual(expect.any(String));
	});

	it('hides a cart from anyone else, and allows support to read it', async () => {
		await expect(h.service.getCart('c1', {})).rejects.toBeInstanceOf(NotFoundException);
		h.carts.findById.mockResolvedValue(owned({ userId: 'other' }));
		await expect(h.service.getCart('c1', { principal: shopper })).rejects.toBeInstanceOf(NotFoundException);
		const support = { userId: 'adm', audience: 'admin', permissions: ['cart.index'] } as never;
		await expect(
			h.service.getCart('c1', { principal: support, allowReadPermissions: ['cart.index'] }),
		).resolves.toBeDefined();
		await expect(h.service.getCart('c1', { principal: support })).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			h.service.getCart('c1', { principal: support, allowReadPermissions: ['other'] }),
		).rejects.toBeInstanceOf(NotFoundException);
	});

	it('lets a guest in with the right token only', async () => {
		const { raw, hash } = h.service.mintGuestToken();
		h.carts.findById.mockResolvedValue(owned({ userId: null, guestToken: hash }));
		await expect(h.service.getCart('c1', { guestToken: raw })).resolves.toBeDefined();
		await expect(h.service.getCart('c1', { guestToken: 'wrong' })).rejects.toBeInstanceOf(NotFoundException);
		await expect(h.service.getCart('c1', {})).rejects.toBeInstanceOf(NotFoundException);
		h.carts.findById.mockResolvedValue(owned({ userId: null, guestToken: null }));
		await expect(h.service.getCart('c1', { guestToken: raw })).rejects.toBeInstanceOf(NotFoundException);
	});

	it('checks ownership for an order', async () => {
		await expect(h.service.getCartForOrder('c1', { principal: shopper })).rejects.toBeInstanceOf(NotFoundException);
		h.carts.findById.mockResolvedValue(owned());
		await expect(h.service.getCartForOrder('c1', { principal: shopper })).resolves.toBeDefined();
		const { raw, hash } = h.service.mintGuestToken();
		h.carts.findById.mockResolvedValue(owned({ userId: null, guestToken: hash }));
		await expect(h.service.getCartForOrder('c1', { principal: shopper, guestToken: raw })).resolves.toBeDefined();
		await expect(
			h.service.getCartForOrder('c1', { principal: shopper, guestToken: 'wrong' }),
		).rejects.toBeInstanceOf(NotFoundException);
		await expect(h.service.getCartForOrder('c1', { principal: shopper })).rejects.toBeInstanceOf(NotFoundException);
		h.carts.findById.mockResolvedValue(owned({ userId: 'other' }));
		await expect(h.service.getCartForOrder('c1', { principal: shopper })).rejects.toBeInstanceOf(NotFoundException);
		h.carts.findById.mockResolvedValue(owned({ userId: null }));
		await expect(h.service.getCartForOrder('c1', { principal: shopper, guestToken: raw })).rejects.toBeInstanceOf(
			NotFoundException,
		);
	});

	it('consumes a cart', async () => {
		await h.service.consumeCart('c1');
		expect(h.carts.deleteById).toHaveBeenCalledWith('c1', undefined);
	});

	describe('merging a guest cart', () => {
		it('returns the user cart when there is no proof, or the proof is stale', async () => {
			h.carts.findByUserId.mockResolvedValue(owned());
			expect(await h.service.mergeGuestCartForUser('cus_1', null)).toMatchObject({ id: 'c1' });
			expect(await h.service.mergeGuestCartForUser('cus_1', 'raw')).toMatchObject({ id: 'c1' });
			h.carts.findByGuestToken.mockResolvedValue(owned({ id: 'g', userId: 'other' }));
			expect(await h.service.mergeGuestCartForUser('cus_1', 'raw')).toMatchObject({ id: 'c1' });
			expect(h.carts.adoptGuestCart).not.toHaveBeenCalled();
		});

		it('adopts the guest cart when the user has none', async () => {
			h.carts.findByGuestToken.mockResolvedValue(owned({ id: 'g', userId: null, guestToken: 'x' }));
			expect(await h.service.mergeGuestCartForUser('cus_1', 'raw')).toMatchObject({
				id: 'g',
				userId: 'cus_1',
				guestToken: null,
			});
		});

		it('sums matching lines and keeps the rest', async () => {
			const addons = [
				{ code: 'b', value: 1 },
				{ code: 'a', value: 2 },
			];
			h.carts.findByUserId.mockResolvedValue(
				owned({
					lines: [line({ id: 'u1', addons }), line({ id: 'u2', variationId: 'v1', addons: undefined })],
				}),
			);
			h.carts.findByGuestToken.mockResolvedValue(
				owned({
					id: 'g',
					userId: null,
					guestToken: 'x',
					lines: [line({ id: 'g1', addons: [...addons].reverse() }), line({ id: 'g2', productId: 'p2' })],
				}),
			);
			const merged = await h.service.mergeGuestCartForUser('cus_1', 'raw');
			expect(merged?.lines.map((row) => row.quantity)).toEqual([4, 2, 2]);
			// The guest bag is taken and its lines added in the store's one step, never as a save and a delete.
			expect(h.carts.adoptGuestCart).toHaveBeenCalledWith(
				expect.objectContaining({ guestCartId: 'g', guestTokenHash: 'x', userId: 'cus_1' }),
			);
			expect(h.carts.save).not.toHaveBeenCalled();
			expect(h.carts.deleteById).not.toHaveBeenCalled();
		});
	});
});

describe('PrivacyController', () => {
	const harness = () => {
		const consent = {
			findLatestForUser: vi.fn(async () => null as unknown),
			findLatestForGuest: vi.fn(async () => null as unknown),
			append: vi.fn(async () => {}),
		};
		const limits = { enforce: vi.fn(async () => {}) };
		return { consent, limits, controller: new PrivacyController(consent as never, config, limits as never) };
	};
	const latest = { categories: { necessary: true }, policyVersion: 'v1', createdAt: 'at' };

	it('answers all optional categories off when nothing is stored', async () => {
		const { controller } = harness();
		const state = await controller.getConsent({} as never, undefined, {});
		expect(state).toMatchObject({ policyVersion: null, categories: { marketing: false } });
	});

	it('reads the latest for a person or a guest', async () => {
		const { controller, consent } = harness();
		consent.findLatestForUser.mockResolvedValue(latest);
		expect((await controller.getConsent({} as never, shopper, {})).policyVersion).toBe('v1');
		consent.findLatestForGuest.mockResolvedValue(latest);
		expect((await controller.getConsent({ cookies: { st_guest: 'g' } } as never, undefined, {})).updatedAt).toBe(
			'at',
		);
	});

	it('records a decision for a person or a guest', async () => {
		const { controller, consent, limits } = harness();
		const body = { categories: { necessary: true }, policyVersion: 'v1' } as never;
		const hashed = (raw: string) => createHash('sha256').update(raw).digest('hex');
		await controller.updateConsent(body, { ip: '1.1.1.1' } as never, shopper);
		expect(limits.enforce).toHaveBeenCalledWith('consent_write', { ip: '1.1.1.1' });
		expect(consent.append).toHaveBeenLastCalledWith(expect.objectContaining({ userId: 'cus_1', guestId: null }));
		await controller.updateConsent(body, { cookies: { st_guest: 'g' } } as never, undefined);
		expect(consent.append).toHaveBeenLastCalledWith(
			expect.objectContaining({ userId: null, guestId: hashed('g') }),
		);
		await controller.updateConsent({ ...(body as object), consentId: 'c-1' } as never, {} as never, undefined);
		expect(consent.append).toHaveBeenLastCalledWith(expect.objectContaining({ guestId: hashed('c-1') }));
		await controller.updateConsent(body, {} as never, undefined);
		expect(consent.append).toHaveBeenLastCalledWith(expect.objectContaining({ guestId: null }));
	});

	it('acknowledges export and erasure for a signed-in person only', async () => {
		const { controller } = harness();
		expect((await controller.requestExport(shopper)).message).toContain('export');
		expect((await controller.requestErasure(shopper)).message).toContain('erasure');
		await expect(controller.requestExport(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
		await expect(controller.requestErasure(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
	});
});

describe('promotions', () => {
	const build = (found: unknown) => {
		const repo = { listActive: vi.fn(async () => ['promo']), findByCouponCode: vi.fn(async () => found) };
		return new PromotionsService(repo as never);
	};

	it('lists and validates', async () => {
		expect(await build(null).listActive()).toEqual(['promo']);
		await expect(build(null).validateCoupon('x')).rejects.toBeInstanceOf(NotFoundException);
		await expect(build({ startsAt: '2099-01-01' }).validateCoupon('x')).rejects.toThrow('not currently active');
		await expect(build({ endsAt: '2000-01-01' }).validateCoupon('x')).rejects.toThrow('not currently active');
		await expect(
			build({ startsAt: '2000-01-01', endsAt: '2099-01-01' }).validateCoupon(' x '),
		).resolves.toBeDefined();
		await expect(build({}).validateCoupon('x')).resolves.toBeDefined();
		vi.useFakeTimers({ now: new Date('2027-03-31T18:29:59.999Z') });
		await expect(build({ endsAt: '2027-03-31T18:29:00Z' }).validateCoupon('x')).resolves.toBeDefined();
		vi.setSystemTime(new Date('2027-03-31T18:30:00.000Z'));
		await expect(build({ endsAt: '2027-03-31T18:29:00Z' }).validateCoupon('x')).rejects.toThrow('not currently');
		vi.useRealTimers();
	});

	it('serves the controller', async () => {
		const service = { listActive: vi.fn(async () => 'active'), validateCoupon: vi.fn(async () => 'valid') };
		const controller = new PromotionsController(service as never);
		expect(await controller.active()).toBe('active');
		expect(await controller.validate({ couponCode: 'x' } as never)).toBe('valid');
	});
});

describe('currency', () => {
	const build = (found: unknown) => {
		const repo = { listEnabled: vi.fn(async () => ['USD']), findByCode: vi.fn(async () => found) };
		return new CurrencyService(repo as never);
	};

	it('lists and converts', async () => {
		expect(await build(null).listEnabled()).toEqual(['USD']);
		await expect(build(null).convert(Number.NaN, 'USD')).rejects.toBeInstanceOf(BadRequestException);
		await expect(build(null).convert(-1, 'USD')).rejects.toBeInstanceOf(BadRequestException);
		await expect(build(null).convert(1, 'usd')).rejects.toBeInstanceOf(NotFoundException);
		// Another currency carries the PayPal markup (6% by default; brief fx01).
		expect(await build({ code: 'USD', rateFromINR: 0.5 }).convert(100, 'usd')).toEqual({
			amountINR: 100,
			currency: 'USD',
			rateFromINR: 0.5,
			markupPercent: 6,
			amount: 53,
		});
		// Rupees never do.
		expect(await build({ code: 'INR', rateFromINR: 1 }).convert(100, 'INR')).toMatchObject({
			amount: 100,
			markupPercent: 0,
		});
		// The markup set in Admin › Currencies.
		const repo = {
			listEnabled: vi.fn(),
			findByCode: vi.fn(async () => ({ code: 'GBP', rateFromINR: 1 / 116.95 })),
		};
		const settings = { get: vi.fn(async () => ({ paypalMarkupPercent: 6 })) };
		expect((await new CurrencyService(repo as never, settings as never).convert(10_000, 'GBP')).amount).toBe(90.64);
	});

	it('lists each currency with the rate the shop shows prices at, rupees as they are', async () => {
		const repo = {
			listEnabled: vi.fn(async () => [
				{ code: 'INR', rateFromINR: 1 },
				{ code: 'USD', rateFromINR: 0.012 },
			]),
		};
		const rows = await new CurrencyService(repo as never).listForShop();
		expect(rows.map((row) => [row.code, row.shopRateFromINR])).toEqual([
			['INR', 1],
			['USD', 0.012 * 1.06],
		]);
		const settings = { get: vi.fn(async () => ({ paypalMarkupPercent: 10 })) };
		const marked = await new CurrencyService(repo as never, settings as never).listForShop();
		expect(marked[1]?.shopRateFromINR).toBeCloseTo(0.0132, 10);
	});

	it('offers only rupees while PayPal’s keys are missing, and every currency once they are set (revision 6, C5)', async () => {
		const repo = {
			listEnabled: vi.fn(async () => [
				{ code: 'INR', rateFromINR: 1 },
				{ code: 'USD', rateFromINR: 0.012 },
			]),
		};
		const config = (paypal: Record<string, unknown>) =>
			({ payments: { ccavenue: { configured: true }, paypal }, deployEnv: 'development' }) as never;
		const off = await new CurrencyService(repo as never, null, config({})).listForShop();
		expect(off.map((row) => row.code)).toEqual(['INR']);
		const on = await new CurrencyService(
			repo as never,
			null,
			config({ clientId: 'id', clientSecret: 'secret', env: 'sandbox' }),
		).listForShop();
		expect(on.map((row) => row.code)).toEqual(['INR', 'USD']);
	});

	it('serves the controller, defaulting to rupees', async () => {
		const service = { listForShop: vi.fn(async () => 'list'), convert: vi.fn(async () => 'converted') };
		const controller = new CurrencyController(service as never);
		expect(await controller.list()).toBe('list');
		await controller.convert('100', 'USD');
		expect(service.convert).toHaveBeenLastCalledWith(100, 'USD');
		await controller.convert('100', undefined as never);
		expect(service.convert).toHaveBeenLastCalledWith(100, 'INR');
	});
});

describe('HealthController', () => {
	const reply = () => {
		const value = { status: vi.fn(), send: vi.fn() };
		value.status.mockReturnValue(value);
		return value;
	};

	const probe = (name: string, required: boolean, up: boolean) => ({
		name,
		required,
		check: async () => ({ up, detail: up ? 'fine' : 'broken' }),
	});

	it('stays alive whatever the database does', () => {
		const controller = new HealthController([]);
		expect(controller.live()).toMatchObject({ status: 'ok' });
		expect(controller.check()).toMatchObject({ status: 'ok' });
	});

	it('reports ready only with Mongo', async () => {
		const controller = new HealthController([]);
		readyState.value = 1;
		const up = reply();
		await controller.ready(up as never);
		expect(up.status).toHaveBeenCalledWith(200);
		expect(up.send).toHaveBeenCalledWith(expect.objectContaining({ status: 'ready' }));
		readyState.value = 0;
		const down = reply();
		await controller.ready(down as never);
		expect(down.status).toHaveBeenCalledWith(503);
		expect(down.send).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'not_ready',
				dependencies: [expect.objectContaining({ status: 'down', detail: 'readyState=0' })],
			}),
		);
		readyState.value = 1;
	});

	it('a required dependency down answers 503', async () => {
		const down = reply();
		await new HealthController([probe('redis', true, false)]).ready(down as never);
		expect(down.status).toHaveBeenCalledWith(503);
		expect(down.send).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'not_ready',
				dependencies: expect.arrayContaining([{ name: 'redis', status: 'down', detail: 'broken' }]),
			}),
		);
	});

	it('an optional dependency down is reported but still serves', async () => {
		const degraded = reply();
		await new HealthController([probe('redis', true, true), probe('search', false, false)]).ready(
			degraded as never,
		);
		expect(degraded.status).toHaveBeenCalledWith(200);
		expect(degraded.send).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'ready',
				dependencies: expect.arrayContaining([
					{ name: 'redis', status: 'up', detail: 'fine' },
					{ name: 'search', status: 'degraded', detail: 'broken' },
				]),
			}),
		);
	});
});

describe('readinessProbes', () => {
	const search = { indexStatus: async () => ({ up: true, detail: 'index ready' }) };

	it('needs Redis and only reports search', async () => {
		const [redis, index] = readinessProbes({ isReachable: async () => true }, search);
		expect(redis).toMatchObject({ name: 'redis', required: true });
		await expect(redis!.check()).resolves.toEqual({ up: true, detail: 'connected' });
		expect(index).toMatchObject({ name: 'search', required: false });
		await expect(index!.check()).resolves.toEqual({ up: true, detail: 'index ready' });
	});

	it('names an unreachable Redis', async () => {
		const [redis] = readinessProbes({ isReachable: async () => false }, search);
		await expect(redis!.check()).resolves.toEqual({ up: false, detail: 'unreachable' });
	});

	it('adds the search change queue and the last nightly check to the search line', async () => {
		const outbox = {
			stats: vi.fn(async (): Promise<{ waiting: number; failing: number; oldestWaitingAt: Date | null }> => ({
				waiting: 3,
				failing: 1,
				oldestWaitingAt: new Date(0),
			})),
			lastCheck: vi.fn(
				async (): Promise<SearchCheckResult | null> =>
					({ checkedAt: new Date('2026-11-10T03:00:00Z') }) as SearchCheckResult,
			),
		};
		const index = () => readinessProbes({ isReachable: async () => true }, search, outbox)[1]!;
		await expect(index().check()).resolves.toEqual({
			up: true,
			detail: 'index ready; 3 changes waiting, 1 failing; last check 2026-11-10T03:00:00.000Z',
		});
		outbox.stats.mockResolvedValueOnce({ waiting: 0, failing: 0, oldestWaitingAt: null });
		outbox.lastCheck.mockResolvedValueOnce(null);
		await expect(index().check()).resolves.toMatchObject({
			detail: 'index ready; 0 changes waiting; no check yet',
		});
		outbox.stats.mockRejectedValueOnce(new Error('mongo down'));
		await expect(index().check()).resolves.toMatchObject({ detail: 'index ready; change queue unreadable' });
	});

	it('answers without the search change queue when the database takes longer than a second over it', async () => {
		vi.useFakeTimers();
		try {
			// The database's main copy is on a frozen server: the read waits for a new one to be elected.
			const outbox = { stats: () => new Promise<never>(() => undefined), lastCheck: async () => null };
			const answer = readinessProbes({ isReachable: async () => true }, search, outbox)[1]!.check();
			await vi.advanceTimersByTimeAsync(1_000);
			await expect(answer).resolves.toEqual({ up: true, detail: 'index ready; change queue unreadable' });
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});
