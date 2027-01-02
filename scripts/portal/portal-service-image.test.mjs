import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * The portal service's image (docker/developer-portal/service.Dockerfile): its key lines, and, when asked
 * (PORTAL_ANSWERS_IMAGE_CHECK=1 on a machine with Docker), one real build and run with a temporary volume and a
 * read-only root file system. The build reads the npm registry and takes a minute, so it is not part of every run.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const DOCKERFILE = read('docker/developer-portal/service.Dockerfile');
const IGNORE = read('docker/developer-portal/service.Dockerfile.dockerignore');
/** The Dockerfile's instructions, comments left out and continued lines joined. */
const INSTRUCTIONS = DOCKERFILE.split('\n')
	.filter((line) => !line.startsWith('#'))
	.join('\n')
	.replace(/\\\n\s*/g, ' ')
	.split('\n')
	.filter((line) => line.trim() !== '');
/** The instructions of the run stage (after `FROM … AS portal-service`). */
const RUN_STAGE = INSTRUCTIONS.slice(INSTRUCTIONS.findIndex((line) => /^FROM \S+ AS portal-service$/.test(line)));

test('the image is target portal-service, on the Node image the portal pins, with pnpm 12.15.0', () => {
	assert.ok(RUN_STAGE.length > 1, 'no portal-service stage');
	const pin = /^ARG NODE_IMAGE=(\S+)$/m;
	assert.equal(DOCKERFILE.match(pin)?.[1], 'node:24.22.3-alpine');
	assert.equal(DOCKERFILE.match(pin)?.[1], read('docker/developer-portal/Dockerfile').match(pin)?.[1]);
	assert.ok(INSTRUCTIONS.includes('RUN corepack enable && corepack prepare pnpm@12.15.0 --activate'));
	assert.ok(INSTRUCTIONS.some((line) => line.includes('--filter "@saha-textile/portal-service..."')));
	assert.ok(INSTRUCTIONS.some((line) => line.includes('deploy --legacy --prod /out/portal-service')));
});

test('it writes the questions file at build time from this commit’s round pages', () => {
	assert.ok(
		INSTRUCTIONS.some((line) =>
			line.endsWith('node scripts/ca-questionnaire/live-questions.mjs /app/questions.json'),
		),
	);
	assert.ok(RUN_STAGE.includes('COPY --from=build /app/questions.json /app/questions.json'));
	for (const page of ['round-2', 'round-4'])
		assert.ok(IGNORE.includes(`!docs/engineering-live-context/tax-compliance-questionnaire-${page}.mdx`), page);
});

test('it keeps word.mjs where dist’s relative import finds it, and the pictures where word.mjs does', () => {
	assert.ok(RUN_STAGE.includes('COPY --from=build /out/portal-service /app/apps/portal-service'));
	assert.ok(RUN_STAGE.includes('COPY --from=build /out/ca-questionnaire /app/scripts/ca-questionnaire'));
	assert.ok(RUN_STAGE.includes('WORKDIR /app/apps/portal-service'));
	const pictures = 'apps/developer-portal/static/img/ca-questions';
	assert.ok(IGNORE.includes(`\n!${pictures}/**/*-word.png\n`));
	assert.ok(RUN_STAGE.includes(`COPY --from=build /repo/${pictures} /app/${pictures}`));
	assert.match(
		read('apps/portal-service/src/word-export.ts'),
		/'\.\.\/\.\.\/\.\.\/scripts\/ca-questionnaire\/word\.mjs'/,
	);
});

test('it runs the server as the node user, on 0.0.0.0:8090 with its data in /data, and checks its health', () => {
	assert.ok(RUN_STAGE.includes('USER node'));
	assert.ok(!RUN_STAGE.some((line) => /^USER (root|0)\b/.test(line)));
	const env = RUN_STAGE.find((line) => line.startsWith('ENV ')) ?? '';
	for (const setting of [
		'PORTAL_ANSWERS_HOST=0.0.0.0',
		'PORTAL_ANSWERS_PORT=8090',
		'PORTAL_ANSWERS_DATA_DIR=/data',
		'PORTAL_ANSWERS_QUESTIONS=/app/questions.json',
	])
		assert.ok(env.includes(setting), setting);
	assert.ok(
		RUN_STAGE.some(
			(line) => line.startsWith('HEALTHCHECK ') && line.includes('wget -qO- http://127.0.0.1:8090/live/health'),
		),
	);
	assert.equal(RUN_STAGE.at(-1), 'CMD ["node", "dist/main.js"]');
	// Nothing changes /data when it starts: no start script, no ENTRYPOINT.
	assert.ok(!RUN_STAGE.some((line) => line.startsWith('ENTRYPOINT')));
});

test('it never turns on this-computer sign-in, and sends no secrets or the owner’s answers into the build', () => {
	assert.ok(!INSTRUCTIONS.some((line) => line.includes('ALLOW_LOCAL')));
	assert.ok(!/PORTAL_ACCESS_|PORTAL_LOGINS/.test(INSTRUCTIONS.join('\n')));
	const rules = IGNORE.split('\n').filter((line) => line && !line.startsWith('#'));
	assert.equal(rules[0], '*');
	assert.ok(!rules.some((line) => line.startsWith('!.claude') || line === '!.' || line === '!*'));
	for (const kept of ['**/node_modules', '**/dist', '**/*.db', '**/.env']) assert.ok(rules.includes(kept), kept);
});

/** Docker's answer, or null when Docker is not here. */
function docker(args) {
	const run = spawnSync('docker', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	return run.error ? null : run;
}

const imageCheck = process.env.PORTAL_ANSWERS_IMAGE_CHECK === '1' && docker(['info'])?.status === 0;

test(
	'it builds, and answers its health check read-only with a temporary volume',
	{ skip: imageCheck ? false : 'set PORTAL_ANSWERS_IMAGE_CHECK=1 on a machine with Docker' },
	async () => {
		const name = `portal-service-image-check-${randomBytes(4).toString('hex')}`;
		const tag = `saha-textile-portal-service:${name}`;
		const built = docker([
			'build',
			'-f',
			'docker/developer-portal/service.Dockerfile',
			'--target',
			'portal-service',
			'-t',
			tag,
			'.',
		]);
		assert.equal(built?.status, 0, built?.stderr);
		assert.equal(docker(['volume', 'create', name])?.status, 0);
		const started = docker([
			'run',
			'-d',
			'--read-only',
			'-p',
			'127.0.0.1::8090',
			'-v',
			`${name}:/data`,
			'-e',
			'PORTAL_ACCESS_TEAM=saha-textile',
			'-e',
			'PORTAL_ACCESS_AUD=image-check',
			tag,
		]);
		const id = started?.stdout.trim() ?? '';
		try {
			assert.equal(started?.status, 0, started?.stderr);
			const port = docker(['port', id, '8090/tcp'])?.stdout.trim().split(':').at(-1);
			let health = '';
			for (let tries = 0; tries < 60 && health !== 'ok'; tries++) {
				health = await fetch(`http://127.0.0.1:${port}/live/health`)
					.then((res) => res.text())
					.catch(() => '');
				if (health !== 'ok') await new Promise((done) => setTimeout(done, 500));
			}
			assert.equal(health, 'ok');
			assert.equal((await fetch(`http://127.0.0.1:${port}/live/me`)).status, 401);
			assert.equal(docker(['exec', id, 'id', '-u'])?.stdout.trim(), '1000');
		} finally {
			docker(['stop', id]);
			docker(['rm', id]);
			docker(['volume', 'rm', name]);
			docker(['image', 'rm', tag]);
		}
	},
);
