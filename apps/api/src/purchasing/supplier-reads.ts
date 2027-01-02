import type { BadRequestException } from '@nestjs/common';
import { SupplierIncompleteError, type SupplierRepository } from '@saha-textile/core-domain';

import { refuse } from './purchasing-refusals';

/**
 * A party read as a supplier before its supplier side was saved, answered in words as every purchases refusal is, with
 * the party's id beside it so the screen can link to it.
 */
export const supplierIncompleteRefusal = (error: SupplierIncompleteError): BadRequestException =>
	refuse(
		error.legalName ? 'supplier_incomplete' : 'supplier_incomplete_unnamed',
		`${error.legalName || 'This business'} is not set up as a supplier yet. Open it under Businesses, tick "Sells to us" and save its GST kind and payment terms.`,
		error.id,
		error.legalName ? { supplier: error.legalName } : undefined,
	);

/**
 * The supplier store as the API hands it to its services. The store checks every stored party against the Supplier
 * contract and raises `SupplierIncompleteError` for one whose supplier side was never saved (a business marked "sells
 * to us" before the Businesses form kept its GST kind and terms, or one that only buys from us). Here, at the one
 * place the store enters the API, that becomes a refusal in words, so every reader of a supplier (a purchase entry,
 * an expense bill, a purchase order, a self-invoice, an advance, a print, a payment) refuses the same way and none can
 * meet a half-filled record or answer with a server error.
 */
export function suppliersRefusingIncomplete(store: SupplierRepository): SupplierRepository {
	const findById: SupplierRepository['findById'] = async (id, context) => {
		try {
			return await store.findById(id, context);
		} catch (error) {
			if (error instanceof SupplierIncompleteError) throw supplierIncompleteRefusal(error);
			throw error;
		}
	};
	return {
		findById,
		findByGstin: (gstin) => store.findByGstin(gstin),
		findByPan: (pan) => store.findByPan(pan),
		list: (filter, owed) => store.list(filter, owed),
		listIncomplete: () => store.listIncomplete(),
		registrations: (ids) => store.registrations(ids),
		hasDocuments: (id) => store.hasDocuments(id),
		hasDealings: (id, context) => store.hasDealings(id, context),
		save: (supplier, context) => store.save(supplier, context),
		claimPrepayments: (id, context) => store.claimPrepayments(id, context),
		addPrepaidUse: (id, use, at, context) => store.addPrepaidUse(id, use, at, context),
		removePrepaidUse: (id, useId, at, context) => store.removePrepaidUse(id, useId, at, context),
		softDelete: (id, actorId, at) => store.softDelete(id, actorId, at),
		countActive: () => store.countActive(),
	};
}
