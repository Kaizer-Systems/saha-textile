import type { AccountsTemplate, TaxRuleSetContent } from '@saha-textile/contracts';
import {
	DOCUMENT_FIELDS_RULE_SET,
	istDay,
	latestVersion,
	starterTemplates,
	type DocumentFieldRules,
} from '@saha-textile/core-domain';

import { MongoAccountsTemplateRepository, MongoTemplateInstallRepository } from '../repositories/ledger.repository';

/**
 * Owner lock (12 Dec 2026, no law value in code): the document-line rules (RS-DOC-FIELDS: CGST rule 46's seller lines a
 * GST document always prints, and the PAN ours ticks) a release step lays over the formats it writes, read as the API
 * reads them: the company's installed version, else the version its first read installs, the library's newest (which
 * the API adds to the library on that read), on the day the step runs.
 */
export async function documentLineRules(now = new Date()): Promise<DocumentFieldRules> {
	const template =
		(await new MongoAccountsTemplateRepository().findByCode(DOCUMENT_FIELDS_RULE_SET)) ??
		// The library always carries the document-line rules.
		(starterTemplates(now.toISOString()).find((row) => row.code === DOCUMENT_FIELDS_RULE_SET) as AccountsTemplate);
	const installed = (await new MongoTemplateInstallRepository().list()).find(
		(row) => row.code === DOCUMENT_FIELDS_RULE_SET,
	);
	const version = template.versions.find((row) => row.version === installed?.version) ?? latestVersion(template);
	// A tax rule set's every version holds tax rules.
	return { entries: (version.content as TaxRuleSetContent).entries, day: istDay(now) };
}
