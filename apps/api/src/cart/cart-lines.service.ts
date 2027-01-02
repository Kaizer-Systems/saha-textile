import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	type AddCartLineRequest,
	type Cart,
	type CartLine,
	Cart as CartSchema,
	CartView,
	type CartViewLine,
	type CatalogPageBundleItem,
	type CatalogProductPage,
	GIFT_CARD_PRODUCT_ID,
	type GiftCardChoice,
	type UpdateCartLineRequest,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type CartRepository,
	MAX_PIECES_PER_LINE,
	type PricedCartLine,
	type TransactionManagerPort,
	accountCartId,
	cartLineTotalINR,
	cartQuantityProblem,
	piecesKept,
	priceCartLine,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CatalogPublicService } from '../catalog/catalog-public.service';
import { catalogLocale } from '../catalog/catalog-locale';
import type { StockReach } from '../catalog/catalog-read-model';
import { codedRefusal } from '../common/coded-refusal';
import { GiftCardCatalogueService } from '../gift-cards/gift-card-catalogue.service';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { ADMIN_ORDER_REPOSITORY, CART_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { CartService, lineKey } from './cart.service';

export interface CartOwner {
	principal?: AuthenticatedPrincipal;
	guestToken?: string | null;
}

export interface CartWrite {
	view: CartView;
	/** Set when this write started a guest cart, so the cookie can be issued. */
	guestTokenRaw: string | null;
}

/** Problems that keep a line out of the total. A short line still counts, at what it holds. */
const UNSELLABLE = new Set<CartViewLine['problem']>(['unavailable', 'out_of_stock', 'below_shortest_cut']);

/**
 * The shopper's own cart, always priced here. The browser sends choices, never prices: every read
 * re-prices each line from the live product, so a changed price or sold-out size shows at once.
 *
 * The pieces a shopper's own unpaid orders keep are free for them (OD1: the hold is theirs), so after Back from the
 * payment page their bag still sells them, changed or not: Pay goes back to that order or takes its place. Everyone
 * else, and every product page, reads them as sold.
 *
 * A bag is saved whole, so every change reads it in the step that saves it: of two taps, two tabs or two servers at the
 * same moment neither loses a line of the other, and lines an order took out meanwhile don't come back. Prices are read
 * before the step. Known rest: two first lines a guest's browser sends at once, before it holds a cookie, open two bags,
 * and it keeps the one whose cookie arrived last.
 */
@Injectable()
export class CartLinesService {
	constructor(
		@Inject(CART_REPOSITORY) private readonly carts: CartRepository,
		private readonly ownership: CartService,
		private readonly catalog: CatalogPublicService,
		/** Gift cards (brief "Gift cards", 7 Dec 2026): a card in the bag is priced by its own rules, not the catalogue. */
		private readonly giftCards: GiftCardCatalogueService,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'listKeepingPieces'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	async current(owner: CartOwner): Promise<CartView> {
		return this.view(await this.find(owner), await this.reachOf(owner));
	}

	async add(input: AddCartLineRequest, owner: CartOwner): Promise<CartWrite> {
		if (input.productId === GIFT_CARD_PRODUCT_ID || input.giftCard) return this.addGiftCard(input, owner);
		const line: CartLine = {
			id: `line_${randomUUID()}`,
			productId: input.productId,
			variationId: input.variationId ?? null,
			quantity: input.quantity,
			addons: input.addons ?? [],
			bundle: input.bundle ?? null,
			free: input.free ?? [],
		};
		const reach = await this.reachOf(owner);
		const priced = await this.price(line, reach);
		line.addons = savedChoices(priced);
		line.variationId = pricedVariation(priced);
		const { cart, guestTokenRaw } = await this.adding(owner, (lines) => {
			const same = lines.find((row) => lineKey(row) === lineKey(line));
			const quantity = line.quantity + (same?.quantity ?? 0);
			assertQuantity(priced, quantity);
			assertStock(priced, quantity);
			if (same) same.quantity = quantity;
			else lines.push(line);
		});
		return { view: await this.view(cart, reach), guestTokenRaw };
	}

	/** Adds to the bag as it stands in the step that saves it, or to a new one. */
	private adding(owner: CartOwner, add: (lines: CartLine[]) => void) {
		return this.transactions.withTransaction(async (context) => {
			const { cart, guestTokenRaw } = await this.findOrStart(owner);
			add(cart.lines);
			return { cart: await this.carts.save(cart, context), guestTokenRaw };
		});
	}

	/**
	 * A gift card: its own line every time (each card goes to its own person), one card a line, checked and priced by the
	 * gift card rules (on sale, a live design, hundreds within the range) before it is kept.
	 */
	private async addGiftCard(input: AddCartLineRequest, owner: CartOwner): Promise<CartWrite> {
		const choice = input.giftCard;
		if (
			input.productId !== GIFT_CARD_PRODUCT_ID ||
			!choice ||
			choice.designId !== input.variationId ||
			input.quantity !== 1
		)
			throw new BadRequestException(
				codedRefusal('gift_card_line_invalid', 'That gift card is not complete', 'giftCard'),
			);
		await this.giftCards.price(choice, catalogLocale());
		const card: CartLine = {
			id: `line_${randomUUID()}`,
			productId: GIFT_CARD_PRODUCT_ID,
			variationId: choice.designId,
			quantity: 1,
			addons: [],
			bundle: null,
			free: [],
			giftCard: choice,
		};
		const { cart, guestTokenRaw } = await this.adding(owner, (lines) => lines.push(card));
		return { view: await this.view(cart, await this.reachOf(owner)), guestTokenRaw };
	}

	/**
	 * Sets a line's quantity, and its choices when an edit sends them. Equal lines become one. A line whose choices
	 * somebody changed while this edit was being priced is priced again as it is now.
	 */
	async update(lineId: string, input: UpdateCartLineRequest, owner: CartOwner): Promise<CartView> {
		const { cart, line } = await this.lineOf(owner, lineId);
		// A gift card line holds one card; it is changed by removing it and choosing again.
		if (line.giftCard) {
			if (input.quantity !== 1)
				throw new BadRequestException(
					codedRefusal('gift_card_one_per_line', 'One gift card a line', 'quantity'),
				);
			return this.view(cart, await this.reachOf(owner));
		}
		const next: CartLine = {
			...line,
			quantity: input.quantity,
			variationId: input.variationId === undefined ? line.variationId : input.variationId,
			addons: input.addons ?? line.addons,
			bundle: input.bundle ?? line.bundle ?? null,
			free: input.free ?? line.free ?? [],
		};
		const reach = await this.reachOf(owner);
		const priced = await this.price(next, reach);
		next.addons = savedChoices(priced);
		next.variationId = pricedVariation(priced);
		const saved = await this.transactions.withTransaction(async (context) => {
			const now = await this.lineOf(owner, lineId);
			if (lineKey(now.line) !== lineKey(line)) return null;
			const { lines } = now.cart;
			const twin = lines.find((row) => row.id !== lineId && lineKey(row) === lineKey(next));
			const quantity = next.quantity + (twin?.quantity ?? 0);
			assertQuantity(priced, quantity);
			assertStock(priced, quantity);
			const kept = lines.filter((row) => row.id !== twin?.id);
			const changed = kept.map((row) => (row.id === lineId ? { ...next, quantity } : row));
			return this.carts.save({ ...now.cart, lines: changed }, context);
		});
		return saved ? this.view(saved, reach) : this.update(lineId, input, owner);
	}

	async remove(lineId: string, owner: CartOwner): Promise<CartView> {
		const saved = await this.transactions.withTransaction(async (context) => {
			const { cart } = await this.lineOf(owner, lineId);
			return this.carts.save({ ...cart, lines: cart.lines.filter((row) => row.id !== lineId) }, context);
		});
		return this.view(saved, await this.reachOf(owner));
	}

	private async lineOf(owner: CartOwner, lineId: string): Promise<{ cart: Cart; line: CartLine }> {
		const cart = await this.find(owner);
		const line = cart?.lines.find((row) => row.id === lineId);
		if (!cart || !line)
			throw new NotFoundException(codedRefusal('cart_line_not_found', 'That piece is not in the bag', 'lineId'));
		return { cart, line };
	}

	private async find(owner: CartOwner): Promise<Cart | null> {
		if (owner.principal?.audience === 'storefront') return this.carts.findByUserId(owner.principal.userId);
		if (!owner.guestToken) return null;
		return this.ownership.findGuestCart(owner.guestToken);
	}

	private async findOrStart(owner: CartOwner): Promise<{ cart: Cart; guestTokenRaw: string | null }> {
		const found = await this.find(owner);
		if (found) return { cart: found, guestTokenRaw: null };
		const signedIn = owner.principal?.audience === 'storefront' ? owner.principal.userId : null;
		const guest = signedIn ? null : this.ownership.mintGuestToken();
		return {
			cart: CartSchema.parse({
				id: signedIn ? accountCartId(signedIn) : `cart_${randomUUID()}`,
				userId: signedIn,
				guestToken: guest?.hash ?? null,
				currency: 'INR',
				lines: [],
			}),
			guestTokenRaw: guest?.raw ?? null,
		};
	}

	private async price(line: CartLine, reach: StockReach): Promise<PricedCartLine> {
		const read = await this.catalog.cartRead(line.productId, reach);
		if (!read?.page) throw new NotFoundException(codedRefusal('product_not_found', 'Product not found', 'product'));
		const priced = priceCartLine(read.page, line);
		// The bag may hold several things, so the refusal names the one it is about.
		if (!priced.ok)
			throw new BadRequestException(
				codedRefusal(priced.reason, 'That choice is not available', 'addons', { name: read.title }),
			);
		return priced.line;
	}

	/**
	 * The stock a bag is read against: the website's, with the pieces its shopper's own unpaid orders keep. An order staff
	 * made for them is not one of those: Pay never goes back to it or takes its place.
	 */
	private async reachOf({ principal }: CartOwner): Promise<StockReach> {
		if (principal?.audience !== 'storefront') return 'website';
		const waiting = await this.orders.listKeepingPieces(principal.userId);
		const kept = piecesKept(waiting.filter((order) => order.channel === 'shop'));
		return kept.length ? { kept } : 'website';
	}

	private async view(cart: Cart | null, reach: StockReach): Promise<CartView> {
		const lines = await Promise.all((cart?.lines ?? []).map((line) => this.lineView(line, reach)));
		return CartView.parse({
			id: cart?.id ?? null,
			ofAccount: Boolean(cart?.userId),
			currency: 'INR',
			lines,
			subtotalINR: lines
				.filter((line) => !UNSELLABLE.has(line.problem))
				.reduce((sum, line) => sum + line.lineTotalINR, 0),
			// A metre line is one thing in the bag, however long the cut.
			count: lines.reduce((sum, line) => sum + (line.soldBy === 'metre' ? 1 : line.quantity), 0),
		});
	}

	/** A gift card line: its design and amount, the rupees it holds; unavailable once its design or the sale stops. */
	private async giftCardView(line: CartLine, choice: GiftCardChoice): Promise<CartViewLine> {
		const priced = await this.giftCards.price(choice, catalogLocale()).catch(() => null);
		const amountINR = priced?.amountINR ?? 0;
		return {
			id: line.id,
			productId: line.productId,
			slug: 'gift-cards',
			title: 'Gift card',
			image: null,
			sku: 'GIFT-CARD',
			variationId: line.variationId,
			variantLabel: priced?.view.designName ?? null,
			quantity: 1,
			soldBy: 'piece',
			shortestCutTenths: null,
			available: null,
			basePriceINR: amountINR,
			unitPriceINR: amountINR,
			mrpINR: null,
			lineTotalINR: amountINR,
			options: [],
			measurements: [],
			addons: [],
			problem: priced ? null : 'unavailable',
			bundle: null,
			free: [],
			children: [],
			setHeading: null,
			setOnSale: false,
			giftCard: priced?.view ?? null,
		};
	}

	private async lineView(line: CartLine, reach: StockReach): Promise<CartViewLine> {
		if (line.giftCard) return this.giftCardView(line, line.giftCard);
		const read = await this.catalog.cartRead(line.productId, reach);
		const page = read?.page;
		const priced = page ? priceCartLine(page, line) : null;
		const identity = {
			id: line.id,
			productId: line.productId,
			slug: read?.slug ?? '',
			title: read?.title ?? '',
			quantity: line.quantity,
			addons: line.addons,
			bundle: line.bundle ?? null,
			free: line.free ?? [],
		};
		if (!page || !priced?.ok) {
			return {
				...identity,
				image: null,
				sku: '',
				variationId: line.variationId,
				variantLabel: null,
				available: 0,
				soldBy: 'piece' as const,
				shortestCutTenths: null,
				basePriceINR: 0,
				unitPriceINR: 0,
				mrpINR: null,
				lineTotalINR: 0,
				options: [],
				measurements: [],
				children: [],
				setHeading: null,
				setOnSale: false,
				problem: 'unavailable',
			};
		}
		const row: PricedCartLine = priced.line;
		const { sku, variationId, variantLabel, available, basePriceINR, unitPriceINR, mrpINR } = row;
		const { options, measurements } = row;
		return {
			...identity,
			image: page.gallery[row.galleryIndex ?? 0] ?? null,
			sku,
			variationId,
			variantLabel,
			available,
			basePriceINR,
			...(row.sale ? { sale: row.sale } : {}),
			unitPriceINR,
			mrpINR,
			soldBy: row.soldBy,
			shortestCutTenths: row.shortestCutTenths,
			lineTotalINR: cartLineTotalINR(row, line.quantity),
			options,
			measurements,
			children: row.children.map((child) => ({
				role: child.role,
				key: child.key,
				parentKey: child.parentKey,
				level: child.level,
				productId: child.productId,
				title: child.title,
				sku: child.sku,
				image: imageOf(page, child.productId),
				variantId: child.variantId,
				variantLabel: child.variantLabel,
				quantity: child.quantity,
				...(child.soldBy ? { soldBy: child.soldBy } : {}),
				priceINR: child.priceINR,
				...(child.sale ? { sale: child.sale } : {}),
				mrpINR: child.mrpINR,
			})),
			setHeading: page.bundle?.heading ?? null,
			setOnSale: row.setOnSale ?? false,
			// The product's made-to-order switch as it reads now (no stored copy); checkout marks the order line with it.
			...(page.madeToOrder ? { madeToOrder: true } : {}),
			problem:
				cartQuantityProblem(row, line.quantity) === 'below_shortest_cut'
					? 'below_shortest_cut'
					: lineProblem(row, line.quantity),
		};
	}
}

/** A child's picture, from the set's items or a free item on the page. */
export function imageOf(page: CatalogProductPage, productId: string): CatalogPageBundleItem['image'] {
	const items = [...(page.bundle?.levels.flatMap((level) => level.items) ?? []), ...(page.bundle?.extras ?? [])];
	const piece = items.find((item) => item.productId === productId);
	if (piece) return piece.image;
	const frees = [...items.flatMap((item) => item.freeWith?.items ?? []), ...(page.freeWith?.items ?? [])];
	return frees.find((item) => item.productId === productId)?.image ?? null;
}

/**
 * The variation a line is kept under: the one its price was worked out for, never the id as it was sent. A product
 * with no variations is priced as itself (no variation), whatever id came with the request, so the bag, the order made
 * from it and the lines of a merged guest bag all name the same thing and equal choices stay one line.
 */
function pricedVariation(row: PricedCartLine): CartLine['variationId'] {
	return row.variationId;
}

/** Defaults spelled out, so a line chosen by hand and one left on its default are the same line. */
function savedChoices(row: PricedCartLine): CartLine['addons'] {
	return [
		...row.options.map((option) => ({ code: option.code, value: option.termCode })),
		...row.measurements.map((field) => ({ code: field.code, value: field.value })),
	];
}

function assertStock({ available, buyable }: PricedCartLine, quantity: number): void {
	if (buyable && (available === null || quantity <= available)) return;
	throw new ConflictException(codedRefusal('stock_limit', 'Not enough stock', 'quantity'));
}

function lineProblem(row: PricedCartLine, quantity: number): CartViewLine['problem'] {
	if (!row.buyable) return 'out_of_stock';
	return row.available !== null && quantity > row.available ? 'limited' : null;
}

/** Too many pieces, or a cut below the product's shortest (M04): refused before the cart changes, with the limit. */
function assertQuantity(row: PricedCartLine, quantity: number): void {
	const problem = cartQuantityProblem(row, quantity);
	if (!problem) return;
	// Only a product with a shortest cut refuses a length below it.
	const params: Record<string, number> =
		problem === 'below_shortest_cut'
			? { cutTenths: row.shortestCutTenths as number }
			: { most: MAX_PIECES_PER_LINE };
	throw new BadRequestException(codedRefusal(problem, 'That quantity is not sold', 'quantity', params));
}
