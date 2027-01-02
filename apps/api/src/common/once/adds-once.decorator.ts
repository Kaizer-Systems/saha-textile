import { SetMetadata } from '@nestjs/common';
import type { OnceAdded } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../../auth/session.guard';
import type { OnceKind } from './once-kinds';

export const ADDS_ONCE_KEY = 'once:adds';

/** A save that is done already, as its second answer is worked out from it. */
export interface DoneSave {
	/** The first record it added; nearly every save adds one. */
	readonly id: string;
	readonly added: readonly OnceAdded[];
	readonly principal: AuthenticatedPrincipal | undefined;
	/** The path's values and the contents, both as the first time: a second answer is only given to the same save. */
	readonly params: Readonly<Record<string, string>>;
	readonly body: unknown;
}

/** What tells one save of a route from another, where not all of its saves are alike. */
export interface OnceSaysMore {
	/** The saves that add something, by their contents; the others write over what is there already, and need no key. */
	readonly when?: (body: unknown) => boolean;
	/** Fields the page makes anew at every press (a hold on storage): the same save sent again has another one. */
	readonly apart?: readonly string[];
	/** The answers that say nothing was added (none of the products picked can join a sale): the key isn't kept then. */
	readonly nothing?: (answer: unknown) => boolean;
}

/** What a route marked `@AddsOnce` says of itself. */
export interface OnceMark extends OnceSaysMore {
	readonly kind: OnceKind;
	/** The second answer; null where the route adds several, and its service finds each again by itself. */
	readonly again: ((controller: never, save: DoneSave) => unknown) | null;
}

/**
 * The route adds something, and adds it once: a form saved twice, or saved again after its answer got lost, adds one
 * record. The page sends the form's once-only key with every try (`ONCE_KEY_HEADER`); a request without one is refused.
 * The service adds inside `addingOnce(…, kind, …)`, which keeps the key in the record's own step.
 *
 * `again` is the answer to a save that is done: the record read as it is now, in the shape the route answers with.
 *
 * ```ts
 * @Post()
 * @AddsOnce<SuppliersController>('supplier', (suppliers, { id }) => suppliers.get(id))
 * ```
 */
export const AddsOnce = <Controller>(
	kind: OnceKind,
	again: (controller: Controller, save: DoneSave) => unknown,
	more: OnceSaysMore = {},
) => SetMetadata<string, OnceMark>(ADDS_ONCE_KEY, { ...more, kind, again });

/**
 * The route adds several records, each for itself, and says of each what became of it (copies of twenty products). The
 * service adds each inside `addingEachOnce(…, kind, …)`: the same form sent again runs again, finds those it had added,
 * and adds the ones that failed.
 */
export const AddsEachOnce = (kind: OnceKind) => SetMetadata<string, OnceMark>(ADDS_ONCE_KEY, { kind, again: null });
