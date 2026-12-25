import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import compiler from '../../apps/developer-portal/plugins/portal-data/compiler.js';
import { REPOSITORY_ROOT } from './build-site.mjs';

test('a decision struck through in the index is resolved, though its question is kept lower on the page', () => {
	const page = [
		'| `DEC-SHIPPING` | Launch shipping rates |',
		'| ~~`DEC-PORTAL-PRIVATE-ACCESS`~~ resolved (owner log § DEC-PORTAL-PRIVATE-ACCESS) | Who opens the portal |',
		'## 03. `DEC-SHIPPING`',
		'## 24. `DEC-PORTAL-PRIVATE-ACCESS`',
	].join('\n');
	assert.deepEqual(compiler.openDecisionsOf(page), ['DEC-SHIPPING']);
	assert.deepEqual(compiler.openDecisionsOf('Nothing waits.'), []);
});

test('the count on Mission Control is the number of open rows of the index', () => {
	const page = readFileSync(join(REPOSITORY_ROOT, 'docs/engineering-live-context/pending-decisions.mdx'), 'utf8');
	const gates = JSON.parse(readFileSync(join(REPOSITORY_ROOT, 'docs/_data/instruments/decision-gates.json'), 'utf8'));
	const rows = page.split('\n').filter((line) => /^\| `DEC-/.test(line));
	assert.equal(compiler.openDecisionsOf(page).length, rows.length);
	assert.equal(gates.decisionRegister.openCount, rows.length);
});
