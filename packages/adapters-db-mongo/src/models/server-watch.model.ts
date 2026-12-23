import { type Model, Schema, model, models } from 'mongoose';

/** A watcher's report is dropped by the database a day after its last write; a rotation is kept. */
export const SERVER_WATCH_REPORT_KEEP_SECONDS = 24 * 60 * 60;

/**
 * The servers' health watchers (`serverWatches`, droplet brief R3-E d): one row per watcher with its latest report
 * (`report:<watcher>`), and one per server whose rotation the watchers changed (`rotation:<server>`). Times are the
 * database's. Machinery, not shop data.
 */
export interface ServerWatchDoc {
	_id: string;
	kind: 'report' | 'rotation';
	watcher?: string;
	self?: { privateAddress: string | null; publicAddress: string | null; parts: string[] };
	views?: Array<{ server: string; ok: boolean; since: string; detail: string }>;
	server?: string;
	state?: 'in' | 'out';
	by?: string;
	at: Date;
}

const ServerWatchSchema = new Schema<ServerWatchDoc>(
	{
		_id: { type: String, required: true },
		kind: { type: String, enum: ['report', 'rotation'], required: true },
		watcher: { type: String },
		self: { type: Schema.Types.Mixed },
		views: { type: Schema.Types.Mixed },
		server: { type: String },
		state: { type: String, enum: ['in', 'out'] },
		by: { type: String },
		at: { type: Date, required: true },
	},
	{ collection: 'serverWatches', timestamps: false, versionKey: false },
);
// Reports of a server that left the layout go by themselves; rotations stay until the next change.
ServerWatchSchema.index(
	{ at: 1 },
	{ expireAfterSeconds: SERVER_WATCH_REPORT_KEEP_SECONDS, partialFilterExpression: { kind: 'report' } },
);

export const ServerWatchModel: Model<ServerWatchDoc> =
	(models.ServerWatch as Model<ServerWatchDoc>) ?? model<ServerWatchDoc>('ServerWatch', ServerWatchSchema);
