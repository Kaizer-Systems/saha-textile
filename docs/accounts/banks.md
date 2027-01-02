---
title: Bank accounts
description: Current, savings, cash credit, overdraft and fixed deposit accounts as ledgers with the bank's details, the opening balance posted on its day, the number shown whole only to those who manage accounts, and statements imported line by line.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-31'
search_keywords: fee invoice MDR card type rupay terminal rent provider state igst store filter credit card bank account ifsc current savings cash credit overdraft fixed deposit opening balance cheque book upi ledger masked number statement import csv layout columns bank lines reconcile matching rules suggested match accept link bank charges interest draft entry confirm edit before confirming split line reversed entry history
source_of_truth:
    - packages/contracts/src/bank.ts
    - packages/contracts/src/bank-statement.ts
    - packages/core-domain/src/bank/bank-rules.ts
    - packages/core-domain/src/bank/statement-rules.ts
    - packages/core-domain/src/bank/reconcile-rules.ts
    - packages/contracts/src/bank-reconcile.ts
    - packages/adapters-db-mongo/src/repositories/bank.repository.ts
    - apps/api/src/banks
    - apps/admin/src/app/features/accounts/banks
---

# Bank accounts

Accounts › Bank accounts lists every account with its kind, masked number, balance in the books (Dr or Cr) and what lands there from Where money lands; chips All, Current, Cash credit or overdraft, Deposits. A company credit card counts under Cash credit or overdraft. The list holds the accounts used at the locations the person may see; an account linked to no location belongs to the whole company and shows to anyone with a location.

## Adding and changing

| Field           | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IFSC            | Checked for its shape; the first four letters fill the bank from the app's own list of banks (no outside lookup). Anything else is typed.                                                                                                                                                                                                                                                                                                                                                                 |
| Kind            | Current, savings or fixed deposit go under Bank accounts; a cash credit, overdraft or credit card under the bank overdraft group (Loans), with its limit, because what is spent on it is owed until paid off. A fixed deposit keeps its rate and maturity.                                                                                                                                                                                                                                                |
| Number          | Kept whole; shown whole only with `accounts.edit`, otherwise `•••• 4821`. One account per IFSC and number.                                                                                                                                                                                                                                                                                                                                                                                                |
| Opening balance | Money in the account on its day, which is never after today (negative when overdrawn or borrowed). Posted when the account is added as an opening voucher against Opening balance difference, at the account's location or the default stock location. Never changed afterwards: correct it with a journal. Once the first year of the books is closed, none dated before the books goes in (`opening_year_closed`): the account is added with no opening balance, or with one on a day inside the books. |
| Also            | Short name (the ledger's name), location, cheque book range, the UPI IDs that pay into it.                                                                                                                                                                                                                                                                                                                                                                                                                |

A new account's ledger is made before the account and its opening entry, which are saved together or not at all. A save refused at its end leaves the ledger in the chart with nothing on it, and the next save under the same short name uses it; one that has entries, belongs to another account or is switched off is never taken over. Changing an account renames its ledger and moves it between the two groups when the kind changes, unless somebody saved the account since it was opened: then the change is refused and the ledger stays as it is. Interest received and Opening balance difference come from version 5 of the shared chart. The limit and the opening balance take at most two decimals; a third is refused.

**Transfer** on a row of the list moves money between two of the business's accounts (`POST /admin/accounts/banks/transfer`, `accounts.edit`): from, to, amount, date ([up to today](./general-ledger.md#the-days-a-person-gives-the-books)), reference and note post one contra (source `bankTransfer`) at the paying account's location, else the receiving account's, else the default stock location. The pop-up makes a key when it opens (`requestKey`) and sends it with every press, so a double press, or a retry after an answer that never came, moves the money once and is answered with the first one's voucher; the same key with another amount, account, day or reference is refused with the voucher already booked (`409 bank_transfer_already_booked`). Money that moved in a month shut for the bank keeps its day and is [offered the first open day](./periods-and-locks.md#who-accepts-the-first-open-day) for its entry. Refused: `bank_transfer_same_account`, `bank_account_off`, `books_need_a_location`. A location's form sets the accounts used there with `PUT /admin/accounts/banks/location/:locationId` (`{ ticked, unticked }`, `accounts.edit`): only the ticks the person changed, so an account somebody else linked meanwhile stays as they left it (`location_unknown`, `bank_account_not_found`). Each account turned is saved with its line in the edit log (`bank.account.locations`, the locations before and after).

## The account's page

Two tabs. **Bank lines (imported)** lists the statement lines with chips by status (To match, Suggested, Matched, Rejected) and the accounts period presets (this quarter first), 50 a page. **Details** shows the account's fields. Statement opens the account's ledger; Import a statement and Change the account need `accounts.edit`.

## Importing a statement

1. **Import a bank statement**: into which account, the file, and the bank's saved layout or "New layout: match the columns". The file is read in the browser with the purchases CSV reader (`parseCsv`); an Excel file is saved as CSV first.
2. **Match the columns**, once per layout: rows to skip at the top, the date format (`DD/MM/YY`, `DD/MM/YYYY`, `DD-MM-YYYY`, `YYYY-MM-DD`, `DD MMM YYYY`), separate withdrawal and deposit columns or one amount with Dr/Cr, and what each column is. A new file starts from a guess: the first row naming a date is the heading, and the bank's own headings (Narration, Chq./Ref.No., Value Dt, Withdrawal Amt., Closing Balance) name the columns. Next saves the layout (`bank_layout_incomplete` without a date, a description and the money columns), with what changed in the edit log (`bank.layout.save`).
3. **Check the lines before saving**: the lines as the layout reads them; a click on a line opens its cells for correction. Rows that aren't lines (headings, totals, blanks) are named by row and left out. Lines the account already holds show "Already imported: skipped". The statement's opening and closing come from its balance column (oldest line first, whichever way the bank sorts) and can be typed. Save the lines waits until opening plus the lines equals the closing; the server checks it again (`statement_totals_differ:<paise>`), refuses a statement with a line dated after today (`date_after_today`), and keeps each line once by its key (date, money, and the whole reference or else the whole description; core `newLineKeys`). Two identical lines in one file (two ATM withdrawals of ₹500 on a day) are both kept: the second and later repeats get a numbered key (`…|#2`), so the same file imported again, or a later file holding the same day, still finds every line it already has, and only lines held from an earlier import are skipped.

The read file lives only in the browser (`StatementImportState`) until Save; a reload asks for the file again.

### Limitations

- There is no Excel reader: save an Excel statement as CSV first.
- PDF statements can't be imported; there is no text recognition.

## Reconciling

Reconcile (from the account's page, `/accounts/banks/:id/reconcile`) shows the period's lines in three chips: Suggested, Not matched, Accepted. Each suggestion is a draft the app works out afresh on every look (`suggestMatch`); nothing is written until a person decides.

| Rule (in order)                              | Then                                           | Shows                          |
| -------------------------------------------- | ---------------------------------------------- | ------------------------------ |
| A gateway payout reference the books hold    | Match that entry                               | Sure                           |
| A UPI or bank reference the books hold       | Match that entry                               | Sure (unsure if two entries)   |
| Same amount, within 3 days, the party's name | Suggest the nearest entry                      | Sure if one; unsure if several |
| Words "SMS ALERT" or "CHG" on money out      | A bank-charge payment, the law's GST taken out | Draft                          |
| Words "INT CR" on money in                   | Interest received                              | Draft                          |
| Anything else                                | Left for a person                              | Not matched                    |

The built-in bank-charge rule has no rate of its own: each line takes the rate RS-HSN-RATES gives a bank's charges (SAC heading 9971, `BANK_CHARGE_SAC`) on the line's own day, and the rules page shows today's (`lawGstPercent`, `ReconcileService.rulesShown`): in the rule's words, and in grey in the form's empty GST box, which keeps the rule on the law's rate; with no entry in force the charge is made without GST. A rate a person sets on a rule stands, and must be one RS-GST puts in force on the day the rule is saved, and again on the line's own day when the line is accepted; otherwise `gst_rate_not_in_force` names the rates that work that day.

- **Entries offered** are the account's ledger lines 7 days either side of the period, one per voucher, netted to money in or out, never one already held by an accepted line. References come from the voucher's source (an order payment's reference). Payout references come from the imported [settlements](#settlements): a payout's UTR is on its voucher.
- **Salaries**: SALARIES, SALARY and WAGES count as one word in the rule of amount, days and name, so a line with any of them finds the entry "Salaries paid for 2027-02". A person accepts it like any other suggestion.
- **Accept** makes a suggestion of entries the line's match. An entry the app would make is a draft and Accept refuses it (`bank_line_draft_needs_confirm`). **Accept all sure matches** takes every sure entry suggestion of the period and never a draft.
- **Draft entries.** Every entry a rule suggests (bank charges, interest, counter UPI money, money paid to a gateway), and the bank-charges part of a split line, shows its lines under its row before anything is posted: each line's ledger, location, debit and credit, the total, what the line is matched to once confirmed and, for bank charges, the day whose rate the GST in it takes. The entry's own lines come first, the bank's line last, all at the account's location (else the default stock location; a counter UPI payment's clearing line at the store that took it). The Location column is hidden when the company has one active location (`ReconcileView.showLocation`); each line is tagged with its location in the one ledger, as everywhere in the books.
- **Confirm** (the row's tick, or Confirm under the draft; anyone with `accounts.post`) posts the draft as shown (`LedgerService.post`, kind payment or receipt, key `bankLine:<id>`, source `bankLine`) and matches the line to it, in one transaction. **Edit before confirming** opens the draft in the New voucher lines: any ledger open to hand entries (and the ones the draft already had, such as input GST), any split, lines added or taken out, a narration. Confirm posts the lines as left there; the bank's ledger must still take the line's amount the same way (`bank_draft_bank_amount_differs`), a ledger closed to hand entries only where the draft had it (`voucher_problem:ledger_not_by_hand`), and each location one the person works at (`location_out_of_scope`). Drafts can be ticked and confirmed together (Confirm ticked drafts), each as drafted. An entry made for a line that still stands is never made twice (`bank_draft_already_posted:<number>`: link the line to it); once that entry was reversed, Confirm makes a fresh one under the next key (`bankLine:<id>:1`, …).
- **A line larger than the entry it pays**: when no entry matches the amount, an entry the reference or amount-and-party rules find for less than the line (and more than half of it) is suggested with a bank-charges draft for the rest, only when the line's first words to match a rule are a bank-charge rule's (`split:<rule>:<word>`). A ₹105 line "…/CHG INCL" becomes the ₹100 refund it pays plus a ₹5 bank-charges draft with ₹0.76 GST in it (at the rate RS-HSN-RATES gives SAC 9971 on the line's day); Confirm matches the line to both. Without such words the line is left in Not matched for a person to split (Make an entry for the rest, then Link both). The same money as two lines (₹100 and ₹5 "CHG") is a sure match and a bank-charges draft. In the reconciliation statement a split line counts as money out, not as a bank charge.
- **A reversed entry**: when a voucher a line is matched to is reversed, by any route that reverses through the ledger (Vouchers › Reverse, a reversal date, the books import, the year close), the line goes back to Not matched in the reversal's own transaction, with a note naming the entry and the day of its reversal, such as "Was matched to JV/26-27/000016; its entry was reversed on 15 May 2026" (`BankLine.note`, cleared on the next match) and `bank.line.released` in the edit log. The line's other entries stay in the books.
- **Two people at once.** The step that decides on a line reads the line again and takes the entries it is matched to (`claimForBankLine`), so the first decision stands and the later one is refused with nothing posted: the line is already matched (`bank_line_already_matched`) or taken out (`bank_line_not_found`), an entry went to another line (`bank_link_entry_taken`), or an entry was edited since it was picked (`bank_entry_changed`). **Accept all sure matches** and **Confirm ticked drafts** leave such a line as it is, do the others and count only what they did.
- **Turn down** records the suggestion's entry or rule in the line's `rejectedKeys`, so it is never offered to that line again.
- **Link elsewhere** on an unsure suggestion turns it down in the same step that links the line (`instead`, the period it is shown for), so closing the pop-up, or a link that is refused, leaves the suggestion as it was; a line linked to the suggested entry itself turns nothing down. Find what it pays searches the account's entries of the last 180 days not matched, by words, number or amount, and one or several can be picked when they come to the line's amount (`bank_link_amount_differs:<paise>` otherwise).
- **Make an entry** (+) on a line with no match opens New voucher filled in from the line: a receipt for money in or a payment for money out, on its day, with the amount on the bank's ledger and its words; the other side is picked there, and the entry is then suggested or linked.
- **Break the match** frees an accepted line; an entry a rule made stays in the books until reversed in Vouchers.
- Every decision is in the edit log (`bank.line.accept`, `bank.line.reject`, `bank.line.unmatch`, `bank.line.released`, `bank.rule.save`). A confirmed draft's steps go into its entry's history (`entityType: 'journalVoucher'`, `entityId`: the voucher's id), one millisecond apart: `voucher.drafted` (by the app: the bank line, the rule, the lines as drafted, the entries the line also pays), `voucher.draft_edited` (by the person, only when something changed: each field from what to what, lines numbered from 1) and `voucher.confirmed` (the number posted and everything the line is matched to).

Matching rules (`/accounts/banks/matching-rules`) lists the rules in order with a switch each. The app's own rules can be switched off and their words and GST rate changed, not removed; Add rule adds words that make a bank-charge entry, interest, or leave the line for a person, optionally only on money coming in. A change or a switch names the rule as the page shows it (`expectedUpdatedAt`), and one that somebody else changed meanwhile is refused ([A save that writes over a record](../backend/adds-once.md)).

## Bank reconciliation statement

The reconciliation statement (`/accounts/banks/:id/brs`, from Reconcile) goes, as at a chosen day up to today, from the balance in the books to the balance on the bank's statement. Reconciling starts at the account's first imported line; the steps are, each listing its items:

| Step                                                                 | Items                                                                                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Add: payments and cheques we issued that the bank hasn't cleared     | Entries on the account's ledger paying out, not held by a line accepted by that day                                      |
| Less: entered by us, still to reach the bank                         | Entries paying in, not held by an accepted line                                                                          |
| Add or less: in or out of the bank, still to be entered in our books | Statement lines to the day not accepted, money in and money out                                                          |
| Less: bank charges still to be entered                               | Lines the bank-charges rule would make an entry for (a split line counts as money out)                                   |
| Difference already there when the statements start                   | The first import's opening less the books before its first day (the account's opening voucher counts as the books' side) |

The result is checked against the statements' own balance (the first import's opening plus every line to the day): a tick when they agree, otherwise the difference to look into. Every line counts, however many the account has: the database adds up the lines to the day and names the entries the accepted ones hold (`statementTo`), and only the lines still to match are read one by one. Reconcile reads every line of the period chosen in the same way. PDF prints the page through the browser. `GET /admin/accounts/banks/:id/brs?asAt=` (`accounts.index`).

## API

`GET /admin/accounts/banks` (`accounts.index` or `setting.index`), `GET /admin/accounts/banks/:id`, `GET /admin/accounts/banks/ifsc?code=` (`accounts.index`); `POST /admin/accounts/banks`, `PUT /admin/accounts/banks/:id` (`accounts.edit`). Collection `bankAccounts` (unique ledger, unique IFSC and number).

The list answers by what the person may see. With `accounts.index` each account comes with its details, its balance in the books, its last statement day and the lines left to match. With `setting.index` alone, as Settings › Payment gateways, Payment methods and a location's form read it to choose an account, each comes as its `id`, `shortName`, `active` and `locationIds` only (`BankAccountChoices`): no number, IFSC, limit, balance or statement figure.

Every route that names an account is judged by the account's own locations through [the place guard](../backend/security-and-identity.md): reading needs a location the person may see, any change one they work at (`403 location_out_of_scope` at a Can only look location; outside their reach the account answers as not found). A transfer needs both accounts, and a new account or a location link the locations it names. The layouts and matching rules are settings of the whole company.

| Route                                                     | Permission       | Does                                                                                |
| --------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------- |
| `GET /admin/accounts/banks/layouts`                       | `accounts.index` | The saved layouts                                                                   |
| `PUT /admin/accounts/banks/layouts`                       | `accounts.edit`  | Save a layout (new when `id` is null; an older copy of a changed one is refused)    |
| `POST /admin/accounts/banks/:id/lines/preview`            | `accounts.edit`  | The rows read by a layout, each marked when already held                            |
| `POST /admin/accounts/banks/:id/lines`                    | `accounts.edit`  | Save the lines when the totals agree; held lines skipped                            |
| `GET /admin/accounts/banks/:id/lines`                     | `accounts.index` | Lines by period and status, with counts per status                                  |
| `GET /admin/accounts/banks/matching-rules`                | `accounts.index` | The rules in order                                                                  |
| `PUT /admin/accounts/banks/matching-rules`                | `accounts.edit`  | Add or change a rule                                                                |
| `GET /admin/accounts/banks/:id/reconcile`                 | `accounts.index` | A tab of the period's lines with suggestions and counts                             |
| `GET /admin/accounts/banks/:id/reconcile/entries?q=`      | `accounts.index` | Entries not matched (Find what it pays)                                             |
| `POST /admin/accounts/banks/:id/reconcile/accept-sure`    | `accounts.edit`  | Accept every sure match of `{ from, to }`                                           |
| `POST /admin/accounts/banks/:id/lines/:lineId/accept`     | `accounts.edit`  | Accept the suggestion shown for `{ from, to }`                                      |
| `POST /admin/accounts/banks/:id/lines/:lineId/confirm`    | `accounts.post`  | Post the draft shown for `{ from, to }` (`lines` edited or null) and match the line |
| `POST /admin/accounts/banks/:id/reconcile/confirm-drafts` | `accounts.post`  | Confirm the drafts of `{ lineIds }`, each as drafted                                |
| `POST /admin/accounts/banks/:id/lines/:lineId/reject`     | `accounts.edit`  | Turn it down                                                                        |
| `POST /admin/accounts/banks/:id/lines/:lineId/link`       | `accounts.edit`  | Link to `{ voucherIds }`, its suggestion turned down with it (`instead`)            |
| `POST /admin/accounts/banks/:id/lines/:lineId/unmatch`    | `accounts.edit`  | Break the match                                                                     |

Collections `bankLayouts`, `bankLines` (unique account and key; `match`, `rejectedKeys`, `note`), `bankImports` (one per save: file, opening, closing, saved, skipped) and `bankMatchRules` (rules added, and the app's own once changed).

## Settlements

A payout is money a payment gateway, a card machine provider or a courier pays into a bank account for many payments at once, less its charges. Accounts › Settlements imports each provider's payout file and posts the payout: the bank is debited with what arrived, the charges and their GST are booked, and the provider's clearing ledger is cleared. [Settlements](./settlements.md) owns the subject: the screen, the import step by step, how a row finds its payment, the postings with a worked example, money kept back, refunds taken out of a payout, expected charges, the routes and the refusal codes.

What a payout means for a bank account:

- **The bank line.** A payout's voucher carries its UTR, so the gateway-reference rule matches the bank's payout line when the statement is reconciled ([Reconciling](#reconciling)).
- **Paid into.** An import names the bank account the payout reached, starting at the provider's own bank from Settings › Payment methods, and needs the person to work at that account's locations.
- **Money still on its way.** A payment in no payout stays in its clearing ledger, under Current assets, until its payout is imported ([The clearing ledgers](./settlements.md#the-clearing-ledgers)).

### Money paid to a gateway from the bank

When a gateway makes up its balance below zero by debiting the bank, a matching rule can suggest **money paid to** that gateway (`then: 'gateway_topup'` with `gateway`; words rules only, money going out only; `match_rule_needs_gateway` without one), and a money-out line's Link pop-up offers the same entry for a one-off (`BankLineLink.topUp`; `bank_topup_money_out_only` for money coming in). Accepting posts a payment: the gateway's own clearing Dr (`gatewayClearing`, else Where money lands) / the bank Cr.

### Fee invoices

A provider's monthly tax invoice confirms the charges its payouts already booked. A line of it that the provider debited from the bank posts the charge and its GST against that bank account when the invoice is matched. The **Fee invoices** tab, its lines and what **Match** posts are on [Settlements](./settlements.md#fee-invoices); who invoices a provider and the ledger its charges go to are set on [Payment methods](./payment-methods.md).
