---
title: Razorpay
description: The Razorpay slot in the payment settings, and the fact that no Razorpay adapter exists.
status: planned
audience: [backend, operator]
last_verified: '2026-12-23'
search_keywords: Razorpay INR gateway adapter payment port
source_of_truth:
    - packages/core-domain/src/ports/payment-gateway.port.ts
    - packages/core-domain/src/ledger/gateway-clearing.ts
    - packages/contracts/src/fx.ts
    - apps/api/src/fx/payment-routing.service.ts
    - docs/business-flows/payment-and-order-lifecycle.md
---

# Razorpay

Razorpay is one of the two INR gateway ids (`InrGatewayId` is `ccavenue` or `razorpay`). The payment port lets another rupee gateway adapter replace the active one: a new adapter, a dependency-injection binding and configuration, with no change to core or UI code. No adapter exists for Razorpay.

This page follows the same two-section format as [CCAvenue](/payments/ccavenue#2-endpoints-we-use).

## 1. Company-provided documentation

No Razorpay documentation is included.

## 2. Endpoints we use

None. `packages/adapters-payments` holds the CCAvenue and PayPal adapters only. A Razorpay adapter would implement the same `PaymentGatewayPort` calls that the CCAvenue adapter implements, and `decidePaymentResult` would judge its answers unchanged.

## What the code already names

| Place                                   | What it holds for Razorpay                                                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PaymentGatewayId` and `InrGatewayId`   | The `razorpay` id, so the settings can name it.                                                                                                                         |
| `GET /admin/payments/routing`           | `built.razorpay` is `false` and `keysOnServer.razorpay` is `false`; the response also carries its clearing ledger.                                                      |
| `GATEWAY_CLEARING`                      | The ledger **Razorpay clearing** (role `gateway_clearing_razorpay`), made when a bank is first chosen for it.                                                           |
| `paysInto` and `charges` in the routing | A **Pays into** bank list and agreed charges for the `razorpay` id; a charge's GST rate left empty is the rate `RS-HSN-RATES` gives a payment fee on the payment's day. |

## Limitations

- No Razorpay adapter exists, so the gateway cannot take or refund a payment, and choosing it as the active INR gateway is refused (`gateway_not_built`).
- Razorpay is not a value of the shared contract enum `PaymentGateway`, which the stored payment records use.

Return to [Payments](/payments).
