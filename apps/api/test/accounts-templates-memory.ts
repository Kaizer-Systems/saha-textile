import type { AccountsTemplate, TemplateInstall } from '@saha-textile/contracts';
import type { z } from 'zod';

import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';

/** An install row as a test writes it: code, version, when and by whom; the rest takes its defaults (RI). */
export type InstallInput = z.input<typeof TemplateInstall>;

/**
 * One install row with its defaults filled in, unchecked, so a test may also hold a row the database never should
 * (version 0, to reach the "installed at no version" branches).
 */
export const installRow = ({ notNow, ...input }: InstallInput): TemplateInstall => ({
	...input,
	installedBy: input.installedBy ?? null,
	reason: input.reason ?? '',
	waiting: input.waiting ?? null,
	notNow: notNow ? { ...notNow, reason: notNow.reason ?? '' } : null,
});

/** In-memory accounts template stores for tests (accounts templates T2). */
export function memoryTemplateStores(rows: AccountsTemplate[] = [], given: InstallInput[] = []) {
	const installed: TemplateInstall[] = given.map(installRow);
	const templates = {
		rows,
		list: async () => [...rows].sort((a, b) => a.code.localeCompare(b.code)),
		findByCode: async (code: string) => rows.find((row) => row.code === code) ?? null,
		insert: async (template: AccountsTemplate) => {
			if (rows.some((row) => row.code === template.code)) throw new Error('duplicate_template_code');
			rows.push(template);
		},
		save: async (template: AccountsTemplate, expectedUpdatedAt: string) => {
			const at = rows.findIndex((row) => row.code === template.code);
			if (at < 0 || rows[at]!.updatedAt !== expectedUpdatedAt) throw new Error('template_changed');
			rows.splice(at, 1, template);
		},
	};
	const installs = {
		rows: installed,
		list: async () => [...installed],
		save: async (install: TemplateInstall) => {
			const at = installed.findIndex((row) => row.code === install.code);
			if (at >= 0) installed.splice(at, 1, install);
			else installed.push(install);
		},
	};
	return { templates, installs };
}

/** A real templates service over in-memory stores, for the kind of business a test gives. */
export function templatesFor(company: { getProfile: () => Promise<{ kind: string } | null> }) {
	const stores = memoryTemplateStores();
	return { ...stores, service: new AccountsTemplatesService(stores.templates, stores.installs, company as never) };
}
