import { ConflictException } from '@nestjs/common';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { BusinessesService } from '../src/orders-setup/businesses.service';
import { StorefrontProfileController } from '../src/storefront/storefront-profile.controller';
import { plainSteps } from './plain-steps';

/**
 * Copy check 9 (brief "Refunds, fees and draft entries" §5, owner C1, 19 Dec 2026): an order keeps its buyer's name as
 * it was when placed (documents keep the name as issued), and its search words copy it. Renaming a business or a
 * customer adds the new name to their orders' search words, so the orders list finds them by either name.
 */

const write = {
	legalName: 'Basak Textiles Pvt Ltd',
	tradeName: 'Basak',
	businessType: 'privateLimited' as const,
	gstin: '19AAPFU0939F1ZV',
	pan: null,
	stateCode: '19',
	registeredAddress: { line: '1 Road', city: 'Kolkata', pin: '700001' },
	contacts: [{ name: 'Rina', email: null, mobile: null, isAccounts: true }],
	sellsToUs: false,
	customer: { zoneId: 'zone_w', creditLimitINR: 100000, creditDays: 30 },
	notes: null,
	active: true,
};

async function businesses(options: { orders?: boolean; stale?: boolean } = {}) {
	const steps: string[] = [];
	const saved: Array<Record<string, unknown>> = [];
	const orders = {
		addBuyerSearchName: vi.fn(async (_buyer: unknown, _name: string, context?: unknown) => {
			steps.push(`orders ${context ? 'in transaction' : 'alone'}`);
		}),
	};
	const service = new BusinessesService(
		{
			save: async (business: Record<string, unknown>, revision: number | null, context?: unknown) => {
				if (options.stale && revision !== null)
					throw new StaleRevisionError('business', String(business['id']));
				steps.push(`business ${context ? 'in transaction' : 'alone'}`);
				const next = { ...business, revision: (revision ?? -1) + 1 };
				saved.push(next);
				return next;
			},
			findById: async () => saved.at(-1) ?? null,
		} as never,
		{} as never,
		{
			findById: async () => ({ id: 'zone_w', code: 'W', name: 'Wholesale', status: 'live' }),
			hold: async () => true,
		} as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({ tx: 1 }) } as never,
		{} as never,
		null,
		null,
		options.orders === false ? null : (orders as never),
	);
	const created = await service.create(write as never, 'adm', true, true);
	steps.length = 0;
	return { service, created, orders, steps };
}

describe('renaming a business (copy check 9)', () => {
	it('adds the new legal name to its orders’ search words, in the rename’s own transaction', async () => {
		const h = await businesses();
		const renamed = await h.service.update(
			h.created.id,
			{ ...write, legalName: 'Basak Silk House Pvt Ltd', revision: 0 } as never,
			'adm',
			true,
			true,
		);
		expect(renamed.legalName).toBe('Basak Silk House Pvt Ltd');
		expect(h.orders.addBuyerSearchName).toHaveBeenCalledWith(
			{ businessId: h.created.id },
			'Basak Silk House Pvt Ltd',
			{ tx: 1 },
		);
		expect(h.steps).toEqual(['business in transaction', 'orders in transaction']);
	});

	it('leaves the orders alone when the legal name stays', async () => {
		const h = await businesses();
		await h.service.update(
			h.created.id,
			{ ...write, tradeName: 'Basak Silk', revision: 0 } as never,
			'adm',
			true,
			true,
		);
		expect(h.orders.addBuyerSearchName).not.toHaveBeenCalled();
		// Its own save and its line in the edit log are one transaction all the same.
		expect(h.steps).toEqual(['business in transaction']);
	});

	it('still says someone saved first, and renames without the orders where none are wired', async () => {
		const stale = await businesses({ stale: true });
		await expect(
			stale.service.update(
				stale.created.id,
				{ ...write, legalName: 'X Pvt Ltd', revision: 0 } as never,
				'adm',
				true,
				true,
			),
		).rejects.toBeInstanceOf(ConflictException);
		expect(stale.orders.addBuyerSearchName).not.toHaveBeenCalled();
		const bare = await businesses({ orders: false });
		const renamed = await bare.service.update(
			bare.created.id,
			{ ...write, legalName: 'Y Pvt Ltd', revision: 0 } as never,
			'adm',
			true,
			true,
		);
		expect(renamed.legalName).toBe('Y Pvt Ltd');
	});
});

describe('renaming a customer (copy check 9)', () => {
	const customer = { id: 'cus_1', displayName: 'Ananya Sen', status: 'active' };

	function admin(withOrders = true) {
		const customers = {
			findById: vi.fn(async () => customer),
			findByEmail: vi.fn(async () => null),
			update: vi.fn(async (_id: string, patch: Record<string, unknown>) => ({ ...customer, ...patch })),
		};
		const orders = { addBuyerSearchName: vi.fn(async () => undefined) };
		const service = new AdminCustomersService(
			customers as never,
			{} as never,
			{} as never,
			plainSteps,
			new LibphonenumberPhoneCodes(),
			withOrders ? (orders as never) : null,
		);
		return { service, orders };
	}

	it('adds the new name to the customer’s orders when staff rename them', async () => {
		const h = admin();
		await h.service.update('cus_1', { displayName: '  Ananya Das ' } as never, 'adm_1');
		expect(h.orders.addBuyerSearchName).toHaveBeenCalledWith({ customerId: 'cus_1' }, 'Ananya Das', undefined);
	});

	it('leaves the orders alone for a change that keeps the name, or without the orders', async () => {
		const h = admin();
		await h.service.update('cus_1', { status: 'active' } as never, 'adm_1');
		expect(h.orders.addBuyerSearchName).not.toHaveBeenCalled();
		await expect(
			admin(false).service.update('cus_1', { displayName: 'Ananya Das' } as never, 'adm_1'),
		).resolves.toMatchObject({
			displayName: 'Ananya Das',
		});
	});

	it('adds the new name to the customer’s orders when they rename themselves in the shop', async () => {
		const customers = { update: vi.fn(async (_id: string, patch: object) => ({ ...customer, ...patch })) };
		const orders = { addBuyerSearchName: vi.fn(async () => undefined) };
		const profile = new StorefrontProfileController(customers as never, orders as never);
		await profile.update({ displayName: ' Ananya Das ' }, { userId: 'cus_1' } as never);
		expect(orders.addBuyerSearchName).toHaveBeenCalledWith({ customerId: 'cus_1' }, 'Ananya Das', {});
		const bare = new StorefrontProfileController(customers as never);
		await expect(bare.update({ displayName: 'Ananya' }, { userId: 'cus_1' } as never)).resolves.toMatchObject({
			displayName: 'Ananya',
		});
	});
});
