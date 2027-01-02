import type {
	ServerWatchPart,
	ServerWatchPort,
	ServerWatchReport,
	ServerWatchRotation,
	ServerWatchSelf,
	ServerWatchView,
} from '@saha-textile/core-domain';

import { ServerWatchModel, type ServerWatchDoc } from '../models/server-watch.model';
import { sessionFrom } from '../transaction-manager';

/**
 * The watchers' shared record in MongoDB (`serverWatches`): each write stamps the database's time (`$$NOW`), and a read
 * answers the database's time too, so freshness never depends on a server's clock.
 */
export class MongoServerWatchRepository implements ServerWatchPort {
	async report(watcher: string, self: ServerWatchSelf, views: ServerWatchView[]): Promise<void> {
		await ServerWatchModel.updateOne(
			{ _id: `report:${watcher}` },
			[{ $set: { kind: 'report', watcher, self: { $literal: self }, views: { $literal: views }, at: '$$NOW' } }],
			{ upsert: true, updatePipeline: true },
		).exec();
	}

	async read(withinMs: number) {
		// One row always, even with nothing stored: the database's clock, read on its own.
		const [now] = await ServerWatchModel.aggregate<{ at: Date }>([
			{ $match: { $expr: false } },
			{ $unionWith: { pipeline: [{ $documents: [{}] }] } },
			{ $project: { _id: 0, at: '$$NOW' } },
		]).exec();
		const docs = await ServerWatchModel.find({
			$or: [
				{ kind: 'report', $expr: { $gte: ['$at', { $subtract: ['$$NOW', withinMs] }] } },
				{ kind: 'rotation' },
			],
		})
			.sort({ _id: 1 })
			.lean<ServerWatchDoc[]>()
			.exec();
		const reports: ServerWatchReport[] = [];
		const rotations: ServerWatchRotation[] = [];
		// A report row is written whole (report() above), a rotation row too.
		for (const doc of docs) {
			if (doc.kind === 'report') {
				const self = doc.self as NonNullable<ServerWatchDoc['self']>;
				reports.push({
					watcher: doc.watcher as string,
					at: doc.at,
					self: { ...self, parts: self.parts as ServerWatchPart[] },
					views: doc.views as ServerWatchView[],
				});
			} else
				rotations.push({
					server: doc.server as string,
					state: doc.state as 'in' | 'out',
					by: doc.by as string,
					at: doc.at,
				});
		}
		return { at: (now as { at: Date }).at, reports, rotations };
	}

	async setRotation(server: string, state: 'in' | 'out', by: string): Promise<void> {
		await ServerWatchModel.updateOne(
			{ _id: `rotation:${server}` },
			[{ $set: { kind: 'rotation', server, state, by, at: '$$NOW' } }],
			{ upsert: true, updatePipeline: true, session: sessionFrom() },
		).exec();
	}
}
