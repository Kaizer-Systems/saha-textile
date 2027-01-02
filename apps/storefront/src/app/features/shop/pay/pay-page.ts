import { DOCUMENT } from '@angular/common';
import { Component, computed, inject, signal, type TemplateRef, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { refusalCode } from '@core/auth/refusal-code';
import { quantityText } from '@core/catalog/metre-length';
import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { payRestTail, type RateChange, refusalParams, shopMoney } from '@features/shop/checkout/checkout';

import type { CheckoutWallet } from '@saha-textile/contracts';

/** The pay page's top line: the order, the link's end and, for a £ or $ link, the hours its price holds. */
interface PayLead {
	orderNumber: string;
	expiresAt: string;
	lifeHours?: number | null;
}

/**
 * Wallet brief W5 on the pay page: the popup's figures, in the link's currency. A link keeps its own rate (owner,
 * 1 Dec), so the popup comes up when the wallet changed while the page was open (`walletChanged`), or when staff sent
 * a new link meanwhile, which is priced at our rate that day.
 */
export interface PayRateChange extends RateChange {
	currency: string;
	walletChanged: boolean;
}

/**
 * Pay for your order (orders brief shop10, shop11; concern K1): the order, where it goes and the total,
 * and Pay, which only then goes to the gateway's own request. An expired link charges nothing and says
 * how to ask for a new one: "Call us" and "Email us" as plain tel: and mailto: links from the store's
 * contact settings (owner, 20 Nov: normal-size buttons, no number or address in the button text).
 */
@Component({
	selector: 'app-pay-page',
	template: `
		<section class="checkout-section-2 section-b-space">
			<div class="container-fluid-lg">
				@if (view.data(); as page) {
					@switch (page.state) {
						@case ('payable') {
							<div class="title-header mb-3">
								<h2 class="mb-1">{{ 'pay_title' | transloco }}</h2>
								<p class="text-content mb-0">
									{{ leadKey(page) | transloco: leadParams(page) }}
								</p>
							</div>
							<div class="row g-sm-4 g-3">
								<div class="col-xxl-8 col-xl-7">
									<div class="left-sidebar-checkout">
										<div class="checkout-detail-box">
											<ul>
												<li>
													<div class="checkout-icon"><i class="ri-map-pin-line"></i></div>
													<div class="checkout-box">
														<div class="checkout-title">
															<h4>{{ 'chk_delivery_address' | transloco }}</h4>
														</div>
														<div class="checkout-detail">
															<p class="text-content mb-0">
																{{
																	page.deliveryCity && page.deliveryCountry
																		? page.deliveryCity +
																			', ' +
																			page.deliveryCountry
																		: (page.deliveryCity ?? page.deliveryCountry)
																}}
															</p>
														</div>
													</div>
												</li>
												@if (wallet(); as w) {
													<!-- Delivery charges brief Q7: the checkout's Wallet step (wallet brief W1–W4, W23), ticked. -->
													<li>
														<div class="checkout-icon">
															<i class="ri-wallet-3-line"></i>
														</div>
														<div class="checkout-box">
															<div class="checkout-title">
																<h4>{{ 'chk_wallet' | transloco }}</h4>
															</div>
															<div class="checkout-detail">
																<div class="form-check">
																	<input
																		class="form-check-input"
																		type="checkbox"
																		id="pay_use_wallet"
																		[checked]="useWallet() && !walletHold()?.all"
																		[disabled]="!!walletHold()?.all"
																		(change)="
																			useWallet.set($any($event.target).checked)
																		"
																	/>
																	<label
																		class="form-check-label"
																		for="pay_use_wallet"
																	>
																		{{ 'chk_wallet_use' | transloco }}
																		<b>
																			{{
																				rupees(
																					walletHold()?.all
																						? w.heldINR
																						: w.balanceINR
																				)
																			}}
																		</b>
																	</label>
																</div>
																@if (walletHold(); as hold) {
																	<p class="text-content mt-2 mb-0">
																		{{ hold.key | transloco: hold.params }}
																	</p>
																}
																@if (walletUsed()) {
																	<p class="text-content mt-2 mb-0">
																		<b>{{ money(w.takes, page.currency) }}</b>
																		{{ 'chk_wallet_comes_off' | transloco }}
																		@if (walletLeftINR() > 0) {
																			{{
																				'chk_wallet_stays'
																					| transloco
																						: {
																								amount: rupees(
																									walletLeftINR()
																								),
																						  }
																			}}
																		}
																	</p>
																	@if (w.inrPerUnit) {
																		<p class="small text-content mt-1 mb-0">
																			{{
																				'pay_wallet_rate'
																					| transloco
																						: {
																								rupees: rupees(
																									w.takesINR
																								),
																								one: oneUnit(
																									page.currency
																								),
																								rate: rateWords(
																									w.inrPerUnit
																								),
																						  }
																			}}
																		</p>
																	}
																}
															</div>
														</div>
													</li>
												}
												<li>
													<div class="checkout-icon"><i class="ri-bank-card-line"></i></div>
													<div class="checkout-box">
														<div class="checkout-title">
															<h4>{{ 'chk_payment' | transloco }}</h4>
														</div>
														<div class="checkout-detail">
															@if (walletUsed() && toPay(page.amount) === 0) {
																<p class="text-content mb-0">
																	{{ 'pay_wallet_covers' | transloco }}
																</p>
															} @else {
																@if (walletUsed()) {
																	<p class="text-content mb-0">
																		{{ 'chk_pay_rest_lead' | transloco }}
																		<b>{{ restMoney(page) }}</b>
																		<!-- No <span> (the theme makes spans inline-block) and kept on one line, so no space comes before the comma. -->
																		<!-- prettier-ignore -->
																		<ng-container>{{ restTail(page) | transloco }}</ng-container>
																	</p>
																} @else {
																	<p class="text-content mb-0">
																		{{
																			(page.currency === 'INR'
																				? 'chk_pay_inr_help'
																				: 'pay_paypal_help'
																			) | transloco
																		}}
																	</p>
																}
															}
														</div>
													</div>
												</li>
											</ul>
										</div>
									</div>
								</div>
								<div class="col-xxl-4 col-xl-5">
									<div class="card pos-detail-card">
										<div class="card-body">
											<div class="title-header">
												<div class="d-flex align-items-center">
													<h5>{{ 'chk_checkout' | transloco }}</h5>
												</div>
											</div>
											<div class="product-details">
												<ul class="cart-listing">
													@for (item of page.items; track $index) {
														<li>
															<img
																[src]="item.imageUrl ?? 'assets/images/product.png'"
																class="img-fluid"
																alt=""
															/>
															<div class="cart-content">
																<h4>{{ item.title }}</h4>
																<h5 class="text-theme">
																	×
																	{{
																		quantityText(
																			item.quantity,
																			item.soldBy,
																			'unit_m' | transloco
																		)
																	}}
																</h5>
															</div>
														</li>
													}
												</ul>
											</div>
											<ul class="summary-total">
												@if (walletUsed() && wallet(); as w) {
													<!-- W1, W4: the wallet comes off the amount, which becomes "To pay". -->
													<li>
														<h4>{{ 'chk_total' | transloco }}</h4>
														<h4 class="price">{{ money(page.amount, page.currency) }}</h4>
													</li>
													<li>
														<h4>{{ 'chk_wallet' | transloco }}</h4>
														<h4 class="price">−{{ money(w.takes, page.currency) }}</h4>
													</li>
												}
												<li class="list-total">
													<h4>
														{{ (walletUsed() ? 'chk_to_pay' : 'chk_total') | transloco }}
													</h4>
													<h4 class="price">
														{{ money(toPay(page.amount), page.currency) }}
													</h4>
												</li>
											</ul>
											@if (error(); as problem) {
												<p class="small text-danger mt-2 mb-0">{{ problem | transloco }}</p>
											}
											<button
												type="button"
												class="btn btn-animation proceed-btn mt-3 w-100"
												[disabled]="busy()"
												(click)="payNow(page)"
											>
												{{
													payKey(page.amount, page.currency)
														| transloco
															: { amount: money(payShown(page.amount), page.currency) }
												}}
											</button>
										</div>
									</div>
								</div>
							</div>
						}
						@case ('paid') {
							<div class="row justify-content-center">
								<div class="col-xl-6 col-lg-8">
									<div class="card pos-detail-card">
										<div class="card-body p-5 text-center">
											<i class="ri-checkbox-circle-line fs-1 text-success"></i>
											<h3 class="mt-3">{{ 'pay_paid_title' | transloco }}</h3>
											<p class="text-content mb-0">
												{{ 'pay_paid_text' | transloco: { number: page.orderNumber } }}
											</p>
										</div>
									</div>
								</div>
							</div>
						}
						@case ('expired') {
							<div class="row justify-content-center">
								<div class="col-xl-6 col-lg-8">
									<div class="card pos-detail-card">
										<div class="card-body p-5 text-center">
											<i class="ri-time-line fs-1 theme-color"></i>
											<h3 class="mt-3">{{ 'pay_expired_title' | transloco }}</h3>
											<p class="text-content">
												{{ 'pay_expired_text' | transloco: { number: page.orderNumber } }}
											</p>
											<div class="d-flex justify-content-center mt-3 gap-2">
												@if (page.contactPhone) {
													<a
														class="btn btn-animation btn-md"
														[href]="tel(page.contactPhone)"
													>
														{{ 'pay_call_us' | transloco }}
													</a>
												}
												@if (page.contactEmail) {
													<a
														class="btn btn-theme-outline btn-md"
														[href]="'mailto:' + page.contactEmail"
													>
														{{ 'pay_email_us' | transloco }}
													</a>
												}
											</div>
										</div>
									</div>
								</div>
							</div>
						}
					}
				} @else if (notFound()) {
					<p class="text-content mb-0 text-center">{{ 'pay_not_found' | transloco }}</p>
				} @else if (unread()) {
					<p class="text-content mb-0 text-center">
						{{ 'something_went_wrong_please_try_again' | transloco }}
					</p>
				}
			</div>
		</section>
		<!-- Wallet brief W5: the shop's own confirmation popup when Pay found the figures moved (£/$ links brief L4). -->
		<ng-template
			#rateChanged
			let-modal
		>
			@if (rateChange(); as change) {
				<div class="modal-body">
					<i class="ri-exchange-funds-line icon-box wo-bg"></i>
					<h5
						class="modal-title"
						id="pay-rate-changed-title"
					>
						{{ (change.walletChanged ? 'pay_wallet_changed_title' : 'chk_rate_changed_title') | transloco }}
					</h5>
					@if (change.walletChanged) {
						<p>
							{{
								'pay_wallet_changed_text'
									| transloco
										: {
												takesAfter: money(change.takesAfter, change.currency),
												takesBefore: money(change.takesBefore, change.currency),
												toPay: money(change.toPay, change.currency),
										  }
							}}
						</p>
					} @else if (change.takesINR > 0) {
						<p>
							{{
								'chk_rate_changed_text'
									| transloco
										: {
												one: oneUnit(change.currency),
												before: rateWords(change.rateBefore),
												after: rateWords(change.rateAfter),
												rupees: rupees(change.takesINR),
												takesAfter: money(change.takesAfter, change.currency),
												takesBefore: money(change.takesBefore, change.currency),
												toPay: money(change.toPay, change.currency),
										  }
							}}
						</p>
					} @else {
						<p>
							{{ 'chk_rate_changed_total' | transloco: { toPay: money(change.toPay, change.currency) } }}
						</p>
					}
					<p>{{ 'chk_rate_changed_check' | transloco }}</p>
					<div class="button-box">
						<button
							type="button"
							class="btn theme-bg-color btn-md fw-bold text-light"
							(click)="modal.close()"
						>
							{{ 'chk_rate_changed_ok' | transloco }}
						</button>
					</div>
				</div>
			}
		</ng-template>
	`,
	imports: [TranslocoModule],
})
export class PayPage {
	private readonly route = inject(ActivatedRoute);
	private readonly gateway = inject(CheckoutGateway);
	private readonly doc = inject(DOCUMENT);
	private readonly modals = inject(NgbModal);
	readonly quantityText = quantityText;

	readonly token = toSignal(this.route.paramMap.pipe(map((params) => params.get('token'))), { initialValue: null });
	readonly view = injectQuery(() => ({
		queryKey: ['pay-page', this.token()],
		queryFn: () => firstValueFrom(this.gateway.payPage(this.token() as string)),
		enabled: !!this.token(),
	}));
	readonly ready = computed(() => !!this.view.data());
	/**
	 * The API's own answer that no such link exists, and nothing else: a lost connection, a time-out or a fault on our
	 * side says nothing about the link, and is tried again as every read of the shop is (`QUERY_CLIENT`).
	 */
	readonly notFound = computed(() => refusalCode(this.view.error()) === 'not_found');
	/** The link could not be read, tries included: the page says so and blames nothing on the link. */
	readonly unread = computed(() => this.view.isError() && !this.notFound());

	/* Delivery charges brief Q7: the customer's wallet, with the checkout's step (wallet brief W1–W5, W23), ticked. */
	readonly walletQuery = injectQuery(() => ({
		queryKey: ['pay-page-wallet', this.token()],
		queryFn: () => firstValueFrom(this.gateway.payPageWallet(this.token() as string)),
		enabled: !!this.token(),
	}));
	readonly useWallet = signal(true);
	readonly wallet = computed<CheckoutWallet | null>(() => this.walletQuery.data()?.wallet ?? null);
	/** The wallet takes something off this payment. */
	readonly walletUsed = computed(() => this.useWallet() && (this.wallet()?.takesINR ?? 0) > 0);
	/** The wallet's rupees left after this payment, when it is used. */
	readonly walletLeftINR = computed(() => {
		const wallet = this.wallet();
		return wallet && this.walletUsed() ? Math.max(0, wallet.balanceINR - wallet.takesINR) : 0;
	});
	/** W23: all of it held greys the step and says why; part of it held names the rest. Null when nothing is held. */
	readonly walletHold = computed(() => {
		const wallet = this.wallet();
		if (!wallet || wallet.heldINR <= 0) return null;
		const order = wallet.holds[0]?.orderNumber ?? '';
		const all = wallet.balanceINR === 0;
		const key = `chk_wallet_held_${all ? 'all' : 'part'}${order ? '' : '_no_order'}`;
		return { all, key, params: { amount: this.rupees(wallet.heldINR), order } };
	});
	readonly busy = signal(false);
	/** A translation key for the line above Pay when paying went wrong. */
	readonly error = signal<string | null>(null);
	/** W5: set when Pay finds the figures moved; the popup reads it. */
	readonly rateChange = signal<PayRateChange | null>(null);
	private readonly rateChangedPopup = viewChild<TemplateRef<unknown>>('rateChanged');

	money(amount: number, currency: string): string {
		return shopMoney(amount, currency);
	}

	rupees(amount: number): string {
		return shopMoney(amount, 'INR');
	}

	/** "£1" for the conversion line: one unit of the link's currency, without pence. */
	oneUnit(currency: string): string {
		return this.money(1, currency).replace(/\.00$/, '');
	}

	/** "₹106.00": our rate, ₹ per unit, always with paise. */
	rateWords(inrPerUnit: number): string {
		return `₹${inrPerUnit.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
	}

	/** The words after that amount, in their own element right after it (see `payRestTail`). */
	restTail(page: { currency: string }): string {
		return payRestTail(page.currency);
	}

	/** "£0.47": the rest after the wallet, in the link's currency. */
	restMoney(page: { amount: number; currency: string }): string {
		return this.money(this.toPay(page.amount), page.currency);
	}

	/** What Pay takes now: after the wallet when it is used, otherwise what the link asks. */
	toPay(amount: number): number {
		const wallet = this.walletUsed() ? this.wallet() : null;
		return wallet ? wallet.toPay : amount;
	}

	/** Pay's words: "Pay ₹150", or "Pay £0.47 with PayPal" for the rest of a £ payment. */
	payKey(amount: number, currency: string): string {
		return currency === 'INR' || this.toPay(amount) === 0 ? 'chk_pay_amount' : 'chk_pay_paypal';
	}

	/** The amount on Pay: what is left to pay, or what the wallet takes when it covers it all. */
	payShown(amount: number): number {
		const wallet = this.walletUsed() ? this.wallet() : null;
		return wallet && wallet.toPay === 0 ? wallet.takes : this.toPay(amount);
	}

	/**
	 * The top line: a £ or $ link names the hours its one price holds (owner, 1 Dec: "24 hours"), its end in India time.
	 * A rupee link, or one sent before that rule (days, not hours), names its end only.
	 */
	leadKey(page: PayLead): string {
		return page.lifeHours && page.lifeHours <= 72 ? 'pay_lead_hours' : 'pay_lead';
	}

	leadParams(page: PayLead): Record<string, unknown> {
		return { number: page.orderNumber, until: this.until(page.expiresAt), hours: page.lifeHours ?? null };
	}

	until(at: string): string {
		return new Date(at).toLocaleString('en-GB', {
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit',
			timeZone: 'Asia/Kolkata',
		});
	}

	tel(phone: string): string {
		return `tel:${phone.replace(/[^+\d]/g, '')}`;
	}

	/** Pay goes to the gateway's own request only now (K1). */
	pay(url: string): void {
		this.doc.location.assign(url);
	}

	/**
	 * Pay (Q7). Without the wallet, the gateway's request as before. With it, the server checks the figures the page
	 * showed, takes the wallet's share and opens the gateway's new request for the rest; when the wallet covers it all
	 * the page shows the payment done. If they moved, nothing is taken and the popup says what changed (W5).
	 */
	async payNow(page: { amount: number; currency: string; payUrl: string }): Promise<void> {
		const wallet = this.walletUsed() ? this.wallet() : null;
		if (!wallet) {
			this.pay(page.payUrl);
			return;
		}
		if (this.busy()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const result = await firstValueFrom(
				this.gateway.payWithWallet(this.token() as string, {
					expected: { amount: page.amount, walletTakes: wallet.takes },
				}),
			);
			if (result.state === 'redirect' && result.url) this.pay(result.url);
			else await this.reload();
		} catch (error) {
			if (refusalCode(error, '') === 'checkout_amount_changed')
				await this.showRateChange(refusalParams(error), wallet, page.currency);
			else {
				this.error.set('chk_pay_failed');
				await this.reload();
			}
		} finally {
			this.busy.set(false);
		}
	}

	/** W5: the page takes the new figures, and the popup says what changed: the wallet, or a new link's total. */
	private async showRateChange(
		params: Record<string, number>,
		before: CheckoutWallet,
		currency: string,
	): Promise<void> {
		const after = await this.reload();
		const takesBefore = params['walletTakesBefore'] ?? 0;
		const takesAfter = params['walletTakesAfter'] ?? 0;
		this.rateChange.set({
			currency,
			walletChanged: params['totalBefore'] === params['totalAfter'] && takesBefore !== takesAfter,
			rateBefore: before.inrPerUnit ?? 0,
			rateAfter: params['inrPerUnitAfter'] ?? 0,
			takesBefore,
			takesAfter,
			takesINR: after?.takesINR ?? 0,
			toPay: after?.toPay ?? 0,
		});
		const popup = this.rateChangedPopup();
		if (popup)
			this.modals.open(popup, {
				ariaLabelledBy: 'pay-rate-changed-title',
				centered: true,
				windowClass: 'theme-modal text-center',
			});
	}

	/**
	 * Reads the link and the wallet again, and answers the wallet's new figures from that read itself: the page's own
	 * figures take it a moment after this settles, so the rate popup reading them showed the old amount to pay.
	 */
	private async reload(): Promise<CheckoutWallet | null> {
		const [, wallet] = await Promise.all([this.view.refetch(), this.walletQuery.refetch()]);
		return wallet?.data?.wallet ?? null;
	}
}
