import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ACCESS_FILE, loadAccessConfig, main, PORTAL_SERVICE, problemsOf, stepsOf } from './access-config.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'access-config.mjs');
const good = () => JSON.parse(readFileSync(ACCESS_FILE, 'utf8'));

test("the repository's own file holds the locked baseline", () => {
	const config = loadAccessConfig();
	assert.equal(config.host, 'docs.sahatextile.com');
	assert.equal(config.tunnel.service, PORTAL_SERVICE);
	assert.equal(config.application.path, '');
	assert.deepEqual(problemsOf(config), []);
});

test('names every way a file breaks the baseline', () => {
	const cases = [
		[(c) => (c.policies[0].include.accessGroup = 'owner@example.com'), /e-mail address/],
		[(c) => (c.version = 2), /version must be 1/],
		[(c) => (c.host = 'not a host'), /host must be a host name/],
		[(c) => (c.host = 'api.sahatextile.com'), /shop's own api\.sahatextile\.com/],
		[(c) => (c.tunnel.name = 'portal'), /tunnel\.name/],
		[(c) => (c.tunnel.publicHostname = 'other.sahatextile.com'), /tunnel\.publicHostname/],
		[(c) => (c.tunnel.service = 'http://localhost:8081'), /tunnel\.service/],
		[(c) => (c.tunnel.token = { folder: 'tools', name: 'X' }), /tunnel\.token/],
		[(c) => (c.tunnel.token = { folder: '/tools', name: 'lower' }), /tunnel\.token/],
		[(c) => (c.tunnel.token = 'PORTAL_TUNNEL_TOKEN'), /tunnel\.token/],
		[(c) => delete c.tunnel, /tunnel\.name/],
		[(c) => (c.application.type = 'saas'), /self-hosted/],
		[(c) => (c.application.domain = 'x.sahatextile.com'), /application\.domain/],
		[(c) => (c.application.path = '/docs'), /whole host/],
		[(c) => (c.application.sessionDuration = '30d'), /sessionDuration/],
		[(c) => (c.application.sessionDuration = '0h'), /sessionDuration/],
		[(c) => (c.application.sessionDuration = '25h'), /sessionDuration/],
		[(c) => delete c.application.sessionDuration, /sessionDuration/],
		[(c) => (c.application.appLauncherVisible = true), /appLauncherVisible/],
		[(c) => (c.application.cookies.httpOnly = false), /httpOnly/],
		[(c) => delete c.application.cookies, /httpOnly/],
		[(c) => delete c.application, /self-hosted/],
		[(c) => (c.serviceTokens = []), /link checker/],
		[(c) => delete c.serviceTokens, /link checker/],
		[(c) => (c.serviceTokens[0].name = 'ci'), /serviceTokens\[0\]\.name/],
		[(c) => (c.serviceTokens[0] = null), /serviceTokens\[0\]\.name/],
		[(c) => (c.serviceTokens[0].usedBy = ' '), /usedBy/],
		[(c) => delete c.serviceTokens[0].usedBy, /usedBy/],
		[(c) => delete c.serviceTokens[0].clientSecret, /clientSecret/],
		[(c) => (c.serviceTokens[0].duration = '8760h'), /duration must be non-expiring/],
		[(c) => (c.policies[0].include = { everyone: true }), /everyone/],
		[(c) => (c.policies[0].include = { emailDomain: 'gmail.com' }), /whole e-mail domain/],
		[(c) => (c.policies[2].include = { anyValidServiceToken: true }), /any service token/],
		[(c) => delete c.policies[0].include, /Access group only/],
		[(c) => (c.policies[0].require = {}), /must require a passkey/],
		[(c) => delete c.policies[0].require, /must require a passkey/],
		[(c) => (c.policies[0].require = { warp: true }), /must require a passkey/],
		[(c) => (c.application.loginMethods = ['one-time-pin']), /loginMethods must hold passkeys/],
		[(c) => c.application.loginMethods.push('cloudflare'), /only passkeys or one-time-pin/],
		[(c) => delete c.application.loginMethods, /loginMethods must hold passkeys/],
		[(c) => (c.application.loginMethods = ['passkeys']), /policies\[1\] requires one-time-pin/],
		[(c) => (c.policies[2].include.serviceToken = 'saha-textile-other'), /one of serviceTokens/],
		[(c) => (c.policies[2].action = 'bypass'), /no bypass/],
		[(c) => (c.policies[2] = null), /no bypass/],
		[(c) => (c.policies = [c.policies[2]]), /one allow policy/],
		// The emailed code stands in for a passkey only with a note saying when the policy goes.
		[(c) => delete c.policies[1].temporary, /emailed code with a temporary note/],
		[(c) => (c.policies[1].temporary = '  '), /emailed code with a temporary note/],
		[(c) => (c.policies[1].require = { loginMethod: 'github' }), /must require a passkey/],
		[(c) => (c.policies[1].include = { everyone: true }), /everyone/],
		[(c) => delete c.policies, /one allow policy/],
		[(c) => (c.releaseGate.otherHosts = ['docs.sahatextile.com']), /otherHosts/],
		[(c) => (c.releaseGate.otherHosts = [7]), /otherHosts/],
		[(c) => (c.releaseGate.originPorts = [80, 443]), /8081/],
		[(c) => (c.releaseGate.originPorts = [8081, 70000]), /8081/],
		[(c) => (c.releaseGate.originPorts = [8081, 1.5]), /8081/],
		[(c) => delete c.releaseGate, /8081/],
	];
	for (const [change, problem] of cases) {
		const config = good();
		change(config);
		const problems = problemsOf(config);
		assert.ok(
			problems.some((text) => problem.test(text)),
			`${problem}: ${problems.join(' | ')}`,
		);
	}
	assert.deepEqual(problemsOf([]), ['The file must hold one JSON object.']);
	assert.deepEqual(problemsOf('x@y'), [
		'The file holds an e-mail address; people are named in Zero Trust only.',
		'The file must hold one JSON object.',
	]);
});

test('a file that is not JSON, or breaks the baseline, is refused with its problems', () => {
	assert.throws(() => loadAccessConfig('/x.json', () => '{'), /\/x\.json is not JSON/);
	assert.throws(
		() => loadAccessConfig('/x.json', () => JSON.stringify({ ...good(), version: 3 })),
		/breaks the portal's access baseline:\n- version must be 1\./,
	);
});

test("the owner's steps name every setting and every Infisical place, and nothing secret", () => {
	const steps = stepsOf(good()).join('\n');
	for (const words of [
		'create a Cloudflare tunnel "saha-textile-developer-portal"',
		'Infisical saha-textile-tools /tools/PORTAL_TUNNEL_TOKEN',
		'public hostname docs.sahatextile.com with the service http://portal:8081',
		'Access groups: create "saha-textile-developers"',
		'service token "saha-textile-portal-link-check" (non-expiring)',
		'Infisical saha-textile-tools /tools/PORTAL_LINK_CHECK_CLIENT_ID',
		'no path (the whole host), session 12h, hidden in the App Launcher, cookies HttpOnly, SameSite lax, binding cookie on',
		'Infisical saha-textile-tools /tools/PORTAL_ACCESS_AUD',
		'Identity providers: turn on Passkeys and One-time PIN',
		'turn "Accept all available identity providers" off and choose Passkeys and One-time PIN only.',
		'Allow; include the Access group saha-textile-developers; require the login method Passkeys; session 12h.',
		'Service Auth; include the service token saha-textile-portal-link-check.',
		'Access groups: create "saha-textile-ca-questionnaire"',
		'Allow; include the Access group saha-textile-ca-questionnaire; require the login method One-time PIN',
		'require the login method One-time PIN; session 12h. Temporary: ',
		'no Bypass, no Everyone rule',
		'pnpm portal:gate',
	]) {
		assert.ok(steps.includes(words), words);
	}
	const plain = good();
	delete plain.accessGroups;
	delete plain.serviceTokens[0].duration;
	delete plain.application.cookies.sameSite;
	delete plain.application.cookies.bindingCookie;
	delete plain.policies[0].sessionDuration;
	delete plain.policies[1].sessionDuration;
	const bare = stepsOf(plain).join('\n');
	assert.ok(bare.includes('(non-expiring)'));
	assert.ok(bare.includes('cookies HttpOnly. Save'));
	assert.ok(bare.includes('require the login method Passkeys.'));
	assert.ok(!bare.includes('Access groups'));
	assert.ok(bare.includes('require the login method One-time PIN. Temporary: '));
	assert.ok(!/require WARP|enrolled device/.test(steps));
});

test('prints numbered steps with the policies under the application', () => {
	const printed = [];
	main([], { print: (line) => printed.push(line) });
	assert.match(printed[0], /for docs\.sahatextile\.com \(nothing is changed in Cloudflare\)/);
	assert.match(printed[1], /^1\. Networks › Tunnels/);
	assert.ok(printed.some((line) => line.startsWith('  Policy "Developers with a passkey"')));
	assert.match(printed.at(-1), /^\d+\. Then run the release gate/);
});

test('run as a script: prints the steps, or exits 1 naming the problems', () => {
	const dir = mkdtempSync(join(tmpdir(), 'portal-access-'));
	try {
		const ok = spawnSync(process.execPath, [script], { encoding: 'utf8' });
		assert.equal(ok.status, 0, ok.stderr);
		assert.match(ok.stdout, /Networks › Tunnels/);
		const file = join(dir, 'access.json');
		writeFileSync(file, JSON.stringify({ ...good(), host: 'sahatextile.com' }));
		const bad = spawnSync(process.execPath, [script, '--file', file], { encoding: 'utf8' });
		assert.equal(bad.status, 1);
		assert.match(bad.stderr, /host may not be the shop's own sahatextile\.com/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
