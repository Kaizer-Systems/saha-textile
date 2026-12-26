import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ROOT } from './plan-layout.mjs';
import { holdServer, serverLock } from './stand-in-docker.mjs';

const MARK = 'zzmadeup';
const BIN = join(ROOT, 'docker/production/bin');
const ID = '20261207-120000-0123abcd';

/**
 * The deploy runner's side: a checkout with no node_modules, a stand-in `ssh` that logs each request (host, line) and
 * fails the ones listed in `fail`, and a stand-in `infisical` holding each server's /servers folder.
 */
function runner({ layout } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'restart-part-'));
	const repo = join(dir, 'repo');
	for (const part of ['scripts/deploy', 'scripts/secrets', 'scripts/server', 'docker/production', 'docker/infisical'])
		cpSync(join(ROOT, part), join(repo, part), { recursive: true });
	for (const file of ['package.json', 'scripts/india-time.mjs']) cpSync(join(ROOT, file), join(repo, file));
	if (layout)
		writeFileSync(
			join(repo, 'docker/production/layouts/production.yaml'),
			readFileSync(join(ROOT, 'docker/production/layouts/examples', `${layout}.yaml`), 'utf8'),
		);
	const bin = join(dir, 'bin');
	mkdirSync(bin);
	writeFileSync(
		join(bin, 'ssh'),
		`#!/usr/bin/env bash
host="\${@: -1}"
IFS= read -r line
printf '%s|%s\\n' "$host" "$line" >>"${dir}/calls.log"
if [[ -f "${dir}/fail" ]] && grep -qxF "$host|$line" "${dir}/fail"; then echo 'FAILED: stand-in refused.' >&2; exit 1; fi
if [[ -f "${dir}/slow" ]] && grep -qxF "$host|$line" "${dir}/slow"; then sleep 2; fi
echo "Restarted \${line#restart }."
`,
	);
	const folders = {};
	for (const server of ['web-1', 'app-1', 'db-1', 'saha-textile-production'])
		folders[`/servers/${server}`] = {
			SSH_HOST: `${server}.ssh.${MARK}.test`,
			SSH_KNOWN_HOSTS: `${server} ssh-ed25519 AAAA`,
			PRIVATE_IP: '10.0.0.9',
			DEPLOY_SSH_KEY: `${MARK}key`,
		};
	writeFileSync(join(dir, 'folders.json'), JSON.stringify(folders));
	writeFileSync(
		join(bin, 'infisical'),
		`#!/usr/bin/env node
const folders = require(${JSON.stringify(join(dir, 'folders.json'))});
const path = process.argv[process.argv.indexOf('--path') + 1];
if (!folders[path]) { console.error('Folder not found'); process.exit(1); }
console.log(JSON.stringify(Object.entries(folders[path]).map(([key, value]) => ({ key, value }))));
`,
	);
	chmodSync(join(bin, 'ssh'), 0o755);
	chmodSync(join(bin, 'infisical'), 0o755);
	const sshDir = join(dir, 'ssh');
	mkdirSync(sshDir);
	writeFileSync(join(sshDir, 'config'), 'Host server\n  HostName example.test\n');
	let works = 0;
	const run = (args, env = {}) =>
		spawnSync('bash', [join(repo, 'scripts/deploy/restart-part.sh'), ...args], {
			encoding: 'utf8',
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, WORK: join(dir, `work${(works += 1)}`), ...env },
		});
	const calls = () =>
		existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n') : [];
	return { dir, sshDir, folders, run, calls };
}

test('restart-part: one server, through the job’s own config or the server’s /servers folder', () => {
	const r = runner();
	const own = r.run(['production', 'saha-textile-production', 'worker-1'], { SSH_DIR: r.sshDir });
	assert.equal(own.status, 0, own.stderr);
	assert.deepEqual(r.calls(), ['server|restart worker-1']);
	assert.equal(
		own.stdout,
		'Restarting worker-1 on saha-textile-production\nRestarted worker-1.\nRestarted worker-1 on saha-textile-production.\n',
	);
	const folder = r.run(['production', 'saha-textile-production', 'api']);
	assert.equal(folder.status, 0, folder.stderr);
	assert.equal(r.calls().at(-1), 'saha-textile-production|restart api');
	assert.ok(!`${own.stdout}${own.stderr}${folder.stdout}${folder.stderr}`.includes(MARK));
});

test('restart-part: a restart has its own bound, minutes, not the deploy’s', () => {
	const r = runner({ layout: 'grouped' });
	writeFileSync(join(r.dir, 'slow'), 'app-1|restart api\n');
	// Longer than the deploy's bound (here 1 s): RESTART_SECONDS is the restart's own (15 minutes unless set).
	const slow = r.run(['production', 'app-1', 'api'], { ASK_TIMEOUT_SECONDS: '1' });
	assert.equal(slow.status, 0, slow.stderr);
	const cut = r.run(['production', 'app-1', 'api'], { RESTART_SECONDS: '1' });
	assert.equal(cut.status, 1);
	assert.match(cut.stderr, /app-1 did not restart api\./);
});

test('restart-part: several servers, each reached by its own entry; refusals before anything is asked', () => {
	const r = runner({ layout: 'grouped' });
	const app = r.run(['production', 'app-1', 'api-2'], { SSH_DIR: r.sshDir });
	assert.equal(app.status, 0, app.stderr);
	assert.deepEqual(r.calls(), ['app-1|restart api-2']);
	assert.match(r.run(['production', 'db-9', 'mongo']).stderr, /db-9 is not a server of the production layout/);
	assert.match(r.run(['production', 'App-1', 'api']).stderr, /Name the server as the layout names it/);
	assert.match(r.run(['production', 'app-1', 'api;id']).stderr, /Name the part: a service, or one copy of it/);
	assert.match(r.run(['production', 'app-1', '']).stderr, /Name the part/);
	assert.match(r.run([]).stderr, /Usage: restart-part\.sh/);
	assert.equal(r.calls().length, 1);
	writeFileSync(join(r.dir, 'fail'), 'web-1|restart storefront-1\n');
	const failed = r.run(['production', 'web-1', 'storefront-1']);
	assert.equal(failed.status, 1);
	assert.match(failed.stderr, /web-1 did not restart storefront-1/);
	// A server whose folder does not say how to reach it.
	delete r.folders['/servers/db-1'].SSH_HOST;
	writeFileSync(join(r.dir, 'folders.json'), JSON.stringify(r.folders));
	assert.match(
		r.run(['production', 'db-1', 'mongo']).stderr,
		/\/servers\/db-1 in Infisical does not say how to reach it/,
	);
});

/** A server: `id` says root; `docker` answers Compose's service list, the containers, their labels and health. */
function server() {
	const dir = mkdtempSync(join(tmpdir(), 'restart-server-'));
	const root = join(dir, 'root');
	const bin = join(dir, 'bin');
	mkdirSync(join(root, 'releases'), { recursive: true });
	mkdirSync(bin);
	writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n');
	writeFileSync(
		join(bin, 'docker'),
		`#!/usr/bin/env bash
echo "docker $*" >>"${dir}/docker.log"
case "$*" in
*"config --services"*) printf 'api\\nworker\\nedge\\n' ;;
*"ps --all --quiet api"*) printf 'c-api-3\\nc-api-4\\n' ;;
*"ps --all --quiet worker"*) [[ -f "${dir}/worker-gone" ]] || echo c-worker-1 ;;
*"ps --quiet api"*) printf 'c-api-3\\nc-api-4\\n' ;;
*"ps --quiet edge"*) echo c-edge-1 ;;
*"exec -T edge"*) tail -n +2 "${root}/edge/snippets/upstreams/api.conf" >>"${dir}/reloads.log"; echo -- >>"${dir}/reloads.log" ;;
*"{{.Name}}"*) echo "/saha-textile-\${@: -1}" | sed 's/c-//' ;;
*"container-number=2"*) echo c-api-4 ;;
*"container-number="*) ;;
*"Config.Labels"*) echo "\${@: -1}" | sed 's/.*-//' ;;
*"State.Running"*) [[ -f "${dir}/stopped-\${@: -1}" ]] && echo false || echo true ;;
*"State.Health"*) [[ -f "${dir}/unhealthy" ]] && echo unhealthy || echo healthy ;;
restart*) [[ -f "${dir}/refuse" ]] && exit 1 ;;
start*) [[ -f "${dir}/refuse" ]] && exit 1 ;;
esac
exit 0
`,
	);
	for (const name of ['id', 'docker']) chmodSync(join(bin, name), 0o755);
	const release = join(root, 'releases', ID);
	mkdirSync(release);
	cpSync(BIN, join(release, 'bin'), { recursive: true });
	writeFileSync(join(release, 'release.env'), 'API_IMAGE=registry.test/api\n');
	writeFileSync(join(release, 'compose.yaml'), 'services: {}\n');
	// The live edge reads the lists of copies (edge.conf.template), so a restart reloads it.
	mkdirSync(join(root, 'edge', 'templates'), { recursive: true });
	writeFileSync(
		join(root, 'edge', 'templates', 'default.conf.template'),
		'include /etc/nginx/snippets/upstreams/api.conf;\n',
	);
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: root, HEALTH_TIMEOUT: '5' };
	const receive = (line) =>
		spawnSync('bash', [join(BIN, 'receive-release.sh')], { encoding: 'utf8', input: `${line}\n`, env });
	const log = () => (existsSync(join(dir, 'docker.log')) ? readFileSync(join(dir, 'docker.log'), 'utf8') : '');
	return { dir, root, release, receive, log };
}

test('receive-release: restart takes a part name only, and only from a live release that can restart', () => {
	const s = server();
	assert.match(s.receive('restart worker').stderr, /Nothing runs here/);
	assert.match(s.receive('restart ../x').stderr, /Name a part of the live release/);
	assert.match(s.receive('restart Worker').stderr, /Name a part of the live release/);
	assert.match(s.receive('restart worker now').stderr, /release header is not valid/);
	assert.match(s.receive('restart').stderr, /release header is not valid/);
	spawnSync('ln', ['-s', s.release, join(s.root, 'current')]);
	const restarted = s.receive('restart worker');
	assert.equal(restarted.status, 0, restarted.stderr);
	assert.equal(restarted.stdout, 'Restarting worker-1\nworker-1 is ready\nRestarted worker.\n');
	assert.match(s.log(), /docker restart c-worker-1/);
	// A release from before restarts were possible says so.
	spawnSync('rm', [join(s.release, 'bin', 'restart.sh')]);
	assert.match(s.receive('restart worker').stderr, /cannot restart a part yet: deploy first/);
});

test('bin/restart.sh: every copy in turn, or one copy; only the live release’s own services', () => {
	const s = server();
	spawnSync('ln', ['-s', s.release, join(s.root, 'current')]);
	const all = s.receive('restart api');
	assert.equal(all.status, 0, all.stderr);
	assert.equal(all.stdout, 'Restarting api-3\napi-3 is ready\nRestarting api-4\napi-4 is ready\nRestarted api.\n');
	const restarts = s
		.log()
		.split('\n')
		.filter((l) => l.startsWith('docker restart'));
	assert.deepEqual(restarts, ['docker restart c-api-3', 'docker restart c-api-4']);
	// Each copy left the edge's traffic while it restarted (the other kept it), and the list went back by name.
	assert.deepEqual(readFileSync(join(s.dir, 'reloads.log'), 'utf8').split('--\n').slice(0, 4), [
		'server saha-textile-api-3:4000 resolve down;\nserver saha-textile-api-4:4000 resolve max_fails=3 fail_timeout=10s;\n',
		'server api:4000 resolve max_fails=3 fail_timeout=10s;\n',
		'server saha-textile-api-3:4000 resolve max_fails=3 fail_timeout=10s;\nserver saha-textile-api-4:4000 resolve down;\n',
		'server api:4000 resolve max_fails=3 fail_timeout=10s;\n',
	]);
	const one = s.receive('restart api-2');
	assert.equal(one.status, 0, one.stderr);
	assert.match(
		s.log(),
		/label=com\.docker\.compose\.service=api --filter label=com\.docker\.compose\.container-number=2/,
	);
	assert.equal(
		s
			.log()
			.split('\n')
			.filter((line) => line.startsWith('docker inspect --format {{if .State.Health}}'))
			.at(-1),
		'docker inspect --format {{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}} c-api-4',
	);
	// It waited for the API's readiness inside that copy, then the edge's list went back by name.
	assert.match(
		s.log(),
		/docker exec c-api-4 wget -q -O \/dev\/null -T 5 http:\/\/127\.0\.0\.1:4000\/health\/ready\n[\s\S]*exec -T edge/,
	);
	assert.match(s.receive('restart mongo').stderr, /mongo is not a part of the live release on this server/);
	assert.match(s.receive('restart mongo-1').stderr, /mongo-1 is not a part of the live release on this server/);
	assert.match(s.receive('restart api-7').stderr, /No api-7 container here/);
	writeFileSync(join(s.dir, 'worker-gone'), '');
	assert.match(s.receive('restart worker').stderr, /No worker container here/);
	writeFileSync(join(s.dir, 'unhealthy'), '');
	assert.match(s.receive('restart api-2').stderr, /api-4 did not come back ready\. Read its log over SSH\./);
	writeFileSync(join(s.dir, 'refuse'), '');
	assert.match(s.receive('restart api-2').stderr, /api-4 did not restart/);
	const direct = spawnSync('bash', [join(BIN, 'restart.sh'), 'x;y', s.release], { encoding: 'utf8' });
	assert.match(direct.stderr, /Name a part of the live release/);
});

test('R1 #12: a stopped copy of the live release is started, the running ones restarted', () => {
	const s = server();
	spawnSync('ln', ['-s', s.release, join(s.root, 'current')]);
	writeFileSync(join(s.dir, 'stopped-c-api-3'), '');
	const both = s.receive('restart api');
	assert.equal(both.status, 0, both.stderr);
	assert.equal(
		both.stdout,
		'Starting api-3, which was stopped\napi-3 is ready\nRestarting api-4\napi-4 is ready\nRestarted api.\n',
	);
	assert.match(s.log(), /docker compose .* ps --all --quiet api/);
	assert.match(s.log(), /docker start c-api-3/);
	assert.match(s.log(), /docker restart c-api-4/);
	writeFileSync(join(s.dir, 'refuse'), '');
	assert.match(s.receive('restart api').stderr, /api-3 did not start/);
});

/** A layout release sent whole: the header lines, then the release folder as a gzip tar. */
function layoutRelease(s, id) {
	const folder = mkdtempSync(join(tmpdir(), 'layout-release-'));
	mkdirSync(join(folder, 'bin'));
	mkdirSync(join(folder, 'layout'));
	for (const name of ['release.env', 'compose.yaml', 'required-secrets.txt', 'layout/server.env'])
		writeFileSync(join(folder, name), 'X=1\n');
	writeFileSync(join(folder, 'bin', 'deploy.sh'), 'echo deploy\n');
	writeFileSync(join(folder, 'bin', 'deploy-wave.sh'), 'echo "wave $1"\n');
	const tar = spawnSync('tar', ['-czf', '-', '-C', folder, '.']).stdout;
	return Buffer.concat([Buffer.from(`release ${id}\nbot\ntoken-not-real\n`), tar]);
}

test('R1 #6: a restart never runs while a release is deployed or another change holds the server', async () => {
	const s = server();
	spawnSync('ln', ['-s', s.release, join(s.root, 'current')]);
	// The Mac's tar lacks GNU's --no-overwrite-dir, which the server's has: a stand-in leaves it out.
	writeFileSync(
		join(s.dir, 'bin', 'tar'),
		'#!/usr/bin/env bash\nargs=()\nfor a in "$@"; do [[ "$a" == --no-overwrite-dir ]] || args+=("$a"); done\nexec /usr/bin/tar "${args[@]}"\n',
	);
	chmodSync(join(s.dir, 'bin', 'tar'), 0o755);
	const env = { ...process.env, PATH: `${join(s.dir, 'bin')}:${process.env.PATH}`, SAHA_TEXTILE_ROOT: s.root };
	const send = (input) => spawnSync('bash', [join(BIN, 'receive-release.sh')], { encoding: 'utf8', input, env });
	// A layout release received here is marked as being deployed until its last wave puts it live.
	const next = '20261207-130000-0123abcd';
	const received = send(layoutRelease(s, next));
	assert.equal(received.status, 0, received.stderr);
	assert.equal(readFileSync(join(s.root, 'deploying'), 'utf8'), `${next}\n`);
	assert.match(
		s.receive('restart worker').stderr,
		/A release is being deployed to this server: restart once it is live/,
	);
	assert.match(s.receive(`wave ${next} apps`).stdout, /wave apps/);
	assert.ok(existsSync(join(s.root, 'deploying')));
	assert.match(s.receive(`wave ${next} live`).stdout, /wave live/);
	assert.ok(!existsSync(join(s.root, 'deploying')));
	assert.equal(s.receive('restart worker').status, 0);
	// An undone release is no longer being deployed either; a mark older than 6 hours no longer counts.
	writeFileSync(join(s.root, 'deploying'), `${next}\n`);
	assert.match(s.receive(`undo ${next}`).stdout, /wave undo/);
	assert.ok(!existsSync(join(s.root, 'deploying')));
	writeFileSync(join(s.root, 'deploying'), `${next}\n`);
	spawnSync('touch', ['-t', '202001010000', join(s.root, 'deploying')]);
	assert.equal(s.receive('restart worker').status, 0);
	// Another change holds the server: a restart is refused at once. Killed, it leaves nothing that has to be cleared.
	const holder = await holdServer(join(BIN, 'lib.sh'), s.root);
	assert.match(
		s.receive('restart worker').stderr,
		/A deploy, a move or another restart is changing this server: restart once it has finished/,
	);
	await holder.kill();
	assert.notEqual(serverLock(s.root), '', 'the killed run left its number');
	assert.equal(s.receive('restart worker').status, 0);
	assert.equal(serverLock(s.root), '', 'the lock goes with the restart');
	// A change waits for the lock while its holder runs, then runs. What takes the lock is Python's flock: a stand-in
	// in front of it says when the request has begun to wait.
	const second = await holdServer(join(BIN, 'lib.sh'), s.root);
	const python = spawnSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
	const asked = join(s.dir, 'asked');
	writeFileSync(join(s.dir, 'bin', 'python3'), `#!/bin/sh\n: >"${asked}"\nexec "${python}" "$@"\n`);
	chmodSync(join(s.dir, 'bin', 'python3'), 0o755);
	const waiting = spawn('bash', [join(BIN, 'receive-release.sh')], { env, stdio: ['pipe', 'ignore', 'pipe'] });
	let said = '';
	waiting.stderr.on('data', (part) => (said += part));
	waiting.stdin.end('retire\n');
	const ended = once(waiting, 'close');
	while (!existsSync(asked)) await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(waiting.exitCode, null, 'it waits');
	await second.kill();
	await ended;
	// The live release here is a one-server one, which its own deploy-wave.sh refuses to retire: that it answered at
	// all shows the request ran once the lock was free.
	assert.match(said, /not a layout release/);
});
