import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

import { PERMISSION_CODES } from '@saha-textile/contracts';
import { pendingMigrations, type DataMigration, type ReleaseStep } from '@saha-textile/core-domain';
import type { Model } from 'mongoose';

import { reconcileIndexes } from '../migrations/reconcile-indexes';
import * as models from '../models/index';
import {
	AdminUserModel,
	AdminUserRoleAssignmentModel,
	ReleaseMigrationModel,
	RoleModel,
	type ReleaseMigrationDoc,
} from '../models/index';
import { seedFirstRun } from '../seed/first-run';
import { SYSTEM_ROLE_IDS } from '../seed/system-roles';
import { DATA_MIGRATIONS } from './data-migrations';

/** Every exported model, so an index divergence cannot hide in a collection nobody listed. */
export function allModels(): Model<never>[] {
	return Object.entries(models)
		.filter(([name, value]) => name.endsWith('Model') && typeof value === 'function')
		.map(([, value]) => value as unknown as Model<never>);
}

const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

/** How many ACTIVE accounts hold the Administrator role, at Admin level (a role above the level gives nothing). */
async function activeAdministrators(roleId: string): Promise<number> {
	const holders = await AdminUserRoleAssignmentModel.find({ roleId, revokedAt: null }, { userId: 1 })
		.lean<{ userId: string }[]>()
		.exec();
	if (!holders.length) return 0;
	return AdminUserModel.countDocuments({
		_id: { $in: holders.map((holder) => holder.userId) },
		status: 'active',
		role: 'admin',
	}).exec();
}

/**
 * System roles, currencies and message templates (first-run setup), then the check the deploy
 * never had: the Administrator role must hold every permission code this release knows.
 */
export function systemRolesStep(roleId: string = SYSTEM_ROLE_IDS.administrator): ReleaseStep {
	return {
		key: 'system-roles',
		label: 'System roles and permissions',
		cadence: 'every-release',
		needed: async () => ({ needed: true, reason: 'refresh the Administrator role, currencies and templates' }),
		run: async () => {
			const { currencies, templates } = await seedFirstRun();
			return `roles refreshed; added ${plural(currencies, 'currency', 'currencies')} and ${plural(templates, 'template')}`;
		},
		check: async () => {
			const role = await RoleModel.findById(roleId).lean<{ permissions?: string[]; isSystem?: boolean }>().exec();
			if (!role) return { ok: false, detail: 'the Administrator role is missing' };
			const held = new Set(role.permissions ?? []);
			const missing = PERMISSION_CODES.filter((code) => !held.has(code));
			if (missing.length) return { ok: false, detail: `the Administrator role lacks ${missing.join(', ')}` };
			if (!role.isSystem) return { ok: false, detail: 'the Administrator role is not marked as a system role' };
			// Users and Roles (23 Dec 2026): every release checks that someone can still get in as an Administrator. A
			// database with no admin account at all is a new one (first-run setup makes the first Administrator after
			// this step), so only a database that has accounts is held to it.
			const administrators = await activeAdministrators(roleId);
			if (administrators === 0 && (await AdminUserModel.estimatedDocumentCount().exec()) > 0)
				return { ok: false, detail: 'no active account holds the Administrator role' };
			return {
				ok: true,
				detail: `Administrator holds all ${PERMISSION_CODES.length} permissions; ${plural(administrators, 'active Administrator')}`,
			};
		},
	};
}

/**
 * Database indexes: compared with the models, then rebuilt where they differ, before the apps
 * start, so a new index is never built under shoppers and a changed one is never left behind.
 */
export function databaseIndexesStep(list: () => Model<never>[] = allModels): ReleaseStep {
	const describe = (report: Awaited<ReturnType<typeof reconcileIndexes>>) =>
		report.entries
			.filter((entry) => !entry.alreadyAligned)
			.map((entry) => `${entry.collection} (${[...entry.dropped, ...entry.missing].join(', ')})`)
			.join('; ');
	return {
		key: 'database-indexes',
		label: 'Database indexes',
		cadence: 'when-changed',
		needed: async () => {
			const report = await reconcileIndexes(list(), { dryRun: true });
			const changes = report.dropped + report.missing;
			return changes
				? {
						needed: true,
						reason: `${plural(changes, 'index', 'indexes')} to build or rebuild: ${describe(report)}`,
					}
				: { needed: false, reason: 'every index matches the models' };
		},
		run: async () => {
			const report = await reconcileIndexes(list());
			return `rebuilt ${report.dropped}, created ${report.missing}`;
		},
		check: async () => {
			const report = await reconcileIndexes(list(), { dryRun: true });
			const left = report.dropped + report.missing;
			return left
				? { ok: false, detail: `still different: ${describe(report)}` }
				: {
						ok: true,
						detail: `every index matches the models in ${plural(report.entries.length, 'collection')}`,
					};
		},
	};
}

/** Who runs the migrations: the release-steps runner and its `release` lease token (S-07). */
export interface MigrationClaimant {
	holder: string;
	token: string;
}

type MigrationRow = Pick<ReleaseMigrationDoc, '_id' | 'status' | 'holder' | 'startedAt'>;

const isDone = (row: MigrationRow): boolean => row.status === undefined || row.status === 'done';

/** What a person reads when a release finds a migration a stopped runner left half-way. */
const leftRunning = (rows: readonly MigrationRow[]): string =>
	rows
		.map(
			(row) =>
				`migration ${row._id} was left running by ${row.holder ?? 'an unknown runner'} since ${row.startedAt?.toISOString() ?? 'an unknown time'}`,
		)
		.join('; ') +
	': check what it changed, then set its status to "done" (or delete its row) in releaseMigrations, and run the release again';

/**
 * Data migrations: each one runs once per database, in id order. Each is claimed before its work starts, by inserting
 * its row as `running` (the id is unique, so a second runner cannot claim it), then recorded as `done`; a migration
 * that throws is recorded as `failed` and runs again next release. A `running` row means a runner stopped mid-way: the
 * step stops and says what a person must check, because the migration's work may be half done.
 */
export function dataMigrationsStep(
	migrations: readonly DataMigration[] = DATA_MIGRATIONS,
	clock: () => number = Date.now,
	claimant: () => MigrationClaimant = () => ({
		holder: `release-steps:${hostname()}:${process.pid}`,
		token: randomUUID(),
	}),
): ReleaseStep {
	const rows = async () =>
		ReleaseMigrationModel.find({}, { _id: 1, status: 1, holder: 1, startedAt: 1 }).lean<MigrationRow[]>().exec();
	const applied = (all: readonly MigrationRow[]) => new Set(all.filter(isDone).map((row) => String(row._id)));
	const claim = async (migration: DataMigration, who: MigrationClaimant, startedAt: Date, retry: boolean) => {
		const claimed = { status: 'running' as const, holder: who.holder, token: who.token, startedAt, result: '' };
		if (retry) {
			const row = await ReleaseMigrationModel.findOneAndUpdate(
				{ _id: migration.id, status: 'failed' },
				{ $set: claimed, $unset: { error: 1, ranAt: 1, ms: 1 } },
			)
				.lean()
				.exec();
			if (!row) throw new Error(`migration ${migration.id} was claimed by another runner`);
			return;
		}
		try {
			await ReleaseMigrationModel.create({
				_id: migration.id,
				description: migration.description,
				half: migration.half,
				...claimed,
			});
		} catch (error) {
			if ((error as { code?: number }).code === 11000)
				throw new Error(`migration ${migration.id} was claimed by another runner`, { cause: error });
			throw error;
		}
	};
	return {
		key: 'data-migrations',
		label: 'Data migrations',
		cadence: 'once',
		needed: async () => {
			const pending = pendingMigrations(migrations, applied(await rows()));
			return pending.length
				? {
						needed: true,
						reason: `${plural(pending.length, 'migration')} pending: ${pending.map((m) => m.id).join(', ')}`,
					}
				: { needed: false, reason: 'nothing pending' };
		},
		run: async () => {
			const all = await rows();
			const pending = pendingMigrations(migrations, applied(all));
			const ids = new Set(pending.map((migration) => migration.id));
			const stuck = all.filter((row) => row.status === 'running' && ids.has(String(row._id)));
			if (stuck.length) throw new Error(leftRunning(stuck));
			const failed = new Set(all.filter((row) => row.status === 'failed').map((row) => String(row._id)));
			const who = claimant();
			const done: string[] = [];
			for (const migration of pending) {
				const started = clock();
				await claim(migration, who, new Date(started), failed.has(migration.id));
				const mine = { _id: migration.id, token: who.token };
				let result: string;
				try {
					result = await migration.up();
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					await ReleaseMigrationModel.updateOne(mine, {
						$set: {
							status: 'failed',
							error: message.slice(0, 1_000),
							ranAt: new Date(started),
							ms: clock() - started,
						},
					}).exec();
					throw error;
				}
				await ReleaseMigrationModel.updateOne(mine, {
					$set: { status: 'done', result, ranAt: new Date(started), ms: clock() - started },
				}).exec();
				done.push(`${migration.id}: ${result}`);
			}
			return done.join('; ');
		},
		check: async () => {
			const left = pendingMigrations(migrations, applied(await rows()));
			return left.length
				? { ok: false, detail: `not recorded: ${left.map((m) => m.id).join(', ')}` }
				: { ok: true, detail: `${plural(migrations.length, 'migration')} recorded` };
		},
	};
}
