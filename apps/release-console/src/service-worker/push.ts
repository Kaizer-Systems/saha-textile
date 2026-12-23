/**
 * Push alerts in the console's service worker (Servers Anywhere brief D5; phone P11, P14). `sw.ts` imports this file
 * (`import './push';`), so it ships in the same one script. The worker is built for the app's own address, where the
 * console's API answers too (its server, or its Docker image on the Mac), so the notification buttons call `/api`.
 */
import { type PushWorkerScope, installPushHandlers } from '../app/push/push-handler';

declare const self: PushWorkerScope;

installPushHandlers(self);
