import type { AttributeDefinitionTerm } from '@saha-textile/contracts';

/**
 * Something about an attribute's value that was corrected, besides its name: its shade, its default picture or its
 * second line. Both sides name the same fields, the second line one for each language (`subLabel.bn`); undefined stands
 * for a field that isn't there.
 */
export interface ValueCorrection {
	termCode: string;
	was: Readonly<Record<string, string | undefined>>;
	becomes: Readonly<Record<string, string | undefined>>;
}

type ValueLooks = Pick<AttributeDefinitionTerm, 'code' | 'hex' | 'swatchAssetId' | 'swatchVersionId' | 'subLabel'>;

const looksOf = ({ hex, swatchAssetId, swatchVersionId, subLabel = {} }: ValueLooks): ValueCorrection['was'] => ({
	hex,
	swatchAssetId,
	swatchVersionId,
	...Object.fromEntries(Object.entries(subLabel).map(([language, text]) => [`subLabel.${language}`, text])),
});

const only = (looks: ValueCorrection['was'], fields: readonly string[]) =>
	Object.fromEntries(fields.map((field) => [field, looks[field]]));

/**
 * What a save of an attribute corrects in the products that offer its values. A product whose value still has what the
 * attribute had (`was`) follows; one that chose a shade or a picture of its own keeps it. A picture and its cut are one
 * choice, so they follow together or not at all.
 */
export function valueCorrections(before: readonly ValueLooks[], after: readonly ValueLooks[]): ValueCorrection[] {
	return after.flatMap((value) => {
		const old = before.find((one) => one.code === value.code);
		if (!old) return [];
		const was = looksOf(old);
		const becomes = looksOf(value);
		const secondLines = Object.keys({ ...was, ...becomes }).filter((field) => field.startsWith('subLabel.'));
		return [['hex'], ['swatchAssetId', 'swatchVersionId'], ...secondLines.map((field) => [field])]
			.filter((fields) => fields.some((field) => was[field] !== becomes[field]))
			.map((fields) => ({ termCode: value.code, was: only(was, fields), becomes: only(becomes, fields) }));
	});
}
