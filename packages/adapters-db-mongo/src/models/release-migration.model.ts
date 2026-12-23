import { type Model, Schema, model, models } from 'mongoose';

/**
 * Data-migration ledger (`releaseMigrations`): one row per migration on this database, written by the release-steps
 * runner. The id is the migration's own id, so a migration can never be claimed or recorded twice (S-07): the row is
 * inserted as `running` before the migration's work starts, then becomes `done` (or `failed`, which the next release
 * runs again). A `running` row left by a runner that stopped mid-way stops the next release for a person. Rows from
 * before the claim (no `status`) are done. Machinery, not shop data.
 */
export type ReleaseMigrationStatus = 'running' | 'done' | 'failed';

export interface ReleaseMigrationDoc {
	_id: string;
	description: string;
	half: 'expand' | 'contract';
	status?: ReleaseMigrationStatus;
	/** The release-steps runner that claimed it, and its `release` lease token. */
	holder?: string;
	token?: string;
	startedAt?: Date;
	result: string;
	/** When it finished (`done` or `failed`). */
	ranAt?: Date;
	ms?: number;
	error?: string;
}

const ReleaseMigrationSchema = new Schema<ReleaseMigrationDoc>(
	{
		_id: { type: String, required: true },
		description: { type: String, required: true },
		half: { type: String, enum: ['expand', 'contract'], required: true },
		status: { type: String, enum: ['running', 'done', 'failed'] },
		holder: { type: String },
		token: { type: String },
		startedAt: { type: Date },
		result: { type: String, default: '' },
		ranAt: { type: Date },
		ms: { type: Number },
		error: { type: String },
	},
	{ collection: 'releaseMigrations', timestamps: false },
);

export const ReleaseMigrationModel: Model<ReleaseMigrationDoc> =
	(models.ReleaseMigration as Model<ReleaseMigrationDoc>) ??
	model<ReleaseMigrationDoc>('ReleaseMigration', ReleaseMigrationSchema);

/**
 * Small facts a release needs to remember in the database (`releaseMarkers`), such as the last
 * search version that was fully built. A release reads them when the search engine itself is
 * unreachable. Machinery, not shop data.
 */
export interface ReleaseMarkerDoc {
	_id: string;
	value: number;
	at: Date;
}

const ReleaseMarkerSchema = new Schema<ReleaseMarkerDoc>(
	{
		_id: { type: String, required: true },
		value: { type: Number, required: true },
		at: { type: Date, required: true },
	},
	{ collection: 'releaseMarkers', timestamps: false },
);

export const ReleaseMarkerModel: Model<ReleaseMarkerDoc> =
	(models.ReleaseMarker as Model<ReleaseMarkerDoc>) ?? model<ReleaseMarkerDoc>('ReleaseMarker', ReleaseMarkerSchema);
