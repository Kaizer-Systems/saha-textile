import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

/** One import under way for a kind and a place, also of two begun at the same moment; listed in `once-per.ts`. */
export const IMPORT_UNDER_WAY_KEY = {
	key: { place: 1 },
	partialFilterExpression: { underWay: true },
} as const;

/** The start of the name of each import's own collection of waiting rows; the import's id follows. It goes with the import. */
export const IMPORT_ROWS_PREFIX = 'importRows_';

/**
 * A file brought in, and how far that is (`fileImports`): the one record a worker goes on from. `place` is its kind and place
 * as one text, `underWay` whether it isn't over; both are worked out where it is saved.
 */
const FileImportSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		place: { type: String, required: true },
		underWay: { type: Boolean, required: true },
		state: { type: String, required: true },
		tidied: { type: Boolean, required: true },
		startedBy: { type: String, default: null },
		movedAt: { type: String, required: true },
	},
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		minimize: false,
		collection: COLLECTION_NAMES.FileImport,
	},
);
FileImportSchema.index(IMPORT_UNDER_WAY_KEY.key, {
	unique: true,
	partialFilterExpression: IMPORT_UNDER_WAY_KEY.partialFilterExpression,
});
// What the worker does next: only what isn't tidied can have work, and the one that moved longest ago comes first.
FileImportSchema.index({ tidied: 1, movedAt: 1 });
// What the bell tells the one who began it.
FileImportSchema.index({ startedBy: 1, movedAt: -1 });

export const FileImportModel: Model<AggregateDoc> =
	(models.FileImport as Model<AggregateDoc>) ?? model<AggregateDoc>('FileImport', FileImportSchema);

/**
 * A row with something marked in it, of a file that counts (`fileImportRows`): as it was at that moment, on purpose, with the
 * answer somebody gave it. `list` is its place among those a person is shown, as in the import's own collection before.
 */
const FileImportRowSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		importId: { type: String, required: true },
		list: { type: Number, required: true },
		row: { type: Number, required: true },
	},
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		minimize: false,
		collection: COLLECTION_NAMES.FileImportRow,
	},
);
FileImportRowSchema.index({ importId: 1, list: 1, row: 1 });

export const FileImportRowModel: Model<AggregateDoc> =
	(models.FileImportRow as Model<AggregateDoc>) ?? model<AggregateDoc>('FileImportRow', FileImportRowSchema);
