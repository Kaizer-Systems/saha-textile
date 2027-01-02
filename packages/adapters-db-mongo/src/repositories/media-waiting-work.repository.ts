import type { MediaWaitingWorkPort, WaitingMediaAsset, WaitingMediaReplace } from '@saha-textile/core-domain';

import { MediaZipModel } from '../models/media-library.model';
import { MediaAssetModel } from '../models/media.model';

interface WaitingAssetRow {
	_id: string;
	cutFrom?: { assetId?: string } | null;
	processing: { attempts?: number };
	updatedAt: Date;
}

interface ReplacingRow {
	_id: string;
	replacing: { phase: 'queued' | 'making'; startedAt?: string; stops?: number };
	updatedAt: Date;
}

const toWaiting = (row: WaitingAssetRow): WaitingMediaAsset => ({
	assetId: row._id,
	cut: !!row.cutFrom?.assetId,
	changedAt: row.updatedAt.toISOString(),
	attempts: row.processing.attempts ?? 0,
});

/**
 * The records the Redis safety net reads (owner pick R3-D a): media work MongoDB says is waiting. Reads use the
 * partial indexes on `processing.state`, `versions.state` and `replacing.phase` (and the .zip sweep's index); every reset is one
 * conditional update that matches the record only while its state and `updatedAt` are still what was read.
 */
export class MongoMediaWaitingWorkRepository implements MediaWaitingWorkPort {
	private async assetsIn(waits: Record<string, string>, before: string, limit: number) {
		const rows = await MediaAssetModel.find(
			{ ...waits, updatedAt: { $lt: new Date(before) }, deletedAt: null },
			{ cutFrom: 1, 'processing.attempts': 1, updatedAt: 1 },
		)
			.sort({ updatedAt: 1 })
			.limit(limit)
			.lean<WaitingAssetRow[]>()
			.exec();
		return rows.map(toWaiting);
	}

	queuedAssets(before: string, limit: number): Promise<WaitingMediaAsset[]> {
		return this.assetsIn({ 'processing.state': 'queued' }, before, limit);
	}

	processingAssets(before: string, limit: number): Promise<WaitingMediaAsset[]> {
		return this.assetsIn({ 'processing.state': 'processing' }, before, limit);
	}

	versionsWaiting(before: string, limit: number): Promise<WaitingMediaAsset[]> {
		return this.assetsIn({ 'versions.state': 'making', 'processing.state': 'ready' }, before, limit);
	}

	private async move(
		filter: Record<string, unknown>,
		$set: Record<string, unknown>,
		$inc: Record<string, number> = {},
	): Promise<boolean> {
		const result = await MediaAssetModel.updateOne(filter, { $set, $inc }).exec();
		return result.modifiedCount === 1;
	}

	requeueProcessing(assetId: string, changedAt: string): Promise<boolean> {
		return this.move(
			{ _id: assetId, 'processing.state': 'processing', updatedAt: new Date(changedAt) },
			{ 'processing.state': 'queued' },
		);
	}

	async failProcessing(assetId: string, changedAt: string, reason: string): Promise<boolean> {
		// The photo had its pictures before (`wasReady` in core-domain says the same of one read).
		const wasReady = {
			$or: [
				{ $gt: ['$processing.processedAt', null] },
				{ $gt: [{ $size: { $ifNull: ['$derivatives', []] } }, 0] },
			],
		};
		const settled = {
			$map: {
				input: '$versions',
				as: 'v',
				in: {
					$cond: [
						{ $eq: ['$$v.state', 'making'] },
						{ $mergeObjects: ['$$v', { state: 'failed', error: { $literal: reason } }] },
						'$$v',
					],
				},
			},
		};
		const result = await MediaAssetModel.updateOne(
			{
				_id: assetId,
				'processing.state': { $in: ['queued', 'processing', 'failed'] },
				updatedAt: new Date(changedAt),
			},
			[
				{
					$set: {
						'processing.state': { $cond: [wasReady, 'ready', 'failed'] },
						'processing.error': { $cond: [wasReady, null, { $literal: reason }] },
						versions: { $cond: [{ $isArray: '$versions' }, settled, '$$REMOVE'] },
						updatedAt: '$$NOW',
					},
				},
			],
			{ updatePipeline: true },
		).exec();
		return result.modifiedCount === 1;
	}

	async replacingAssets(before: string, limit: number): Promise<WaitingMediaReplace[]> {
		const rows = await MediaAssetModel.find(
			{ 'replacing.phase': { $in: ['queued', 'making'] }, updatedAt: { $lt: new Date(before) }, deletedAt: null },
			{ replacing: 1, updatedAt: 1 },
		)
			.sort({ updatedAt: 1 })
			.limit(limit)
			.lean<ReplacingRow[]>()
			.exec();
		return rows.map((row) => ({
			assetId: row._id,
			phase: row.replacing.phase,
			changedAt: row.updatedAt.toISOString(),
			startedAt: row.replacing.startedAt ?? row.updatedAt.toISOString(),
			stops: row.replacing.stops ?? 0,
		}));
	}

	requeueReplace(assetId: string, changedAt: string): Promise<boolean> {
		return this.move(
			{ _id: assetId, 'replacing.phase': 'making', updatedAt: new Date(changedAt) },
			{ 'replacing.phase': 'queued', 'replacing.made': 0 },
			{ 'replacing.stops': 1 },
		);
	}

	failReplace(assetId: string, changedAt: string, reason: string): Promise<boolean> {
		return this.move(
			{ _id: assetId, 'replacing.phase': 'making', updatedAt: new Date(changedAt) },
			{ 'replacing.phase': 'failed', 'replacing.error': reason },
		);
	}

	async zipsBeingMade(after: string, before: string, limit: number): Promise<string[]> {
		const rows = await MediaZipModel.find(
			{ swept: false, state: 'adding', createdAt: { $gte: new Date(after), $lt: new Date(before) } },
			{ _id: 1 },
		)
			.sort({ createdAt: 1 })
			.limit(limit)
			.lean<Array<{ _id: string }>>()
			.exec();
		return rows.map((row) => row._id);
	}
}
