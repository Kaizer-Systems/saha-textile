---
title: Gateway simulator
description: A test-only stand-in for CCAvenue and PayPal on this computer, reached by the API through its address settings, for local, throwaway and end-to-end stacks.
status: implemented
audience: [backend, qa]
last_verified: '2026-12-12'
search_keywords: gateway simulator CCAvenue PayPal test e2e local payment outcome refund payout webhook fault latency
source_of_truth:
    - packages/gateway-simulator
    - packages/adapters-payments/src/ccavenue/ccavenue-config.ts
    - packages/adapters-payments/src/paypal/paypal-config.ts
    - packages/adapters-payments/src/paypal/paypal-rest-orders.ts
    - apps/api/src/infra/payment-gateway-factory.ts
    - apps/api/src/config/app-config.ts
---

# Gateway simulator

`packages/gateway-simulator` plays CCAvenue and PayPal (Orders v2) on this computer, so a local stack, a throwaway audit stack or a Playwright run can take payments, refunds, late answers and payouts without either gateway, and without changing any code. It is a test tool only: no app or package depends on it, so no image or production install holds it (its own test checks this), and it listens only on `127.0.0.1`, `::1` or `localhost`.

The API reaches it through the address settings it already has. Those addresses may name this computer only off a deployment: with `DEPLOY_ENV=local`, or with `DEPLOY_ENV` unset and `NODE_ENV` not `production` (`gatewaysOnThisComputer`, the opposite of `isStrictDeployment`). A development server, staging and production refuse them: CCAvenue stops the boot naming the setting, and PayPal stays off with one startup line.

## Starting it

From the repository root (Node 24 runs the TypeScript directly; there is nothing to build):

```bash
node packages/gateway-simulator/src/cli.ts --port 4734 --api http://localhost:4000
# or
pnpm --filter @saha-textile/gateway-simulator start -- --port 4734 --api http://localhost:4000
```

| Flag        | Meaning                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--port`    | Where it listens (4734).                                                                                                                                           |
| `--host`    | `127.0.0.1` (default), `::1` or `localhost`; anything else is refused.                                                                                             |
| `--api`     | The API's address. The CCAvenue return address, CCAvenue's status notice (`/payments/ccavenue/notify`) and PayPal's webhook (`/payments/paypal/webhook`) go there. |
| `--state`   | A JSON file the payments are kept in between starts; without it everything is in memory.                                                                           |
| `--latency` | Milliseconds added to every gateway answer.                                                                                                                        |

It prints the settings for the API. They are local test values that work only against the simulator:

```bash
CCAVENUE_MERCHANT_ID=100001
CCAVENUE_ACCESS_CODE=LOCALGATEWAYSIMULATOR
CCAVENUE_WORKING_KEY=localgatewaysimulatorworkingkey1
CCAVENUE_RETURN_URL=http://localhost:4000/payments/ccavenue/return
CCAVENUE_BASE_URL=http://127.0.0.1:4734
CCAVENUE_API_URL=http://127.0.0.1:4734
PAYPAL_CLIENT_ID=local-gateway-simulator-client
PAYPAL_CLIENT_SECRET=local-gateway-simulator-secret
PAYPAL_ENV=sandbox
PAYPAL_WEBHOOK_ID=LOCAL-GATEWAY-SIMULATOR-WEBHOOK
PAYPAL_API_BASE=http://127.0.0.1:4734
```

Checkout also needs a bank chosen for each gateway to pay into (Settings › Payment methods), as it does with the real gateways.

From code (a Playwright global set-up, a script):

```ts
import { startGatewaySimulator } from '@saha-textile/gateway-simulator';

const simulator = await startGatewaySimulator({ port: 0, ccavenueNotifyUrl: null });
const settings = simulator.apiSettings('http://localhost:4100/payments/ccavenue/return');
// … start the API with `settings` in its environment, run the tests …
await simulator.close();
```

## What the adapters change, and what they don't

Nothing in the payment flow changes; only where the adapters send their calls.

- **CCAvenue** (`ccavenue-config.ts`): with `loopbackHosts`, `CCAVENUE_BASE_URL`, `CCAVENUE_API_URL` and `CCAVENUE_RETURN_URL` may be `http` or `https` addresses on this computer. The payment form, the encryption, the Status API, refunds and Quick Invoice are the same calls. CCAvenue's short payment-request links are turned into `https` by the adapter, so a Quick Invoice link from the simulator prints as `https://127.0.0.1:…`; pay it through the control route below.
- **PayPal** (`paypal-config.ts`, `paypal-rest-orders.ts`): `PAYPAL_API_BASE` replaces PayPal's sandbox address for a local sandbox. PayPal's server SDK can reach only PayPal's two fixed hosts, so on a local base the adapter makes the same Orders v2 and refund calls over REST (the same JSON, the same request ids); sign-in, webhook checks, disputes and Invoicing v2 were REST already. On PayPal itself the SDK is used as before.

## How a payment ends

Without a plan, the browser lands on a simulator page with one button per ending (stable labels for Playwright: **Pay**, **Fail (declined)**, **Cancel**, **Pending (Awaited)**, **Paid, status not yet known**, **Time out**, **Paid, high fraud risk**, **Close without returning**; for PayPal **Approve**, **Approve (payment held for review)**, **Approve (card declined at capture)**, **Cancel and return**, **Close without returning**).

A plan decides it beforehand, so the page finishes on its own:

```bash
curl -X POST http://127.0.0.1:4734/simulator/plans -H 'content-type: application/json' \
  -d '{"gateway":"ccavenue","outcome":"success","match":"ST-2612-123456"}'
```

`match` is the start of the payment attempt id (an attempt id is the order number and the attempt's number), so a plan can wait for one order; without it the plan is for the next payment.

| CCAvenue outcome | Browser return                  | Status API                           | The API sees                   |
| ---------------- | ------------------------------- | ------------------------------------ | ------------------------------ |
| `success`        | Success                         | Successful                           | authorised                     |
| `failure`        | Failure, "Declined by issuer"   | Unsuccessful                         | failed, with the bank's reason |
| `cancel`         | Aborted (to the cancel address) | Aborted                              | cancelled                      |
| `pending`        | Success                         | Awaited                              | pending until settled          |
| `timeout`        | Timeout                         | Timeout                              | failed                         |
| `fraud`          | Success                         | Successful, fraud rating High        | review                         |
| `noRecord`       | Success                         | no record (HDFC's 5–10 minute delay) | review, until revealed         |
| `abandon`        | no return                       | Initiated                            | pending                        |

Plan options for CCAvenue: `returnDelayMs` (the page waits before sending the browser back), `notifyAfterMs` (CCAvenue's server-to-server status notice arrives on its own after this long: a late callback), `paidMinor` (the gateway reports a different amount than asked), `way` (`upi`, `card`, `netBanking`, `wallet`: how the shopper paid, which sets the expected charges).

PayPal outcomes: `approve` (captured, with PayPal's fee, rupees received and rate), `approvePending` (the capture is held for review), `approveDeclined` (PayPal refuses the capture), `cancel`, `abandon`.

## Control routes

All JSON, under `/simulator` (`GET /simulator` lists them with the API settings):

| Route                                                                                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /simulator/plans`, `DELETE /simulator/plans`                                     | Plan a payment's ending; drop all plans.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /simulator/faults`, `DELETE /simulator/faults`                                   | `{gateway, operation, delayMs?, status?, loseAnswer?, times?}`: a slow answer, an error status, or the work done and the answer lost (HTTP 502). `operation` is a CCAvenue command (`orderStatusTracker`, `refundOrder`, `getRefundDetails`, `generateQuickInvoice`, `invoiceList`, `paymentPage`), a PayPal operation (`token`, `createOrder`, `getOrder`, `captureOrder`, `refund`, `verifyWebhook`, `invoices`, `disputes`) or `*`. `times: 0` keeps it until cleared. A `delayMs` above the adapters' 15-second limit is a time-out. |
| `POST /simulator/settings`                                                             | `{latencyMs?, ccavenueRefundStatus?, rates?}`: a slow line for every call; new CCAvenue refunds as `TS-REFC` (done), `TS-REFA` (pending) or `TS-REFF` (failed); PayPal's rupee rates.                                                                                                                                                                                                                                                                                                                                                    |
| `POST /simulator/ccavenue/orders/:attemptId`                                           | `{status?, reveal?, notify?}`: what the Status API says from now on (a pending payment that clears, a record that appears) and, with `notify`, the status notice sent now.                                                                                                                                                                                                                                                                                                                                                               |
| `POST /simulator/ccavenue/refunds/:reference`                                          | `{status}`: a refund's status changes (`TS-REFC`, `TS-REFA`, `TS-REFF`, `TS-REFD`).                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /simulator/ccavenue/invoices/:id/pay`, `POST /simulator/paypal/invoices/:id/pay` | A payment request is paid (`amount` / `value`, `status` to override). A PayPal invoice is paid in full only, as on PayPal for an invoice that allows no part payment (ours never do), so a smaller `value` is refused (409) unless `status` says how it was recorded (`MARKED_AS_PARTIALLY_PAID`: a part payment entered by hand in PayPal).                                                                                                                                                                                             |
| `POST /simulator/paypal/captures/:captureId`                                           | `{status, webhook?}`: a held capture is finished (`COMPLETED`, `DECLINED`), optionally with its webhook.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /simulator/paypal/webhooks`                                                      | `{eventType, orderId}`: PayPal sends a webhook about an order (for example `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`); it passes the API's signature check.                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /simulator/paypal/disputes`                                                      | `{captureId, value?, reason?, chargeback?, webhook?}`: a dispute or chargeback opens; the scheduled dispute check lists it.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /simulator/payouts`, `GET /simulator/payouts/:gateway.csv`                       | A payout file (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /simulator/state`, `GET /simulator/log`, `POST /simulator/reset`                  | What it holds, the last calls, forget everything.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Refunds follow the gateways' rules: never more than is left to refund, CCAvenue refuses a reused refund reference (51309, which the adapter reads as a duplicate), and PayPal answers a repeated request id with the first refund.

## Payout files

`POST /simulator/payouts` with `{gateway: 'ccavenue' | 'paypal' | 'cod', date, payoutReference?}` answers the payout and its CSV, in the headings the admin's payout import (Accounts › Settlements) guesses on its own:

- **CCAvenue**: every paid payment not in an earlier payout, gross less CCAvenue's charge (2%) and 18% GST on it; `Settlement ID, Settlement Date, Tracking ID, Order No, Gross Amount, Fee, GST, Kept Back`.
- **PayPal**: every completed capture not paid out yet, in rupees at the simulator's rate, less PayPal's fee.
- **COD**: a courier's remittance from the rows given (`rows: [{orderNumber, amountPaise, chargesPaise?}]`); `Remittance ID, Remittance Date, Order No, COD Amount, Charges, GST`.

`keptBack: {reference, paise}` holds money back on one row (a reserve), `short: {reference, paise}` pays one row short, and `again: true` pays out payments already paid (a gateway paying twice). Refunds are not netted from a payout file: the import has no refund line.

## What it cannot show

- **PayPal's server SDK.** On a local base the Orders v2 and refund calls go over REST, not through
  `@paypal/paypal-server-sdk`, whose two hosts are fixed. So anything that lives inside the SDK is not exercised:
  its own sign-in token handling (audit 2 L-12, a failed token fetch kept until a restart), retries and time-outs.
  Re-check those against PayPal's sandbox itself. The adapter's own sign-in (`/v1/oauth2/token`, used for webhooks,
  disputes and invoices) does go through the simulator.
- **The browser's PayPal buttons** (JS SDK) and CCAvenue's real billing page: the simulator's pages are plain HTML.
- **Real response quirks** beyond those the adapters' tests and HDFC's answers record (the 5–10 minute Status delay is
  played by `noRecord`; other timings are whatever a test sets).

## In end-to-end tests

A Playwright run starts the simulator before the API (or in its global set-up), passes `simulator.apiSettings(<API>/payments/ccavenue/return)` into the API's environment, and steers each test with plans and faults. A shop spec then places an order, presses Pay, and either clicks a button on the simulator's page or relies on a plan made before; the API's sweep and return page see the same answers they would see from the gateway. `POST /simulator/reset` between specs keeps them apart.

The throwaway audit stacks used `.claude/fy2526-audit/work/audit2/gateway-sim.mjs` with a preload that redirected every `ccavenue.com` and `paypal.com` call; that preload also dropped the adapters' time-out signal. The simulator replaces both: the adapters' own time-outs now apply.
