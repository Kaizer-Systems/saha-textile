#!/usr/bin/env node
/**
 * `pnpm portal:answers [seed <answers.json> | send <portal origin>]` on the Mac: builds the program when a source
 * changed, then hands over to dist/mac.js, which writes the questions file into the data folder and starts the program,
 * loads the owner's answers, or sends them to the server (see src/mac.ts).
 */
import { builtModule } from './build.mjs';

const { macMain } = await builtModule('mac.js');
process.exitCode = await macMain(process.argv.slice(2));
