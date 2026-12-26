import { AsyncLocalStorage } from 'node:async_hooks';

/** Who is doing something: a person's account and name, or the console itself (no account). */
export interface Who {
	id: string | null;
	name: string;
}

/** The console's own timers, and its servers' agents, as the audit names them. */
export const THE_CONSOLE: Who = { id: null, name: 'The console' };

const running = new AsyncLocalStorage<Who>();

/** Runs `work`, and everything it starts, as this person (WhoInterceptor does it for every request with a session). */
export const asWho = <T>(who: Who, work: () => T): T => running.run(who, work);

/** The person whose request is running, or null outside one. */
export const whoNow = (): Who | null => running.getStore() ?? null;
