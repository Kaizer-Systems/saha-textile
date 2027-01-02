import { Body, Controller, Get, Header, HttpCode, Inject, Post, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { BellRead, BellReadRequest } from '@saha-textile/contracts';
import type { BellReadRepository } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { BELL_READ_REPOSITORY } from '../infra/tokens';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';

/**
 * What the signed-in person read in the admin's bell (brief "Dropdowns, alerts and screen polish", the redraw approved
 * on 22 Dec 2026): a line opened, or every line by "Mark all as read", loses its bold and leaves the bell's count until
 * it says a higher number. Kept on the person's own account, so it is the same in every browser.
 */
@ApiTags(API_TAGS.staff)
@Audience('admin')
@NotPlaceBound('the reader’s own bell, on their own account')
@Controller('admin/bell')
export class AdminBellController {
	constructor(@Inject(BELL_READ_REPOSITORY) private readonly reads: BellReadRepository) {}

	@Get('read')
	@Header('Cache-Control', 'no-store')
	@Returns(BellRead)
	@ApiOperation({ operationId: 'bellRead', summary: 'The bell’s lines I read, with the number each said then' })
	async read(@Principal() principal?: AuthenticatedPrincipal): Promise<BellRead> {
		return { lines: await this.reads.find(reader(principal)) };
	}

	@Post('read')
	@HttpCode(200)
	@Returns(BellRead)
	@ApiOperation({ operationId: 'markBellRead', summary: 'Mark lines of my bell as read, one or all of them' })
	async mark(
		@Body(new ZodValidationPipe(BellReadRequest)) body: BellReadRequest,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<BellRead> {
		return { lines: await this.reads.keep(reader(principal), body.lines) };
	}
}

const reader = (principal: AuthenticatedPrincipal | undefined): string => {
	if (!principal) throw new UnauthorizedException('Sign in first');
	return principal.userId;
};
