import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { containerMemory, inMb } from '../src/container-memory';

const MB = 1024 * 1024;

describe('the memory of the container', () => {
	let folder: string;
	const say = (name: string, text: string) => writeFileSync(join(folder, name), text);
	beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'saha-textile-cgroup-'))));
	afterEach(() => rmSync(folder, { recursive: true, force: true }));

	it('keeps room for the files of the programs, whatever the size of the container', () => {
		for (const size of [832, 1024, 2048]) {
			say('memory.max', `${size * MB}\n`);
			expect(containerMemory(folder)).toMatchObject({ limit: size * MB, mark: (size - 224) * MB });
		}
	});

	it('counts what programs and the kernel hold, and not the files the kernel can drop', () => {
		say('memory.max', `${1024 * MB}\n`);
		say(
			'memory.stat',
			`anon ${700 * MB}\nfile ${300 * MB}\nkernel ${30 * MB}\nkernel_stack 4096\nfile_mapped 9\nanon_thp 7\n`,
		);
		const memory = containerMemory(folder);
		expect(inMb(memory?.held() ?? 0)).toBe(730);
		say('memory.stat', `anon ${810 * MB}\n`);
		expect(inMb(memory?.held() ?? 0)).toBe(810);
	});

	it('says nothing where it can’t be read: outside a container, without a limit, and when the figures are gone', () => {
		expect(containerMemory(join(folder, 'none'))).toBeNull();
		say('memory.max', 'max\n');
		expect(containerMemory(folder)).toBeNull();
		say('memory.max', `${1024 * MB}\n`);
		expect(containerMemory(folder)?.held()).toBe(0);
	});
});
