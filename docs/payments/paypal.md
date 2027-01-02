---
title: PayPal
description: The gateway for every currency except rupees, its settings, and the PayPal calls the API makes.
status: implemented
audience: [backend, operator]
last_verified: '2026-12-31'
search_keywords: PayPal non-INR international markup invoicing webhook
source_of_truth:
    - packages/core-domain/src/ports/payment-gateway.port.ts
    - packages/adapters-payments/src/paypal
    - packages/contracts/src
    - packages/core-domain/src/ledger/gateway-clearing.ts
    - apps/api/src/config/app-config.ts
    - apps/api/src/fx/fx.controller.ts
    - apps/api/src/shop-checkout/payment-callbacks.controller.ts
    - apps/api/src/shop-checkout/shop-payments.service.ts
    - apps/api/src/disputes
    - docs/business-flows/payment-and-order-lifecycle.md
    - docs/business-flows/wallet-and-disputes.md
    - docs/engineering-live-context/environment-variables.mdx
---

# PayPal

PayPal takes every currency except rupees. A price in another currency is the INR price converted at the active rate and raised by the PayPal mark-up (6% by default, `paypalMarkupPercent`, changed only by the super admin), shipping included; see [Checkout](/business-flows/checkout#currency-and-gateway). Gateway secrets stay on the server.

This page follows the same two-section format as [CCAvenue](/payments/ccavenue#2-endpoints-we-use).

## 1. Company-provided documentation

No PayPal documentation is included. The adapter follows PayPal's Orders v2, Invoicing v2 and webhook verification references.

## 2. Endpoints we use

`PayPalPaymentGateway` in `packages/adapters-payments/src/paypal` implements `PaymentGatewayPort` and `PaymentRequestPort`. Orders, captures and refunds go through `@paypal/paypal-server-sdk` 2.5.0; invoicing, webhook checks and disputes go over REST, because the SDK doesn't cover them.

| Purpose                   | PayPal call                                                                                                  | Used by                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| Start a shop payment      | `createOrder` (intent CAPTURE, our attempt id as request id)                                                 | Pay at the shop checkout; the browser goes to PayPal's page |
| Read and finish a payment | `getOrder`, then `captureOrder` once the buyer approved                                                      | The return page, **Check payment status**, the sweep        |
| Refund                    | `refundCapturedPayment` with our own refund reference, sent as the request id and as the refund's `customId` | Available on the adapter; see the refund rule below         |
| List a payment's refunds  | `getCapturedPayment` (the capture names its order), then `getOrder`                                          | `fetchRefunds`; see below                                   |
| Payment request           | `POST /v2/invoicing/invoices`, then `…/{id}/send`                                                            | **Request online payment** in another currency (admin)      |
| Read or cancel a request  | `GET /v2/invoicing/invoices/{id}`, `POST …/{id}/cancel`                                                      | **Check payment status**, a request replaced or cancelled   |
| Check a webhook           | `POST /v1/notifications/verify-webhook-signature`                                                            | `POST /payments/paypal/webhook`                             |
| Sign in                   | `POST /v1/oauth2/token`                                                                                      | Every call, from a kept token while it lasts                |

- **Sign-in.** The SDK and the REST calls each keep a token of their own in the server copy's memory, through `KeptSignIns` in core-domain. Calls at the same moment share one sign-in. A failed sign-in fails the calls that waited for it and is never kept: the next call signs in again. A call answered 401 signs in again and is made once more. The SDK gets its token from the adapter (`oAuthTokenProvider`), because on its own it would keep a failed one until a restart.
- **When PayPal refuses the keys** (400, 401 or 403 on the sign-in), the API writes one error line in the log naming the settings to check, never their values, and `/health/ready` reports `paypal` as `degraded` until a sign-in works ([Readiness](../backend/readiness-testing-and-observability.md#health-endpoints)).
- **Capture is idempotent** by our attempt id, so the return page, **Check payment status** and the sweep can all finish an approved payment without capturing twice.
- **PayPal's own figures** (gross, fee, net, rupees received and its exchange rate) come from the capture's `seller_receivable_breakdown` and are kept on the payment for the books only. Prices never learn from them.
- **Payment requests** are PayPal invoices, which PayPal emails itself. PayPal sends no SMS and its wording is its own; the order page's **Send as SMS** and **Send as email** send our own messages instead.
- **A webhook only names an attempt.** It is checked over PayPal's own bytes against `PAYPAL_WEBHOOK_ID` and refused when the id is missing; the status enquiry then decides.
- **An order the buyer has not approved** (`CREATED`, `PAYER_ACTION_REQUIRED`) reads as `pending` with `onlyOpened`: they did no more than open the page, so their changed checkout may [take that order's place](/business-flows/checkout#a-changed-checkout-takes-the-first-orders-place).
- **The shop sends the buyer to PayPal's approval page** and takes the payment back on the return page; the storefront loads no PayPal script.
- **Refunds of PayPal payments go to the customer's wallet,** not back through PayPal. The refund voucher or credit note puts the rupee value in the wallet, and gives the 6% mark-up back only when the customer did not choose the return. A cancel before shipping keeps `paypalCancelChargePercent` (6 by default) as "PayPal charges". The rules and routes are in [Customer wallet, refund rules and payment disputes](/business-flows/wallet-and-disputes). When staff refund a customer inside PayPal itself, they record it with `POST /admin/orders/:id/paypal-refunds`.
- **A payment's refunds are read from PayPal itself.** PayPal lists refunds on the order, not the capture, so `fetchRefunds` reads the capture for its order and then the order's refunds, each with our reference as its `customId` (null for a refund made inside PayPal itself). `COMPLETED` reads as completed, `PENDING` as pending, `FAILED` as failed, `CANCELLED` as declined and anything else as under review. An empty list means PayPal holds none; when PayPal can't be asked, or names no order, the call fails instead of answering empty. When PayPal knows no capture by the stored reference, the reference is read as the order's own id.
- **Disputes and reversals.** PayPal's `CUSTOMER.DISPUTE.*` and `PAYMENT.CAPTURE.REVERSED` notices reach the webhook and make a draft dispute for staff to confirm. `DisputeCheck` asks PayPal for the last seven days of disputes every hour and drafts any case a notice missed. Staff record, confirm, discard and close disputes under `apps/api/src/disputes` (`POST /admin/orders/:id/disputes`, `POST /admin/disputes/:id/confirm`, `POST /admin/disputes/:id/discard`, `POST /admin/disputes/:id/close`; `accounts.post`); see the same business-flow page. While a dispute is a draft or open, its order is not checked, invoiced, packed or sent, unless staff let it go on with a reason (`POST /admin/disputes/:id/let-go`, `accounts.post`). Recording a dispute needs the person to work at the order's location, and confirming, discarding or closing one at the dispute's ([the place guard](../backend/security-and-identity.md)).

## Settings

| Name                   | Meaning                                                 |
| ---------------------- | ------------------------------------------------------- |
| `PAYPAL_CLIENT_ID`     | The REST app's client id                                |
| `PAYPAL_CLIENT_SECRET` | The REST app's secret                                   |
| `PAYPAL_ENV`           | `sandbox` (PayPal's test system) or `live` (real money) |
| `PAYPAL_WEBHOOK_ID`    | The webhook's id, for the signature check               |

PayPal is on only when the client id, the secret and `PAYPAL_ENV` are all set and `PAYPAL_ENV` fits where the server runs: `live` only in production (`DEPLOY_ENV=production`), `sandbox` everywhere else. A mismatch fails closed: PayPal stays off, a startup line names the reason (never a value), and nothing is sent to PayPal. With PayPal's keys missing, the shop lists rupees only (`GET /currency`), keeps Pay off for any other currency (`noGateway`, with the checkout's "Online payment isn't open yet" notice), the worklist's Setup to finish tab names it, and the admin can't request a payment in them. The checkout then opens neither currency choice for a shopper billed abroad (before paying, or after the INR gateway refuses a card from abroad): with nothing else to pay in, the shopper pays in rupees or tries another card.

## Bank and clearing

PayPal needs a bank to pay into. **Settings › Online payment gateways** has a **Pays into** setting for each gateway, and PayPal takes new payments only when its keys are set and a bank is chosen (`gatewayReady`). The choice keeps its start day: payouts from that day go to the new account and earlier payouts keep theirs.

Each gateway's money waits in its own clearing ledger, made when its bank is first chosen: **PayPal clearing** (role `gateway_clearing_paypal`), **CCAvenue clearing** (`gateway_clearing_ccavenue`) and **Razorpay clearing** (`gateway_clearing_razorpay`). PayPal's are never mixed with CCAvenue's. Each PayPal payment records what it should bring into a payout, from PayPal's own figures (`seller_receivable_breakdown`), so a payout and its bank line can be checked against it. Three figures are kept, each its own (`expectedSettlement`):

| Figure                                | What it is                                                                                                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The rupees credited (`netPaise`)      | What PayPal credits for the payment                                                                                                                            |
| PayPal's fee (`chargesPaise`)         | PayPal's own fee figure, in rupees at the rate PayPal credited the payment at (the rupees credited ÷ the net it converted). Never below nothing                |
| The exchange result (`exchangePaise`) | What PayPal's rate made of the buyer's money above or below the order's rupee value: credited + fee − the order's rupees. A gain when above, a loss when below |

The rupees credited always equal the order's rupees less the fee plus the exchange result. The fee and the exchange result are never one mixed figure: when PayPal's conversion credits more rupees than the order's value (the 6% markup, or a better rate on the day), the fee is still its fee and the extra is an exchange gain. A capture record with no fee figure cannot be split: a shortfall then reads whole as charges and a credit above the order's value as a gain. The order page shows the expected payout with PayPal's fee and the exchange gain or loss, and the worklist lists gateway payments that are in no payout after 7 days. A payout's posting has no line for an exchange result: on a payout it shows as a difference from what was expected ([Settlements](../accounts/settlements.md)). PayPal refunds and disputes post through PayPal's own clearing ledger once it has a bank.

The routing screen reads and saves through `GET` and `POST /admin/payments/routing` (`setting.index` to read, `setting.edit` to save).

Return to [Payments](/payments).
