import {
	type AccountsTemplate,
	type TaxRuleEntry,
	type TaxRuleSetContent,
	TemplateInstall,
} from '@saha-textile/contracts';
import { DOCUMENT_FIELDS_RULE_SET, starterTemplates } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { documentLineRules } from '../src/migrations/document-line-rules';
import { AccountsTemplateModel, TemplateInstallModel } from '../src/models/index';
import { MongoAccountsTemplateRepository, MongoTemplateInstallRepository } from '../src/repositories/ledger.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * Owner lock (12 Dec 2026) on the real replica set: a release step reads the document-line rules (RS-DOC-FIELDS) as
 * the API does: the installed version, else the version a first read installs (the library's newest). A database of its
 * own, dropped at the end, so the templates it writes never reach another suite.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_l8_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/document-line-rules.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_line_rules`;

describe.skipIf(!hasMongoEnv() || !ownDatabase)(
	'the document-line rules a release step reads (integration, rs0)',
	() => {
		const NOW = new Date('2026-12-12T20:00:00.000Z');
		const library = starterTemplates(NOW.toISOString()).find(
			(row) => row.code === DOCUMENT_FIELDS_RULE_SET,
		) as AccountsTemplate;
		const newest = (library.versions.at(-1)?.content as TaxRuleSetContent).entries;
		const lines = (entries: readonly TaxRuleEntry[]) => entries.map((entry) => entry.field?.line);

		beforeAll(async () => {
			await connectMongo();
		}, 120_000);

		beforeEach(async () => {
			await Promise.all([
				AccountsTemplateModel.deleteMany({}).exec(),
				TemplateInstallModel.deleteMany({}).exec(),
			]);
		});

		afterAll(async () => {
			await mongoose.connection.db?.dropDatabase();
			await disconnectMongo();
		}, 120_000);

		it('reads the library’s newest version before the books have the set, on India’s day', async () => {
			const rules = await documentLineRules(NOW);
			expect(rules.day).toBe('2026-12-13');
			expect(lines(rules.entries)).toEqual(lines(newest));
		});

		it('reads the version the company installed, else the newest stored', async () => {
			const first = library.versions.at(-1) as AccountsTemplate['versions'][number];
			const content = first.content as TaxRuleSetContent;
			const stored: AccountsTemplate = {
				...library,
				versions: [
					first,
					{
						...first,
						version: first.version + 1,
						content: {
							...content,
							entries: content.entries.filter((entry) => entry.field?.line === 'gstin'),
						},
					},
				],
			};
			await new MongoAccountsTemplateRepository().insert(stored);
			expect(lines((await documentLineRules(NOW)).entries)).toEqual(['gstin']);
			await new MongoTemplateInstallRepository().save(
				TemplateInstall.parse({
					code: DOCUMENT_FIELDS_RULE_SET,
					version: first.version,
					installedAt: NOW.toISOString(),
				}),
			);
			expect(lines((await documentLineRules(NOW)).entries)).toEqual(lines(newest));
		});
	},
);
