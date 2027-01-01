import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BUILD_NEEDS_MB, lookCommand, LEAST_LEFT_MB, NO_ROOM, nodeImage, withRoom } from './docker-room.mjs';

const read = (/** @type {string} */ path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** A look that prints these figures, one at once and the others 200 ms apart, and then stays (or ends). */
const looks = (/** @type {number[]} */ figures, stays = true) => [
	process.execPath,
	'-e',
	`const f=${JSON.stringify(figures)};console.log(f.shift());const t=setInterval(()=>{if(f.length)console.log(f.shift());else if(${!stays})process.exit(0)},200)`,
];
const build = (/** @type {number} */ ms, code = 0) => [
	process.execPath,
	'-e',
	`setTimeout(()=>process.exit(${code}),${ms})`,
];

const run = async (/** @type {Partial<Parameters<typeof withRoom>[0]>} */ what) => {
	/** @type {string[]} */
	const said = [];
	const began = Date.now();
	const code = await withRoom({
		look: looks([9_000]),
		command: build(0),
		needs: 6_000,
		least: 1_500,
		say: (words) => said.push(words),
		...what,
	});
	return { code, said: said.join('\n'), ms: Date.now() - began };
};

test('a build with room runs to its end, and its own exit code is the answer', async () => {
	assert.deepEqual([(await run({})).code, (await run({ command: build(0, 3) })).code], [0, 3]);
	assert.equal((await run({ command: ['/no/such/program'] })).code, 1);
});

test('a build without room is not started, and the words say what to do', async () => {
	const { code, said } = await run({ look: looks([5_999]), command: ['/no/such/program'] });
	assert.equal(code, NO_ROOM);
	assert.match(said, /5999 MB free and the build needs 6000 MB, so it isn't started/);
});

test('a build that leaves too little is ended at once', async () => {
	const { code, said, ms } = await run({ look: looks([9_000, 3_000, 1_499]), command: build(60_000) });
	assert.equal(code, NO_ROOM);
	assert.match(said, /ended: Docker had only 1499 MB left/);
	assert.ok(ms < 30_000, `${ms} ms`);
});

test('a build that nobody watches any more is ended too', async () => {
	const { code, said } = await run({ look: looks([9_000], false), command: build(60_000) });
	assert.equal(code, NO_ROOM);
	assert.match(said, /ended: Docker's memory could no longer be read/);
});

test('nothing is built when Docker does not answer', async () => {
	const { code, said } = await run({ look: ['/no/such/docker'] });
	assert.equal(code, 1);
	assert.match(said, /Is Docker running\?/);
});

test('the look uses the image the build starts from, and the command line says how it is used', () => {
	const image = nodeImage(read('docker/images/Dockerfile'));
	assert.match(image, /^node:/);
	assert.ok(lookCommand(image).includes(image));
	assert.equal(nodeImage(''), '');
	assert.ok(BUILD_NEEDS_MB > LEAST_LEFT_MB);
	const script = fileURLToPath(new URL('./docker-room.mjs', import.meta.url));
	assert.equal(spawnSync(process.execPath, [script]).status, 2);
});

test('every script that builds the images does it with room to spare', () => {
	for (const path of ['scripts/production-proof.sh', 'scripts/pipeline/local.mjs'])
		assert.doesNotMatch(read(path).replaceAll(/docker-room\.mjs"? docker build/g, ''), /docker build/, path);
	assert.match(read('scripts/split-server/run.mjs'), /'scripts\/docker-room\.mjs',\s*'docker',\s*'build'/);
});
