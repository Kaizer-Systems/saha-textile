import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OrderSettings, readOrderSettings } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { OrderSettingsService } from '../src/orders-setup/order-settings.service';
import { AdminBusinessesController, AdminCouponsController } from '../src/orders-setup/orders-setup.controller';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('setup_problem_', 'pur_problem_');

const CHARGE_IS_THE_ADMINISTRATORS = {
	status: 403,
	response: { issues: [{ code: 'paypal_cancel_charge_super_admin_only' }] },
};

describe('orders setup: the last cases', () => {
	it('reads the order settings and saves them with who and when', async () => {
		const stored = OrderSettings.parse({});
		const save = vi.fn(async (next: OrderSettings) => next);
		const audit = { append: vi.fn(async () => undefined) };
		const svc = new OrderSettingsService(
			{ read: async () => readOrderSettings(stored), save } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			audit as never,
		);
		expect(await svc.getSettings()).toEqual({ ...stored, unreadable: [] });
		const saved = await svc.saveSettings({ ...stored, revision: 3 } as never, 'adm_1');
		expect(saved).toMatchObject({ updatedBy: 'adm_1' });
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ updatedBy: 'adm_1' }), 3);
		expect(audit.append).toHaveBeenCalledOnce();
		expect(JSON.stringify(audit.append.mock.calls)).not.toContain('putRight');
	});

	it('names a saved setting that cannot be read, and logs that a save put it right', async () => {
		const stored = { ...OrderSettings.parse({ businessAccounts: false, revision: 4 }), paymentLinkDays: 'ten' };
		const save = vi.fn(async (next: OrderSettings) => next);
		const audit = { append: vi.fn(async (_entry: object) => undefined) };
		const svc = new OrderSettingsService(
			{ read: async () => readOrderSettings(stored), save } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			audit as never,
		);
		const { unreadable, ...shown } = await svc.getSettings();
		expect(unreadable).toEqual(['paymentLinkDays']);
		expect(shown).toMatchObject({ businessAccounts: false, paymentLinkDays: 7, revision: 4 });
		// Someone with Edit on Settings puts it right: not refused as stale, the charge unchanged asks no super admin.
		await svc.saveSettings({ ...shown, paymentLinkDays: 10 }, 'adm_1');
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ paymentLinkDays: 10, businessAccounts: false }), 4);
		expect(JSON.stringify(audit.append.mock.calls)).toContain('"putRight":["paymentLinkDays"]');
	});

	it('asks a super admin to save over a PayPal cancellation charge that cannot be read, even with the same figure', async () => {
		const stored = { ...OrderSettings.parse({}), paypalCancelChargePercent: 'six' };
		const save = vi.fn(async (next: OrderSettings) => next);
		const make = (administrator: boolean) =>
			new OrderSettingsService(
				{ read: async () => readOrderSettings(stored), save } as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				null,
				null,
				null,
				{ isAdministrator: async () => administrator } as never,
			);
		const { unreadable: _names, ...shown } = await make(false).getSettings();
		await expect(make(false).saveSettings(shown, 'adm_1')).rejects.toMatchObject(CHARGE_IS_THE_ADMINISTRATORS);
		expect(save).not.toHaveBeenCalled();
		expect(await make(true).saveSettings(shown, 'adm_boss')).toMatchObject({ paypalCancelChargePercent: 6 });
	});

	it('lets only a super admin change the PayPal cancellation charge (owner, 28 Nov)', async () => {
		const stored = OrderSettings.parse({});
		const save = vi.fn(async (next: OrderSettings) => next);
		const changed = { ...stored, paypalCancelChargePercent: 5, revision: 0 } as never;
		const make = (access: object | null) =>
			new OrderSettingsService(
				{ read: async () => readOrderSettings(stored), save } as never,
				{} as never,
				{} as never,
				{} as never,
				{} as never,
				null,
				null,
				null,
				access as never,
			);
		const boss = { isAdministrator: async (id: string | null) => id === 'adm_boss' };
		for (const [access, actor] of [
			[boss, 'adm_1'],
			[boss, null],
			[null, 'adm_boss'],
		] as const)
			await expect(make(access).saveSettings(changed, actor)).rejects.toMatchObject(CHARGE_IS_THE_ADMINISTRATORS);
		expect(save).not.toHaveBeenCalled();
		expect(await make(boss).saveSettings(changed, 'adm_boss')).toMatchObject({ paypalCancelChargePercent: 5 });
	});

	it('sends a bulk delete of coupons to its own route', () => {
		const controller = new AdminCouponsController({ bulk: vi.fn() } as never);
		expect(() => controller.bulkSwitch({ action: 'delete', ids: ['cpn_1'] } as never)).toThrow(BadRequestException);
	});

	it('asks for the businesses a form has saved by their ids, and for the others by what is typed', async () => {
		const businesses = { buyerNames: vi.fn(async () => []), searchBuyers: vi.fn(async () => []) };
		const controller = new AdminBusinessesController(businesses as never, {} as never, null);
		await controller.buyers({ ids: ['biz_1', 'biz_2'] });
		expect(businesses.buyerNames).toHaveBeenCalledExactlyOnceWith(['biz_1', 'biz_2']);
		expect(businesses.searchBuyers).not.toHaveBeenCalled();
		await controller.buyers({ q: 'nila', limit: 5 });
		expect(businesses.searchBuyers).toHaveBeenCalledExactlyOnceWith('nila', 5);
		expect(businesses.buyerNames).toHaveBeenCalledOnce();
	});

	it('has no documents to print without the document service, and owes nothing on a side the business is not on', async () => {
		const businesses = {
			get: async (id: string) => ({ id, roles: { customer: null, supplier: false } }),
			receivableINR: vi.fn(),
			payableINR: vi.fn(),
			setOffOpen: async () => false,
		};
		const controller = new AdminBusinessesController(businesses as never, {} as never, null);
		await expect(controller.documentPdf('biz_1', 'rcpt_1', {} as never)).rejects.toBeInstanceOf(NotFoundException);
		expect(await controller.balances('biz_1')).toEqual({
			theyOweUsINR: 0,
			weOweThemINR: 0,
			setOffOpen: false,
		});
		expect(businesses.receivableINR).not.toHaveBeenCalled();
		expect(businesses.payableINR).not.toHaveBeenCalled();
	});
});
