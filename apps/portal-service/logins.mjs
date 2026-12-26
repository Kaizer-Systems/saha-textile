#!/usr/bin/env node
/**
 * `pnpm portal:logins [add | pin <login ID> | remove <login ID> | list]` on the Mac: who can sign in to the developer
 * portal (src/logins-command.ts). The list is read from and saved in Infisical (tools project, /tools, PORTAL_LOGINS)
 * with the developer's own CLI login; the value travels in a private temporary file (scripts/secrets/write.mjs), never
 * on a command line, and is never printed.
 */
import { readFromInfisical } from '../../scripts/portal/serve.mjs';
import { loadInventory } from '../../scripts/secrets/inventory.mjs';
import { applySecretChanges } from '../../scripts/secrets/write.mjs';
import { builtModule } from './build.mjs';

const { asker, loginsMain, macDataDir } = await builtModule('logins-command.js');
const { ask, close } = asker(process.stdin, process.stdout, process.stdin.isTTY === true);
process.exitCode = await loginsMain(process.argv.slice(2), {
	log: (line) => console.log(line),
	ask,
	read: () => readFromInfisical('tools').get('PORTAL_LOGINS')?.trim() || undefined,
	save: (value) => {
		const [result] = applySecretChanges([{ tier: 'tools', folder: 'tools', name: 'PORTAL_LOGINS', value }], {
			inventory: loadInventory(),
		});
		if (!result.saved) throw new Error(`Not saved: ${result.error}`);
	},
	dataDir: macDataDir(process.env),
});
close();
