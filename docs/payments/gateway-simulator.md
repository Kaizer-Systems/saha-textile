---
title: Gateway simulator
description: A test-only stand-in for CCAvenue, PayPal and the Contact Us mailbox's Gmail on the local machine. The API keeps its real gateway settings; a test-only redirect and browser routing bring the gateways' hosts to the simulator.
status: implemented
audience: [backend, qa]
last_verified: '2027-01-02'
search_keywords: gateway simulator CCAvenue PayPal Gmail mailbox Contact Us test e2e local payment outcome refund payout webhook fault latency redirect preload playwright e-cheque quick invoice
source_of_truth:
    - packages/gateway-simulator
    - packages/gateway-simulator/src/redirect.ts
    - packages/gateway-simulator/src/preload.ts
    - packages/gateway-simulator/src/gateway-hosts.ts
    - e2e/stack/run.mjs
---

# Gateway simulator

`packages/gateway-simulator` plays CCAvenue and PayPal (Orders v2, Invoicing v2) on the local machine, so a local stack or a Playwright run can take payments, refunds, late answers and payouts without either gateway. It is a test tool only: no app or package depends on it, no Dockerfile, compose file or deploy script names it, and nothing in the API's build refers to it (`test/never-ships.test.ts` checks all three). It listens only on `127.0.0.1`, `::1` or `localhost`.

The API and the payment adapters know nothing about it. The API runs with the gateways' own test settings (CCAvenue's `test.` and `apitest.ccavenue.com`, PayPal's sandbox), so the code a test runs is the code a server runs, PayPal's server SDK included. Two test-only pieces of the simulator package bring those hosts here:

- **The redirect** (`src/redirect.ts`, loaded by `src/preload.ts`): inside the API's process, every connection to a PayPal, CCAvenue, Gmail (`gmail.googleapis.com`) or Google token (`oauth2.googleapis.com`) host goes to the simulator.
- **The browser routing** (`routeGatewaysToSimulator` in `src/gateway-hosts.ts`): in a Playwright browser, CCAvenue's billing page and PayPal's payer pages are answered by the simulator.

## Starting it

From the repository root (Node 24 runs the TypeScript directly; there is nothing to build):

```bash
node packages/gateway-simulator/src/cli.ts --port 4736 --api http://localhost:4815
# or
pnpm --filter @saha-textile/gateway-simulator start -- --port 4736 --api http://localhost:4815
```

| Flag           | Meaning                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `--port`       | Where it listens (4734 by default; pick another when a local stack already holds it).                                                       |
| `--host`       | `127.0.0.1` (default), `::1` or `localhost`; anything else is refused.                                                                      |
| `--api`        | The API's own address. CCAvenue's status notice (`/payments/ccavenue/notify`) and PayPal's webhook (`/payments/paypal/webhook`) go there.   |
| `--return-url` | The CCAvenue return address the API registers (https). Default: the API's host on https, `https://localhost:4815/payments/ccavenue/return`. |
| `--state`      | A JSON file the payments are kept in between starts; without it everything is in memory.                                                    |
| `--latency`    | Milliseconds added to every gateway answer.                                                                                                 |

It prints how to start the API: the redirect to load, and the gateway settings (the gateways' test hosts, with local test keys that work only against the simulator):

```bash
NODE_OPTIONS=--import=file:///…/packages/gateway-simulator/src/preload.ts?to=http%3A%2F%2F127.0.0.1%3A4736
CCAVENUE_MERCHANT_ID=100001
CCAVENUE_ACCESS_CODE=LOCALGATEWAYSIMULATOR
CCAVENUE_WORKING_KEY=localgatewaysimulatorworkingkey1
CCAVENUE_RETURN_URL=https://localhost:4815/payments/ccavenue/return
CCAVENUE_BASE_URL=https://test.ccavenue.com
CCAVENUE_API_URL=https://apitest.ccavenue.com
PAYPAL_CLIENT_ID=local-gateway-simulator-client
PAYPAL_CLIENT_SECRET=local-gateway-simulator-secret
PAYPAL_ENV=sandbox
PAYPAL_WEBHOOK_ID=LOCAL-GATEWAY-SIMULATOR-WEBHOOK
```

Checkout also needs a bank chosen for each gateway to pay into (Settings › Online payment gateways), as it does with the real gateways.

From code (a Playwright global set-up, a script):

```ts
import { startGatewaySimulator } from '@saha-textile/gateway-simulator';

const simulator = await startGatewaySimulator({ port: 0, ccavenueNotifyUrl: null });
const env = {
	...process.env,
	...simulator.apiSettings('https://localhost:4100/payments/ccavenue/return'),
	NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} ${simulator.preload}`,
};
// … start the API with `env`, run the tests …
await simulator.close();
```

## Starting the API with the redirect

Only a local or test start script loads the redirect, with Node's `--import` (or the same option in `NODE_OPTIONS`, beside any options already there):

```bash
node --import "file:///…/packages/gateway-simulator/src/preload.ts?to=http://127.0.0.1:4736" dist/main.js
```

- The address after `to=` is the simulator's; without it the default `http://127.0.0.1:4734` is used. It must be plain http on the local machine.
- The first line the API prints is `Gateway redirect (test only): PayPal, CCAvenue and Gmail hosts go to the simulator at …`.
- It refuses to start on a deployment (`DEPLOY_ENV` other than `local`), as a second guard: no image holds the package, and the API's production start is `node dist/main.js` with no preload.
- Other preloads (a test stack's clock and storage stand-ins, `--require`) load beside it.

What it changes inside that process, and nothing else (a gateway host below is any of the hosts named above, Gmail's and Google's token host included):

- **Node's `http` and `https` agents** (PayPal's server SDK talks through axios on them): a connection to a gateway host is a plain TCP connection to the simulator. The request is unchanged, its `Host` header, headers, body and time-outs included; only the TLS layer is left out, and only here.
- **`fetch`** (the adapters' own REST calls, CCAvenue's merchant API, Gmail): a gateway host's URL is fetched from the simulator at the same path, with the same method, headers, body, time-out signal and redirect rule; the gateway's host travels in `x-forwarded-host`.

The simulator answers on the gateways' terms: links it hands out to a call that came through the redirect are on the gateways' own hosts (PayPal's payer page `https://www.sandbox.paypal.com/checkoutnow?token=…`, CCAvenue's payment-request link on `https://test.ccavenue.com`), as the gateways give them. A call made to the simulator's own address gets links on that address.

## The browser: routing in Playwright

The shop sends the browser to CCAvenue's billing page and to PayPal's payer page at their real addresses. A Playwright test routes them to the simulator on the browser context, before the shop sends the browser there:

```ts
import { routeGatewaysToSimulator } from '../packages/gateway-simulator/src/gateway-hosts';

await routeGatewaysToSimulator(context, { simulator: 'http://127.0.0.1:4736' });
```

- Every PayPal and CCAvenue address is answered by the simulator at the same path; a redirect it gives (PayPal sending the payer back to the shop) reaches the browser as it is.
- The simulator's CCAvenue page posts the browser back to the API's https return address. An API that serves https (the e2e stack's `https://localhost:4000`) needs nothing more. An API on plain http is reached through `origins`: `{ 'https://localhost:4815': 'http://localhost:4815' }`.
- Playwright routes only the first request of a redirect chain, so a redirect from a routed page must land on a real server: the shop, as it does after PayPal's approval and after the API's return page.
- `src/gateway-hosts.ts` imports nothing of its own, so a spec imports it as it is.

## How a payment ends

Without a plan, the browser lands on the simulator's page (at CCAvenue's billing address or PayPal's payer address, routed to the simulator) with one button per ending (stable labels for Playwright, written here exactly as the buttons read: `Pay`, `Fail (declined)`, `Cancel`, `Pending (Awaited)`, `Paid, status not yet known`, `Time out`, `Paid, high fraud risk`, `Close without returning`; for PayPal `Approve`, `Approve (payment held for review)`, `Approve (card declined at capture)`, `Cancel and return`, `Close without returning`).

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

## Payment requests after the shop is done with them

The simulator plays two states of a payment request that only the gateway's side can produce:

- **A CCAvenue Quick Invoice paid after the shop cancelled or ended its request.** CCAvenue has no call to cancel a Quick Invoice, so the adapter's cancel tells CCAvenue nothing and the link stays payable until CCAvenue's own validity ends (`valid_for` / `valid_type` when it was made, kept as `validUntil`). `POST /simulator/ccavenue/invoices/:id/pay` with `at` (a date and time) pays it at that moment: accepted until its validity ends, then refused (410), as the payer's page says too.
- **A PayPal invoice paid by e-cheque.** `POST /simulator/paypal/invoices/:id/pay` with `pending: {days, then?, listed?}` records a payment that stays PENDING for `days` (counted from `at`, or now), then turns COMPLETED (`then` default) or FAILED. While it is pending the invoice's status is `PAYMENT_PENDING`; once it clears the invoice is `PAID` (or `PARTIALLY_PAID`), and a bounced e-cheque leaves it `SENT`, payable again. It clears when the invoice is read after its day (a test moves the simulator's clock, or uses `at`), or at once with `POST /simulator/paypal/invoices/:id/clear` (`status` to override how).

PayPal's Invoicing v2 reference gives a payment on an invoice no status of its own (`payment_detail`: type, payment id, date, method, note, amount) and does not say whether a pending payment is listed among the invoice's payments; the invoice's status `PAYMENT_PENDING` ("the invoicer is yet to receive the payment") is the documented sign. So `listed` (default `true`) plays the harder case: the pending payment is listed, and only the status says the money has not arrived. `listed: false` plays the other. The reference leaves open which of the two PayPal does; only PayPal's sandbox can show it.

A request whose answer was lost can be looked up by its number: CCAvenue's `invoiceList` with `invoice_no`, and PayPal's invoice search (`POST /v2/invoicing/search-invoices`) by the invoice's `reference`. Plan the lost answer with the fault `loseAnswer` on `generateQuickInvoice` or `invoices`.

## Control routes

All JSON, under `/simulator` (`GET /simulator` lists them with the API settings and the preload option):

| Route                                                                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /simulator/plans`, `DELETE /simulator/plans`                    | Plan a payment's ending; drop all plans.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /simulator/faults`, `DELETE /simulator/faults`                  | `{gateway, operation, delayMs?, status?, loseAnswer?, times?, client?}`: a slow answer, an error status, or the work done and the answer lost (HTTP 502). `operation` is a CCAvenue command (`orderStatusTracker`, `refundOrder`, `getRefundDetails`, `generateQuickInvoice`, `invoiceList`, `paymentPage`), a PayPal operation (`token`, `createOrder`, `getOrder`, `captureOrder`, `refund`, `verifyWebhook`, `invoices`, `disputes`), a Gmail operation (`token`, `revoke`, `profile`, `sendAs`, `importMessage`, `findMessage`) or `*`. `client` limits it to PayPal's server SDK (`sdk`, known by its user agent) or every other caller (`rest`). `times: 0` keeps it until cleared. A `delayMs` above the caller's time-out is a hang. |
| `POST /simulator/settings`                                            | `{latencyMs?, ccavenueRefundStatus?, rates?}`: a slow line for every call; new CCAvenue refunds as `TS-REFC` (done), `TS-REFA` (pending) or `TS-REFF` (failed); PayPal's rupee rates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /simulator/ccavenue/orders/:attemptId`                          | `{status?, reveal?, notify?}`: what the Status API says from now on (a pending payment that clears, a record that appears) and, with `notify`, the status notice sent now.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /simulator/ccavenue/refunds/:reference`                         | `{status}`: a refund's status changes (`TS-REFC`, `TS-REFA`, `TS-REFF`, `TS-REFD`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /simulator/ccavenue/invoices/:id/pay`                           | `{amount?, status?, at?}`: a Quick Invoice is paid, now or at `at`; refused (410) once its own validity ended.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /simulator/paypal/invoices/:id/pay`                             | `{value?, status?, at?, pending?}`: a PayPal invoice is paid in full only, as on PayPal for an invoice that allows no part payment (ours never do), so a smaller `value` is refused (409) unless `status` says how it was recorded (`MARKED_AS_PARTIALLY_PAID`: a part payment entered by hand in PayPal). `pending` makes it an e-cheque (above).                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /simulator/paypal/invoices/:id/clear`                           | `{status?}`: the invoice's pending payments clear now.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /simulator/paypal/captures/:captureId`                          | `{status, webhook?}`: a held capture is finished (`COMPLETED`, `DECLINED`), optionally with its webhook.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /simulator/paypal/webhooks`                                     | `{eventType, orderId}`: PayPal sends a webhook about an order (for example `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`); it passes the API's signature check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /simulator/paypal/disputes`                                     | `{captureId, value?, reason?, chargeback?, webhook?}`: a dispute or chargeback opens on a capture, or on the payment of a payment request by its reference; the scheduled dispute check lists it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /simulator/payouts`, `GET /simulator/payouts/:gateway.csv`      | A payout file (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /simulator/state`, `GET /simulator/log`, `POST /simulator/reset` | What it holds, the last calls (each PayPal API call with its `client`: `sdk` or `rest`), forget everything.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Refunds follow the gateways' rules: never more than is left to refund, CCAvenue refuses a reused refund reference (51309, which the adapter reads as a duplicate), and PayPal answers a repeated request id with the first refund.

## Payout files

`POST /simulator/payouts` with `{gateway: 'ccavenue' | 'paypal' | 'cod', date?, payoutReference?}` (today in India without a `date`) answers the payout and its CSV, in the headings the admin's payout import (Accounts › Settlements) guesses on its own:

- **CCAvenue**: every paid payment not in an earlier payout, gross less CCAvenue's charge (2%) and 18% GST on it; `Settlement ID, Settlement Date, Tracking ID, Order No, Gross Amount, Fee, GST, Kept Back`.
- **PayPal**: every completed capture not paid out yet, in rupees at the simulator's rate, less PayPal's fee.
- **COD**: a courier's remittance from the rows given (`rows: [{orderNumber, amountPaise, chargesPaise?}]`); `Remittance ID, Remittance Date, Order No, COD Amount, Charges, GST`.

`keptBack: {reference, paise}` holds money back on one row (a reserve), `short: {reference, paise}` pays one row short, and `again: true` pays out payments already paid (a gateway paying twice). Refunds are not netted from a payout file: the import has no refund line.

## PayPal's server SDK

PayPal's orders, captures and refunds go through `@paypal/paypal-server-sdk`, which signs in on its own; webhook checks, disputes and invoices use the adapter's own sign-in. Both reach the simulator, and its log names which (`client`). A fault with `client: 'sdk'` on `token` fails or hangs the SDK's own sign-in only.

The SDK on its own keeps a refused sign-in and fails every later call without asking PayPal again. The adapter hands it every token instead, and `test/paypal-sdk.test.ts` proves the result: after one failed sign-in the next payment signs in again and works without a restart, payments at the same moment share one sign-in, and a token PayPal ends early is replaced. Run it before changing the SDK's version.

## The Contact Us mailbox (Gmail)

For the race between two API copies' Contact Us rounds (`e2e/two-copies/contact-message-rounds.race.spec.ts`), `src/gmail.ts` answers the few Google calls that round makes: the token and revoke endpoints, the mailbox's profile and aliases, `messages.import`, and the search by Message-ID. Any other Gmail call is answered 404.

- `mailSettingsFor(apiOrigin, adminOrigin)` gives the API's `GOOGLE_MAIL_*`, `MAILBOX_TOKEN_KEY`, `MAILBOX_DOMAIN` (`saha-textile.test`), `ADMIN_APP_URL`, and the Contact Us key with its address `wecare@saha-textile.test`: local test values that open nothing at Google. The key is made anew at each call.
- The Contact Us key's sign-in is believed by what it asks for (the right `gmail.insert` and a mailbox), not by its signature. Its token places mail and is refused everything else, as at Google.
- A mailbox is connected through the API's own routes: `POST /admin/mailboxes/connect`, then `GET /admin/mailboxes/oauth/callback` with the mailbox's address as the `code`.
- It places a message every time it is asked, as Gmail does, so `mail` in `GET /simulator/state` holds one row for each import.
- Faults take the gateway `gmail` and the operations `token`, `revoke`, `profile`, `sendAs`, `importMessage` and `findMessage`.

## What it cannot show

- **The browser's PayPal buttons** (JS SDK) and CCAvenue's real billing page: the simulator's pages are plain HTML with one button per ending.
- **TLS to the gateways**: the redirect leaves it out, so certificate and TLS problems are not exercised.
- **Real response quirks** beyond those the adapters' tests and HDFC's answers record (the 5–10 minute Status delay is played by `noRecord`; other timings are whatever a test sets), and PayPal's undocumented listing of a pending e-cheque (above).

## In end-to-end tests and local stacks

- **`pnpm e2e:stack`** (`e2e/stack/run.mjs`): after the whole suite, a gateway round restarts the API on the gateways' test settings with the redirect to a simulator on 4736 (`E2E_GATEWAY_SIMULATOR_PORT` names another port) and runs the specs that pay at a gateway (`GATEWAY_SPECS`: `e2e/gift-cards.admin.spec.ts` and `e2e/pay-at-gateway.admin.spec.ts`) with `E2E_GATEWAY_SIMULATOR_URL`. Every other spec keeps a stack with no gateway keys. A named run has the round when it names one of those specs. With `--two-copies`, the races between the API copies run on the simulator as well. The simulator's own mailbox settings come with it (`mailSettingsFor`); before that the stack empties `GOOGLE_CONTACT_MAIL_KEY` and `CONTACT_MAIL_ADDRESS`, so no run adds mail to the shop's real Inbox.
- **A spec that pays**: route the shopper's browser context with `routeGatewaysToSimulator` before Pay (`shopperBrowser` in `e2e/test-gateway.ts` does it), then press the simulator's button or plan the ending first. `POST /simulator/reset` between specs keeps them apart.
- **A stack started by hand**: start the simulator on a free port with `--api` naming the stack's API. When the stack runs under a clock preload and payment requests run over days, load the same preload into the simulator, so its days match the API's: `node --require <clock-preload> packages/gateway-simulator/src/cli.ts …`. Start the API with the printed settings and `--import` of the preload beside its other preloads, and route each browser context in Playwright, with `origins` when the API is plain http. Payout files come from the payout route.
