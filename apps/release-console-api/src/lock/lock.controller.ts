import { Body, Controller, Get, HttpCode, HttpException, NotFoundException, Param, Post, Req } from '@nestjs/common';
import {
	type LockStatus,
	type SignInView,
	type UnlockAnswer,
	accountDetailsSchema,
	accountIdSchema,
	changePinSchema,
	findAccountSchema,
	pinSchema,
	preferredMethodSchema,
	removePasswordSchema,
	setPasswordSchema,
	unlockSchema,
} from '@saha-textile/release-console-contracts';

import { LockService } from './lock.service.js';
import { Open, sessionOf } from './session.guard.js';
import { type AddressRequest, UnknownIds, addressOf } from './unknown-ids.js';
import { parseBody } from '../common/parse.js';

import type { Account } from '../accounts/accounts-store.js';

type Req = Parameters<typeof sessionOf>[0];

@Controller('api/lock')
@Open()
export class LockController {
	/** Unknown emails and login IDs, per address: ten in a minute, then a wait. */
	private readonly unknown = new UnknownIds();

	constructor(private readonly lock: LockService) {}

	@Get('status')
	status(@Req() req: Req): LockStatus {
		return this.lock.status(sessionOf(req));
	}

	/** The sign-in's first step: the person this email or login ID belongs to, and the state of their own lock. */
	@Post('find')
	@HttpCode(200)
	find(@Req() req: AddressRequest, @Body() body: unknown): SignInView {
		const { id } = parseBody(findAccountSchema, body);
		const address = addressOf(req);
		if (this.unknown.full(address)) throw new HttpException('Too many tries. Wait a minute.', 429);
		const found = this.lock.find(id);
		if (found) return found;
		this.unknown.add(address);
		throw new NotFoundException('No account uses that email or login ID. Check it and try again.');
	}

	/** The same person again, after a wrong PIN or when their lock ends. */
	@Get('account/:id')
	account(@Param('id') id: string): SignInView {
		const found = this.lock.view(parseBody(accountIdSchema, id));
		if (!found) throw new NotFoundException('This account is no longer here.');
		return found;
	}

	@Post('setup')
	setup(@Body() body: unknown): UnlockAnswer {
		return this.opened(this.lock.setup(parseBody(pinSchema, body).pin));
	}

	/** The console's first account says who it is, once ("One more step: make this PIN yours."). */
	@Post('name')
	@HttpCode(200)
	name(@Req() req: Req, @Body() body: unknown): { ok: true } {
		this.lock.nameFirst(sessionOf(req), parseBody(accountDetailsSchema, body));
		return { ok: true };
	}

	@Post('unlock')
	@HttpCode(200)
	unlock(@Body() body: unknown): UnlockAnswer {
		return this.opened(this.lock.unlock(parseBody(unlockSchema, body)));
	}

	/** A session just opened, with whose it is. */
	private opened(session: string): UnlockAnswer {
		const a = this.lock.accountOf(session) as Account;
		return { session, account: a.id, named: a.name !== '' };
	}

	@Post('password')
	@HttpCode(200)
	setPassword(@Req() req: Req, @Body() body: unknown): { ok: true } {
		const { pin, password } = parseBody(setPasswordSchema, body);
		this.lock.setPassword(sessionOf(req), pin, password);
		return { ok: true };
	}

	@Post('password/remove')
	@HttpCode(200)
	removePassword(@Req() req: Req, @Body() body: unknown): { ok: true } {
		this.lock.removePassword(sessionOf(req), parseBody(removePasswordSchema, body).pin);
		return { ok: true };
	}

	@Post('preferred')
	@HttpCode(200)
	preferred(@Req() req: Req, @Body() body: unknown): { ok: true } {
		const { pin, method } = parseBody(preferredMethodSchema, body);
		this.lock.setPreferred(sessionOf(req), pin, method);
		return { ok: true };
	}

	@Post('lock')
	@HttpCode(200)
	lockNow(@Req() req: Req): { ok: true } {
		this.lock.lock(sessionOf(req));
		return { ok: true };
	}

	@Post('pin')
	@HttpCode(200)
	changePin(@Req() req: Req, @Body() body: unknown): { ok: true } {
		const { current, next } = parseBody(changePinSchema, body);
		this.lock.changePin(sessionOf(req), current, next);
		return { ok: true };
	}
}
