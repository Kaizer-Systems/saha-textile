import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * Page Builder storage (brief PG-4, FX-11). One store for every page type: a page (type + target) holds its
 * schedule; a layout belongs to one page; its content is append-only revisions; saved blocks are sections kept on
 * their own. Sections are stored as the contract validated them (Mixed), with their schema version on each, and
 * `minimize: false` keeps their empty word fields, so a revision reads back exactly as it was written.
 */
export interface BuilderPageDoc {
	/** `{pageType}:{target}`, e.g. `home:page`. */
	_id: string;
	pageType: string;
	target: string;
	schedule: Array<{ revisionId: string; layoutId: string; from: Date; until: Date | null; by: string | null }>;
	/** The page's own settings (P3), as the contract validated them; null until first saved. */
	settings?: unknown;
	/** When the settings were last saved; `updatedAt` also moves with the schedule. */
	settingsUpdatedAt?: Date | null;
	/** SG-15: on the shop's fixed code since a super admin said so. */
	safeMode?: { by: string | null; at: Date } | null;
	/** E5: Go Lives waiting for pictures, as the contract validated them (times as ISO text). */
	pending?: unknown[];
	updatedAt: Date;
}

export interface PageLayoutDoc {
	_id: string;
	pageType: string;
	target: string;
	name: string;
	template: string | null;
	draftRevisionId: string | null;
	lastLiveRevisionId: string | null;
	/** The draft's revision number, so the next save takes the next one atomically. */
	revisionCount: number;
	/** Who is editing it (FX-11): a heartbeat every 30 s keeps it; older than 2 minutes, anyone may take it. */
	lock?: { holder: string; since: Date; heartbeatAt: Date } | null;
	/** Preview codes (used once within a minute) and the sessions they open (an hour), hashed (step 6, FX-5). */
	previewTokens?: Array<{
		hash: string;
		kind: 'code' | 'session';
		/** A saved revision to show instead of the draft (History's Look); null for the draft. */
		revisionId?: string | null;
		expiresAt: Date;
		usedAt: Date | null;
	}>;
	/** SG-18: someone asked for a review of this layout. */
	reviewRequest?: { by: string | null; at: Date; note: string } | null;
	createdAt: Date;
	updatedAt: Date;
	updatedBy: string | null;
}

export interface LayoutRevisionDoc {
	_id: string;
	layoutId: string;
	number: number;
	sections: unknown[];
	/** Every photo the sections show, for Media's use count (drafts, scheduled and live all count). */
	assetIds: string[];
	createdAt: Date;
	createdBy: string | null;
	wentLiveAt: Date | null;
}

export interface SavedBlockDoc {
	_id: string;
	name: string;
	section: unknown;
	assetIds: string[];
	createdAt: Date;
	updatedAt: Date;
	updatedBy: string | null;
}

const BuilderPageSchema = new Schema<BuilderPageDoc>(
	{
		_id: { type: String, required: true },
		pageType: { type: String, required: true },
		target: { type: String, required: true },
		schedule: {
			type: [
				{
					_id: false,
					revisionId: { type: String, required: true },
					layoutId: { type: String, required: true },
					from: { type: Date, required: true },
					until: { type: Date, default: null },
					by: { type: String, default: null },
				},
			],
			default: [],
		},
		settings: { type: Schema.Types.Mixed, default: null },
		settingsUpdatedAt: { type: Date, default: null },
		safeMode: {
			type: new Schema(
				{ by: { type: String, default: null }, at: { type: Date, required: true } },
				{ _id: false },
			),
			default: null,
		},
		pending: { type: [Schema.Types.Mixed], default: [] },
		updatedAt: { type: Date, required: true },
	},
	{ collection: COLLECTION_NAMES.BuilderPage, timestamps: false, minimize: false },
);

const PageLayoutSchema = new Schema<PageLayoutDoc>(
	{
		_id: { type: String, required: true },
		pageType: { type: String, required: true },
		target: { type: String, required: true },
		name: { type: String, required: true },
		template: { type: String, default: null },
		draftRevisionId: { type: String, default: null },
		lastLiveRevisionId: { type: String, default: null },
		revisionCount: { type: Number, default: 0 },
		lock: {
			type: new Schema(
				{
					holder: { type: String, required: true },
					since: { type: Date, required: true },
					heartbeatAt: { type: Date, required: true },
				},
				{ _id: false },
			),
			default: null,
		},
		previewTokens: {
			type: [
				{
					_id: false,
					hash: { type: String, required: true },
					kind: { type: String, enum: ['code', 'session'], required: true },
					revisionId: { type: String, default: null },
					expiresAt: { type: Date, required: true },
					usedAt: { type: Date, default: null },
				},
			],
			default: [],
		},
		reviewRequest: {
			type: new Schema(
				{
					by: { type: String, default: null },
					at: { type: Date, required: true },
					note: { type: String, default: '' },
				},
				{ _id: false },
			),
			default: null,
		},
		createdAt: { type: Date, required: true },
		updatedAt: { type: Date, required: true },
		updatedBy: { type: String, default: null },
	},
	{ collection: COLLECTION_NAMES.PageLayout, timestamps: false },
);
PageLayoutSchema.index({ 'reviewRequest.at': -1 }, { sparse: true });
PageLayoutSchema.index({ pageType: 1, target: 1, updatedAt: -1 });
PageLayoutSchema.index({ 'previewTokens.hash': 1 }, { sparse: true });

const LayoutRevisionSchema = new Schema<LayoutRevisionDoc>(
	{
		_id: { type: String, required: true },
		layoutId: { type: String, required: true },
		number: { type: Number, required: true },
		sections: { type: [Schema.Types.Mixed], default: [] },
		assetIds: { type: [String], default: [] },
		createdAt: { type: Date, required: true },
		createdBy: { type: String, default: null },
		wentLiveAt: { type: Date, default: null },
	},
	{ collection: COLLECTION_NAMES.PageLayoutRevision, timestamps: false, minimize: false },
);
LayoutRevisionSchema.index({ layoutId: 1, number: -1 }, { unique: true });
LayoutRevisionSchema.index({ assetIds: 1 });

const SavedBlockSchema = new Schema<SavedBlockDoc>(
	{
		_id: { type: String, required: true },
		name: { type: String, required: true },
		section: { type: Schema.Types.Mixed, required: true },
		assetIds: { type: [String], default: [] },
		createdAt: { type: Date, required: true },
		updatedAt: { type: Date, required: true },
		updatedBy: { type: String, default: null },
	},
	{ collection: COLLECTION_NAMES.SavedBlock, timestamps: false, minimize: false },
);
SavedBlockSchema.index({ assetIds: 1 });

/**
 * A one-minute preview code for a preview with no layout record (the bundle builder's, target `bundle:<productId>`).
 * `_id` is the code's hash; the code itself is never stored.
 */
export interface PreviewCodeDoc {
	_id: string;
	target: string;
	by: string | null;
	expiresAt: Date;
	usedAt: Date | null;
}

const PreviewCodeSchema = new Schema<PreviewCodeDoc>(
	{
		_id: { type: String, required: true },
		target: { type: String, required: true },
		by: { type: String, default: null },
		expiresAt: { type: Date, required: true },
		usedAt: { type: Date, default: null },
	},
	{ collection: COLLECTION_NAMES.PreviewCode, timestamps: false },
);
/** The database removes a code once its minute is over. */
PreviewCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PreviewCodeModel: Model<PreviewCodeDoc> =
	(models.PreviewCode as Model<PreviewCodeDoc>) ?? model<PreviewCodeDoc>('PreviewCode', PreviewCodeSchema);
export const BuilderPageModel: Model<BuilderPageDoc> =
	(models.BuilderPage as Model<BuilderPageDoc>) ?? model<BuilderPageDoc>('BuilderPage', BuilderPageSchema);
export const PageLayoutModel: Model<PageLayoutDoc> =
	(models.PageLayout as Model<PageLayoutDoc>) ?? model<PageLayoutDoc>('PageLayout', PageLayoutSchema);
export const PageLayoutRevisionModel: Model<LayoutRevisionDoc> =
	(models.PageLayoutRevision as Model<LayoutRevisionDoc>) ??
	model<LayoutRevisionDoc>('PageLayoutRevision', LayoutRevisionSchema);
export const SavedBlockModel: Model<SavedBlockDoc> =
	(models.SavedBlock as Model<SavedBlockDoc>) ?? model<SavedBlockDoc>('SavedBlock', SavedBlockSchema);
