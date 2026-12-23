import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { diskIo, readJson } from './io.js';

let dir = '';
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'saha-textile-scaler-io-'));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('diskIo', () => {
	it('writes a file in one move, appends, lists and removes', async () => {
		const file = join(dir, 'state.json');
		await diskIo.write(file, '{"a":1}\n');
		expect(await readFile(file, 'utf8')).toBe('{"a":1}\n');
		expect((await stat(file)).mode & 0o777).toBe(0o644);
		await diskIo.append(join(dir, 'log.jsonl'), 'one\n');
		await diskIo.append(join(dir, 'log.jsonl'), 'two\n');
		expect(await diskIo.read(join(dir, 'log.jsonl'))).toBe('one\ntwo\n');
		expect((await diskIo.list(dir)).sort()).toEqual(['log.jsonl', 'state.json']);
		await diskIo.remove(file);
		expect(await diskIo.read(file)).toBeNull();
		expect(await diskIo.list(join(dir, 'none'))).toEqual([]);
	});

	it('reads JSON, or nothing for a missing file or text that is not JSON', async () => {
		await diskIo.write(join(dir, 'good.json'), '{"busy":false}');
		await diskIo.write(join(dir, 'bad.json'), '{"busy":');
		expect(await readJson(diskIo, join(dir, 'good.json'))).toEqual({ busy: false });
		expect(await readJson(diskIo, join(dir, 'bad.json'))).toBeNull();
		expect(await readJson(diskIo, join(dir, 'none.json'))).toBeNull();
	});
});
