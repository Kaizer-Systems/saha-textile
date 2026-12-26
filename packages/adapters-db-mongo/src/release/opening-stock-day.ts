import { randomUUID } from 'node:crypto';

import { AuditLog } from '@saha-textile/contracts';
import {
	booksEve,
	financialYearOfDay,
	istDay,
	OPENING_STOCK_TURN,
	type OpeningStockRecord,
	type ReleaseStep,
	type TransactionContext,
	yearStanding,
} from '@saha-textile/core-domain';

import { OpeningStockModel } from '../models/purchasing.model';
import { MongoCashRepository } from '../repositories/cash.repository';
import { MongoCompanyRepository } from '../repositories/company.repository';
import { MongoAuditLogRepository } from '../repositories/governance.repository';
import { dateOpeningLoads, MongoOpeningStockRepository } from '../repositories/purchasing.repository';
import { MongoYearCloseRepository } from '../repositories/year-close.repository';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

/** How many items with a later day the release's own words name; the audit rows count every one. */
const NAMED = 20;

/** Loads keyed before a load had a day of its own. */
const UNDATED = { on: null };

/** A load that still stands on the day it was keyed, and what becomes of its rows. */
interface UndatedLoad {
	id: string;
	number: string;
	/** India's day it was keyed: a row left blank was given this day. */
	keyedOn: string;
	items: number;
	/** The layers of the rows left blank. */
	blankLayerIds: string[];
	/** Rows with a day typed after the books' eve: kept, and listed for a person. */
	later: Array<{ sku: string; receivedOn: string }>;
}

const count = (value: number): string => value.toLocaleString('en-IN');
const loadsOf = (value: number): string => `${count(value)} opening-stock ${value === 1 ? 'load' : 'loads'}`;
const itemsOf = (value: number): string => `${count(value)} ${value === 1 ? 'item' : 'items'}`;

function undated({ id, number, postedAt, rows }: OpeningStockRecord, on: string): UndatedLoad {
	const keyedOn = istDay(postedAt);
	return {
		id,
		number,
		keyedOn,
		items: rows.length,
		blankLayerIds: rows.filter((row) => row.receivedOn === keyedOn).map((row) => row.layerId),
		later: rows.flatMap(({ sku, receivedOn }) =>
			receivedOn && receivedOn !== keyedOn && receivedOn > on ? [{ sku, receivedOn }] : [],
		),
	};
}

/** The day before the books start, once a person has confirmed the start and its year still takes entries; else why it waits. */
async function eveOrWait(): Promise<{ on: string } | { waits: string }> {
	const profile = await new MongoCompanyRepository().getProfile();
	const start = profile?.booksStartOn;
	if (!start) return { waits: 'Settings › Company has no day the books start' };
	if (!profile.booksStartConfirmedAt)
		return { waits: `the day the books start (${start}) is not confirmed in Settings › Company` };
	const { label } = financialYearOfDay(start, profile.financialYearStartMonth);
	if (yearStanding(await new MongoYearCloseRepository().get(label)) !== 'open')
		return { waits: `the first year of the books (${label}) is closed` };
	return { on: booksEve(start) };
}

/** What the step does to these loads, in a person's words. */
export function describeOpeningDay(loads: readonly UndatedLoad[], on: string): string {
	const all = loads.reduce((sum, load) => sum + load.items, 0);
	const blank = loads.reduce((sum, load) => sum + load.blankLayerIds.length, 0);
	const later = loads.flatMap((load) => load.later.map((row) => ({ ...row, number: load.number })));
	const named = later.slice(0, NAMED).map(({ sku, number, receivedOn }) => `${sku} (${number}, ${receivedOn})`);
	const more = later.length > NAMED ? ` and ${count(later.length - NAMED)} more` : '';
	return [
		`${loadsOf(loads.length)} (${itemsOf(all)}) to ${on}, the day before the books start.`,
		blank
			? `Without a received day of their own, and taking that day: ${itemsOf(blank)}. Their opening pieces become the ` +
				'oldest of the item. What was sold from them stays as it is; only later sales see the new order.'
			: '',
		later.length
			? `With a received day after it, which stays as typed, though goods that came later belong on a purchase ` +
				`entry: ${itemsOf(later.length)}: ${named.join(', ')}${more}.`
			: '',
	]
		.filter(Boolean)
		.join(' ');
}

/** One load's day, its movements, its layers and its blank rows, with a row in Governance › Audit. */
async function dateLoad(load: UndatedLoad, on: string, at: Date, context: TransactionContext): Promise<void> {
	await dateOpeningLoads([load], on, context);
	await OpeningStockModel.updateOne(
		{ _id: load.id },
		{ $set: { 'rows.$[blank].receivedOn': null } },
		{ arrayFilters: [{ 'blank.receivedOn': load.keyedOn }], session: sessionFrom(context) },
	)
		// The schema doesn't declare a load's rows, so the row filter is taken as it is written.
		.setOptions({ strictQuery: false })
		.exec();
	await new MongoAuditLogRepository().append(
		AuditLog.parse({
			id: `aud_${randomUUID()}`,
			audience: 'system',
			action: 'openingStock.dated',
			entityType: 'openingStock',
			entityId: load.id,
			severity: 'info',
			retentionTier: 'books',
			metadata: {
				number: load.number,
				keyedOn: load.keyedOn,
				on,
				items: load.items,
				blankItems: load.blankLayerIds.length,
				laterItems: load.later.length,
			},
			createdAt: at.toISOString(),
		}),
		context,
	);
}

/**
 * Opening stock keyed before a load had a day of its own moves to the day before the books start (owner, 26 Dec 2026),
 * once. Without `move` (`--opening-stock-day`) it only says what it would do. With it, each load moves in a transaction
 * of its own, holding the turn that posting a load and moving the books' start take; a load that moved has its day, so
 * a second run finds nothing. Never stops a release.
 */
export function openingStockDayStep(options: { move: boolean; clock?: () => Date }): ReleaseStep {
	const clock = options.clock ?? (() => new Date());
	const waiting = () => OpeningStockModel.countDocuments(UNDATED).exec();
	return {
		key: 'opening-stock-day',
		label: 'Opening stock’s day',
		cadence: 'once',
		needed: async () => {
			const loads = await waiting();
			return loads
				? { needed: true, reason: `${loadsOf(loads)} on the day of keying` }
				: { needed: false, reason: 'no load to move' };
		},
		run: async () => {
			const at = await eveOrWait();
			if ('waits' in at) return `nothing changed: ${at.waits}`;
			const loads = (await new MongoOpeningStockRepository().list())
				.filter((load) => !load.on)
				.map((load) => undated(load, at.on));
			const plan = describeOpeningDay(loads, at.on);
			if (!options.move)
				return `nothing changed yet. ${plan} Take a backup, then run the release steps once with --opening-stock-day.`;
			const turns = new MongoCashRepository();
			for (const load of loads)
				await new MongoTransactionManager().withTransaction(async (context) => {
					await turns.takeTurns([OPENING_STOCK_TURN], null, context);
					const now = await eveOrWait();
					if (!('on' in now) || now.on !== at.on)
						throw new Error('the day the books start changed meanwhile: run the release steps again');
					await dateLoad(load, at.on, clock(), context);
				});
			return `moved. ${plan}`;
		},
		check: async () => {
			const loads = await waiting();
			return {
				ok: true,
				detail: loads
					? `${loadsOf(loads)} still on the day of keying, waiting for a person`
					: 'every load has a day of its own',
			};
		},
	};
}
