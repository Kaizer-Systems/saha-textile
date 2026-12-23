import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { OrderRoutingService } from '../src/routing/order-routing.service';

describe('order routing settings (accounts brief M2; Order to Invoice brief, approved 22 Dec 2026)', () => {
	it('reads "Decide automatically" by default, an old "suggest" as a manager deciding, and saves only over the copy read', async () => {
		const store = new Map<string, unknown>();
		const service = new OrderRoutingService({
			get: async (key: string) => store.get(key) ?? null,
			set: async (key: string, value: unknown) => void store.set(key, value),
		} as never);
		expect(await service.get()).toEqual({ mode: 'auto', updatedAt: null, updatedBy: null });
		store.set('orders.routing', {
			mode: 'suggest',
			split: 'under_limit',
			splitLimitINR: 500,
			nearestBy: 'pin_distance',
		});
		expect(await service.get()).toEqual({ mode: 'manual', updatedAt: null, updatedBy: null });
		const saved = await service.save({ mode: 'auto_no_split', expectedUpdatedAt: null }, 'adm_owner');
		expect(saved).toMatchObject({ mode: 'auto_no_split', updatedBy: 'adm_owner' });
		expect(store.get('orders.routing')).not.toHaveProperty('split');
		await expect(service.save({ mode: 'manual', expectedUpdatedAt: null }, null)).rejects.toBeInstanceOf(
			ConflictException,
		);
	});
});
