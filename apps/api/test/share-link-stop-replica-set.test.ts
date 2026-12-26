import { randomUUID } from 'node:crypto';

import {
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
	MediaShareLinkModel,
	MongoShareLinkRepository,
} from '@saha-textile/adapters-db-mongo';
import type { AuditLog } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { MediaSharingService } from '../src/media/media-sharing.service';

// Its own database: other test files run beside this one and empty theirs.
process.env.MONGODB_DB_NAME = 'saha_textile_it_share_link_stop';

/**
 * A share link stopped while a colleague changes its date stays stopped, raced on the replica set.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_share_stop_it -- pnpm --filter @saha-textile/api exec vitest run test/share-link-stop-replica-set.test.ts
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const ROUNDS = 40;

describe.runIf(hasMongoEnv())('a share link stopped and re-dated at the same moment (rs0)', () => {
	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await MediaShareLinkModel.syncIndexes();
	}, 180_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('stays stopped, and records one stop however often it is pressed', async () => {
		const links = new MongoShareLinkRepository();
		for (let round = 0; round < ROUNDS; round += 1) {
			const rows: AuditLog[] = [];
			const audit = { append: async (row: AuditLog) => (rows.push(row), row) };
			const copy = () =>
				new MediaSharingService(
					new MongoShareLinkRepository(),
					{} as never,
					{} as never,
					{} as never,
					audit as never,
					{} as never,
					{} as never,
				);
			const link = await links.create({
				id: `shl_${randomUUID()}`,
				assetId: 'med_1',
				codeHash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
				codeEnd: 'abcd',
				who: 'anyone',
				expiresAt: null,
				passwordHash: null,
				stoppedAt: null,
				stoppedBecause: null,
				opens: 0,
				lastOpenedAt: null,
				createdBy: 'adm_1',
				createdAt: new Date().toISOString(),
			});

			const answers = await raceAtOnce(3, (index) =>
				copy().update('adm_1', link.id, index === 1 ? { expiry: '7d' } : { stop: true }),
			);

			expect((await links.findById(link.id))?.stoppedAt, `round ${round}`).not.toBeNull();
			const did = rows.map((row) => row.action).sort();
			// The date was changed before the stop and recorded, or refused after it and not.
			expect(did).toEqual(answers[1]?.ok ? ['media.share.expiry', 'media.share.stop'] : ['media.share.stop']);
		}
	}, 240_000);
});
