import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { type TaxRuleEntry, TaxRuleSetContent, TemplateDraftWrite, TemplatePublish } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';

/**
 * A rule set changed in the editor (SA-05: a limit, a law value, a price band, a document line), on the whole API and the
 * replica set: saved twice at the same moment, over a copy somebody else has saved since, and published over an older one.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_rule_draft_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/rule-set-draft-replica-set.test.ts
 */
const DATABASE = 'saha_textile_rule_draft_test';

describe.skipIf(!canRun())('a rule set’s draft (SA-05)', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	const templates = () => service(app, AccountsTemplatesService);
	const open = async (code: string) => {
		const { versions, draft, updatedAt } = await templates().get(code);
		const content = TaxRuleSetContent.parse(draft?.content ?? versions.at(-1)?.content);
		return { content, updatedAt, versions: versions.length };
	};
	type Opened = Awaited<ReturnType<typeof open>>;
	/** What the editor sends: the set as this person opened it, with one entry changed, and the copy it was opened on. */
	const save = (code: string, { content, updatedAt }: Opened, at: number, change: Partial<TaxRuleEntry>) => {
		const entries = content.entries.map((entry, index) => (index === at ? { ...entry, ...change } : entry));
		const write = { content: { ...content, entries }, validFrom: '2027-01-02', expectedUpdatedAt: updatedAt };
		return templates().saveDraft(code, TemplateDraftWrite.parse(write), OWNER_ID);
	};
	const conflict = { status: 409 };

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		await templates().all();
	}, 240_000);
	afterAll(() => shutDown(app));

	it.each<[string, (entry: TaxRuleEntry) => boolean, Partial<TaxRuleEntry>, Partial<TaxRuleEntry>]>([
		['RS-LIMITS', () => true, { limitINR: 1_00_000 }, { limitINR: 2_00_000 }],
		['RS-GST', (entry) => entry.days != null, { days: 45 }, { days: 60 }],
		[
			'RS-HSN-RATES',
			(entry) => !!entry.hsnRate,
			{ hsnRate: { aboveINR: null, upToINR: 1_500, priceBasis: 'tax_included_unit_price' } },
			{ hsnRate: null },
		],
		[
			'RS-DOC-FIELDS',
			(entry) => entry.field?.line === 'pan',
			{ field: { documents: 'gst', line: 'pan', print: 'locked' } },
			{ field: { documents: 'gst', line: 'phone', print: 'ticked' } },
		],
	])(
		'of %s is saved once of two at the same moment, and never over a newer one',
		async (code, which, mine, theirs) => {
			const opened = await open(code);
			const at = opened.content.entries.findIndex(which);
			expect(at).toBeGreaterThanOrEqual(0);
			const ended = await raceAtOnce(2, (index: number) => save(code, opened, at, index ? theirs : mine));
			expect(ended.map((one) => one.ok).sort()).toEqual([false, true]);
			const [kept, refused] = ended[0]?.ok ? [mine, ended[1]] : [theirs, ended[0]];
			expect(refused).toMatchObject({ error: conflict });
			const now = await open(code);
			expect(now.content.entries[at]).toMatchObject(kept);
			// Saved again, or published, over the copy opened first: refused, and nothing of it is kept.
			await expect(save(code, opened, at, { source: 'Older' })).rejects.toMatchObject(conflict);
			const older = TemplatePublish.parse({ expectedUpdatedAt: opened.updatedAt });
			await expect(templates().publish(code, older, OWNER_ID)).rejects.toMatchObject(conflict);
			expect(await open(code)).toEqual(now);
			// Over the copy as it is now it goes through.
			await save(code, now, at, { source: 'Newer' });
			expect((await open(code)).content.entries[at]).toMatchObject({ ...kept, source: 'Newer' });
		},
	);
});
