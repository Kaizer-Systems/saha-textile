import { MongoInsightsRepository } from '../repositories/insights.repository';

/**
 * Migration 0083. Business Insights works profit out from rows for the money given back on credit notes, and its
 * refresh works from a list of changed orders. Orders summarised before that have no such rows, and an order placed
 * more than the look-back days before its return, refund or credit note still shows the figures of the day it was last
 * summarised. This step makes the rows of every order again, through the Insights refresh itself.
 *
 * Migration 0108 is the same run once more: a row also keeps metres for fabric, the GST its tax invoice charges, the
 * delivery paid for, and a first order's mark that follows a cancelled one.
 *
 * Only the summaries are written (`analyticsDailyAggregates`, a derived copy that can be made again at any time): no
 * order, payment, return, note, voucher or month is touched.
 *
 * Safe to run twice: the same rows are written by the same ids. A run that stops half-way leaves the orders it had not
 * reached on the list, and the next refresh, or the next run, works them off.
 */
export async function remakeInsightsRows(): Promise<string> {
	const repo = new MongoInsightsRepository();
	const made = await repo.refresh({ mode: 'all', settings: await repo.settings(), now: new Date() });
	return `the Insights rows of ${made.orders} orders were made again (${made.rows} rows)`;
}
