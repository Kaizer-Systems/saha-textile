import { z } from 'zod';

/**
 * The page's Content Security Policy allows no eval (the API's CONSOLE_CSP), so zod is told before any schema is made:
 * otherwise each copy of zod tries `Function('')` to find out, which the browser reports as a violation. main.ts
 * imports this first, before the app and its contracts make their schemas.
 */
z.config({ jitless: true });
