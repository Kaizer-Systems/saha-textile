import { ConflictException } from '@nestjs/common';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { NO_PAPERS_BY_HAND } from '../src/infra/steps-by-hand';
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
		moveBuyerContact: vi.fn(async () => undefined),
	};
	const append = vi.fn(async (_line: { action: string; diffs: { field: string }[]; metadata: object }) => undefined);
	const details = { keepParty: vi.fn(NO_PAPERS_BY_HAND.keepParty) };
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
		{ append } as never,
		null,
		options.orders === false ? null : (orders as never),
		null,
		null,
		null,
		null,
		null,
		null,
		undefined,
		details,
	);
	const created = await service.create(write as never, 'adm', true, true);
	steps.length = 0;
	return { service, created, orders, steps, append, details };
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

	it('sends the messages about its orders under way to the contact it has now', async () => {
		const h = await businesses();
		const mobile = { countryCallingCode: '91', number: '9830012345' };
		const contacts = [{ name: 'Rina', email: 'rina@example.com', mobile, isAccounts: true }];
		await h.service.update(h.created.id, { ...write, contacts, revision: 0 } as never, 'adm', true, true);
		expect(h.orders.moveBuyerContact).toHaveBeenCalledWith(
			h.created.id,
			expect.objectContaining({ email: null, mobile: null }),
			expect.objectContaining({ email: 'rina@example.com', mobile }),
			{ tx: 1 },
		);
	});

	it('keeps the details its papers carry, and says in the edit log which kind of change it was', async () => {
		const h = await businesses();
		const { registeredAddress: address } = write;
		const row = {
			...{ id: 'dtl_1', from: null, recordedAt: '2026-04-01T05:00:00.000Z', recordedBy: null },
			...{ kind: 'first' as const, reason: null, legalName: write.legalName, gstin: null, pan: null },
			...{ stateCode: '19', address },
		};
		h.details.keepParty.mockResolvedValueOnce({ rows: [row], said: { change: 'day', took: ['ORD-1'] } } as never);
		const change = { kind: 'day', on: '2026-12-01', take: ['ord_1'] };
		const typed = { ...write, legalName: 'Basak Silk House Pvt Ltd', change, revision: 0 };
		expect((await h.service.update(h.created.id, typed as never, 'adm', true, true)).details).toEqual([row]);
		expect(h.details.keepParty).toHaveBeenCalledWith(
			expect.objectContaining({
				subject: { kind: 'business', id: h.created.id },
				was: expect.objectContaining({ legalName: 'Basak Textiles Pvt Ltd' }),
				is: expect.objectContaining({ legalName: 'Basak Silk House Pvt Ltd' }),
				madeAt: h.created.updatedAt,
				change,
				by: 'adm',
			}),
			{ tx: 1 },
		);
		const line = h.append.mock.calls.at(-1)?.[0];
		expect(line?.metadata).toMatchObject({ change: 'day', took: ['ORD-1'] });
		// The contacts sent without an id get new ones, as on every save.
		expect(line?.diffs.map(({ field }) => field.split('.')[0])).toContain('legalName');
		expect(line?.diffs.map(({ field }) => field)).not.toContain('details');
	});

	it('hands over whether somebody saved it since the form was opened, to be refused before anything is asked', async () => {
		const h = await businesses();
		const asked = vi.fn(async () => ({ rows: undefined, said: {} }) as never);
		h.details.keepParty.mockImplementation(async ({ sameCopy }) => {
			await sameCopy?.();
			return asked();
		});
		const typed = { ...write, legalName: 'X Pvt Ltd' };
		const save = (revision: number) =>
			h.service.update(h.created.id, { ...typed, revision } as never, 'adm', true, true);
		await expect(save(3)).rejects.toBeInstanceOf(ConflictException);
		expect(asked).not.toHaveBeenCalled();
		expect((await save(0)).legalName).toBe('X Pvt Ltd');
		expect(asked).toHaveBeenCalledOnce();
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
