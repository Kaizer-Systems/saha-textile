import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { REPOSITORY_ROOT } from './build-site.mjs';
import { SESSION_SCRIPT, addSignIn, signInFiles, withSession } from './sign-in-files.mjs';

const TAG = `<script src="${SESSION_SCRIPT}"></script>`;
const files = signInFiles(REPOSITORY_ROOT);
const textOf = (address) => readFileSync(files.get(address), 'utf8');

test('every address of the sign-in answers with a file of the repository', () => {
	assert.equal(files.size, 9);
	for (const [address, source] of files) {
		assert.match(address, /^\/__portal\/(?:login\/[a-z-]+\.(?:html|css|js|png|woff2)|session\.js)$/);
		assert.ok(existsSync(source), address);
	}
});

test('its two pages load nothing but those addresses, and carry nothing inline (the policy would refuse it)', () => {
	for (const page of ['/__portal/login/index.html', '/__portal/login/closed.html']) {
		const html = textOf(page);
		const asked = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
		assert.ok(asked.length >= 4, page);
		for (const address of asked) assert.ok(files.has(address), `${page} asks for ${address}`);
		assert.doesNotMatch(html, /\sstyle=|<style|\son[a-z]+=|<script(?![^>]*\ssrc=)/i, page);
		assert.match(html, /noindex, nofollow, noarchive/);
	}
	const fonts = [...textOf('/__portal/login/identity-loom.css').matchAll(/url\('([^']+)'\)/g)].map((m) => m[1]);
	assert.equal(fonts.length, 2);
	for (const font of fonts) assert.ok(files.has(font), font);
	// The closed page stands in for the address asked for, so asking again is all it does.
	assert.match(textOf('/__portal/login/closed.html'), /http-equiv="refresh"\s+content="5"/);
	assert.doesNotMatch(textOf('/__portal/login/closed.html'), /<script/);
});

test("the session's script goes first in the head, once", () => {
	const head = '<html><head lang="en"><title>x</title></head></html>';
	const changed = withSession(head);
	assert.equal(changed, `<html><head lang="en">${TAG}<title>x</title></head></html>`);
	assert.equal(withSession(changed), changed);
	assert.equal(withSession('<p>no head</p><header></header>'), '<p>no head</p><header></header>');
});

test("the build's last step: the script in every page, the sign-in's files beside them", async () => {
	const site = mkdtempSync(join(tmpdir(), 'portal-sign-in-'));
	const write = (path, text) => {
		mkdirSync(dirname(join(site, path)), { recursive: true });
		writeFileSync(join(site, path), text);
	};
	try {
		write('index.html', '<head></head>');
		write('storybook/iframe.html', '<HTML><HEAD><meta charset="utf-8"></HEAD></HTML>');
		write('typedoc/bare.html', '<p>part of a page</p>');
		write('assets/js/main.js', '"<head>"');
		assert.deepEqual(await addSignIn(site, REPOSITORY_ROOT), { pages: 2, without: ['typedoc/bare.html'] });
		assert.equal(readFileSync(join(site, 'index.html'), 'utf8'), `<head>${TAG}</head>`);
		assert.ok(readFileSync(join(site, 'storybook/iframe.html'), 'utf8').includes(`<HEAD>${TAG}<meta`));
		assert.equal(readFileSync(join(site, 'typedoc/bare.html'), 'utf8'), '<p>part of a page</p>');
		assert.equal(readFileSync(join(site, 'assets/js/main.js'), 'utf8'), '"<head>"');
		for (const [address, source] of files)
			assert.deepEqual(readFileSync(join(site, address)), readFileSync(source), address);
		// Neither page of the sign-in watches a session it does not have.
		assert.ok(!readFileSync(join(site, '__portal/login/index.html'), 'utf8').includes(TAG));
	} finally {
		rmSync(site, { recursive: true, force: true });
	}
});
