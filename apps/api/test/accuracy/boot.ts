import 'dotenv/config';
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
	AdminUser,
	AdminUserLocations,
	AdminUserRoleAssignment,
	gstinCheckCharacter,
	PERMISSION_CODES,
} from '@saha-textile/contracts';
import {
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	seedFirstRun,
	getMongoose,
	MongoAdminUserRepository,
	MongoAdminUserRoleAssignmentRepository,
	MongoLocationRepository,
	SYSTEM_ROLE_IDS,
} from '@saha-textile/adapters-db-mongo';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

import type { AuthenticatedPrincipal } from '../../src/auth/session.guard';
import { AppModule } from '../../src/app.module';
import { buildAdapter } from '../../src/bootstrap';
import { loadConfig } from '../../src/config/app-config';
import { LanguageStore } from '../../src/languages/language-store';
import { LedgerService } from '../../src/ledger/ledger.service';

/**
 * Brief 26 B13: the accuracy suites run the whole API, composed as in production, on a test database of
 * their own. Nothing listens on a port; the services are called as the controllers call them. Each suite empties its
 * database first and leaves the year's books behind, so the screens can be checked against the same books afterwards.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_accuracy_kr_test -- pnpm --filter @saha-textile/api test -- accuracy
 */

export function canRun(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

/** The super admin: every permission. */
export const OWNER_ID = 'adm_owner_accuracy';
export const owner: AuthenticatedPrincipal = {
	userId: OWNER_ID,
	sessionId: 'ses_owner_accuracy',
	audience: 'admin',
	role: 'admin',
	permissions: [...PERMISSION_CODES],
};

export const principal = (userId: string, permissions: readonly string[]): AuthenticatedPrincipal => ({
	userId,
	sessionId: `ses_${userId}`,
	audience: 'admin',
	role: 'admin',
	permissions: [...permissions],
});

/** Boots the API on `database` (a test database: the name ends in `_test`), emptied first. */
export async function bootOn(database: string): Promise<NestFastifyApplication> {
	if (!database.endsWith('_test')) throw new Error(`not a test database: ${database}`);
	process.env.MONGODB_DB_NAME = database;
	await connectMongo();
	await getMongoose().connection.dropDatabase();
	await Promise.all(Object.values(getMongoose().models).map((model) => model.syncIndexes()));
	// What a new deployed database gets at first run (roles, currencies), and the owner holds the Administrator role.
	await seedFirstRun();
	const now = new Date().toISOString();
	await new MongoAdminUserRepository().save(
		AdminUser.parse({
			id: OWNER_ID,
			email: 'owner@example.test',
			displayName: 'Owner',
			role: 'admin',
			status: 'active',
		}),
	);
	await new MongoAdminUserRoleAssignmentRepository().assign(
		AdminUserRoleAssignment.parse({
			id: 'ura_owner_accuracy',
			userId: OWNER_ID,
			roleId: SYSTEM_ROLE_IDS.administrator,
			assignedAt: now,
		}),
	);
	// The root module as production composes it; only the OpenAPI page is left out, as Vitest gives no type metadata.
	const config = loadConfig();
	const app = await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(config), buildAdapter(config), {
		logger: ['error'],
	});
	// The languages are written by whoever asks for them first; not in the middle of a test that compares the database.
	await service(app, LanguageStore).refresh();
	return app;
}

export async function shutDown(app: NestFastifyApplication | undefined): Promise<void> {
	await app?.close();
	await disconnectMongo();
}

/** A service from the composed app, by class. */
export function service<T>(app: NestFastifyApplication, type: abstract new (...args: never[]) => T): T {
	return app.get(type as never, { strict: false }) as T;
}

/** Another admin: their user record and the locations they work at (without the Administrator role). */
export async function addStaff(
	app: NestFastifyApplication,
	userId: string,
	name: string,
	permissions: readonly string[],
	worksAt: readonly string[],
): Promise<AuthenticatedPrincipal> {
	await new MongoAdminUserRepository().save(
		AdminUser.parse({
			id: userId,
			email: `${userId}@example.test`,
			displayName: name,
			role: 'staff',
			status: 'active',
		}),
	);
	// Written straight to the record: setting a person's places is a grant with an actor (`PeoplePlacesService`,
	// Users and Roles round 3), and this helper only sets a new person up.
	await new MongoLocationRepository().saveAdminUserLocations(
		AdminUserLocations.parse({ userId, worksAt: [...worksAt], homeLocationId: worksAt[0] ?? null }),
	);
	return principal(userId, permissions);
}

/** A cash count of whole rupees: ₹500 notes, then ₹10 notes, then ₹1 coins. */
export function count(rupees: number) {
	const notes500 = Math.floor(rupees / 500);
	const notes10 = Math.floor((rupees % 500) / 10);
	const coins = rupees % 10;
	return {
		rows: [
			{ valuePaise: 50_000, kind: 'note' as const, count: notes500 },
			{ valuePaise: 1_000, kind: 'note' as const, count: notes10 },
			{ valuePaise: 100, kind: 'coin' as const, count: coins },
		],
	};
}

/** The refusal code a step answers with (the first issue, or the message). */
export async function refusal(work: Promise<unknown>): Promise<string> {
	try {
		await work;
	} catch (error) {
		const response = (error as { getResponse?: () => unknown }).getResponse?.();
		if (typeof response === 'string') return response;
		const body = response as { message?: unknown; issues?: { code?: string; message?: string }[] } | undefined;
		const issue = body?.issues?.[0];
		return issue?.code ?? (typeof body?.message === 'string' ? body.message : String(error));
	}
	throw new Error('expected a refusal, but it went through');
}

/** A fresh request key, as the screens send with each save. */
export const key = (): string => randomUUID();

/** Rupees to paise. */
export const rs = (rupees: number): number => Math.round(rupees * 100);

/** A GSTIN with the right check character, for made-up PANs. */
export function gstin(state: string, pan: string, entity = '1'): string {
	const first14 = `${state}${pan}${entity}Z`;
	return first14 + gstinCheckCharacter(first14);
}

/** The books as the reports read them: ledgers by name, and the trial balance on a day (debit positive). */
export class Books {
	private ledgers: { id: string; name: string; roles: string[] }[] = [];
	constructor(private readonly app: NestFastifyApplication) {}

	async load(): Promise<void> {
		this.ledgers = (await service(this.app, LedgerService).chart()).ledgers;
	}

	ledgerNamed(name: string) {
		return this.ledgers.find((ledger) => ledger.name === name) ?? null;
	}

	ledgerId(name: string): string {
		const found = this.ledgerNamed(name);
		if (!found) throw new Error(`no ledger named ${name}`);
		return found.id;
	}

	/** Every ledger with a balance on the day, by name (debit positive, credit negative). */
	async trial(day: string): Promise<Record<string, number>> {
		await this.load();
		const balances = await service(this.app, LedgerService).balances(day, owner);
		const named: Record<string, number> = {};
		for (const [id, paise] of Object.entries(balances)) {
			if (!paise) continue;
			named[this.ledgers.find((ledger) => ledger.id === id)?.name ?? id] = paise;
		}
		return named;
	}
}
