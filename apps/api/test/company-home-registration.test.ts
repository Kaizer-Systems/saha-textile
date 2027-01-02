import {
	EMPTY_SHOP_DETAILS,
	type GstRegistration,
	GstRegistrationWrite,
	type ShopDetails,
	gstinCheckCharacter,
} from '@saha-textile/contracts';
import { shopDetailsNow } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';

/**
 * The home registration says the shop's GSTIN and its home State: the first one saved is it, it stays it under another
 * GSTIN, and the suppliers' tax type follows when the State moves by a save.
 */
const gstin = (state: string) => `${state}AAPFS4821K1Z${gstinCheckCharacter(`${state}AAPFS4821K1Z`)}`;
const STEP = { session: 'the step' };

function setup({ wired = true } = {}) {
	const rows = new Map<string, GstRegistration>();
	const kept: ShopDetails = { ...EMPTY_SHOP_DETAILS };
	const nameHome = vi.fn(async (id: string, _context?: unknown) => void (kept.registrationId = id));
	const follow = vi.fn(async (..._with: unknown[]) => undefined);
	const shop = {
		get: async () =>
			rows.size
				? shopDetailsNow(kept, { company: null, registrations: [...rows.values()], locations: [] })
				: null,
		nameHome,
	};
	const service = new CompanyService(
		{
			getRegistration: async (id: string) => rows.get(id) ?? null,
			findRegistrationByGstin: async () => null,
			saveRegistration: async (row: GstRegistration) => void rows.set(row.id, row),
		} as never,
		shop as never,
		{ ruleSetEntries: async () => [] } as never,
		{ append: async (row) => row },
		...([null, null, null, null, null, null, null, null, null] as const),
		wired ? ({ withTransaction: async (work: (step: unknown) => Promise<unknown>) => work(STEP) } as never) : null,
		...([null, null] as const),
		wired ? { follow } : null,
	);
	const save = (id: string, state: string, active = true) =>
		service.saveRegistration(
			rows.has(id) ? id : null,
			GstRegistrationWrite.parse({
				gstin: gstin(state),
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
				active,
			}),
			true,
			() => id,
			'adm_1',
			rows.get(id)?.updatedAt ?? null,
		);
	return { save, rows, nameHome, follow };
}

describe('the home registration', () => {
	it('is the first one saved, and sets the home State for the suppliers in the same step', async () => {
		const { save, nameHome, follow } = setup();
		await save('gst_a', '19');
		expect(nameHome).toHaveBeenCalledExactlyOnceWith('gst_a', STEP);
		expect(follow).toHaveBeenCalledExactlyOnceWith(null, '19', 'adm_1', STEP);
		// One in another State beside it changes nothing of that, and neither does its own new GSTIN.
		await save('gst_b', '27');
		await save('gst_b', '21');
		expect(nameHome).toHaveBeenCalledOnce();
		expect(follow).toHaveBeenCalledOnce();
	});

	it('stays it under another GSTIN, and moves the home State with it', async () => {
		const { save, nameHome, follow } = setup();
		await save('gst_a', '19');
		await save('gst_b', '21');
		await save('gst_a', '27');
		expect(nameHome).toHaveBeenLastCalledWith('gst_a', STEP);
		expect(follow).toHaveBeenLastCalledWith('19', '27', 'adm_1', STEP);
	});

	it('gives way to the next one while it is switched off, and comes back with it', async () => {
		const { save, nameHome, follow } = setup();
		await save('gst_a', '19');
		await save('gst_b', '21');
		await save('gst_a', '19', false);
		expect(follow).toHaveBeenLastCalledWith('19', '21', 'adm_1', STEP);
		await save('gst_a', '19');
		expect(follow).toHaveBeenLastCalledWith('21', '19', 'adm_1', STEP);
		expect(nameHome).toHaveBeenCalledOnce();
	});

	it('is named where nobody keeps the suppliers, as in a service made by hand', async () => {
		const { save, nameHome, follow } = setup({ wired: false });
		await save('gst_a', '19');
		expect(nameHome).toHaveBeenCalledExactlyOnceWith('gst_a', undefined);
		expect(follow).not.toHaveBeenCalled();
	});

	it('keeps the names it had before when its terms are saved', async () => {
		const { save, rows } = setup({ wired: false });
		await save('gst_a', '19');
		const names = [
			{
				...{ id: 'first', kind: 'first' as const, from: null, legalName: 'K.R. Traders', tradeName: '' },
				...{ recordedAt: '2026-04-02T05:00:00.000Z', recordedBy: null, reason: null },
			},
		];
		rows.set('gst_a', { ...(rows.get('gst_a') as GstRegistration), names });
		await save('gst_a', '19', false);
		expect(rows.get('gst_a')).toMatchObject({ active: false, names });
	});
});
