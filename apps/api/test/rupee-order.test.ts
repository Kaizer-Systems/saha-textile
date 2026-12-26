import { CouponUsedUpError, type OrderPaymentRepository } from '@saha-textile/core-domain';
import type { Order } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { RupeeOrderController } from '../src/admin-orders/rupee-order.controller';
import { RupeeOrderService } from '../src/admin-orders/rupee-order.service';

/** The parts of "Switch to ₹" that need no database; the rest is `rupee-order-replica-set.test.ts`. */
const order = (over: Partial<Order> = {}): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2612-000001',
		userId: null,
		currency: 'GBP',
		channel: 'admin',
		status: 'awaiting_payment',
		lines: [{ sku: 'KS-1', title: { en: 'Saree' }, quantity: 1, unitPriceINR: 900, lineTotalINR: 900 }],
		subtotalINR: 900,
		totalINR: 900,
		promotionsApplied: [],
		coupons: [],
		history: [],
		...over,
	}) as unknown as Order;

function harness(
	first = order(),
	over: {
		recordUse?: () => Promise<boolean>;
		cancel?: () => Promise<void>;
		gatewayDown?: boolean;
		requests?: Array<{ id: string; status: string }>;
	} = {},
) {
	const away = async () => {
		throw new Error('The gateway does not answer');
	};
	const links = { check: vi.fn(away), stopAtGateway: vi.fn(over.gatewayDown ? away : async () => undefined) };
	const saved: Order[] = [];
	const steps = {
		get: async () => first,
		detail: vi.fn(async (id: string) => ({ order: { id } })),
		changeStatus: vi.fn(async (...asked: Parameters<AdminOrdersService['changeStatus']>) => {
			await over.cancel?.();
			await asked[6]?.madeAgain?.(first, {} as never);
			return {} as never;
		}),
	};
	const service = new RupeeOrderService(
		{
			findByIdempotencyKey: async () => saved[0] ?? null,
			create: async (made: Order) => {
				saved.push(made);
				return made;
			},
		} as never,
		{ listByOrder: async () => [] } as Pick<OrderPaymentRepository, 'listByOrder'>,
		{
			listByOrder: async () => over.requests ?? (over.gatewayDown ? [{ id: 'req_1', status: 'active' }] : []),
		} as never,
		{ recordUse: over.recordUse ?? (async () => true), releaseUse: async () => true },
		{ orderNumber: async () => 'ST-2612-000002', skipOrderNumber: async () => undefined },
		{ reserve: async () => undefined, keepAgain: async (made: Order) => made } as never,
		steps as never,
		links as never,
	);
	return { service, steps, saved, links };
}

const refusal = async (work: Promise<unknown>) =>
	work.then(
		() => null,
		(error: { getResponse: () => { issues: Array<{ code: string }> } }) => error.getResponse().issues[0]?.code,
	);

describe('Switch to ₹ on an unpaid order', () => {
	it('makes an order that names no customer, address or place yet', async () => {
		const { service, saved } = harness();
		await service.switch('ord_1', { revision: 0 }, { id: null, name: null });
		expect(saved[0]).toMatchObject({ currency: 'INR', totalPaid: 900, shipsFromLocationId: null, zone: null });
		for (const left of ['buyer', 'addresses', 'locale']) expect(saved[0]).not.toHaveProperty(left);
	});

	it("says so when its coupon's last use has gone to another order", async () => {
		const spent = order({ coupons: [{ couponId: 'cpn_1', code: 'WELCOME' }] as never });
		const { service, saved } = harness(spent, {
			recordUse: async () => {
				saved.length = 0;
				throw new CouponUsedUpError('cpn_1');
			},
		});
		expect(await refusal(service.switch('ord_1', { revision: 0 }, { id: 'adm_1', name: null }))).toBe(
			'coupon_used_up',
		);
	});

	it('goes on when the gateway of its open link does not answer: a late payment goes back in full', async () => {
		const { service, saved, links } = harness(order(), { gatewayDown: true });
		await service.switch('ord_1', { revision: 0 }, { id: 'adm_1', name: null });
		expect(saved).toHaveLength(1);
		expect(links.check).toHaveBeenCalledOnce();
		expect(links.stopAtGateway).toHaveBeenCalledOnce();
	});

	it('asks the gateway about a link still being made, and not about one that is over', async () => {
		const requests = [
			{ id: 'req_over', status: 'cancelled' },
			{ id: 'req_making', status: 'making' },
		];
		const { service, saved, links } = harness(order(), { requests });
		await service.switch('ord_1', { revision: 0 }, { id: 'adm_1', name: null });
		expect(links.check.mock.calls.map((asked: unknown[]) => asked[1])).toEqual(['req_making']);
		expect(saved).toHaveLength(1);
	});

	it('passes on what stopped the cancel', async () => {
		const { service } = harness(order(), {
			cancel: async () => {
				throw new Error('The database is away');
			},
		});
		await expect(service.switch('ord_1', { revision: 0 }, { id: 'adm_1', name: null })).rejects.toThrow(
			'The database is away',
		);
	});

	it('its route acts as the person signed in, where they work', async () => {
		const asked = vi.fn(async () => ({ order: { id: 'ord_2' } }));
		const route = new RupeeOrderController({ switch: asked } as never);
		const act = { every: false, ids: ['loc_1'] };
		await route.switchToRupees('ord_1', { revision: 3 }, { userId: 'adm_1', reach: { act } } as never);
		expect(asked).toHaveBeenLastCalledWith('ord_1', { revision: 3 }, { id: 'adm_1', name: null, act });
		await route.switchToRupees('ord_1', { revision: 3 });
		expect(asked).toHaveBeenLastCalledWith('ord_1', { revision: 3 }, { id: null, name: null });
	});
});
