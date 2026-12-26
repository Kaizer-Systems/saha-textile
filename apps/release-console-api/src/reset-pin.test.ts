import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

it('prints what the forgotten-PIN command answers, line by line', async () => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-reset-pin-'));
	const said: string[] = [];
	const write = vi.spyOn(process.stdout, 'write').mockImplementation((text) => said.push(String(text)) > 0);
	const argv = process.argv;
	process.argv = ['node', 'dist/reset-pin.js'];
	try {
		await import('./reset-pin.js');
	} finally {
		process.argv = argv;
		write.mockRestore();
		delete process.env['CONSOLE_DATA_DIR'];
	}
	expect(said).toEqual(['This console has no account yet: open it and choose its first PIN.\n']);
});
