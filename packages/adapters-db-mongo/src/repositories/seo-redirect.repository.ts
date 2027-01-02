import { randomUUID } from 'node:crypto';

import type { SeoRedirect } from '@saha-textile/contracts';
import {
	collapseRedirectTarget,
	OLD_ADDRESSES_TURN,
	type SeoRedirectRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { CashTurnModel } from '../models/cash.model';
import { SeoRedirectModel, type SeoRedirectDoc } from '../models/merchandising.model';
import { sessionFrom } from '../transaction-manager';

const iso = (value?: Date): string | undefined => (value ? new Date(value).toISOString() : undefined);

function toRow(doc: SeoRedirectDoc): SeoRedirect {
	return {
		id: doc._id,
		sourcePath: doc.sourcePath,
		statusCode: doc.statusCode,
		targetPath: doc.targetPath,
		reason: doc.reason as SeoRedirect['reason'],
		entityType: doc.entityType,
		entityId: doc.entityId,
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	};
}

export class MongoSeoRedirectRepository implements SeoRedirectRepository {
	async list(context?: TransactionContext): Promise<SeoRedirect[]> {
		const docs = await SeoRedirectModel.find()
			.session(sessionFrom(context) ?? null)
			.lean<SeoRedirectDoc[]>()
			.exec();
		return docs.map(toRow);
	}

	async findBySource(sourcePath: string, context?: TransactionContext): Promise<SeoRedirect | null> {
		const doc = await SeoRedirectModel.findOne({ sourcePath })
			.session(sessionFrom(context) ?? null)
			.lean<SeoRedirectDoc>()
			.exec();
		return doc ? toRow(doc) : null;
	}

	/** The turn of every step that changes an old address; a write on its own (a seed) has no step to keep apart. */
	private async takeTurn(context?: TransactionContext): Promise<void> {
		const session = sessionFrom(context);
		if (!session) return;
		await CashTurnModel.updateOne(
			{ _id: OLD_ADDRESSES_TURN },
			{ $inc: { turns: 1 }, $set: { expiresAt: null } },
			{ upsert: true, session },
		).exec();
	}

	/**
	 * Saves one row after collapsing any chain. The other rows are the chain;
	 * this source is excluded so a rename of an existing row cannot point at itself.
	 */
	async save(row: SeoRedirect, context?: TransactionContext): Promise<SeoRedirect> {
		await this.takeTurn(context);
		const others = (await this.list(context)).filter((existing) => existing.sourcePath !== row.sourcePath);
		const collapsed = collapseRedirectTarget(row.sourcePath, row.targetPath, row.statusCode, others);
		if ('error' in collapsed) throw new Error('redirect loop');
		const id = row.id || randomUUID();
		const { statusCode, targetPath } = collapsed;
		const doc = await SeoRedirectModel.findByIdAndUpdate(
			id,
			{
				$set: {
					sourcePath: row.sourcePath,
					statusCode,
					...(targetPath ? { targetPath } : {}),
					reason: row.reason,
					entityType: row.entityType,
					entityId: row.entityId,
				},
				// A 410 leads nowhere: the target the row had before goes.
				...(targetPath ? {} : { $unset: { targetPath: 1 } }),
			},
			{ upsert: true, returnDocument: 'after', session: sessionFrom(context) ?? undefined },
		)
			.lean<SeoRedirectDoc>()
			.exec();
		return toRow(doc as SeoRedirectDoc);
	}

	async remove(sourcePath: string, context?: TransactionContext): Promise<void> {
		await this.takeTurn(context);
		await SeoRedirectModel.deleteOne({ sourcePath }, { session: sessionFrom(context) ?? undefined }).exec();
	}
}
