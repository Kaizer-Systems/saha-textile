import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';

import { AdminPaymentMethodsController } from '../src/payment-methods/payment-methods.controller';

/** Brief 26 revision 9: Settings › Payment methods routes pass the person and the body on (30 Nov). */

describe('the payment methods routes', () => {
	it('hand each call to the service with the person who made it', async () => {
		const service = {
			view: vi.fn(async () => 'view'),
			choices: vi.fn(async () => 'choices'),
			providers: vi.fn(async () => 'providers'),
			add: vi.fn(async () => 'added'),
			edit: vi.fn(async () => 'edited'),
			setBank: vi.fn(async () => 'bank'),
			clearBank: vi.fn(async () => 'cleared'),
			remove: vi.fn(async () => 'removed'),
			setFees: vi.fn(async () => 'fees'),
			// Revision 11 (L3): what the person may set up, read for each change.
			who: vi.fn(async (principal?: { userId: string }) => ({ full: !principal, locationIds: ['loc_b'] })),
		};
		const routes = new AdminPaymentMethodsController(service as never);
		const person = { userId: 'adm_1' } as never;
		expect(await routes.view()).toBe('view');
		expect(service.view).toHaveBeenCalledWith(expect.any(Date), { full: true, locationIds: ['loc_b'] });
		expect(await routes.view(person)).toBe('view');
		expect(service.view).toHaveBeenLastCalledWith(expect.any(Date), { full: false, locationIds: ['loc_b'] });
		expect(await routes.choices({ screen: 'counter', locationId: 'loc_b' })).toBe('choices');
		expect(service.choices).toHaveBeenCalledWith({ screen: 'counter', locationId: 'loc_b' });
		expect(await routes.providers({ kind: 'card' })).toBe('providers');
		expect(service.providers).toHaveBeenCalledWith('card');
		expect(await routes.add({ name: 'x' } as never, person)).toBe('added');
		expect(service.add).toHaveBeenCalledWith({ name: 'x' }, 'adm_1', expect.any(Date), {
			full: false,
			locationIds: ['loc_b'],
		});
		expect(await routes.edit('pm_1', { version: 2 } as never)).toBe('edited');
		expect(service.edit).toHaveBeenCalledWith('pm_1', { version: 2 }, null, expect.any(Date), {
			full: true,
			locationIds: ['loc_b'],
		});
		const fees = { feeInvoicesFrom: 'sup_pine', chargesLedgerId: null, version: 1 };
		expect(await routes.fees('pm_1', fees, person)).toBe('fees');
		expect(service.setFees).toHaveBeenCalledWith('pm_1', fees, 'adm_1', expect.any(Date), {
			full: false,
			locationIds: ['loc_b'],
		});
		expect(await routes.setBank('pm_1', { bankAccountId: 'b', from: '2026-11-30', version: 0 }, person)).toBe(
			'bank',
		);
		const mine = { full: false, locationIds: ['loc_b'] };
		expect(service.setBank).toHaveBeenCalledWith(
			'pm_1',
			{ bankAccountId: 'b', from: '2026-11-30', version: 0 },
			'adm_1',
			expect.any(Date),
			mine,
		);
		expect(await routes.clearBank('pm_1', { version: 3 }, person)).toBe('cleared');
		expect(service.clearBank).toHaveBeenCalledWith('pm_1', 3, 'adm_1', expect.any(Date), mine);
		expect(await routes.remove('pm_1', person)).toBe('removed');
		expect(service.remove).toHaveBeenCalledWith('pm_1', 'adm_1', expect.any(Date), mine);
	});
});
