import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { noPlace, type PlaceNeed, type PlaceReach } from '@saha-textile/core-domain';

/**
 * The place marks (Users and Roles round 3, as decided 23 Dec 2026): every admin route says, in its own decorator,
 * how it stands to the locations a person works at or may only look at. One guard reads the marks
 * (`LocationReachGuard`), one resolver per record kind answers a record's locations (`PlaceResolvers`), and one core
 * rule decides (`placeVerdict`). A route with no mark fails `test/place-marks.test.ts`, so a route added later cannot
 * be forgotten the way returns, credit notes, refund vouchers and expense bills were under the older list of paths.
 *
 * "Look" or "act" is said by the mark, never guessed from the HTTP method: a quote or a preview is sent as a POST
 * and only reads, and a GET may write.
 */
export const PLACE_KEY = 'place:marks';

/**
 * Every kind of record that belongs to a location. `PlaceResolvers` must answer each one (a kind without a resolver
 * does not compile).
 */
export const PLACE_KINDS = [
	'order',
	'stockOutNote',
	'taxInvoice',
	'orderReturn',
	'creditNote',
	'debitNote',
	'refundVoucher',
	'paymentDispute',
	'eDocument',
	'purchaseOrder',
	'purchaseEntry',
	'purchaseReturn',
	'stockCount',
	'adjustmentRequest',
	'transfer',
	'expenseBill',
	'fileImport',
	'paymentVoucher',
	'selfInvoice',
	'fixedAsset',
	'govCorrection',
	'cashBox',
	'cashSheet',
	'cashMove',
	'cashClaim',
	'bankAccount',
	'voucher',
	'employee',
	'settlement',
	'paperBook',
] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

/** Where a request names a location. */
export type PlaceSource = 'body' | 'query' | 'params';

export type PlaceMark =
	/** A record under an id in the path: judged by its own locations. */
	| { how: 'record'; kind: PlaceKind; need: PlaceNeed; param: string; from: PlaceSource }
	/**
	 * The request names the location itself (a new record's location, a list of one location). `required`: a
	 * request without one is refused, never given a location silently.
	 */
	| { how: 'named'; need: 'see' | 'act'; from: PlaceSource; field: string; required: boolean }
	/** The handler limits what it returns, or what it changes, to the person's reach (`@Reach()`). */
	| { how: 'reach'; need: 'see' | 'act' }
	/** A figure of the whole company: only for people whose reach is every location. */
	| { how: 'every'; need: 'see' | 'act' }
	/** Not bound to a location, and why. */
	| { how: 'free'; reason: string };

/** Adds a mark to a handler or a class; a route may carry several, and every one must hold. */
function mark(value: PlaceMark): MethodDecorator & ClassDecorator {
	return (target: object, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
		const on = (descriptor ? descriptor.value : target) as object;
		const before = (Reflect.getMetadata(PLACE_KEY, on) as PlaceMark[] | undefined) ?? [];
		Reflect.defineMetadata(PLACE_KEY, [...before, value], on);
	};
}

/**
 * The route works on one record of `kind`, whose id is the path's `:param` (`id` unless named). `see` reads it;
 * `act` changes it or one location's part of it; `actEvery` changes every location's part at once.
 *
 * Outside the person's reach the route answers exactly as for a record that does not exist; in a Can only look
 * location a `see` route opens and an `act` route is refused in words (`location_out_of_scope`).
 *
 * `from`: the id may also be a field of the query or the body (a return made from a purchase entry names the entry
 * in its body). A request that leaves such a field out names no record, and the handler answers that itself.
 */
export const AtPlace = (kind: PlaceKind, need: PlaceNeed, param = 'id', from: PlaceSource = 'params') =>
	mark({ how: 'record', kind, need, param, from });

/**
 * The request names the location in `field` of its body, query or path. With `act` it is a new record's location
 * (or the location a step happens at) and the person must work there; with `see` it narrows a read and the person
 * must be able to see it. A field holding several ids is checked one by one.
 *
 * `required` (the default for `act`): a request with no location is refused with `location_needed`. Optional is
 * for a read that shows the person's whole reach when no location is asked for; such a handler also takes
 * `@Reach()`.
 */
export const PlaceNamed = (
	need: 'see' | 'act',
	from: PlaceSource,
	field = 'locationId',
	options: { required?: boolean } = {},
) => mark({ how: 'named', need, from, field, required: options.required ?? need === 'act' });

/**
 * The handler itself keeps to the person's reach, read with `@Reach()`: a list shows only what they may `see`; a
 * step that touches several records changes only where they may `act`. The mark says so; the handler does it.
 */
export const WithinReach = (need: 'see' | 'act' = 'see') => mark({ how: 'reach', need });

/**
 * A figure of the whole company (the trial balance, the balance sheet, a GST return, a company-wide setting of the
 * books): it cannot be cut down to some locations, so it answers only to people whose reach is every location, to
 * look (`see`) or to change (`act`).
 */
export const EveryPlaceOnly = (need: 'see' | 'act' = 'see') => mark({ how: 'every', need });

/** The route has nothing to do with a location; `reason` says why, and the route test lists it. */
export const NotPlaceBound = (reason: string) => mark({ how: 'free', reason });

/**
 * The person's reach as the place guard worked it out for this request: where they may look (`see`) and where they
 * may change something (`act`), each as "every location, or these". The guard leaves it on the principal for every
 * admin route with a place mark; on a route it did not run for, the reach is no location at all, so a handler that
 * forgot its mark shows nothing rather than everything.
 */
export const Reach = createParamDecorator((_data: unknown, context: ExecutionContext): PlaceReach => {
	const request = context.switchToHttp().getRequest<{ principal?: { reach?: PlaceReach } }>();
	return request.principal?.reach ?? { see: noPlace(), act: noPlace() };
});
