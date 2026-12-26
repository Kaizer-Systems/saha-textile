---
title: Masters India provider
description: The provider path for e-invoices and e-way bills through Masters India's plain-JSON API.
status: implemented
audience: [backend, operator]
last_verified: '2026-12-26'
search_keywords: Masters India GSP generateEinvoice cancelEinvoice ewayBillsGenerate updateVehicleNumber ewayBillCancel ewayBillValidityExtend access_token
source_of_truth:
    - packages/adapters-gst-edocs/src/masters-india.ts
    - docs/gst-edocs/overview.md
---

# Masters India provider

Source: docs.mastersindia.co (the plain-JSON "vanila" pages). The provider path suits any volume and is paid.

## Sign-in

POST `{base}/oauth/access_token` with `{username, password, client_id, client_secret, grant_type: "password"}` returns `{access_token, expires_in}`. The token travels in the request body (`access_token`) or the query, not in a header. Payloads are plain JSON over TLS.

The account's token is shared by every API copy (one stored session per base address and user, see [Government APIs](./government-apis.md)) and is signed in again when under a minute of it is left; a sign-in answer with no `expires_in` is taken as lasting an hour. An answer that names the token is retried once with a fresh one, and the refused token is never used again. Settings › Test always signs in afresh, so the keys themselves are checked.

## Answers

`{results: {message, errorMessage, status: "Success" | "Failed" | "No Content", code: 200 | 204, requestId}}`. On success `message` is the answer; on failure the e-invoice calls put the reason in `errorMessage` (for example `2150: Duplicate IRN`) and the e-way bill calls put it in `message`.

## E-invoice

| Call          | Path                             | Notes                                                                                                                                                                                                                                                                                |
| ------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Generate      | POST `/generateEinvoice`         | snake_case body built by `mastersIndiaInvoiceBody` from the INV-01 JSON (`user_gstin`, `transaction_details`, `document_details`, `seller_details`, `buyer_details`, `value_details`, `ewaybill_details`, `item_list`); the answer uses NIC's names (`Irn`, `AckNo`, `SignedQRCode`) |
| Cancel        | POST `/cancelEinvoice`           | `{user_gstin, irn, cancel_reason "1"–"4", cancel_remarks}`                                                                                                                                                                                                                           |
| By document   | GET `/getIrnDetailsByDocDetails` | `user_gstin, document_type, document_number, document_date`                                                                                                                                                                                                                          |
| GSTIN details | GET `/gstinDetails`              | `user_gstin, gstin`                                                                                                                                                                                                                                                                  |

Masters India's plain-JSON documentation lists e-way bill by IRN only as SOAP, so this path makes the e-way bill together with the e-invoice (`ewaybill_details`). The e-invoice an order sends carries no transport details, so it has no `ewaybill_details` and the order's e-way bill is made [by hand](./overview.md#five-paths-one-set-of-buttons).

## E-way bill

| Call     | Path                                                             |
| -------- | ---------------------------------------------------------------- |
| Generate | POST `/ewayBillsGenerate` (body from `mastersIndiaEWayBillBody`) |
| Part B   | POST `/updateVehicleNumber`                                      |
| Cancel   | POST `/ewayBillCancel`                                           |
| Extend   | POST `/ewayBillValidityExtend`                                   |

Masters India's pages publish no separate sandbox and production addresses, so the base address is a setting. Some field values (state codes or names, reason texts) are not fixed by those pages; the path's Test and a sandbox generate confirm them before it is switched on.
