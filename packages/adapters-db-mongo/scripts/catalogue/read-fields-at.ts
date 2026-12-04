import { writeFieldsAt } from './changes';

/**
 * Writes every collection's fields at an earlier commit, for the catalogue's "Changes since the last release" (C7):
 *
 *   node --import tsx scripts/catalogue/read-fields-at.ts <copied root> <output.json>
 *
 * changes.ts runs it in a process of its own on a copy of that commit's `packages` folder, so the earlier models never
 * meet today's in Mongoose's model registry. A failure exits non-zero with the reason.
 */
void writeFieldsAt(process.argv).catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
