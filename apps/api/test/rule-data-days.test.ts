import { AccountsTemplate } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesController } from '../src/accounts-templates/accounts-templates.controller';
import { AccountsTemplatesModule } from '../src/accounts-templates/accounts-templates.module';
import { AccountsTemplatesRoutesModule } from '../src/accounts-templates/accounts-templates-routes.module';
import { RuleDataDays } from '../src/accounts-templates/rule-data-days';
import { DateRulesModule } from '../src/date-rules/date-rules.module';
import { dayChecks, dayRefusal } from './day-checks';

const entry = (over: object) => ({
	key: 'late_fee',
	name: 'Late fee',
	ratePercent: 0,
	from: '2017-07-01',
	to: null,
	source: 'Rule 1',
	...over,
});
const ENTRIES = [
	entry({ to: '2026-03-31', due: { returnType: 'GSTR-1', day: 11, period: '2026-02' } }),
	entry({ from: '2026-04-01', due: { returnType: 'GSTR-1', day: 11 } }),
	// The same days again: hundreds of entries of a rule set start on one day.
	entry({ key: 'interest', from: '2017-07-01', to: '2026-03-31' }),
];
const template = (over: object = {}) =>
	AccountsTemplate.parse({
		id: 'tpl_rs_try',
		code: 'RS-TRY',
		kind: 'taxRules',
		name: 'Try',
		appliesTo: { all: true, kinds: [] },
		versions: [
			{
				version: 1,
				validFrom: '2026-05-01',
				validTo: '2026-06-30',
				content: { kind: 'taxRules', list: 'dueDates', entries: ENTRIES },
				publishedAt: '2026-05-01T04:30:00.000Z',
			},
		],
		draft: {
			content: { kind: 'chart', groups: [], ledgers: [] },
			validFrom: '2027-04-01',
			savedAt: '2026-06-01T04:30:00.000Z',
		},
		createdAt: '2026-05-01T04:30:00.000Z',
		updatedAt: '2026-06-01T04:30:00.000Z',
		...over,
	});

describe('the days inside an accounts template (Part 9)', () => {
	it('asks about every day an imported file brings, each once, and says where it stands', async () => {
		const check = vi.fn(async () => null);
		await new RuleDataDays({ check }).ofTemplate(template());
		expect(check.mock.calls).toEqual(
			[
				['ruleData.validFrom', '2026-05-01', 'versions.0.validFrom'],
				['ruleData.from', '2017-07-01', 'versions.0.content.entries.0.from'],
				['ruleData.to', '2026-03-31', 'versions.0.content.entries.0.to', '2017-07-01'],
				['ruleData.duePeriod', '2026-02', 'versions.0.content.entries.0.due.period'],
				['ruleData.from', '2026-04-01', 'versions.0.content.entries.1.from'],
				['ruleData.to', '2026-06-30', 'versions.0.validTo', '2026-05-01'],
				['ruleData.validFrom', '2027-04-01', 'draft.validFrom'],
			].map(([id, on, path, start]) => [id, on, { person: null, path, ...(start ? { record: { start } } : {}) }]),
		);
	});

	it('takes a law’s day of any year and refuses what is no day, naming its place', async () => {
		const days = new RuleDataDays(dayChecks({ booksStartOn: '2026-04-01' }));
		const file = template({ draft: null });
		await expect(days.ofTemplate(file)).resolves.toBeUndefined();
		const [version] = file.versions;
		if (version?.content.kind !== 'taxRules') throw new Error('a rule set');
		const [first] = version.content.entries;
		const draft = (from: string) => ({
			validFrom: '2031-04-01',
			content: { kind: 'taxRules' as const, list: 'dueDates' as const, entries: [{ ...first!, from }] },
		});
		await expect(days.ofDraft(draft('1961-04-01'))).resolves.toBeUndefined();
		await expect(days.ofDraft(draft('2026-02-30'))).rejects.toMatchObject({
			response: {
				issues: [expect.objectContaining({ code: 'date_not_a_day', path: 'content.entries.0.from' })],
			},
		});
	});

	it('takes no version or entry that ends before its own first day; a draft is judged when it is published', async () => {
		const days = new RuleDataDays(dayChecks());
		const file = template();
		const [version] = file.versions;
		if (version?.content.kind !== 'taxRules') throw new Error('a rule set');
		const ending = (validTo: string | null) => days.ofTemplate({ ...file, versions: [{ ...version, validTo }] });
		await expect(ending('2026-04-30')).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'date_before_start', path: 'versions.0.validTo' })] },
		});
		// On its first day, any day after it, or none.
		for (const last of ['2026-05-01', '2062-03-31', null]) await expect(ending(last)).resolves.toBeUndefined();

		const [first] = version.content.entries;
		const content = { ...version.content, entries: [{ ...first!, to: '2017-06-30' }] };
		await expect(days.ofTemplate({ ...file, versions: [{ ...version, content }] })).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({ code: 'date_before_start', path: 'versions.0.content.entries.0.to' }),
				],
			},
		});
		await expect(days.ofDraft({ validFrom: '2027-04-01', content })).resolves.toBeUndefined();
	});

	it('is asked by Save draft and Import before anything is saved', async () => {
		const saveDraft = vi.fn();
		const importTemplate = vi.fn();
		const routes = new AccountsTemplatesController(
			{ saveDraft, importTemplate } as never,
			{} as never,
			new RuleDataDays(dayChecks()),
		);
		const wrong = { content: { kind: 'chart', groups: [], ledgers: [] }, validFrom: '2026-02-30' };
		await expect(routes.saveDraft('CH-TRY', wrong as never)).rejects.toMatchObject(dayRefusal('date_not_a_day'));
		const file = template();
		await expect(
			routes.importTemplate({ ...file, draft: { ...file.draft!, validFrom: '2026-02-30' } }),
		).rejects.toMatchObject(dayRefusal('date_not_a_day'));
		expect(saveDraft).not.toHaveBeenCalled();
		expect(importTemplate).not.toHaveBeenCalled();

		await routes.saveDraft('CH-TRY', { ...wrong, validFrom: '2026-04-01' } as never);
		await routes.importTemplate(file);
		expect(saveDraft).toHaveBeenCalledWith('CH-TRY', { ...wrong, validFrom: '2026-04-01' }, null);
		expect(importTemplate).toHaveBeenCalledWith(file);
	});

	it('stands on the routes’ own module, since the date rules read the library', () => {
		expect(new AccountsTemplatesRoutesModule()).toBeDefined();
		expect(Reflect.getMetadata('imports', AccountsTemplatesRoutesModule)).toEqual([
			AccountsTemplatesModule,
			DateRulesModule,
		]);
		expect(Reflect.getMetadata('controllers', AccountsTemplatesRoutesModule)).toEqual([
			AccountsTemplatesController,
		]);
		expect(Reflect.getMetadata('controllers', AccountsTemplatesModule)).toBeUndefined();
	});
});
