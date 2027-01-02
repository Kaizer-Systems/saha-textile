import { Inject, Injectable } from '@nestjs/common';
import type { WorklistRow } from '@saha-textile/contracts';
import type { MediaAssetRepository, StuckWork, WaitingMessageRepository } from '@saha-textile/core-domain';

import { MEDIA_ASSET_REPOSITORY, WAITING_MESSAGE_REPOSITORY } from '../infra/tokens';

/** Up to this many photos with the same trouble have a row each; more of them are one row with their number. */
const A_ROW_EACH = 5;

/**
 * What a person calls each sort of work, by the reason a photo's files are made again or by the job's type. Asking the
 * shop for a page after a switch (`page-warm`) is not among them: a page that doesn't answer fails nothing.
 */
const CALLED: Readonly<Record<string, string>> = {
	primary: 'sharing',
	slug: 'name',
	'drop-cut': 'swatch',
	purge: 'private',
	'delete-objects': 'files',
};

/**
 * Work of the image worker that failed as often as it is tried, on the Worklist (Content) for those who may change
 * media. It is tried again every day without anybody's doing, and its row goes once it is done: the rows are worked out
 * from the waiting list at each read, and nothing is stored for them.
 */
@Injectable()
export class StuckPhotoWork {
	constructor(
		@Inject(WAITING_MESSAGE_REPOSITORY) private readonly waiting: Pick<WaitingMessageRepository, 'stuckWork'>,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly photos: Pick<MediaAssetRepository, 'findById'>,
	) {}

	async worklistRows(): Promise<WorklistRow[]> {
		const stuck = await this.waiting.stuckWork('media_job', A_ROW_EACH);
		return (await Promise.all(stuck.map((work) => this.rowsOf(work)))).flat();
	}

	private async rowsOf({ type, reason, records, since, first }: StuckWork): Promise<WorklistRow[]> {
		const what = CALLED[reason ?? type];
		if (!what) return [];
		// Files that go belong to nothing any more, so there is no name to give.
		if (what === 'files' || records > A_ROW_EACH) return [rowOf(what, { count: records }, since)];
		return Promise.all(
			first.map(async ({ recordId, since: from }) => {
				const photo = await this.photos.findById(recordId);
				const there = photo && !photo.deletedAt ? photo : null;
				const name = there ? (there.displayName ?? there.slug) : '';
				const row = rowOf(what, { name }, from, recordId);
				if (!there) return row;
				return {
					...row,
					open: { ...row.open, query: { ...(there.trashedAt ? { view: 'trash' } : {}), q: name } },
				};
			}),
		);
	}
}

const rowOf = (what: string, params: WorklistRow['params'], since: string, recordId?: string): WorklistRow => ({
	id: `photo_work_stuck:${what}${recordId ? `:${recordId}` : ''}`,
	kind: 'photo_work_stuck',
	needs: 'check',
	area: 'content',
	params: { what, ...params },
	askedBy: null,
	since,
	open: { path: ['/media'], query: {} },
	answerable: false,
});
