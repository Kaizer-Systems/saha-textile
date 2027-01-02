import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { adminLineConfig } from '../src/admin-orders/admin-line-snapshot';
import { AdminOrdersController } from '../src/admin-orders/admin-orders.controller';
import { BusinessAddressesService } from '../src/admin-orders/business-addresses.service';
import { refusalsInWords } from './refusals-in-words';
import { plainSteps } from './plain-steps';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/** An instance holding only the parts this test reads. */
const withParts = <T extends object>(type: { prototype: T }, parts: object): T =>
	Object.assign(Object.create(type.prototype), parts) as T;

describe('admin orders: the last small cases', () => {
	it('keeps an option without a group under its code', () => {
		const kept = adminLineConfig({
			options: [{ code: 'fall', group: '', value: 'Yes', listedPriceINR: 0, priceINR: 0 }],
			measurements: [],
		} as never);
		expect(kept.attributes).toEqual({ fall: 'Yes' });
	});

	it('refuses to remove an address the business does not have', async () => {
		const service = new BusinessAddressesService(
			{
				findById: async () => ({ id: 'biz_1', revision: 1, addresses: [{ id: 'adr_home', isDefault: true }] }),
				save: vi.fn(),
			} as never,
			{} as never,
			plainSteps,
		);
		await expect(service.remove('biz_1', 'adr_none', 1)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('reads a person’s saved addresses for the checkout as well as a business’s', async () => {
		const buyerAddresses = vi.fn(async () => []);
		const controller = withParts(AdminOrdersController, {
			checkout: { buyerAddresses },
		});
		await controller.buyerAddresses({ kind: 'person', id: 'cus_1' } as never);
		await controller.buyerAddresses({ kind: 'business', id: 'biz_1' } as never);
		expect(buyerAddresses.mock.calls).toEqual([
			[{ kind: 'person', customerId: 'cus_1' }],
			[{ kind: 'business', businessId: 'biz_1' }],
		]);
	});

	it('asks for the customers a form has saved by their ids, and for the others by what is typed', async () => {
		const checkout = { customerNames: vi.fn(async () => []), searchCustomers: vi.fn(async () => []) };
		const controller = withParts(AdminOrdersController, { checkout });
		await controller.searchCustomers({ ids: ['cus_1', 'cus_2'] });
		expect(checkout.customerNames).toHaveBeenCalledExactlyOnceWith(['cus_1', 'cus_2']);
		expect(checkout.searchCustomers).not.toHaveBeenCalled();
		await controller.searchCustomers({ q: 'asha', limit: 5 });
		expect(checkout.searchCustomers).toHaveBeenCalledExactlyOnceWith('asha', 5);
		expect(checkout.customerNames).toHaveBeenCalledOnce();
	});
});
