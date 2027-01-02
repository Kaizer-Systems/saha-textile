import { BELL_LINES_KEPT, BellLine } from '@saha-textile/contracts';
import type { BellReadRepository } from '@saha-textile/core-domain';

import { type AdminUserDoc, AdminUserModel } from '../models/index';

type Read = Pick<AdminUserDoc, 'bellRead'>;
const linesOf = (doc: Read | null): BellLine[] =>
	(doc?.bellRead ?? []).map(({ line, count }) => BellLine.parse({ line, count }));

/** What each person read in the admin's bell, on their own account. */
export class MongoBellReadRepository implements BellReadRepository {
	async find(adminUserId: string): Promise<BellLine[]> {
		return linesOf(await AdminUserModel.findById(adminUserId, { bellRead: 1 }).lean<Read>().exec());
	}

	async keep(adminUserId: string, lines: readonly BellLine[]): Promise<BellLine[]> {
		// One write over the row as it is now, so two tabs marking at the same moment keep each other's lines.
		const others = {
			$filter: {
				input: { $ifNull: ['$bellRead', []] },
				as: 'read',
				cond: { $not: { $in: ['$$read.line', { $literal: lines.map(({ line }) => line) }] } },
			},
		};
		const doc = await AdminUserModel.findOneAndUpdate(
			{ _id: adminUserId },
			[
				{
					$set: {
						bellRead: { $slice: [{ $concatArrays: [others, { $literal: lines }] }, -BELL_LINES_KEPT] },
					},
				},
			],
			{ returnDocument: 'after', projection: { bellRead: 1 }, timestamps: false, updatePipeline: true },
		)
			.lean<Read>()
			.exec();
		return linesOf(doc);
	}
}
