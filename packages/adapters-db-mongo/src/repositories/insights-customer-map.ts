import type { InsightCustomerMapFacts } from '@saha-textile/core-domain';

import { COLLECTION_NAMES } from '../collection-names';
import { AnalyticsDailyAggregateModel } from '../models/index';

/**
 * The customer map's facts (Insights, Customers tab), read in one pass over the sales summaries.
 *
 * Where an order went comes from its summary rows, which carry the DELIVERY address (`buildSalesRows`):
 * never the billing or GST invoice address. Each order's language and GSTIN come from the order itself;
 * how a customer signs in from their account, linked providers and password record (its id only: the
 * hash is never read).
 *
 * @param match the `$match` of the slice of sales rows (`sliceMatch('sales', slice)`)
 * @param limit the most customers read
 */
export async function readCustomerMapFacts(
	match: Record<string, unknown>,
	limit: number,
): Promise<InsightCustomerMapFacts[]> {
	return AnalyticsDailyAggregateModel.aggregate<InsightCustomerMapFacts>([
		{ $match: { ...match, 'dims.customerId': { $ne: null } } },
		// One entry per order: every line of an order shares its customer, day and delivery address.
		{
			$group: {
				_id: { c: '$dims.customerId', o: '$dims.orderId' },
				day: { $min: '$date' },
				sales: { $sum: '$metrics.sales' },
				country: { $first: '$dims.country' },
				state: { $first: '$dims.state' },
				city: { $first: '$dims.city' },
				returning: { $max: { $eq: ['$dims.customerType', 'returning'] } },
				shop: { $max: { $eq: ['$dims.channel', 'shop'] } },
			},
		},
		{
			$lookup: {
				from: COLLECTION_NAMES.Order,
				localField: '_id.o',
				foreignField: '_id',
				pipeline: [{ $project: { _id: 0, locale: 1, gstin: '$buyer.gstin' } }],
				as: 'order',
			},
		},
		{ $sort: { day: 1, '_id.o': 1 } },
		{
			$group: {
				_id: '$_id.c',
				orders: {
					$push: {
						orderId: '$_id.o',
						day: '$day',
						sales: '$sales',
						country: { $ifNull: ['$country', 'IN'] },
						state: { $ifNull: ['$state', null] },
						city: { $ifNull: ['$city', null] },
						returning: '$returning',
						shop: '$shop',
						locale: { $ifNull: [{ $first: '$order.locale' }, null] },
						gstin: { $ne: [{ $ifNull: [{ $first: '$order.gstin' }, ''] }, ''] },
					},
				},
			},
		},
		{ $sort: { _id: 1 } },
		{ $limit: limit },
		{
			$lookup: {
				from: COLLECTION_NAMES.Customer,
				localField: '_id',
				foreignField: '_id',
				pipeline: [{ $project: { _id: 0, preferredLocale: 1 } }],
				as: 'account',
			},
		},
		{
			$lookup: {
				from: COLLECTION_NAMES.AuthIdentity,
				localField: '_id',
				foreignField: 'subjectId',
				pipeline: [{ $match: { subjectType: 'customer' } }, { $project: { _id: 0, provider: 1 } }],
				as: 'identities',
			},
		},
		{
			$lookup: {
				from: COLLECTION_NAMES.PasswordCredential,
				localField: '_id',
				foreignField: 'subjectId',
				pipeline: [{ $match: { subjectType: 'customer' } }, { $project: { _id: 1 } }],
				as: 'passwords',
			},
		},
		{
			$project: {
				_id: 0,
				customerId: '$_id',
				orders: 1,
				account: { $gt: [{ $size: '$account' }, 0] },
				providers: '$identities.provider',
				password: { $gt: [{ $size: '$passwords' }, 0] },
				preferredLocale: { $ifNull: [{ $first: '$account.preferredLocale' }, null] },
			},
		},
	]).exec();
}
