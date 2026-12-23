import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isOwnAddress, ownFilePath, publicFolder, readOwnFile } from './own-files';

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'st-public-'));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

/** A built shop's layout: `<root>/server/index.mjs` beside `<root>/public/assets`. */
const built = () => {
	mkdirSync(join(root, 'server'));
	mkdirSync(join(root, 'public/assets/data'), { recursive: true });
	writeFileSync(join(root, 'public/assets/data/setting.json'), '{"ok":true}');
	return join(root, 'server/index.mjs');
};

describe('the public folder', () => {
	it('is the one beside the built server first', () => {
		expect(publicFolder(built(), '/nowhere')).toBe(join(root, 'public'));
	});

	it('is the project folder next, as the development server serves it', () => {
		mkdirSync(join(root, 'public/assets'), { recursive: true });
		expect(publicFolder('/nowhere/vite.js', root)).toBe(join(root, 'public'));
		expect(publicFolder(undefined, root)).toBe(join(root, 'public'));
	});

	it('is missing when neither has an assets folder', () => {
		expect(publicFolder(join(root, 'server/index.mjs'), root)).toBeNull();
		expect(publicFolder('', '/nowhere')).toBeNull();
	});

	it('defaults to this process: the shop project folder while testing', () => {
		expect(publicFolder()).toBe(join(process.cwd(), 'public'));
	});
});

describe('the shop own address', () => {
	it('is any address with the site origin, or a relative one', () => {
		expect(isOwnAddress('https://shop.test/assets/x.json', 'https://shop.test')).toBe(true);
		expect(isOwnAddress('/assets/x.json', 'https://shop.test')).toBe(true);
		expect(isOwnAddress('http://shop.test/assets/x.json', 'https://shop.test')).toBe(false);
		expect(isOwnAddress('https://api.shop.test/x', 'https://shop.test')).toBe(false);
		expect(isOwnAddress('http://[bad/x', 'https://shop.test')).toBe(false);
		expect(isOwnAddress('/x', 'not an address')).toBe(false);
	});

	it('names only plain files under /assets/', () => {
		const site = 'https://shop.test';
		expect(ownFilePath(`${site}/assets/data/setting.json`, site)).toBe('/assets/data/setting.json');
		expect(ownFilePath(`${site}/assets/data/setting.json?x=1`, site)).toBe('/assets/data/setting.json');
		expect(ownFilePath(`${site}/assets/../config.json`, site)).toBeNull();
		expect(ownFilePath(`${site}/assets/%2e%2e/config.json`, site)).toBeNull();
		expect(ownFilePath(`${site}/assets/a%2fb.json`, site)).toBeNull();
		expect(ownFilePath(`${site}/config.json`, site)).toBeNull();
		expect(ownFilePath('https://elsewhere.test/assets/data/setting.json', site)).toBeNull();
	});
});

describe('reading a file', () => {
	it('reads it from the public folder', async () => {
		built();
		expect(String(await readOwnFile('/assets/data/setting.json', join(root, 'public')))).toBe('{"ok":true}');
	});

	it('finds nothing for a missing file, a missing folder or a path out of the folder', async () => {
		built();
		await expect(readOwnFile('/assets/data/none.json', join(root, 'public'))).resolves.toBeNull();
		await expect(readOwnFile('/assets/data/setting.json', null)).resolves.toBeNull();
		await expect(readOwnFile('/../server/index.mjs', join(root, 'public'))).resolves.toBeNull();
	});

	it('reads from this process public folder by default', async () => {
		await expect(readOwnFile('/assets/data/setting.json')).resolves.toBeInstanceOf(Buffer);
	});
});
