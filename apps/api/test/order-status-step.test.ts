import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersController } from '../src/admin-orders/admin-orders.controller';

/** OS-27: one route serves every step of an order, so each step asks for its own permission. */

function setup() {
	const changeStatusFromMenu = vi.fn(async () => 'moved');
	const controller = new AdminOrdersController(
		{} as never,
		{ changeStatusFromMenu } as never,
		{} as never,
		{} as never,
		{} as never,
		{ sendNow: vi.fn(), sendInvoice: vi.fn() },
	);
	const step = (to: string, permissions?: string[]) =>
		controller.changeStatus(
			'ord_1',
			{ to } as never,
			permissions && ({ userId: 'adm_1', displayName: 'Priya', permissions } as never),
		);
	return { step, changeStatusFromMenu };
}

describe('a step on an order’s status', () => {
	it('asks for the permission of the step itself', async () => {
		const { step, changeStatusFromMenu } = setup();
		for (const [to, permission] of [
			['shipped', 'order.ship'],
			['cancelled', 'order.cancel'],
			['packed', 'order.update'],
		] as const) {
			expect(await step(to, [permission])).toBe('moved');
			expect(changeStatusFromMenu).toHaveBeenLastCalledWith(
				'ord_1',
				{ to },
				expect.objectContaining({ id: 'adm_1' }),
			);
		}
	});

	it('refuses a step the person may not make, naming what it needs, and changes nothing', () => {
		const { step, changeStatusFromMenu } = setup();
		const refusal = (work: () => unknown) => {
			try {
				work();
				return null;
			} catch (error) {
				return error;
			}
		};
		for (const [to, held, needed] of [
			['delivered', ['order.update', 'order.cancel'], 'order.ship'],
			['cancelled', ['order.update', 'order.ship'], 'order.cancel'],
			['packed', undefined, 'order.update'],
		] as const)
			expect(refusal(() => step(to, held && [...held]))).toMatchObject({
				status: 403,
				response: { issues: [{ code: 'status_step_not_allowed', path: 'to', params: { permission: needed } }] },
			});
		expect(changeStatusFromMenu).not.toHaveBeenCalled();
	});
});
