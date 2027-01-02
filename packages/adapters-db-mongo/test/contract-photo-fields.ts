import * as contracts from '@saha-textile/contracts';
import type { ZodType } from 'zod';

/** A field of a contract that can hold the id of a photo or file of Media, and the object that declares it. */
export interface PhotoField {
	path: string;
	declaredIn: ZodType;
}

/**
 * A text field of this name can hold an id of Media: `proofMediaId`, `assetIds`, `ewayBillPdfId`, `bannerImage`.
 * `assetId` counts also where the ledger means a fixed asset: the test's list says which those are.
 */
const KINDS = 'Asset|Media|Photo|Image|Picture|Icon|Logo|Seal|Cover|Banner|Poster|Scan|Pdf|File|Attachment|Certificate';
export const PHOTO_FIELD = new RegExp(`(^(${KINDS.toLowerCase()})|(${KINDS}))(Ids?)?$`);

type Inner = { _zod?: { def: Record<string, unknown> & { type: string } } };

/** Every field of a contract whose name is one a photo's id has, wherever in it it stands. */
export function photoFields(contract: unknown): PhotoField[] {
	const found = new Map<string, PhotoField>();
	const walk = (schema: unknown, path: readonly string[], owner: ZodType | null, above: readonly unknown[]): void => {
		const def = (schema as Inner | undefined)?._zod?.def;
		if (!def || above.includes(schema)) return;
		const next = (inner: unknown, key: readonly string[] = [], within = owner): void =>
			walk(inner, [...path, ...key], within, [...above, schema]);
		if (def.type === 'object') {
			for (const [key, field] of Object.entries(def['shape'] as Record<string, ZodType>))
				next(field, [key], schema as ZodType);
		} else if (def.type === 'string') {
			if (owner && PHOTO_FIELD.test(path.at(-1) as string))
				found.set(path.join('.'), { path: path.join('.'), declaredIn: owner });
		} else if (def.type === 'lazy') {
			next((def['getter'] as () => ZodType)());
		} else {
			// Lists, records, unions, pipes and the wrappers hold their inner contracts under one of these names.
			for (const key of ['element', 'valueType', 'innerType', 'in', 'out', 'left', 'right']) next(def[key]);
			for (const key of ['options', 'items'])
				for (const one of (def[key] as unknown[] | undefined) ?? []) next(one);
		}
	};
	walk(contract, [], null, []);
	return [...found.values()];
}

/** The contracts by name. */
export const CONTRACTS = Object.entries(contracts as Record<string, unknown>).filter(
	([, value]) => !!(value as Inner | null)?._zod,
);
