import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	CreateInsightNoteRequest,
	InsightQuery,
	SaveInsightBoardRequest,
	SaveInsightChartRequest,
	SaveInsightSettingsRequest,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, RequirePermissions } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { InsightsStoreService } from './insights-store.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** Settings › Insights, day notes, saved charts and boards (Business Insights brief B1, B2, X10). */
@ApiTags(API_TAGS.insights)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/insights')
export class InsightsStoreController {
	constructor(private readonly store: InsightsStoreService) {}

	@Get('access')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsAccess', summary: 'Tabs, permissions and settings for the person asking' })
	access(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.store.access(principal);
	}

	@Put('settings')
	@RequirePermissions('insights.manage')
	@ApiOperation({ operationId: 'insightsSaveSettings', summary: 'Save Settings › Insights over the revision read' })
	saveSettings(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Body(new ZodValidationPipe(SaveInsightSettingsRequest)) body: SaveInsightSettingsRequest,
	) {
		return this.store.saveSettings(principal, body);
	}

	@Post('rebuild')
	@HttpCode(200)
	@RequirePermissions('insights.manage')
	@ApiOperation({ operationId: 'insightsRebuild', summary: 'Rewrite every daily summary from the orders' })
	rebuild(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.store.rebuild(principal);
	}

	@Get('notes')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsNotes', summary: 'Notes pinned to the days of a range' })
	notes(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightQuery)) query: InsightQuery,
	) {
		return this.store.notes(principal, query);
	}

	@Post('notes')
	@AddsOnce<InsightsStoreController>('insightNote', ({ store }, { id, principal }) => store.noteAdded(principal, id))
	@RequirePermissions('insights.create')
	@ApiOperation({ operationId: 'insightsAddNote', summary: 'Pin a note to a day' })
	addNote(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Body(new ZodValidationPipe(CreateInsightNoteRequest)) body: CreateInsightNoteRequest,
	) {
		return this.store.addNote(principal, body);
	}

	@Delete('notes/:id')
	@HttpCode(204)
	@RequirePermissions('insights.create')
	@ApiOperation({
		operationId: 'insightsDeleteNote',
		summary: 'Take a note off (its writer, or someone who manages Insights)',
	})
	deleteNote(@Principal() principal: AuthenticatedPrincipal | undefined, @Param('id') id: string) {
		return this.store.deleteNote(principal, id);
	}

	@Get('charts')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsCharts', summary: 'Saved charts this person may see' })
	charts(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.store.charts(principal);
	}

	@Post('charts')
	@AddsOnce<InsightsStoreController>('insightChart', ({ store }, { id, principal }) =>
		store.chartAdded(principal, id),
	)
	@RequirePermissions('insights.create')
	@ApiOperation({ operationId: 'insightsCreateChart', summary: 'Save a chart from the chart builder' })
	createChart(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Body(new ZodValidationPipe(SaveInsightChartRequest)) body: SaveInsightChartRequest,
	) {
		return this.store.createChart(principal, body);
	}

	@Put('charts/:id')
	@RequirePermissions('insights.create')
	@ApiOperation({ operationId: 'insightsUpdateChart', summary: 'Change a saved chart over the revision read' })
	updateChart(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SaveInsightChartRequest)) body: SaveInsightChartRequest,
	) {
		return this.store.updateChart(principal, id, body);
	}

	@Delete('charts/:id')
	@HttpCode(204)
	@RequirePermissions('insights.create')
	@ApiOperation({ operationId: 'insightsDeleteChart', summary: 'Delete a saved chart (its maker only)' })
	deleteChart(@Principal() principal: AuthenticatedPrincipal | undefined, @Param('id') id: string) {
		return this.store.deleteChart(principal, id);
	}

	@Get('boards')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsBoards', summary: 'Boards this person may see' })
	boards(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.store.boards(principal);
	}

	@Post('boards')
	@AddsOnce<InsightsStoreController>('insightBoard', ({ store }, { id, principal }) =>
		store.boardAdded(principal, id),
	)
	@RequirePermissions('insights.create')
	@ApiOperation({ operationId: 'insightsCreateBoard', summary: 'Make a board' })
	createBoard(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Body(new ZodValidationPipe(SaveInsightBoardRequest)) body: SaveInsightBoardRequest,
	) {
		return this.store.createBoard(principal, body);
	}

	@Put('boards/:id')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsUpdateBoard', summary: 'Change a board, or make it your home' })
	updateBoard(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SaveInsightBoardRequest)) body: SaveInsightBoardRequest,
	) {
		return this.store.updateBoard(principal, id, body);
	}

	@Delete('boards/:id')
	@HttpCode(204)
	@RequirePermissions('insights.create')
	@ApiOperation({ operationId: 'insightsDeleteBoard', summary: 'Delete a board (its maker only)' })
	deleteBoard(@Principal() principal: AuthenticatedPrincipal | undefined, @Param('id') id: string) {
		return this.store.deleteBoard(principal, id);
	}
}
