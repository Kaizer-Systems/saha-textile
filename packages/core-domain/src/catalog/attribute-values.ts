import type {
	AttributeDefinition,
	AttributeDefinitionTerm,
	ProductOptionGroup,
	ProductOptionTerm,
} from '@saha-textile/contracts';

/** What one look of a value holds: a text, the list of its further colours, or nothing when it isn't there. */
type Look = string | readonly string[] | undefined;

/**
 * Something about an attribute's value that was corrected, besides its name: its colours, its default picture or its
 * second line. Both sides name the same fields, the second line one for each language (`subLabel.bn`); undefined stands
 * for a field that isn't there.
 */
export interface ValueCorrection {
	termCode: string;
	was: Readonly<Record<string, Look>>;
	becomes: Readonly<Record<string, Look>>;
}

type ValueLooks = Pick<
	AttributeDefinitionTerm,
	'code' | 'hex' | 'moreHex' | 'swatchAssetId' | 'swatchVersionId' | 'subLabel'
>;

/** Before the language of a second line, in the name of its field. */
const SECOND_LINE = 'subLabel.';

const looksOf = ({
	hex,
	moreHex,
	swatchAssetId,
	swatchVersionId,
	subLabel = {},
}: ValueLooks): ValueCorrection['was'] => ({
	hex,
	moreHex,
	swatchAssetId,
	swatchVersionId,
	...Object.fromEntries(Object.entries(subLabel).map(([language, text]) => [`${SECOND_LINE}${language}`, text])),
});

/** Two looks are the same when they say the same; further colours also stand in the same order. */
const same = (one: Look, other: Look): boolean => JSON.stringify(one) === JSON.stringify(other);

const only = (looks: ValueCorrection['was'], fields: readonly string[]) =>
	Object.fromEntries(fields.map((field) => [field, looks[field]]));

/**
 * What a save of an attribute corrects in the products that offer its values. A product whose value still has what the
 * attribute had (`was`) follows; one that chose a shade or a picture of its own keeps it. A picture and its cut are one
 * choice, and so are all the colours of a value, so they follow together or not at all.
 */
export function valueCorrections(before: readonly ValueLooks[], after: readonly ValueLooks[]): ValueCorrection[] {
	return after.flatMap((value) => {
		const old = before.find((one) => one.code === value.code);
		if (!old) return [];
		const was = looksOf(old);
		const becomes = looksOf(value);
		const secondLines = Object.keys({ ...was, ...becomes }).filter((field) => field.startsWith(SECOND_LINE));
		return [['hex', 'moreHex'], ['swatchAssetId', 'swatchVersionId'], ...secondLines.map((field) => [field])]
			.filter((fields) => fields.some((field) => !same(was[field], becomes[field])))
			.map((fields) => ({ termCode: value.code, was: only(was, fields), becomes: only(becomes, fields) }));
	});
}

/** A value with these of its looks changed; undefined takes one away. */
function withLooks(value: ProductOptionTerm, looks: ValueCorrection['becomes']): ProductOptionTerm {
	const all = Object.entries({ ...looksOf(value), ...looks }).filter(([, look]) => look !== undefined);
	const secondLine = all.filter(([field]) => field.startsWith(SECOND_LINE));
	const {
		hex: _hex,
		moreHex: _moreHex,
		swatchAssetId: _asset,
		swatchVersionId: _version,
		subLabel: _subLabel,
		...rest
	} = value;
	return {
		...rest,
		...Object.fromEntries(all.filter(([field]) => !field.startsWith(SECOND_LINE))),
		...(secondLine.length
			? {
					subLabel: Object.fromEntries(
						secondLine.map(([field, text]) => [field.slice(SECOND_LINE.length), text]),
					),
				}
			: {}),
	} as ProductOptionTerm;
}

/**
 * Options with these corrections made, in their order, each where the value still has what it corrects: what a product
 * that follows the attribute gets (`ProductRepository.followAttribute`), for one that is saved before its turn comes.
 */
export function withCorrections(
	groups: readonly ProductOptionGroup[],
	corrections: readonly { code: string; correction: ValueCorrection }[],
): ProductOptionGroup[] {
	return groups.map((group) => ({
		...group,
		terms: group.terms.map((term) =>
			corrections.reduce((value, { code, correction: { termCode, was, becomes } }) => {
				const has = looksOf(value);
				const still = Object.entries(was).every(([field, look]) => same(has[field], look));
				return code === group.attributeCode && termCode === value.code && still
					? withLooks(value, becomes)
					: value;
			}, term),
		),
	}));
}

/** An option's value that its attribute no longer has, as people know both. */
export interface ValueGone {
	attribute: string;
	value: string;
}

type Options = readonly ProductOptionGroup[];

const valuesOf = (groups: Options, attributeCode: string): readonly ProductOptionTerm[] =>
	groups.find((group) => group.attributeCode === attributeCode)?.terms ?? [];

/** The attributes a save adds to a product, or adds a value of: what `asked` offers and `stored` doesn't. */
export const attributesPickedAnew = (asked: Options, stored: Options): string[] =>
	asked
		.filter(({ attributeCode, terms }) => {
			const had = new Set(valuesOf(stored, attributeCode).map((term) => term.code));
			return terms.some((term) => !had.has(term.code));
		})
		.map((group) => group.attributeCode);

/**
 * What the product form lets a person say of a value, besides its place in the list. A product stored before one of
 * these was added lacks it, which says the same as the empty one the form sends back.
 */
const saidOf = (term: Partial<ProductOptionTerm>): string =>
	JSON.stringify([
		term.swatchAssetId ?? null,
		term.swatchVersionId ?? null,
		term.priceDeltaINR ?? null,
		term.requiresMeasurements ?? false,
		term.addonTemplateIds ?? [],
	]);

/** Whether a person changed a value the product had, or made it the base value. Another one made the base is no change of it. */
const changedByHand = (asked: ProductOptionTerm, stored: ProductOptionTerm): boolean =>
	saidOf(asked) !== saidOf(stored) || (asked.isBase && !stored.isBase);

/** The pictures a form holds for its values that the product as stored doesn't: picked now, or there when it was opened. */
export const picturesOfForm = (asked: Options, stored: Options): string[] => [
	...new Set(
		asked.flatMap(({ attributeCode, terms }) =>
			terms.flatMap(({ code, swatchAssetId }) => {
				const had = valuesOf(stored, attributeCode).find((one) => one.code === code)?.swatchAssetId;
				return swatchAssetId && swatchAssetId !== had ? [swatchAssetId] : [];
			}),
		),
	),
];

/** A value of a form, with the picture and its cut it would have without the form where the form's own is gone. */
function withPictureThere(
	asked: ProductOptionTerm,
	otherwise: Pick<ProductOptionTerm, 'swatchAssetId' | 'swatchVersionId'> | undefined,
	gone: ReadonlySet<string>,
): ProductOptionTerm {
	if (!asked.swatchAssetId || !gone.has(asked.swatchAssetId)) return asked;
	const { swatchAssetId: _picture, swatchVersionId: _cut, ...rest } = asked;
	return {
		...rest,
		...(otherwise?.swatchAssetId ? { swatchAssetId: otherwise.swatchAssetId } : {}),
		...(otherwise?.swatchVersionId ? { swatchVersionId: otherwise.swatchVersionId } : {}),
	};
}

/**
 * The option groups as a save of a product's form writes them. The form carries its own copy of every name, as old as
 * the moment it was opened, so the names come from the attributes instead, and the colours and second line of a value,
 * which the form can't change, from the product as stored or, for a value picked now, from its attribute. So does a
 * picture of the form that is gone from Media (`gonePictures`): the attribute's default picture was replaced while the
 * form was open, and nothing used the old cut any more.
 *
 * `gone` is the first value that its attribute no longer has and that this save brings in or changes by hand. One the
 * product carried before, left as it was, is written as stored: nobody who only corrects a price is stopped by it.
 */
export function optionGroupsAsSaved(
	asked: Options,
	stored: Options,
	attributes: readonly Pick<AttributeDefinition, 'code' | 'label' | 'terms'>[],
	gonePictures: ReadonlySet<string> = new Set(),
): { groups: ProductOptionGroup[]; gone: ValueGone | null } {
	const gone: ValueGone[] = [];
	const groups = asked.map((group) => {
		const attribute = attributes.find((one) => one.code === group.attributeCode);
		const label = attribute?.label ?? group.label;
		const had = valuesOf(stored, group.attributeCode);
		const terms = group.terms.map((sent) => {
			const before = had.find((one) => one.code === sent.code);
			const known = attribute?.terms.find((one) => one.code === sent.code);
			const term = withPictureThere(sent, before ?? known, gonePictures);
			if (!known && (!before || changedByHand(term, before)))
				gone.push({
					attribute: label.en || group.attributeCode,
					value: (before ?? term).label.en || term.code,
				});
			const { hex, moreHex, subLabel } = before ?? known ?? term;
			const { code, label: named, subLabel: _subLabel, isBase, hex: _hex, moreHex: _moreHex, ...choices } = term;
			return {
				code,
				label: (known ?? before)?.label ?? named,
				...(subLabel ? { subLabel } : {}),
				isBase,
				...(hex ? { hex } : {}),
				...(moreHex ? { moreHex } : {}),
				...choices,
			};
		});
		return { ...group, label, terms };
	});
	return { groups, gone: gone[0] ?? null };
}
