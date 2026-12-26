/** `node dist/reset-pin.js [login ID or email]`, run by `pnpm console:reset-pin` inside the console's container. */
import { resetPin } from './accounts/reset-pin.js';

for (const line of resetPin(process.argv[2])) process.stdout.write(`${line}\n`);
