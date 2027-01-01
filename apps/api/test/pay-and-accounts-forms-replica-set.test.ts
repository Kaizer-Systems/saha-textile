import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { type IncrementPlan, IncrementPlanWrite, type MoneyLanding, MoneyLandingWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe } from 'vitest';

import { MoneyLandingService } from '../src/ledger/money-landing';
import { IncrementsService } from '../src/payroll/increments';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { eachKeepsTheFirstSave, form } from './accuracy/one-form';
import { oneStore } from './accuracy/one-store';

/**
 * Two people have one form of pay or of the accounts open: where money lands, or an increment plan. A save goes through only over the copy its
 * form was filled from, on the whole API and the replica set.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/pay-and-accounts-forms-replica-set.test.ts
 */
const DATABASE = 'saha_textile_pay_and_accounts_forms_test';

describe.skipIf(!canRun())('a form of pay or the accounts two people have open', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	/** The ledgers picked in turn: the bank for an even save, cash for an odd one. */
	let ledgers: [bank: string, cash: string];

	const landing = () => service(app, MoneyLandingService);
	const increments = () => service(app, IncrementsService);
	const plan = async () => (await increments().plansList()).find(({ name }) => name === 'Shop staff');

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		const shop = await oneStore(app, '2026-04-01');
		ledgers = [shop.bankId, shop.books.ledgerId('Cash')];
	}, 240_000);
	afterAll(async () => {
		await shutDown(app);
	});

	eachKeepsTheFirstSave({
		'where money lands': form<MoneyLanding>({
			open: () => landing().get(),
			save: ({ updatedAt, ...choices }, n) =>
				landing().save(
					MoneyLandingWrite.parse({
						...choices,
						cashOnDelivery: ledgers[n % 2],
						expectedUpdatedAt: updatedAt,
					}),
					OWNER_ID,
				),
			now: async () => (await landing().get()).cashOnDelivery,
			value: (n) => ledgers[n % 2],
			older: 'money_landing_changed',
			line: null,
		}),
		// The first save is of a name nobody has saved yet.
		'an increment plan': form<IncrementPlan | undefined>({
			open: plan,
			save: (opened, n) =>
				increments().savePlan(
					IncrementPlanWrite.parse({
						name: 'Shop staff',
						kind: 'percent',
						pct: n,
						expectedUpdatedAt: opened?.updatedAt ?? null,
					}),
				),
			now: async () => (await plan())?.pct,
			value: (n) => n,
			older: 'stale_revision',
			line: null,
		}),
	});
});
