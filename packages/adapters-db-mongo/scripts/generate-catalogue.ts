import { runFromCommandLine } from './catalogue/build';

/**
 * Builds the database catalogue the developer portal serves at /database/catalogue/:
 *
 *   node --import tsx scripts/generate-catalogue.ts --output <folder> [--openapi <openapi.json>]
 *
 * The work lives in scripts/catalogue/: every collection from the models (C1), the map clusters (C2), the links between
 * collections (C3), indexes in words (C4) and the routes and jobs that use each collection (C5). A failure exits
 * non-zero with the message naming what is missing.
 */
void runFromCommandLine(process.argv).catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
