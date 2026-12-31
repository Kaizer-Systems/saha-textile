import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { BusinessAddressesService } from '../src/admin-orders/business-addresses.service';
import { refusalsInWords } from './refusals-in-words';
import { plainSteps } from './plain-steps';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

const address = (id: string, isDefault = false) => ({ id, label: id, isDefault, line1: '1 Road', city: 'Kolkata' });

const refusal = (code: string) => ({ response: { issues: [{ code }] } });

function setup(addresses = [address('adr_home', true), address('adr_shop')], found = true) {
	const save = vi.fn(async (business: unknown) => business);
	const service = new BusinessAddressesService(
		{ findById: async () => (found ? { id: 'biz_1', revision: 2, addresses } : null), save } as never,
		{ check: async (input: Record<string, unknown>) => ({ ...input }) } as never,
		plainSteps,
	);
	return { service, save };
}

describe('a business’s delivery addresses: the remaining cases', () => {
	it('refuses a business that does not exist', async () => {
		const gone = setup([], false).service.remove('biz_x', 'adr_home');
		await expect(gone).rejects.toBeInstanceOf(NotFoundException);
		await expect(gone).rejects.toMatchObject(refusal('business_missing'));
	});

	it('replaces one address, keeping the default where it was unless the new one is marked', async () => {
		const { service } = setup();
		const kept = await service.replace('biz_1', 'adr_shop', {
			label: 'Shop',
			isDefault: false,
			line1: '2 Road',
		} as never);
		expect(kept.addresses.map((row) => [row.id, row.isDefault])).toEqual([
			['adr_home', true],
			['adr_shop', false],
		]);
		const moved = await service.replace('biz_1', 'adr_shop', {
			label: 'Shop',
			isDefault: true,
			line1: '2 Road',
		} as never);
		expect(moved.addresses.find((row) => row.isDefault)?.id).toBe('adr_shop');
		const gone = service.replace('biz_1', 'adr_none', { label: 'X', isDefault: false } as never);
		await expect(gone).rejects.toBeInstanceOf(NotFoundException);
		await expect(gone).rejects.toMatchObject(refusal('address_missing'));
		await expect(service.remove('biz_1', 'adr_none')).rejects.toMatchObject(refusal('address_missing'));
	});

	it('removes the last address, leaving none', async () => {
		const { service } = setup([address('adr_only', true)]);
		expect((await service.remove('biz_1', 'adr_only')).addresses).toEqual([]);
	});
});
