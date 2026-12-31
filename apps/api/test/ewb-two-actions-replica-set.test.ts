import {
	EDocumentModel,
	MongoEDocRepository,
	MongoTransactionManager,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { EDocument, EWayBillCancelWrite, EWayBillExtendWrite, EWayBillPartBWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { EWayBillActionsService } from '../src/edocs/ewb-actions.service';
import { dateRulesOver } from './date-rules-memory';

/**
 * Two actions on one e-way bill at one moment, on the real database: the second is saved while the e-way bill system is
 * still answering the first. The bills are the real repository's; the e-way bill system, the activity log and the
 * order's copy are stand-ins.
 *
 * - An extension saved while a new vehicle is being sent: the bill keeps the longer validity, its distance and its PDF.
 * - A new vehicle saved while an extension is being sent: the portal's PDF attached with it stays.
 * - A bill cancelled while a new vehicle is being sent: it stays cancelled.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/ewb-two-actions-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_ewb_actions_test';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

// Made 30 Nov, 4:31 pm India time; valid until 3 Dec, 11:59:59 pm.
const BILL = EDocument.parse({
	id: 'edoc_1',
	kind: 'eWayBill',
	gstin: '19DBYPS6736R1ZZ',
	documentType: 'taxInvoice',
	documentId: 'inv_1',
	documentNumber: 'TI/26-27/000131',
	documentDate: '2026-11-30',
	orderId: 'ord_1',
	path: 'ewbDirect',
	status: 'active',
	ewbNumber: '14102345678901',
	generatedAt: '2026-11-30T11:01:00.000Z',
	validUntil: '2026-12-03T18:29:59.000Z',
	partB: { mode: 'road', vehicleNo: 'WB02AK4410', transporterName: 'Delhivery', distanceKm: 440 },
	createdAt: '2026-11-30T11:01:00.000Z',
	createdBy: 'usr_owner',
});
const FIRST_DAY = new Date('2026-12-01T05:00:00.000Z');
const LAST_EVENING = new Date('2026-12-03T12:30:00.000Z');
const LONGER = '2026-12-05T18:29:59.000Z';
const owner = { userId: 'usr_owner', permissions: ['edocs.generate', 'edocs.cancel'] } as never;
const vehicle = EWayBillPartBWrite.parse({
	mode: 'road',
	vehicleNo: 'WB11B2222',
	fromPlace: 'Kharagpur',
	fromStateCode: '19',
	reason: 'breakdown',
	portalPdfId: 'med_vehicle',
});
const longer = EWayBillExtendWrite.parse({
	goods: 'moving',
	vehicleNo: 'WB02AK4410',
	place: 'Baleshwar',
	pin: '756001',
	stateCode: '21',
	remainingKm: 205,
	reason: 'accident',
});
const cancelled = EWayBillCancelWrite.parse({ reason: 'orderCancelled', byHand: true });

describe.skipIf(!hasMongoEnv())('two actions on one e-way bill, on the database', () => {
	const repo = new MongoEDocRepository();
	/** What the order holding the bill's copy was told, in order. */
	let told: string[];

	/** One API copy; `meanwhile` runs while the e-way bill system is answering. */
	function copy(meanwhile: () => Promise<unknown> = async () => undefined) {
		const gateway = {
			updatePartB: async () => {
				await meanwhile();
				return { updatedAt: '2026-12-03T12:30:00.000Z', validUntil: null };
			},
			extend: async () => {
				await meanwhile();
				return { validUntil: LONGER };
			},
		};
		return new EWayBillActionsService(
			repo,
			{
				automatic: async () => ({
					gstin: BILL.gstin,
					path: 'ewbDirect',
					gateway: { kind: 'eWayBill', gateway },
				}),
				log: async () => undefined,
				eWayBillChanged: async (change: { action: string }) => void told.push(change.action),
			} as never,
			dateRulesOver(),
			new MongoTransactionManager(),
		);
	}

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await EDocumentModel.syncIndexes();
	}, 180_000);

	beforeEach(async () => {
		await EDocumentModel.deleteMany({});
		await repo.insert(BILL);
		told = [];
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('keeps an extension saved while a new vehicle was being sent', async () => {
		const slow = copy(() => copy().extend('edoc_1', longer, owner, LAST_EVENING));
		await slow.partB('edoc_1', vehicle, owner, LAST_EVENING);
		expect(await repo.findById('edoc_1')).toMatchObject({
			validUntil: LONGER,
			partB: { vehicleNo: 'WB11B2222', distanceKm: 205, transporterName: 'Delhivery' },
		});
	});

	it('keeps the PDF attached with a new vehicle while an extension was being sent', async () => {
		const slow = copy(() => copy().partB('edoc_1', vehicle, owner, LAST_EVENING));
		await slow.extend('edoc_1', longer, owner, LAST_EVENING);
		expect(await repo.findById('edoc_1')).toMatchObject({ validUntil: LONGER, portalPdfId: 'med_vehicle' });
	});

	it('leaves a bill cancelled while a new vehicle was being sent cancelled', async () => {
		const slow = copy(() => copy().cancel('edoc_1', cancelled, owner, FIRST_DAY));
		const answer = await slow.partB('edoc_1', vehicle, owner, FIRST_DAY).then(
			() => 'saved',
			(error: Error) => error.message,
		);
		expect(answer).toBe('ewb_partB_closed:cancelled');
		expect(await repo.findById('edoc_1')).toMatchObject({
			status: 'cancelled',
			cancellation: { reason: 'orderCancelled', by: 'usr_owner' },
		});
		expect(told).toEqual(['cancel']);
	});
});
