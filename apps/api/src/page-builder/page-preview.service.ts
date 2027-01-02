import { createHash, randomBytes } from 'node:crypto';

import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	PREVIEW_CODE_SECONDS,
	PREVIEW_SESSION_SECONDS,
	type PreviewCodeResponse,
	type PreviewExchangeResponse,
	type StorefrontPageLayout,
} from '@saha-textile/contracts';
import type {
	PageLayoutRepository,
	PreviewTokenRepository,
	ProductRepository,
	TransactionManagerPort,
} from '@saha-textile/core-domain';

import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import {
	PAGE_LAYOUT_REPOSITORY,
	PREVIEW_TOKEN_REPOSITORY,
	PRODUCT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { gone } from './page-builder-refusals';
import { PageBuilderService } from './page-builder.service';

/** Only hashes are stored: a leaked database row never opens a preview. */
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');
const newToken = (): string => randomBytes(32).toString('base64url');

/**
 * Preview (Page Builder step 6, FX-5). The builder asks for a one-time code that works for a minute; the shop's
 * server swaps it for a session kept in a cookie limited to /__preview, which lasts an hour; the draft is then drawn
 * by the shop's own code. No pass ever travels in an address that history, logs or the Referer header keep.
 *
 * Every code is stored in the database, so the shop's exchange works whichever API copy it reaches: Page Builder codes
 * on their layout's record, bundle builder codes (a bundle has no layout) as their own rows, target `bundle:<productId>`.
 */
@Injectable()
export class PagePreviewService {
	constructor(
		@Inject(PREVIEW_TOKEN_REPOSITORY) private readonly tokens: PreviewTokenRepository,
		@Inject(PAGE_LAYOUT_REPOSITORY) private readonly layouts: PageLayoutRepository,
		private readonly builder: PageBuilderService,
		@Optional() @Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	/**
	 * The bundle builder's live preview (bundle builder brief, approved 2026-11-22): the same private, framed address,
	 * `/{locale}/__preview/bundle`, whose set block is drawn from what the builder sends it. The session names the
	 * bundle (`bundle:<productId>`) so it opens nothing else.
	 */
	async bundleCode(actor: string | null, productId: string, now = new Date()): Promise<PreviewCodeResponse> {
		const product = await this.products?.findById(productId, 'admin');
		if (!product || product.type !== 'bundle') throw gone('preview_bundle_not_found');
		const code = newToken();
		const expiresAt = new Date(now.getTime() + PREVIEW_CODE_SECONDS * 1000).toISOString();
		await this.tokens.createTargetCode({
			codeHash: tokenHash(code),
			target: `bundle:${product.id}`,
			by: actor,
			expiresAt,
		});
		return { code, expiresAt };
	}

	async code(
		actor: string | null,
		layoutId: string,
		revisionId: string | null = null,
		now = new Date(),
	): Promise<PreviewCodeResponse> {
		if (!(await this.layouts.layout(layoutId))) throw gone('layout_not_found');
		// History's Look (E3): only a revision of this layout.
		if (revisionId && (await this.layouts.revision(revisionId))?.layoutId !== layoutId) {
			throw gone('layout_revision_not_found');
		}
		const code = newToken();
		const expiresAt = new Date(now.getTime() + PREVIEW_CODE_SECONDS * 1000).toISOString();
		await this.tokens.createCode({ codeHash: tokenHash(code), layoutId, revisionId, by: actor, expiresAt });
		return { code, expiresAt };
	}

	/** The shop's server swaps a code for a session; a used, expired or unknown code is a plain 404. */
	async exchange(code: string, now = new Date()): Promise<PreviewExchangeResponse> {
		// A bundle preview code (bundle builder): used once, within its minute. The shop's frame needs no draft from
		// the server (the builder posts it), so the session token only unlocks the private address.
		if (await this.tokens.useTargetCode(tokenHash(code), now.toISOString())) {
			const expiresAt = new Date(now.getTime() + PREVIEW_SESSION_SECONDS * 1000).toISOString();
			return { token: newToken(), pageType: 'bundle', expiresAt };
		}
		// The code is used up with the session it opens: after a stop in between it still opens one.
		return this.transactions.withTransaction(async () => {
			const used = await this.tokens.useCode(tokenHash(code), now.toISOString());
			const layout = used ? await this.layouts.layout(used.layoutId) : null;
			if (!layout) throw new NotFoundException('No such preview');
			const token = newToken();
			const expiresAt = new Date(now.getTime() + PREVIEW_SESSION_SECONDS * 1000).toISOString();
			await this.tokens.createSession({
				tokenHash: tokenHash(token),
				layoutId: layout.id,
				revisionId: used?.revisionId ?? null,
				expiresAt,
			});
			return { token, pageType: layout.pageType, expiresAt };
		});
	}

	/** The layout's draft (or last live revision) as the shop would draw it now, in one language. */
	async layout(token: string, locale: string, now = new Date()): Promise<StorefrontPageLayout> {
		const session = await this.tokens.findSession(tokenHash(token), now.toISOString());
		const layout = session ? await this.layouts.layout(session.layoutId) : null;
		if (!layout) throw new NotFoundException('No such preview');
		const revision = await this.layouts.revision(
			session?.revisionId ?? layout.draftRevisionId ?? layout.lastLiveRevisionId ?? '',
		);
		const shop = await this.builder.shopLayout(layout.pageType, locale, now);
		return this.builder.drawn(layout.pageType, revision, [], locale, now, shop.settings ?? null);
	}
}
