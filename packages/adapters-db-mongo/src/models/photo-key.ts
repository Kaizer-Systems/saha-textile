import type { Schema } from 'mongoose';

import { IS_TEXT } from './is-text';

/**
 * The index behind "who names this file?" (`MEDIA_OWNER_REGISTRY`), over the records that name one. The question is
 * asked for every page of the Media library and before a file is deleted, and without it each would read every
 * voucher, bill or order.
 */
export const photoKey = (schema: Schema, ...paths: readonly string[]): void => {
	for (const path of paths) schema.index({ [path]: 1 }, { partialFilterExpression: { [path]: IS_TEXT } });
};
