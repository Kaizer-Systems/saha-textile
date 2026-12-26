/**
 * "This field holds a text", as the filter of a partial index: `{ email: IS_TEXT }` keeps the rows with an email and
 * leaves out the ones with none, so a unique index allows any number without.
 *
 * It says "from the empty text on", which holds the same rows as `{ $type: 'string' }`. MongoDB uses a partial index
 * only for a query it can tell lies within the filter. It can tell that of `{ email: 'a@b.in' }` and "from the empty
 * text on", and not of the same query and a type: every lookup, and every update that names the row by that field,
 * would read the whole collection.
 *
 * An index whose reads name the type themselves (`{ holdUntil: { $type: 'string', $lte: now } }`) keeps the type.
 */
export const IS_TEXT = { $gte: '' } as const;
