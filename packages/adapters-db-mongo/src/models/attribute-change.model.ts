import { type Model, Schema, model, models } from 'mongoose';

/** One corrected look of a value: a text, or the list of its further colours. One it didn't have, or no longer has, is null. */
type StoredLook = string | readonly string[] | null;

export interface AttributeChangeCorrectionDoc {
	termCode: string;
	fields: { field: string; was: StoredLook; becomes: StoredLook }[];
}

/**
 * Changes of attributes that products have yet to follow (`attributeChanges`), one row a save, written in the step of that
 * save. The worker writes the products part by part, notes here how far it has come, and takes the row away at the end,
 * so the collection is empty most of the time. Machinery, not shop data.
 */
export interface AttributeChangeDoc {
	_id: string;
	code: string;
	/** Its place among the changes of the same attribute, which are followed one after the other. */
	order: number;
	corrections: AttributeChangeCorrectionDoc[];
	/** The last product that has followed, in id order; '' before the first. */
	after: string;
	askedAt: Date;
}

const AttributeChangeSchema = new Schema<AttributeChangeDoc>(
	{
		_id: { type: String, required: true },
		code: { type: String, required: true },
		order: { type: Number, required: true },
		corrections: {
			type: [
				new Schema<AttributeChangeCorrectionDoc>(
					{
						termCode: { type: String, required: true },
						fields: [
							new Schema<AttributeChangeCorrectionDoc['fields'][number]>(
								{
									field: { type: String, required: true },
									was: { type: Schema.Types.Mixed, default: null },
									becomes: { type: Schema.Types.Mixed, default: null },
								},
								{ _id: false },
							),
						],
					},
					{ _id: false },
				),
			],
			default: [],
		},
		after: { type: String, default: '' },
		askedAt: { type: Date, required: true },
	},
	{ collection: 'attributeChanges', timestamps: false },
);

/** The next change of an attribute, and its last one. */
AttributeChangeSchema.index({ code: 1, order: 1 });

export const AttributeChangeModel: Model<AttributeChangeDoc> =
	(models.AttributeChange as Model<AttributeChangeDoc>) ??
	model<AttributeChangeDoc>('AttributeChange', AttributeChangeSchema);
