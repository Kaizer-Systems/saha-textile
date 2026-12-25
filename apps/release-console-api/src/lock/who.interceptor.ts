import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';

import { LockService } from './lock.service.js';
import { sessionOf } from './session.guard.js';
import { asWho } from '../store/who.js';

/**
 * Runs each request as the person its session belongs to, so every audit line it writes, and every line written by work
 * it started, carries their name (console-store.ts `audit`). A request without a session is the console's own.
 */
@Injectable()
export class WhoInterceptor implements NestInterceptor {
	constructor(private readonly lock: LockService) {}

	intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
		const who = this.lock.whoIs(sessionOf(ctx.switchToHttp().getRequest<Parameters<typeof sessionOf>[0]>()));
		if (!who) return next.handle();
		return new Observable((to) => asWho(who, () => next.handle().subscribe(to)));
	}
}
