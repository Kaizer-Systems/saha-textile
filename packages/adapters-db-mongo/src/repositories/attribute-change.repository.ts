import { randomUUID } from 'node:crypto';

import type {
	AttributeChange,
	AttributeChangeRepository,
	TransactionContext,
	ValueCorrection,
} from '@saha-textile/core-domain';

import {
	type AttributeChangeCorrectionDoc,
	type AttributeChangeDoc,
	AttributeChangeModel,
} from '../models/attribute-change.model';
import { sessionFrom } from '../transaction-manager';

const stored = ({ termCode, was, becomes }: ValueCorrection): AttributeChangeCorrectionDoc => ({
	termCode,
	fields: Object.keys(becomes).map((field) => ({
		field,
		was: was[field] ?? null,
		becomes: becomes[field] ?? null,
	})),
});

const toCorrection = ({ termCode, fields }: AttributeChangeCorrectionDoc): ValueCorrection => {
	const side = (which: 'was' | 'becomes') =>
		Object.fromEntries(fields.map((one) => [one.field, one[which] ?? undefined]));
	return { termCode, was: side('was'), becomes: side('becomes') };
};

export class MongoAttributeChangeRepository implements AttributeChangeRepository {
	async ask(
		code: string,
		corrections: readonly ValueCorrection[],
		at: Date,
		context?: TransactionContext,
	): Promise<void> {
		const session = sessionFrom(context);
		// Two saves of one attribute write the attribute both, so the second runs again and sees the row of the first.
		const last = await AttributeChangeModel.findOne({ code }, { order: 1 })
			.sort({ order: -1 })
			.session(session ?? null)
			.lean<Pick<AttributeChangeDoc, 'order'>>()
			.exec();
		await AttributeChangeModel.create(
			[
				{
					_id: `atc_${randomUUID()}`,
					code,
					order: (last?.order ?? 0) + 1,
					corrections: corrections.map(stored),
					after: '',
					askedAt: at,
				},
			],
			{ session },
		);
	}

	async waiting(): Promise<string[]> {
		const rows = await AttributeChangeModel.aggregate<{ _id: string }>([
			{ $group: { _id: '$code', askedAt: { $min: '$askedAt' } } },
			{ $sort: { askedAt: 1, _id: 1 } },
		]).exec();
		return rows.map((row) => row._id);
	}

	async next(code: string, context?: TransactionContext): Promise<AttributeChange | null> {
		const rows = await this.rows([code], context);
		const first = rows[0];
		return first
			? {
					id: first._id,
					corrections: rows.flatMap((row) => row.corrections.map(toCorrection)),
					after: first.after,
				}
			: null;
	}

	async corrections(
		codes: readonly string[],
		context?: TransactionContext,
	): Promise<{ code: string; correction: ValueCorrection }[]> {
		return (await this.rows(codes, context)).flatMap(({ code, corrections }) =>
			corrections.map((correction) => ({ code, correction: toCorrection(correction) })),
		);
	}

	/** The changes waiting for these attributes, those of each in the order they were saved. */
	private rows(codes: readonly string[], context?: TransactionContext): Promise<AttributeChangeDoc[]> {
		return AttributeChangeModel.find({ code: { $in: [...codes] } })
			.sort({ code: 1, order: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AttributeChangeDoc[]>()
			.exec();
	}

	async moveOn(id: string, after: string, context?: TransactionContext): Promise<void> {
		await AttributeChangeModel.updateOne(
			{ _id: id },
			{ $set: { after } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async end(id: string, context?: TransactionContext): Promise<void> {
		await AttributeChangeModel.deleteOne({ _id: id }, { session: sessionFrom(context) }).exec();
	}

	async endAll(code: string, context?: TransactionContext): Promise<void> {
		await AttributeChangeModel.deleteMany({ code }, { session: sessionFrom(context) }).exec();
	}
}
