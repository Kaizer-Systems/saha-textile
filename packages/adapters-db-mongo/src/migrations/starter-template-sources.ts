import { TemplateVersion } from '@saha-textile/contracts';
import { starterTemplates } from '@saha-textile/core-domain';

import { AccountsTemplateModel } from '../models/index';

interface StoredTemplate {
	_id: string;
	code: string;
	versions?: { version: number; source?: unknown; notes?: unknown }[];
}

/**
 * Migration 0029 (19 Dec 2026): a starter version written into the library with a source or notes longer than the
 * template contract keeps (CH-COMMON v13's first source, 511 characters, from a build of that day) makes every read of
 * the library fail, and with it the chart and every posting. Such a version takes the shipped starter's own words for
 * the same code and version; a version that fits, or one no starter ships, is left as it is, so running it again
 * changes nothing.
 */
export async function fitStarterTemplateSources(): Promise<string> {
	const fits = (field: 'source' | 'notes', text: unknown) => TemplateVersion.shape[field].safeParse(text).success;
	const starters = new Map(
		starterTemplates(new Date().toISOString()).flatMap((t) =>
			t.versions.map((v) => [`${t.code}@${v.version}`, v] as const),
		),
	);
	const docs = await AccountsTemplateModel.find({}, { code: 1, versions: 1 }).lean<StoredTemplate[]>().exec();
	let fitted = 0;
	for (const doc of docs)
		for (const [at, version] of (doc.versions ?? []).entries()) {
			const starter = starters.get(`${doc.code}@${version.version}`);
			if (!starter) continue;
			const set: Record<string, string> = {};
			if (!fits('source', version.source)) set[`versions.${at}.source`] = starter.source;
			if (!fits('notes', version.notes)) set[`versions.${at}.notes`] = starter.notes;
			if (!Object.keys(set).length) continue;
			await AccountsTemplateModel.updateOne(
				{ _id: doc._id, [`versions.${at}.version`]: version.version },
				{ $set: set },
			).exec();
			fitted += 1;
		}
	return `fitted ${fitted} starter template version${fitted === 1 ? '' : 's'} to the template's limits`;
}
