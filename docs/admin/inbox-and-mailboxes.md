---
title: Inbox and mailboxes
description: How staff read and answer the shop's Gmail mailboxes in the admin, how mailboxes are connected and shared, and how Contact Us messages reach them.
status: implemented
audience: [frontend, backend, operator]
last_verified: '2027-01-02'
source_of_truth:
    - packages/contracts/src/mailbox.ts
    - packages/core-domain/src/mailbox
    - packages/adapters-mail-gmail/src
    - apps/api/src/mailboxes
    - apps/admin/src/app/features/inbox
    - apps/admin/src/app/features/setting/mailboxes
    - apps/admin/src/app/core/mailboxes
    - e2e/inbox.admin.spec.ts
---

# Inbox and mailboxes

Staff read and answer the shop's Google Workspace mailboxes inside the admin. Gmail is the only mail engine and the only copy of every message: the API reads each mailbox live and stores no message content. Staff never sign in to Google themselves.

This page is for developers changing the Inbox, the Mailboxes settings page, the Gmail adapter or the Contact Us form.

## Before you begin

- Read [Core domain and ports](../backend/core-domain-and-ports) for `MailboxPort` and the mailbox repositories.
- The Gmail adapter needs a Google OAuth client and its redirect address. Without them the API binds `UnavailableMailboxAdapter` and the Inbox lists no mailboxes.
- Contact Us messages reach Gmail with a key of their own, `GOOGLE_CONTACT_MAIL_KEY`. See [Settings for mailboxes](../operations/environment-variables.md#mailboxes-in-the-admin).
- Two permissions control the area: `mailbox.manage` for Settings › Mailboxes and `mailbox.use` for the Inbox.
- Real-mailbox testing needs a Workspace mailbox on `MAILBOX_DOMAIN`. Local work and the browser tests answer Gmail calls themselves.

## How it works

```mermaid
flowchart LR
    Staff["Admin Inbox"] --> API["/admin/inbox routes"]
    Manager["Settings › Mailboxes"] --> Manage["/admin/mailboxes routes"]
    Customer["Storefront Contact Us"] --> Contact["/storefront/contact-messages"]
    API --> Access{"Access list names the operator?"}
    Access -->|read or send| Port["MailboxPort"]
    Manage --> Port
    Contact --> Store[("contactMessages")]
    Store --> Drop["MailDropPort"]
    Store -.->|no key, or Google refuses it| Port
    Port --> Gmail["Gmail REST API (gmail.modify)"]
    Drop --> Inbox["Gmail REST API (gmail.insert)"]
```

### Connecting a mailbox

A super admin connects a mailbox once through Google's own sign-in. Every Settings › Mailboxes route needs `mailbox.manage` and the system Administrator role (`SUPER_ADMIN_ROLE_KEY`); the permission alone is not enough.

- **Scopes.** The sign-in asks for `gmail.modify` (read, send, label, Bin), `gmail.settings.basic` (filters, vacation reply, signature) and full mail access (`https://mail.google.com/`), which Gmail requires for permanent delete. The scopes Google granted are stored per mailbox. A mailbox connected with fewer scopes keeps working; `needsReconnectFor` lists the features it cannot use until a super admin connects it again, and those routes answer 409 `mailbox_reconnect_for_feature` (the settings routes `mailbox_reconnect_for_settings`).
- **Sign-in state.** The OAuth `state` is signed with a key derived from `MAILBOX_TOKEN_KEY`, expires after 10 minutes, and its nonce is stored hashed in `oauthStates` so it works once. The callback trusts the state, not the session cookie, because the access cookie can expire while someone reads Google's consent screen. It then checks that the admin who started it is still an active super admin.
- **Allowed addresses.** Only addresses on `MAILBOX_DOMAIN` are accepted.
- **Tokens.** The refresh token is encrypted before it is stored. See [Mailbox tokens](../backend/security-and-identity#mailbox-tokens). Access tokens live in memory only: calls at the same moment share one refresh, a refresh that fails or gets no answer in 15 seconds is not kept, and when Gmail refuses a token, a new one is fetched and the call is made once more.
- **Aliases.** The mailbox's Gmail send-as addresses, with their display names and signatures, are read at connection. **Refresh aliases** reads them again; it is separate from the Inbox's Refresh. An alias that Gmail refuses during a send is dropped from the stored list.
- **Disconnecting.** **Disconnect** stops the mailbox at once, then asks Google to withdraw the grant. When Google confirms, the token is forgotten (`revocation: done`). When it does not, the encrypted token is kept only so **Try again** (`withdraw-again`) can ask once more (`revocation: failed`); the mailbox cannot be used either way. Until Google has answered, the withdrawal reads `failed`, so a stop in between leaves it ready for **Try again**. Pressed twice, it disconnects once.
- **Withdrawn grants.** When Google withdraws a grant, the mailbox is marked as needing reconnection and its calls answer 409.
- **While Google is asked.** What a call learns of a mailbox (its aliases, when it was last checked, a withdrawn grant) is saved only while the mailbox is still connected by the same sign-in (`MailboxRepository.change`). A mailbox that was disconnected or connected again meanwhile stays as it is.

### Access

Each mailbox has its own access list. A person's rights in one mailbox come from `mailboxRights()` in `packages/core-domain/src/mailbox`, and every Inbox call checks the right it needs. No row means no access.

| Right            | Allows                                                              |
| ---------------- | ------------------------------------------------------------------- |
| `read`           | Open the mailbox, read, download attachments, mark read or unread   |
| `send`           | Write, reply and forward                                            |
| `organise`       | Archive, move to Inbox, spam, star, important, add or remove labels |
| `bin`            | Move to the Bin and restore                                         |
| `delete_forever` | Delete from the Bin for good, and Empty Bin                         |
| `labels`         | Create, rename and delete labels                                    |
| `settings`       | Basic Gmail settings and the mailbox's shared saved replies         |

- **Needed rights.** Each right brings the ones it cannot work without (`withNeededRights`): everything needs `read`, and `delete_forever` needs `bin`.
- **Rows without rights.** An access row that stores only the `canSend` flag reads as `read` when the flag is off, and as `read`, `send`, `organise` and `bin` when it is on (`legacyMailboxRights`); it never gives `delete_forever`, `labels` or `settings`. Data migration `0007-mailbox-rights` writes those rights onto such rows. Every save also writes `canSend`, true when the rights include `send`.
- **Unknown mailboxes.** A mailbox the operator has no right in answers 404, so its existence is not revealed. A missing right answers 403.
- **Super admin.** The super admin manages mailboxes but reads one only when its access list names them.
- **Editing the list.** The Access popup lists the people the server names, then adds people found by `GET /admin/mailboxes/people`, which searches every page of the admin directory. Save sends the list with the version it was read at; a newer version answers 409 and nothing is written. Save stays off until the current list has loaded.
- **Access changes.** Every access change is written to the audit trail with counts, and kept as long as security records. The new list and its audit record are saved in one transaction, as are connecting and disconnecting a mailbox: neither is kept without the other.

### Reading

- **Title row.** One line holds the page title, the mailbox switcher, the search box and **Compose**. The switcher shows even for one mailbox: each entry names its unread count, what the person may do there and its aliases, with a green, or red, dot for its health.
- **Layout.** From 1200 px the folders, the conversation list (380 px) and the reading pane sit side by side and fill the window between the header and the footer. Each column scrolls on its own, so the title row and the conversation's own bar stay in view. From 992 to 1199 px the list and the reading pane take turns beside the folders. On a phone, one column shows at a time and **☰** opens the folders in a drawer.
- **Folder rail.** The rail is either pinned open (208 px, names and counts) or icons only (52 px, counts as badges). In icons mode, resting the pointer on the rail for 0.15 s, or tabbing into it, opens the full rail over the list without moving the columns; it closes 0.3 s after the pointer leaves, on Escape, or when a folder is chosen. The button at the top of the rail switches between the two, and the choice is kept in this browser (`inbox.rail`). Until a person chooses, screens 1400 px and wider start open and narrower ones as icons (`inbox-layout.ts`).
- **Folders.** Inbox, Starred, Important, Sent, All mail, Spam and Bin map to Gmail labels in `FOLDER_LABELS`.
- **Labels and categories.** The sidebar lists the mailbox's own labels, nested by "/" in their names, and the category tabs the mailbox uses, each with its unread count. Labels hidden in Gmail stay hidden. A conversation can carry several labels; they are shown as chips, not as folders it lives in. Nothing about labels is stored here.
- **Search.** Search runs over All mail with Gmail's own query syntax. The options button in the search box opens Gmail's fields: From, To, Subject, Has the words, Doesn't have, Size, Date within, Search in (a folder or one label), Has attachment and Unread only. They become Gmail's own search words, and opening them again reads the current search back into the fields; words no field holds stay in Has the words (`inbox-search.ts`). A day in a search, picked or typed (`after:2026/12/26`), is that day in India; Gmail alone would read it as midnight in California. **Create filter**, for people with the Settings right, opens Mailbox settings › Filters with the same conditions filled in; nothing is saved until **Save** there.
- **Changing folder.** The rail, toolbar and title row stay where they are; the last rows fade under a thin progress line until the new list arrives. Inbox calls carry the `NO_PAGE_COVER` request mark, so the admin's page-wide "Loading" cover never shows for them. The same mark keeps the minute-by-minute checks behind the menu badges (unread mail, stock alerts) from covering any admin page.

The page address names the place the operator is in:

| Address                                              | Shows                                            |
| ---------------------------------------------------- | ------------------------------------------------ |
| `/inbox`                                             | The last mailbox and folder used in this browser |
| `/inbox/<mailbox>/<folder>`                          | One folder of one mailbox                        |
| `/inbox/<mailbox>/<labelId>`                         | One label (`Label_…`) or category (`CATEGORY_…`) |
| `/inbox/<mailbox>/<folder>/<threadId>`               | One open conversation                            |
| `/inbox/<mailbox>/drafts`                            | The mailbox's Gmail drafts                       |
| `/inbox/<mailbox>/all-mailboxes`                     | Every mailbox's newest Inbox conversations       |
| `/inbox/<mailbox>/settings`                          | The mailbox's Gmail settings (Settings right)    |
| `…?draft=reply` (also `reply_all`, `forward`, `new`) | The compose box                                  |
| `…?draft=open&d=<draftId>`                           | A Gmail draft, reopened in the compose box       |
| `…?q=<words>`                                        | Search results                                   |

`<mailbox>` is the part of the address before `@`. One matcher route (`inboxMatcher` in `inbox.routes.ts`) serves every form, so moving between them keeps the page. **Back** steps out one level at a time. A shared link opens the same conversation for a colleague, still checked against that colleague's own access. An address that names a mailbox the operator cannot open moves them to one they can open and says why.

The counts, labels, list and open conversation are read again every minute (`INBOX_REFRESH_MS`). **Refresh** asks for all of them at once and shows when Gmail last answered; a second click while one runs does nothing.

- **New conversations.** At the top of the first page of a folder, with no search, nothing ticked and nothing open, they slide into place with a short tint (none with reduced motion). Anywhere else they wait behind "N new · Show".
- **New replies in the open conversation.** They wait behind "N new replies · Show" and stay unread in Gmail until shown. Folded messages, quotes, pictures and message frames already on screen are kept.
- **Read state.** Opening a conversation marks exactly the unread messages shown (`POST …/messages/read`), never the conversation as a whole. A failed mark is tried again the next time they show; **Mark unread** is respected.
- **Unread counts.** When Gmail does not answer for a mailbox, its count is unknown (`unread: null`) and shows as "—", never 0.

### All mailboxes

People with two or more mailboxes see **All mailboxes** under Inbox. It shows the newest Inbox conversations of every mailbox they may read, up to 50 (`MAX_ALL_MAILBOX_THREADS`), newest first, each marked with its mailbox. Each mailbox goes through the same access check as opening it alone. A conversation opens in its own mailbox, so every action runs there under the person's rights in that mailbox. A mailbox that needs reconnecting or did not answer is named above the list; the others still show. Older mail, folders and search are read in each mailbox. The Inbox never opens on this view by itself.

### Selection, labels and the Bin

- **Toolbar and status line.** The list's toolbar is one 40 px row that never wraps: Refresh and the newer and older arrows normally, the selection's actions and a close button once rows are ticked. Under it a 22 px status line is always there and says one thing at a time: new mail waiting, a check that failed, a partly failed bulk action with Retry, the folder opening, what is ticked and "Select all about N", the search and **Clear search**, the Bin's 30-day note with **Empty Bin now**, or "1–20 of about 132 · Checked 10:42". Nothing above the list changes height, so the rows never move.
- **Selection.** Each row has a checkbox; Select all ticks the current page and shows a mixed state for part of it. "Select all about N" acts on every conversation that matches, read on the server when the action runs (up to 5,000). With rows ticked, the toolbar offers the actions the folder and the person's rights allow. Ticks stay through a search and through pages, as in the products table; changing mailbox, folder or label clears them, since one bulk action can't act on two lists. A new search or page drops only "Select all about N". A refresh never ticks new arrivals.
- **Bulk results.** `POST …/bulk` reports each conversation as done or failed with a reason. Failed ones stay ticked with a **Retry** for those alone.
- **Labels.** People with `labels` create, rename and delete labels. Deleting a label keeps every conversation's mail and other labels. A link to a label that Gmail does not hold lands on the Inbox with a note.
- **Delete.** Outside the Bin, Delete moves to the Bin. Inside the Bin it asks before deleting for good. **Empty Bin** has its own question with Gmail's counts. The API reads each conversation's labels from Gmail when the action runs and deletes only messages in the Bin; a conversation partly in the Bin keeps its other messages and is reported as partly kept.

### Showing a message

Mail HTML passes two barriers before anyone sees it.

1. `cleanEmailHtml()` in the Gmail adapter removes scripts, forms, frames, event handlers and style sheets. Links open in a new tab with no referrer. Pictures on other servers are not fetched until someone chooses to show them, because a remote picture can report that the mail was opened. Inline `cid:` pictures (up to 10 per conversation) become `data:` addresses. Links whose words show one address and open another are marked with the real address.
2. The admin renders each message in a sandboxed frame with no scripts.

`cleanEmailHtml()` also splits off quoted history (Gmail, Outlook, Yahoo, Thunderbird and Apple Mail quote styles) into `quoteHtml`, which the reading pane folds behind a **Show quoted text** control.

- **Plain-text form.** A message sent as HTML only gets a plain-text form from `htmlToText()`, used for folded lines, forwards and the plain-text quote in a reply.
- **Folded messages.** Older read messages in a conversation fold to one line.
- **Very large mail.** A message with over 1 MB of formatted mail (`LARGE_MESSAGE_HTML_CHARS`) opens as plain text first, with **Show formatted version**.
- **Attachments.** Attachments always download. Files that can run programs ask before downloading.

### Sending

- **From address.** A reply goes out from the alias the customer wrote to, so the conversation stays on one address. It goes to the message's Reply-To when there is one. Contact Us messages carry the customer's address there.
- **Formatting.** The compose box uses the blog form's editor (ngx-editor) with bold, italic, bulleted and numbered lists, links and Clear formatting. It sends the formatted version as `html` beside the plain `body`. The Gmail adapter cleans it on the server (`cleanComposedHtml`): only those tags, quotes and line breaks stay, a link keeps only an `http`, `https` or `mailto` address, and pasted styles, scripts, pictures and forms go. The text part is written from the cleaned version.
- **Signature and threading.** The API adds the chosen address's Gmail signature and the conversation's full `References` chain.
- **Quote.** When the operator keeps the quote, the API builds it from the answered message as Gmail holds it, never from text sent by the browser.
- **Forwards.** A forward can carry the original attachments, which the API copies from Gmail on the server.
- **Limits.** Uploaded attachments may total 10 MB (`MAX_SEND_ATTACHMENT_BYTES`), with at most 10 files. A forward with copied attachments may total 25 MB (`MAX_FORWARD_BYTES`).
- **Signing out.** `forgetMailboxData` removes every Inbox and Mailboxes query and the tab's unsent drafts whenever the admin session ends, so the next person on the same browser sees none of it.
- **Collision check.** Before sending a reply, the admin reads the conversation again. If someone answered after the reply was started, sending stops and names who answered. The operator can read what arrived and keep their reply, or choose **Send anyway**. The check runs in the admin because the API's error filter returns only standard error bodies.
- **Unsent text.** The tab also keeps a copy of each draft in `sessionStorage`, per mailbox, conversation and mode, so a reload or a lost connection keeps the text. Closing the tab with unsent text asks first.

### Drafts and Undo Send

- **Opening the reply box.** Reply, Reply all and Forward, in the top bar and under the conversation, open the reply box under the conversation, scroll it to the top of the mail pane, outline it for a moment and put the cursor in the message (`revealOpened`, see [Forms, tables, and CRUD](./forms-tables-and-crud)). A filter's Edit and New filter in Mailbox settings bring the filter form into view with the cursor in From.
- **Saved to Gmail.** The compose box saves to a Gmail draft three seconds after typing stops (`AUTOSAVE_MS`). A reply opened and left untouched makes no draft. The line beside **Send** says **Saved to Gmail** with the time only after the API has answered, and says when a save failed or the browser is offline.
- **What a draft holds.** A draft holds the typed text, the addresses and the uploaded files. The signature, the quote and a forward's original files are added when it is sent. Two headers, `X-Saha-Textile-Quote` and `X-Saha-Textile-Forward`, record the quote and forward choices so a draft reopens as it was left; a sent message carries neither.
- **Files.** A file is uploaded with the first save after it is picked. Later saves ask the API to keep the files already in the draft (`keepAttachments`), and the API copies them from Gmail into the new version.
- **Two writers.** Each save of a draft in Gmail names the version it last saw; one that names none is refused. When someone saved the draft since, the API answers `412 draft_changed` and the compose box offers **Use theirs** or **Keep mine**. **Keep mine** saves over theirs: that save sends `version: null`.
- **Drafts folder.** People with the Send right see the mailbox's Gmail drafts, including ones written in Gmail itself, and reopen them in the compose box. A reply being written is left out of its conversation, so it never counts as someone else's reply.
- **Discard.** **Discard** deletes the Gmail draft, after asking when there is text to lose. When Gmail refuses, the text stays.
- **Undo Send.** **Send** saves the finished message, with its signature and quote, as a Gmail draft and answers at once. The message goes ten seconds later (`UNDO_SEND_SECONDS`); a toast offers **Undo** until then. **Undo** leaves the message in Drafts and reopens it. Closing the tab does not stop the send. **Send** pressed twice, or again after the API's answer got lost, queues one message: each opening of the compose box carries one once-only key ([Saves that add something once](../backend/adds-once.md)). When the text was changed in between, the page says that the message was sent the first time.
- **The outbox.** Each waiting message is a row in `mailboxOutbox` (ids and counts only, removed after seven days). `UndoSendDispatcher` in the API sends what is due every two seconds, so a restart loses nothing. Each row is claimed in one atomic step, so several API instances never send it twice, and the writer's Send right is checked again at that moment. **Undo**, and the mark that Gmail has sent the message, are each saved in one transaction with their audit record. An answer that arrives late never changes a row that another copy has settled.
- **Lost answers.** A message gets its own `Message-ID`. When Gmail's answer to a send is lost, the API looks for that id in Sent, then for the draft, before anything is tried again: found in Sent means sent, a draft still there means try again (three tries in all), neither for a minute means gone. A message is never sent twice on a guess. The admin reports the outcome once: sent, not sent (still in Drafts), gone, or unconfirmed.
- **Refused by Gmail.** When Gmail answers that it will not send a message, the message is not tried again and stays in Drafts. A busy Gmail is asked three times in all.
- **Purchase orders.** An order's email uses the same outbox without the ten seconds. The finished message is saved as a Gmail draft first; the step that saves the order as sent keeps the outbox row (`keepMail`), and the message goes right after it (`sendKept`). When the API stops in between, the dispatcher finds the row and sends the message. A message that can't go (refused by Gmail, the Send right gone, its draft deleted) takes back in one step what the order says of it: see [Purchases and stock](./purchases-and-stock.md#purchase-orders-sent-by-email).

### Saved replies

Saved replies are short answers written once, such as delivery times or return steps. **Saved replies** in the compose box puts one at the cursor, ready to change before sending; nothing is sent by choosing one.

- **Shared** replies belong to one mailbox. Everyone with the Send right there can use them; only people with that mailbox's Settings right can add, change or delete them.
- **Personal** replies belong to one admin user, who can use them in any mailbox they may send from. Nobody else sees them.
- The Send right in the mailbox named is needed for every call. Another person's reply, or another mailbox's shared reply, answers 404.
- Each mailbox and each person can keep up to 100 (`MAX_SAVED_REPLIES`). They are plain text, in the `savedReplies` collection. Every change writes a `mailbox.saved_reply_changed` audit record with the reply's id and scope, never its text, in one transaction with the change.
- A reply somebody else has changed since the form was opened is not written over: the save answers 409 `stale_revision`, and what was typed stays on the form.

### Mailbox settings

People with a mailbox's Settings right see **Mailbox settings** in the Inbox sidebar. The screen reads Gmail live and needs Google's basic-settings permission; a mailbox whose grant lacks it answers "needs reconnecting".

- **Filters.** Filters are listed, added and deleted. They match on From, To, Subject, Gmail search words and attachments, and can skip the Inbox, mark read, star, mark important or never important, never send to spam, move to the Bin, or apply one of the mailbox's labels. Gmail has no way to edit a filter, so **Change** adds the new filter and then deletes the old one; when Gmail refuses the new one, the old one keeps working.
- **Forwarding filters.** Filters that forward mail are shown with where they forward to, and are never made, changed or deleted here. Automatic forwarding stays in Gmail and Workspace.
- **Vacation reply.** The automatic reply's subject, message, first and last day (India time), and whether it answers only contacts or only the mailbox's own domain. The two days are picked in one box. While the reply is switched on, neither may have passed, the last can't come before the first, and both lie within the planning horizon; the days a reply is already on with may stay. A reply that is off keeps any days, so it can always be switched off.
- **Signature.** Only the main address's signature can be changed by an app; alias signatures are changed in Gmail. The signature is edited with the compose box's editor and cleaned like composed mail. A signature with pictures is shown as it is and changed in Gmail, because the cleaning would drop the pictures.
- **Changed by somebody else meanwhile.** The vacation reply and the signature can also be changed in Gmail, which doesn't say when. So a save names the text its form read, and the API compares it with Gmail's own before it changes anything: when they differ, it answers 409 `stale_revision`, Gmail stays as it is and so does what was typed. Gmail takes no condition with a change, so of two saves in the same second the later one stands.
- Every change writes a `mailbox.settings_changed` audit record naming what changed, never its text.

Every send writes a `mailbox.message_sent` audit record with Gmail's message and thread ids. Gmail records only that the mailbox sent a message; the Inbox reads these records to show which operator sent each reply from the admin.

### How a refusal is said

Every refusal of the mailbox and Inbox routes travels as a code in the answer's `issues`, with the values its words name, and the admin says it in the reader's language (`MAILBOXES_PAGES` in `core/accounts/page-refusals.ts`, words `mbx_problem_<code>` or the Inbox's own).

- **A missing right names itself.** 403 answers `mailbox_right_missing_<right>`, and the words name the right to ask for.
- **On the page.** The compose box, the saved replies popup, Mailbox settings, and a list or conversation that could not be read keep the reason on screen. Every other step says it in the notice. An answer with no code keeps the page's general sentence.
- **By status.** What the page does next still follows the status: 412 opens the collision or draft-version choice, 404 on a draft starts a new one, and 409 on the Access popup shows the newer list.
- **Orders to suppliers.** An order emailed from the purchase order page says a mailbox's refusal in the same words (`PURCHASE_NAMED` in `core/purchasing/purchase-refusal.ts`).

`pnpm check:refusal-words` fails when a code has no words in both languages.

### Gmail calls

`GmailMailbox` in `packages/adapters-mail-gmail` keeps Gmail traffic inside the mailbox quota.

| Concern                 | Behaviour                                                                                                                                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page size               | 20 conversations, so one page stays inside one second's quota                                                                                                                                                                                                  |
| Parallel calls          | At most 8 Gmail calls in flight in each API copy, across all mailboxes; more queue                                                                                                                                                                             |
| Calls per mailbox       | At most 25 a second per mailbox across every API copy (`GMAIL_CALLS_PER_SECOND`), counted in Redis by `SharedLimit` (key `gmail:<address>`); a call waits for the next second, at most 5 seconds, then goes ahead. A Redis outage leaves only the per-copy cap |
| Rate-limit retries      | A call Gmail refuses as too fast is retried after 500 ms and again after 1,500 ms                                                                                                                                                                              |
| List cache              | A folder page is reused while the mailbox's `historyId` is unchanged (200 pages kept)                                                                                                                                                                          |
| Conversation-line cache | A list line is reused while that conversation's `historyId` is unchanged (5,000 lines kept)                                                                                                                                                                    |
| Errors                  | A withdrawn grant answers 409, Gmail's rate limit 429, any other Gmail failure 502 (`gmail_refused` when Gmail turned the change down, else `gmail_not_answering`)                                                                                             |
| Last checked            | Written at most every 5 minutes per mailbox, however many people have it open                                                                                                                                                                                  |
| Label list              | Reused while the mailbox's `historyId` is unchanged; counts read once per label otherwise                                                                                                                                                                      |
| Batch changes           | `messages.batchModify` and `messages.batchDelete`, at most 1,000 ids per call                                                                                                                                                                                  |

The API checks for new mail by reading on request. It uses no push notifications and no Google Cloud billing.

### Contact Us

The storefront's Contact Us form posts to `/storefront/contact-messages`. `ContactMessagesService` stores the message first, so none is lost while Gmail is unreachable, then places it in the shop's Gmail mailbox with Gmail's import call. The message arrives in that Inbox unread, with Reply-To set to the customer, and states the language to reply in. It reaches Gmail whether or not the mailbox is connected in the admin: the connection is how staff read mail here, not how this mail gets there.

- **The key that may only add mail.** `GmailMailDrop` (`MailDropPort`) signs in as a Google Workspace service account (`GOOGLE_CONTACT_MAIL_KEY`) for the one mailbox it writes to, with the right `gmail.insert` alone. It can place mail; it can't read, search, send, label or delete any. Access tokens live in memory only. A failed call keeps Google's short error code or the HTTP status, never the key, a token or the mail.
- **Which mailbox.** The one chosen in Settings › Mailboxes, whatever its state. While none is chosen, `CONTACT_MAIL_ADDRESS`.
- **The mailbox's own sign-in.** It places the message on a server without the key, and when Google refuses the key for certain: the sign-in, the token twice, or the right (a 403 that is not a rate limit). After any other failure the mail may already be there, so only the same way is tried again. With no key and no connected mailbox, messages wait in the database as they came.
- **Who it is from.** The customer, so staff see who wrote. Nobody checks a placed mail's sender, so an address on `MAILBOX_DOMAIN` or a domain under it never stands in From (`contactSender`, which reads past capitals, wide letters, spaces and invisible characters). Typed as the address, From is `contact-us-form@<domain>`; typed inside the name, the name is left out. The text then starts with what was typed.
- **Spam checks.** The form has built-in checks only: a hidden field, a minimum of three seconds on the form, stored rate limits, at most three links (`MAX_CONTACT_LINKS`) and a 24-hour repeat check. A bot or a repeat gets the same answer as a real message. The form sent twice at the same moment is stored once, by its once-only key.
- **No last day.** Messages that have not arrived are tried every 5 minutes, in turn: never tried first, then the one tried longest ago (`triedAt`). One that Google refuses every time therefore never holds up the others. A round goes on while messages arrive and ends with a batch of which none did. The retry round is the timed job `contact-messages`: one API copy runs it at a time under a lease, and it stops between messages when its copy starts draining. A draining copy claims no new message, so a message sent to it waits for another copy's round.
- **Seen until it arrives.** The round's line on Timed jobs says how many messages still wait and why the newest try failed. Every message is deleted twelve months after it came, a waiting one too; the log names such a message a week before, once, by its id and day and without its content.
- **Other environments.** Staging marks the subject `[Staging]`; a development server and a developer machine mark it `[Dev]` (`environmentMark`). A server without `DEPLOY_ENV` counts as production. Automated tests and the sandbox never hold the key, so nothing they send reaches the Inbox.
- **Once per message, with any number of API copies.** Each attempt first claims the message: one conditional write moves it from `queued` or `failed` to `sending`, names the copy in `claimedBy` and sets `claimUntil` ten minutes ahead on the database's clock (`CONTACT_CLAIM_MS`), longer than all of an attempt's calls may take. A second copy asking at the same moment gets nothing. The attempt's outcome is saved only while the copy still holds the claim. A copy that stops mid-attempt lets the claim run out, and the next round takes the message over.
- **Fixed Message-ID.** The import carries `<contact_<uuid>@sahatextile.com>`, the stored message's id at the shop's domain (`contactMailId` in `packages/core-domain/src/mailbox/mailbox-rules.ts`). An attempt that takes over a claim that ran out, or follows a failed attempt, first searches a connected mailbox for `rfc822msgid:<that id>` and records the message found instead of importing it again. The key can't search, so in a mailbox that isn't connected a lost answer is followed by the same mail once more: same Message-ID, same Date (when the customer wrote it), same text. The Inbox marks a conversation as Contact Us by this Message-ID, and also recognises the `<contact-<uuid>@saha-textile.local>` form.
- **One stored message per Gmail message.** `contactMessages.gmailMessageId` has a unique index over the rows that have one.
- **Separate from MSG91.** Contact Us messages never use `NotificationPort`. MSG91 email carries only one-time codes and the newsletter.

## Reference

| Concern                              | Repository source                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| Request and response shapes, limits  | `packages/contracts/src/mailbox.ts`                                                     |
| Rights, folder labels, reply subject | `packages/core-domain/src/mailbox/mailbox-rules.ts`                                     |
| Gmail adapter                        | `packages/adapters-mail-gmail/src/gmail-mailbox.ts`                                     |
| The key that may only add mail       | `packages/adapters-mail-gmail/src/gmail-mail-drop.ts`                                   |
| HTML cleaning and quote split        | `packages/adapters-mail-gmail/src/clean-html.ts`                                        |
| Inbox and send rules                 | `apps/api/src/mailboxes/inbox.service.ts`                                               |
| Sign-in state, audit, error mapping  | `apps/api/src/mailboxes/mailbox-support.ts`                                             |
| Contact Us delivery                  | `apps/api/src/mailboxes/contact-messages.service.ts`                                    |
| Inbox screen                         | `apps/admin/src/app/features/inbox/inbox.ts`                                            |
| Reply addressing and drafts          | `apps/admin/src/app/features/inbox/inbox-drafts.ts`                                     |
| Undo Send outbox                     | `apps/api/src/mailboxes/undo-send.dispatcher.ts`                                        |
| Saved replies                        | `apps/api/src/mailboxes/saved-replies.service.ts`                                       |
| Gmail settings                       | `apps/api/src/mailboxes/mailbox-settings.service.ts`                                    |
| Settings screen                      | `apps/admin/src/app/features/inbox/mailbox-settings.ts`                                 |
| Mailboxes settings                   | `apps/admin/src/app/features/setting/mailboxes/mailboxes.ts`                            |
| Routes                               | [Admin mailbox and inbox routes](../api/route-inventory#admin-mailbox-and-inbox-routes) |

## Procedure: test a change

1. Run the unit tests for the parts you changed:

    ```bash
    pnpm --filter @saha-textile/adapters-mail-gmail test
    pnpm --filter @saha-textile/admin test
    pnpm --filter @saha-textile/api test
    ```

2. Run the browser journey. `e2e/inbox.admin.spec.ts` answers the admin's `/admin/inbox` calls itself and runs in the `admin` Playwright project. It covers the list, the page address and Back, folded messages, a reply's address and quote, and the collision stop. `pnpm e2e:stack` runs it with the rest of the admin journeys against a throwaway database. Set `E2E_ADMIN_URL` to point it at an admin on another address.
3. Docker mode (`pnpm stack:up`) receives Google's mailbox callback on `https://localhost:4000/admin/mailboxes/oauth/callback`, the dev client's registered address: the stack edge answers only that path on port 4000. See `docker/stack/README.md`.
4. After changing the admin's global SCSS, run `pnpm --filter @saha-textile/admin styles`. A running dev server does not rebuild `app.gen.css` by itself.

## Limitations

- The browser journey and unit tests do not reach Gmail. Sign-in, sending, import, labels and permanent delete need a real Workspace mailbox to verify.
- Files already saved in a draft are removed together, by discarding the draft, or one at a time in Gmail.
- A reply reopened from Drafts sends without the collision check, because the compose box cannot know which messages its writer had read.
- Finding a send whose answer was lost relies on Gmail keeping the message's own `Message-ID`, which is not verified against a real mailbox. Where Gmail does not keep it, such a send ends as unconfirmed, never as a second copy.
- A sent message cannot be recalled after the ten seconds.
- Saved replies are plain text; formatting in them is not kept.
- Alias signatures, forwarding filters and signatures with pictures are changed in Gmail.
- For mail placed by import (Contact Us), three things are not verified against a real mailbox: whether Gmail's own filters run on it, whether it shows a warning beside the sender, and whether the same Message-ID twice gives one mail or two.

## Related pages

- [Security and identity](../backend/security-and-identity)
- [Composition and adapters](../backend/composition-and-adapters)
- [Notifications](../business-flows/returns-refunds-and-notifications)
- [Languages and Bengali text](../maintenance/languages)
