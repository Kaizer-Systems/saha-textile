import type { FeatureKey } from '@saha-textile/contracts';
import { type FeatureUsePort, locationsInUse } from '@saha-textile/core-domain';

import { EmployeeModel, FixedAssetModel } from '../models/bank.model';
import { TdsDeductionModel } from '../models/cash.model';
import { TaxInvoiceModel } from '../models/ledger.model';
import { LocationModel } from '../models/locations.model';
import { PaymentModel } from '../models/orders-build.model';
import { SupplierModel } from '../models/purchasing.model';
import { SelfInvoiceModel } from '../models/self-invoices.model';

/**
 * Settings › Features (accounts brief J3): each switch's "In use" count, as the approved picture draws it: locations
 * past the first, stores, businesses that buy from us, PayPal payments, cash on delivery still to come in, issued
 * self-invoices, assets not disposed of, and staff who haven't left; and, for the rows added after the picture, TDS
 * deducted and not reversed and tax invoices issued (browser check, 2 Dec). Counted on the collections themselves: the
 * models' loose schemas would drop filters on fields they don't declare (a location's `store`, a payment's gateway).
 */
export class MongoFeatureUse implements FeatureUsePort {
	async counts(today: string): Promise<Partial<Record<FeatureKey, number>>> {
		const [locations, stores, businesses, paypal, cod, selfInvoices, assets, staff, tds, invoices] =
			await Promise.all([
				LocationModel.collection.countDocuments({ active: true }),
				LocationModel.collection.countDocuments({ active: true, store: true }),
				SupplierModel.collection.countDocuments({ 'roles.customer': { $ne: null, $exists: true } }),
				PaymentModel.collection.countDocuments({
					'gateway.id': 'paypal',
					state: { $in: ['received', 'partRefunded', 'refunded'] },
				}),
				PaymentModel.collection.countDocuments({ method: 'cashOnDelivery', state: 'pending' }),
				SelfInvoiceModel.collection.countDocuments({ status: 'issued' }),
				FixedAssetModel.collection.countDocuments({ status: { $nin: ['disposed', 'cancelled'] } }),
				EmployeeModel.collection.countDocuments({
					$or: [{ leftOn: null }, { leftOn: { $exists: false } }, { leftOn: { $gte: today } }],
				}),
				TdsDeductionModel.collection.countDocuments({ reversed: { $ne: true } }),
				TaxInvoiceModel.collection.countDocuments({ status: 'issued' }),
			]);
		return {
			locations: locationsInUse(locations),
			stores,
			business_accounts: businesses,
			paypal,
			cash_on_delivery: cod,
			reverse_charge: selfInvoices,
			fixed_assets: assets,
			payroll: staff,
			tds,
			tax_invoices: invoices,
		};
	}
}
