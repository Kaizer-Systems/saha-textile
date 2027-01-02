import { FxSettings, type FxFetchResult } from '@saha-textile/contracts';
import {
	type CurrencyRepository,
	type FxRatePort,
	type SiteSettingsRepository,
	type TransactionContext,
	type TransactionManagerPort,
	applyFetchedRates,
	isDailyFetchDue,
} from '@saha-textile/core-domain';

export interface FxFetchDeps {
	settings: Pick<SiteSettingsRepository, 'get' | 'set'>;
	currencies: Pick<CurrencyRepository, 'listAll' | 'upsert'>;
	fx: Pick<FxRatePort, 'getAllRatesFromINR'>;
	transactions: TransactionManagerPort;
	/** Written beside the rates, in their own step: the line in the edit log of a person's "Fetch now". */
	line?: (result: FxFetchResult, context: TransactionContext) => Promise<void>;
}

export async function readFxSettings(
	settings: Pick<SiteSettingsRepository, 'get'>,
	context?: TransactionContext,
): Promise<FxSettings> {
	return FxSettings.parse((await settings.get('fx', context)) ?? {});
}

/**
 * Fetches today's rates and stores them (brief fx01: the daily fetch and "Fetch now"). A failure
 * keeps the stored rates in use and is recorded in plain words; the next check tries again. The rates,
 * when they came and the line of who asked are one step, so no currency has a new rate while another
 * keeps yesterday's. Only this step's fields are written, read in it, so an admin's change at the
 * same moment is kept.
 */
export async function fetchRatesNow(deps: FxFetchDeps, now = new Date()): Promise<FxFetchResult> {
	const at = now.toISOString();
	const note = async (
		dailyFetch: Partial<FxSettings['dailyFetch']>,
		result: FxFetchResult,
		context: TransactionContext,
	): Promise<FxFetchResult> => {
		const latest = await readFxSettings(deps.settings, context);
		await deps.settings.set('fx', { ...latest, dailyFetch: { ...latest.dailyFetch, ...dailyFetch } }, context);
		await deps.line?.(result, context);
		return result;
	};
	try {
		const rates = await deps.fx.getAllRatesFromINR();
		return await deps.transactions.withTransaction(async (context) => {
			const updated = applyFetchedRates(await deps.currencies.listAll(context), rates, now);
			for (const currency of updated) await deps.currencies.upsert(currency, context);
			const result = { ok: true, updated: updated.map((c) => c.code), problem: null, at };
			return note({ lastRunAt: at, lastError: null }, result, context);
		});
	} catch (error) {
		const problem = (error instanceof Error ? error.message : String(error)).slice(0, 300);
		return deps.transactions.withTransaction((context) =>
			note({ lastError: problem }, { ok: false, updated: [], problem, at }, context),
		);
	}
}

/** The worker's check every 15 minutes: fetch when the daily fetch is on and its India time has come. */
export async function fetchRatesIfDue(deps: FxFetchDeps, now = new Date()): Promise<FxFetchResult | null> {
	if (!isDailyFetchDue(await readFxSettings(deps.settings), now)) return null;
	return fetchRatesNow(deps, now);
}
