import { SupplierIncompleteError, type SupplierRepository } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { suppliersRefusingIncomplete } from '../src/purchasing/supplier-reads';

/**
 * The supplier store as the API hands it out: a business whose supplier side was never saved is refused in words
 * wherever a supplier is read, any other failure is passed on, and every other call goes to the store as it came.
 */

const METHODS = [
	'findById',
	'findByGstin',
	'findByPan',
	'list',
	'listIncomplete',
	'registrations',
	'hasDocuments',
	'hasDealings',
	'save',
	'claimPrepayments',
	'addPrepaidUse',
	'removePrepaidUse',
	'softDelete',
	'countActive',
] as const;

const build = () => {
	const store = Object.fromEntries(METHODS.map((name) => [name, vi.fn(async (..._args: unknown[]) => name)]));
	return { store, wrapped: suppliersRefusingIncomplete(store as unknown as SupplierRepository) };
};

describe('suppliers as the API reads them', () => {
	it('refuses one never set up as a supplier, by its name, with its id for the link', async () => {
		const { store, wrapped } = build();
		const answer = async (error: Error) => {
			store['findById']?.mockRejectedValueOnce(error);
			return wrapped.findById('biz_1').catch((e: { response?: unknown }) => e.response ?? e);
		};
		expect(await answer(new SupplierIncompleteError('biz_1', 'Anjali Traders', ['kind']))).toEqual({
			message: 'supplier_incomplete',
			issues: [
				{
					path: ['supplier_incomplete', 'biz_1'],
					message:
						'Anjali Traders is not set up as a supplier yet. Open it under Businesses, tick "Sells to us" and save its GST kind and payment terms.',
					code: 'supplier_incomplete',
					params: { supplier: 'Anjali Traders' },
				},
			],
		});
		expect(await answer(new SupplierIncompleteError('biz_1', '', ['kind', 'legalName']))).toMatchObject({
			message: 'supplier_incomplete_unnamed',
			issues: [{ message: expect.stringMatching(/^This business is not set up as a supplier yet\./) }],
		});
		const down = new Error('db down');
		expect(await answer(down)).toBe(down);
	});

	it('hands every other call to the store as it came, its transaction and the copy it was made from with it', async () => {
		const { store, wrapped } = build();
		for (const name of METHODS) {
			const call = wrapped[name] as (...args: unknown[]) => Promise<unknown>;
			const args = ['one', 'two', 'three', 'four'].slice(0, name === 'findById' ? 2 : 4);
			expect(await call(...args)).toBe(name);
			expect(store[name]).toHaveBeenCalledWith(...args);
		}
	});
});
