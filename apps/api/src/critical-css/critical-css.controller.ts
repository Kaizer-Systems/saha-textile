import {
	Body,
	Controller,
	Get,
	Header,
	HttpCode,
	NotFoundException,
	Param,
	Post,
	Put,
	UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	CriticalCssAnswer,
	CriticalCssAnswerId,
	CriticalCssResultAnswer,
	CriticalCssResultRequest,
	CriticalCssSampleRequest,
	CriticalCssSampleResult,
} from '@saha-textile/contracts';

import { Public } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { CriticalCssService } from './critical-css.service';
import { ShopServerTokenGuard } from './shop-server-token.guard';

/**
 * The shop's shared critical CSS (F-SHARED-CSS): internal routes the shop's server calls over the private network with
 * its own key instead of a session. Off unless `SHOP_SERVER_TOKEN` is set; the edge answers 404 for `/internal/` on
 * every public host.
 */
@ApiTags(API_TAGS.operations)
@Public()
@UseGuards(ShopServerTokenGuard)
@Controller('internal/critical-css')
export class CriticalCssController {
	constructor(private readonly css: CriticalCssService) {}

	@Get('answers/:id')
	@Header('Cache-Control', 'no-store')
	@Returns(CriticalCssAnswer)
	@ApiOperation({ operationId: 'criticalCssAnswer', summary: 'A stored critical CSS answer, for a shop copy' })
	async answer(@Param('id', new ZodValidationPipe(CriticalCssAnswerId)) id: string): Promise<CriticalCssAnswer> {
		const answer = await this.css.answer(id);
		if (!answer) throw new NotFoundException();
		return answer;
	}

	@Post('answers/:id/samples')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@Returns(CriticalCssSampleResult)
	@ApiOperation({
		operationId: 'criticalCssSample',
		summary: 'A page the answer does not cover; hands back the work when this copy should do it',
	})
	sample(
		@Param('id', new ZodValidationPipe(CriticalCssAnswerId)) id: string,
		@Body(new ZodValidationPipe(CriticalCssSampleRequest)) body: CriticalCssSampleRequest,
	): Promise<CriticalCssSampleResult> {
		return this.css.addSample(id, body);
	}

	@Put('answers/:id')
	@Header('Cache-Control', 'no-store')
	@Returns(CriticalCssResultAnswer)
	@ApiOperation({
		operationId: 'criticalCssResult',
		summary: 'A worked-out answer, kept while the lease still holds',
	})
	result(
		@Param('id', new ZodValidationPipe(CriticalCssAnswerId)) id: string,
		@Body(new ZodValidationPipe(CriticalCssResultRequest)) body: CriticalCssResultRequest,
	): Promise<CriticalCssResultAnswer> {
		return this.css.saveResult(id, body);
	}
}
