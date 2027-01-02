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
	// Everything a caller sends goes on, the copy a save was made from too: an argument left out here is lost unseen.
	return {
		findById,
		findByGstin: (...sent) => store.findByGstin(...sent),
		findByPan: (...sent) => store.findByPan(...sent),
		list: (...sent) => store.list(...sent),
		listIncomplete: (...sent) => store.listIncomplete(...sent),
		registrations: (...sent) => store.registrations(...sent),
		hasDocuments: (...sent) => store.hasDocuments(...sent),
		hasDealings: (...sent) => store.hasDealings(...sent),
		save: (...sent) => store.save(...sent),
		claimPrepayments: (...sent) => store.claimPrepayments(...sent),
		addPrepaidUse: (...sent) => store.addPrepaidUse(...sent),
		removePrepaidUse: (...sent) => store.removePrepaidUse(...sent),
		softDelete: (...sent) => store.softDelete(...sent),
		countActive: (...sent) => store.countActive(...sent),
	};
}
