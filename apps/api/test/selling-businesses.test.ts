import { BusinessWrite, ShopDetails, type Business } from '@saha-textile/contracts';
import { GstinTakenError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesService } from '../src/orders-setup/businesses.service';

/**
 * A business that sells to us, saved on Customers › Businesses: its supplier side is built by the Suppliers form's own
 * rule, one party holds a GSTIN, and a business with purchase documents stays a supplier. The shop's home State is
 * West Bengal's (19); GSTINs are made up.
 */

const MAHARASHTRA = '27AAPFU0939F1ZV';
const WEST_BENGAL = '19AAPFU0939F1ZS';
const write = (over: object = {}) =>
	BusinessWrite.parse({
		legalName: 'Nila Weavers',
		tradeName: 'Nila',
		businessType: 'proprietorship',
		kind: 'regular',
		gstin: MAHARASHTRA,
		pan: null,
		stateCode: '27',
		registeredAddress: { line: '1 Loom Lane', city: 'Mumbai', pin: '400001' },
		contacts: [],
		sellsToUs: true,
		customer: null,
		supplier: { paymentTermsDays: 30, usesItemCodes: true },
		notes: null,
		active: true,
		...over,
	});

interface Options {
	/** Settings › Shop details as saved; null: never saved, so the purchases settings' own copy is read. */
	shop?: { gstin: string | null } | null;
	/** Built without the purchases side. */
	bare?: boolean;
	holder?: { id: string; legalName: string; gstin: string } | null;
	documents?: boolean;
	saveFails?: () => unknown;
}

function setup(options: Options = {}) {
	let stored: Business | null = null;
	const save = vi.fn(async (business: Business) => {
		const failure = options.saveFails?.();
		if (failure) throw failure;
		stored = { ...business, revision: business.revision + 1 };
		return stored;
	});
	const findByGstin = vi.fn(async () => options.holder ?? null);
	const shop = options.shop === undefined ? { gstin: WEST_BENGAL } : options.shop;
	const service = new BusinessesService(
		{ save, findById: async () => stored } as never,
		{} as never,
		{ findById: async (id: string) => ({ id, code: 'RETAIL', name: 'Retail', status: 'live' }) } as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({}) } as never,
		{} as never,
		null,
		null,
		null,
		options.bare ? null : { findByGstin, hasDocuments: async () => options.documents ?? false },
		{ get: async () => (shop ? ShopDetails.parse({ legalName: 'Saha Textile', address: '', ...shop }) : null) },
		options.bare
			? null
			: ({
					get: async () => ({ business: { legalName: 'Saha Textile', gstin: null, addressLines: [] } }),
				} as never),
	);
	return { service, save, findByGstin, current: () => stored };
}

const refusal = async (work: Promise<unknown>) => {
	const error = (await work.then(
		() => null,
		(raised: unknown) => raised,
	)) as { getResponse?: () => { issues: { code: string; message: string }[] } } | null;
	const issue = error?.getResponse?.().issues[0];
	return issue ? [issue.code, issue.message] : null;
};

describe('a business that sells to us', () => {
	it('is saved with its terms and the tax type of its State against the shop’s', async () => {
		const other = await setup().service.create(write(), 'adm', false, false);
		expect(other).toMatchObject({
			roles: { supplier: true, customer: null },
			pan: 'AAPFU0939F',
			stateCode: '27',
			supplier: { paymentTermsDays: 30, usesItemCodes: true, taxType: 'inter_state' },
		});
		const same = await setup().service.create(write({ gstin: WEST_BENGAL, stateCode: '19' }), 'adm', false, false);
		expect(same.supplier?.taxType).toBe('intra_state');
	});

	it('is refused in words while the shop has no GSTIN: no State is assumed', async () => {
		for (const shop of [null, { gstin: null }]) {
			const { service, save } = setup({ shop });
			expect((await refusal(service.create(write(), 'adm', false, false)))?.[1]).toBe(
				"Save the shop's GSTIN in Settings › Shop details before entering purchases.",
			);
			expect(save).not.toHaveBeenCalled();
		}
	});

	it('cannot be saved where the purchases side is not there; without its terms only its GST is kept', async () => {
		const { service } = setup({ bare: true });
		expect(await refusal(service.create(write(), 'adm', false, false))).toEqual([
			'supplier_side_unavailable',
			'A business that sells to us cannot be saved here.',
		]);
		expect(await service.create({ ...write(), supplier: null }, 'adm', false, false)).toMatchObject({
			roles: { supplier: true },
			gstin: MAHARASHTRA,
			supplier: null,
		});
	});

	it('stays a supplier once it has purchase documents, and keeps its terms when it has none', async () => {
		const held = setup({ documents: true });
		await held.service.create(write(), 'adm', false, false);
		const customer = { zoneId: 'zone_retail', creditLimitINR: 0, creditDays: 0 };
		const off = write({ sellsToUs: false, supplier: null, customer, revision: 1 });
		expect(await refusal(held.service.update('biz_1', off, 'adm', false, false))).toEqual([
			'supplier_has_documents',
			'Nila Weavers has purchase documents, so it stays marked "Sells to us". Mark it inactive instead.',
		]);
		const free = setup();
		await free.service.create(write(), 'adm', false, false);
		expect(await free.service.update('biz_1', off, 'adm', false, false)).toMatchObject({
			roles: { supplier: false },
			supplier: { paymentTermsDays: 30, usesItemCodes: true, taxType: 'inter_state' },
		});
	});
});

describe('one party for a GSTIN', () => {
	const holder = { id: 'biz_9', legalName: 'Ganguly Stores', gstin: MAHARASHTRA };

	it('is refused before the save, naming who holds it; its own is no clash', async () => {
		const taken = setup({ holder });
		expect(await refusal(taken.service.create(write(), 'adm', false, false))).toEqual([
			'gstin_taken',
			`Ganguly Stores already has GSTIN ${MAHARASHTRA}.`,
		]);
		expect(taken.save).not.toHaveBeenCalled();
		const own = setup();
		await own.service.create(write(), 'adm', false, false);
		own.findByGstin.mockResolvedValue({ ...holder, id: 'biz_1' });
		expect(
			await own.service.update('biz_1', write({ revision: 1, notes: 'Pays late' }), 'adm', false, false),
		).toEqual(expect.objectContaining({ notes: 'Pays late' }));
	});

	it('taken between the check and the save is the same refusal, with the name when it can be read', async () => {
		const { service, findByGstin } = setup({ saveFails: () => new GstinTakenError(MAHARASHTRA) });
		findByGstin.mockResolvedValueOnce(null).mockResolvedValueOnce(holder);
		expect(await refusal(service.create(write(), 'adm', false, false))).toEqual([
			'gstin_taken',
			`Ganguly Stores already has GSTIN ${MAHARASHTRA}.`,
		]);
		// The holder is gone again by the time it is read: a refusal without a name has a code of its own.
		expect(await refusal(service.create(write(), 'adm', false, false))).toEqual([
			'gstin_taken_elsewhere',
			`Another business already has GSTIN ${MAHARASHTRA}.`,
		]);
	});

	it('passes on any other fault of the save, and one about a GSTIN this business does not have', async () => {
		const lost = new Error('connection lost');
		await expect(setup({ saveFails: () => lost }).service.create(write(), 'adm', false, false)).rejects.toBe(lost);
		const none = write({ kind: 'unregistered', gstin: null });
		const clash = new GstinTakenError(null);
		await expect(setup({ saveFails: () => clash }).service.create(none, 'adm', false, false)).rejects.toBe(clash);
	});
});
