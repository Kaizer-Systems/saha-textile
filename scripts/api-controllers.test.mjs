import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { blankComments, CONTROLLER_ROOT, controllerFiles } from './api-controllers.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function folderWith(files) {
	const folder = mkdtempSync(join(tmpdir(), 'api-controllers-'));
	folders.push(folder);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, path)), { recursive: true });
		writeFileSync(join(folder, path), content);
	}
	return folder;
}

test('comments become spaces, with every line break and position kept', () => {
	const source = "/** Not @RequireRoles. */\n@Get('a')\n\t// why @Public is not here\n\tcall(); // stays\n";
	const blanked = blankComments(source);
	assert.equal(blanked.length, source.length);
	assert.deepEqual(
		blanked.split('\n').map((line) => line.trim()),
		['', "@Get('a')", '', 'call(); // stays', ''],
	);
	assert.doesNotMatch(blanked, /RequireRoles|Public/);
});

test('controller files: any .ts that declares one, tests and mentions in comments left out, in a fixed order', () => {
	const controller = "@Controller('x')\nexport class X {}\n";
	const folder = folderWith({
		'b.controller.ts': controller,
		'a/z.ts': controller,
		'a/b/w.ts': controller,
		'a/y.service.ts': 'export class Y {}\n',
		'a/x.spec.ts': controller,
		'c.test.ts': controller,
		'commented.ts': "// @Controller('old')\nexport const gone = 1;\n",
		'd.js': controller,
	});
	assert.deepEqual(
		controllerFiles(folder).map((path) => relative(folder, path)),
		['a/b/w.ts', 'a/z.ts', 'b.controller.ts'],
	);
	assert.equal(CONTROLLER_ROOT, 'apps/api/src');
});

test('the route checks read the controllers through it and still reach their verdict', () => {
	for (const [script, verdict] of [
		['check-route-authorization.mjs', /check-route-authorization: (OK \(\d+ routes|\d+ violation)/],
		['check-route-contracts.mjs', /check-route-contracts: (OK|\d+ problem)/],
	]) {
		const run = spawnSync(process.execPath, [join(SCRIPTS, script)], { encoding: 'utf8' });
		assert.match(`${run.stdout}${run.stderr}`, verdict, script);
	}
});
