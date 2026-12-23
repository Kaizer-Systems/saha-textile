import { appendFile, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';

/** The scaler's file access, so the tests can stand in a folder of their own. */
export interface Io {
	/** The file's text, or null when it cannot be read. */
	read(path: string): Promise<string | null>;
	/** Replaces the file in one move (written beside it, then renamed), so a reader never sees half of it. */
	write(path: string, text: string): Promise<void>;
	append(path: string, text: string): Promise<void>;
	/** The names in a folder, or none when it cannot be read. */
	list(dir: string): Promise<string[]>;
	remove(path: string): Promise<void>;
}

export const diskIo: Io = {
	read: (path) => readFile(path, 'utf8').catch(() => null),
	write: async (path, text) => {
		await writeFile(`${path}.new`, text, { mode: 0o644 });
		await rename(`${path}.new`, path);
	},
	append: (path, text) => appendFile(path, text, { mode: 0o644 }),
	list: (dir) => readdir(dir).catch(() => []),
	remove: (path) => rm(path, { force: true }),
};

/** A file's JSON, or null when it is missing or not JSON. */
export async function readJson(io: Io, path: string): Promise<unknown> {
	const text = await io.read(path);
	if (text === null) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}
