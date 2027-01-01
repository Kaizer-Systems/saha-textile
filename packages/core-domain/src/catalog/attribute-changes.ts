import type { AttributeChangeRepository } from '../ports/attribute-change.repository';
import type { AttributeDefinitionRepository } from '../ports/catalog-extended.repository';
import type { ProductRepository } from '../ports/catalog.repository';
import type { TransactionContext } from '../ports/transaction-manager.port';

/**
 * How many products follow an attribute in one step. Such a step takes a fraction of a second, so a product somebody
 * saves at that moment waits for less than that; one over thirty thousand products at once never went through.
 */
export const ATTRIBUTE_PRODUCTS_AT_ONCE = 500;
/** How long one pass of the worker goes on. It runs every 30 seconds, so the next pass takes up what is left. */
const PASS_MS = 20_000;

export interface AttributeFollowDeps {
	changes: Pick<AttributeChangeRepository, 'waiting' | 'next' | 'moveOn' | 'end'>;
	attributes: Pick<AttributeDefinitionRepository, 'findByCode'>;
	products: Pick<ProductRepository, 'followAttribute'>;
	/** Each part is one step: everything it writes is saved together, or nothing. */
	transactions: {
		withTransaction<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T>;
	};
	/** Asks, in the running step, for these products' search entries to be written again. */
	askForSearch(productIds: readonly string[]): Promise<void>;
}

/**
 * The next products that follow a change of this attribute, in a step of their own: what they copy of it, the request for
 * their search entries, and how far the change has come are saved together. Two that run at once write the same change, so
 * one of them runs again and goes on behind the other; one that is stopped leaves the change where it was.
 *
 * Answers the products written, or null when no change waits.
 */
export function followAttributePart(
	deps: AttributeFollowDeps,
	code: string,
	limit = ATTRIBUTE_PRODUCTS_AT_ONCE,
): Promise<string[] | null> {
	return deps.transactions.withTransaction(async (context) => {
		const change = await deps.changes.next(code, context);
		if (!change) return null;
		// The names as they are now, and what every waiting change corrected: a product never gets a new name beside an
		// older shade, also when the attribute was saved again meanwhile.
		const attribute = await deps.attributes.findByCode(code, context);
		const written = attribute
			? await deps.products.followAttribute(
					attribute,
					change.corrections,
					{ after: change.after, limit },
					context,
				)
			: [];
		await deps.askForSearch(written);
		const last = written.length < limit ? undefined : written.at(-1);
		if (last === undefined) await deps.changes.end(change.id, context);
		else await deps.changes.moveOn(change.id, last, context);
		return written;
	});
}

export interface AttributeFollowResult {
	products: number;
	/** The attributes whose products could not be written this time; they stay waiting. */
	failed: { code: string; error: string }[];
}

/**
 * One worker pass: the products of every changed attribute follow it, part by part, until none waits or the pass has run
 * for `PASS_MS`. An attribute that fails keeps its place and holds no other back.
 */
export async function followAttributeChanges(
	deps: AttributeFollowDeps & { now(): Date },
	limit = ATTRIBUTE_PRODUCTS_AT_ONCE,
): Promise<AttributeFollowResult> {
	const result: AttributeFollowResult = { products: 0, failed: [] };
	const until = deps.now().getTime() + PASS_MS;
	for (const code of await deps.changes.waiting()) {
		try {
			while (deps.now().getTime() < until) {
				const written = await followAttributePart(deps, code, limit);
				if (!written) break;
				result.products += written.length;
			}
		} catch (error) {
			result.failed.push({ code, error: String(error) });
		}
	}
	return result;
}
