import { NotFoundException } from '@nestjs/common';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BusinessAddressesService } from '../src/admin-orders/business-addresses.service';
import { refusalsInWords } from './refusals-in-words';
import { plainSteps } from './plain-steps';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

const address = (id: string, isDefault = false) => ({ id, label: id, isDefault, line1: '1 Road', city: 'Kolkata' });

const refusal = (code: string) => ({ response: { issues: [{ code }] } });

function setup(addresses = [address('adr_home', true), address('adr_shop')], found = true) {
	const save = vi.fn(async (business: unknown) => business);
	const append = vi.fn(async (_line: { actorUserId: string | null; diffs: object[] }) => undefined);
	const service = new BusinessAddressesService(
		{ findById: async () => (found ? { id: 'biz_1', revision: 2, addresses } : null), save } as never,
		{ check: async (input: Record<string, unknown>) => ({ ...input }) } as never,
		plainSteps,
		{ append } as never,
	);
	return { service, save, append };
}

describe('a business’s delivery addresses: the remaining cases', () => {
	it('refuses a business that does not exist', async () => {
		const gone = setup([], false).service.remove('biz_x', 'adr_home', 2);
		await expect(gone).rejects.toBeInstanceOf(NotFoundException);
		await expect(gone).rejects.toMatchObject(refusal('business_missing'));
	});

	it('replaces one address, keeping the default where it was unless the new one is marked', async () => {
		const { service } = setup();
		const kept = await service.replace('biz_1', 'adr_shop', {
			label: 'Shop',
			isDefault: false,
			line1: '2 Road',
			revision: 2,
		} as never);
		expect(kept.addresses.map((row) => [row.id, row.isDefault])).toEqual([
			['adr_home', true],
			['adr_shop', false],
		]);
		const moved = await service.replace('biz_1', 'adr_shop', {
			label: 'Shop',
			isDefault: true,
			line1: '2 Road',
			revision: 2,
		} as never);
		expect(moved.addresses.find((row) => row.isDefault)?.id).toBe('adr_shop');
		const gone = service.replace('biz_1', 'adr_none', { label: 'X', isDefault: false, revision: 2 } as never);
		await expect(gone).rejects.toBeInstanceOf(NotFoundException);
		await expect(gone).rejects.toMatchObject(refusal('address_missing'));
		await expect(service.remove('biz_1', 'adr_none', 2)).rejects.toMatchObject(refusal('address_missing'));
	});

	it('removes the last address, leaving none', async () => {
		const { service } = setup([address('adr_only', true)]);
		expect((await service.remove('biz_1', 'adr_only', 2)).addresses).toEqual([]);
	});

	it('saves each from the revision its window was opened from, with its line in the edit log', async () => {
		const { service, save, append } = setup();
		const shop = { label: 'Shop', isDefault: false, line1: '2 Road' };
		await service.add('biz_1', shop as never, 'adm_a');
		expect(save.mock.lastCall).toEqual([expect.not.objectContaining({ revision: undefined }), 2, {}]);
		await service.add('biz_1', { ...shop, revision: 1 } as never);
		// A form opened before the newest save names the older one, and the save itself refuses it.
		expect(save.mock.lastCall?.slice(1)).toEqual([1, {}]);
		await service.replace('biz_1', 'adr_shop', { ...shop, revision: 2 } as never, 'adm_a');
		expect(append.mock.lastCall?.[0]).toMatchObject({
			...{ action: 'business.update', entityType: 'business', entityId: 'biz_1', actorUserId: 'adm_a' },
			diffs: expect.arrayContaining([
				{ field: 'addresses.adr_shop.line1', before: '1 Road', after: '2 Road' },
				{ field: 'addresses.adr_shop.label', before: 'adr_shop', after: 'Shop' },
			]),
		});
		// Nothing of the save itself is kept on the address.
		expect(JSON.stringify(save.mock.lastCall?.[0])).not.toContain('"revision":2,"id":"adr_shop"');
		expect(append).toHaveBeenCalledTimes(3);
	});

	it('refuses an older copy, and one that names none, before anything is checked or saved', async () => {
		const { service, save, append } = setup();
		const shop = { label: 'Shop', isDefault: false };
		const stale = { status: 409, ...refusal('stale_revision') };
		await expect(service.replace('biz_1', 'adr_gone', { ...shop, revision: 1 } as never)).rejects.toMatchObject(
			stale,
		);
		await expect(service.remove('biz_1', 'adr_shop', 1)).rejects.toMatchObject(stale);
		for (const unnamed of [
			service.replace('biz_1', 'adr_shop', shop as never),
			service.remove('biz_1', 'adr_shop', undefined),
		])
			await expect(unnamed).rejects.toMatchObject({ status: 400, ...refusal('revision_required') });
		save.mockRejectedValueOnce(new StaleRevisionError('business', 'biz_1'));
		await expect(service.add('biz_1', { ...shop, revision: 1 } as never)).rejects.toMatchObject(stale);
		expect(append).not.toHaveBeenCalled();
	});
});
