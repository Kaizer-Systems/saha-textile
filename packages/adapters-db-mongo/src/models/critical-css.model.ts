import { type Model, Schema, model, models } from 'mongoose';

/** An answer nobody wrote for this long goes (a build's stylesheets changed, so its keys are no longer asked for). */
export const CRITICAL_CSS_KEEP_SECONDS = 30 * 24 * 60 * 60;

/**
 * The shop's critical CSS answers (`criticalCssAnswers`, droplet brief round 3, F-SHARED-CSS): one row per page type,
 * language, set of stylesheets and section outline, shared by every shop copy. Machinery, not shop data: every row can
 * be worked out again from the shop's pages, so it expires when not written for a month.
 */
export interface CriticalCssDoc {
	_id: string;
	key: string;
	css: string;
	answerShape: string[];
	cssSamples: number;
	/** Gzipped sample page bodies, as the shop sent them (a lean read gives BSON `Binary`, its bytes in `buffer`). */
	samples: Array<Buffer | { buffer: Uint8Array }>;
	allShape: string[];
	/** Raised by every sample added, so two copies adding at once never lose one. */
	version: number;
	updatedAt: Date;
}

const CriticalCssSchema = new Schema<CriticalCssDoc>(
	{
		_id: { type: String, required: true },
		key: { type: String, required: true },
		css: { type: String, default: '' },
		answerShape: { type: [String], default: [] },
		cssSamples: { type: Number, default: 0 },
		samples: { type: [Buffer], default: [] },
		allShape: { type: [String], default: [] },
		version: { type: Number, default: 0 },
		updatedAt: { type: Date, required: true },
	},
	{ collection: 'criticalCssAnswers', timestamps: false, versionKey: false },
);
CriticalCssSchema.index({ updatedAt: 1 }, { expireAfterSeconds: CRITICAL_CSS_KEEP_SECONDS });

export const CriticalCssModel: Model<CriticalCssDoc> =
	(models.CriticalCss as Model<CriticalCssDoc>) ?? model<CriticalCssDoc>('CriticalCss', CriticalCssSchema);
