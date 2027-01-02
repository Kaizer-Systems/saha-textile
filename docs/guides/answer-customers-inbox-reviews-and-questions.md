---
title: Answer customers in the Inbox, reviews and questions
description: Read and answer customers' mail in the Inbox, including Contact Us messages, approve or reject product reviews with their photos, and answer the questions shoppers ask on a product page.
status: implemented
audience: [beginner, operator]
last_verified: '2027-01-02'
search_keywords: customer support inbox mailbox reply reply all forward saved replies undo send contact us message attach bin archive label search reviews approve reject review photos moderation questions and answers answer reject question waiting for an answer
source_of_truth:
    - apps/admin/src/app/features/inbox
    - apps/admin/src/app/features/review
    - apps/admin/src/app/features/questions-answers
    - apps/admin/src/app/shared/data/menu.ts
    - apps/api/src/mailboxes/admin-inbox.controller.ts
    - apps/api/src/media/admin-reviews.controller.ts
    - apps/api/src/catalog/content.controller.ts
    - packages/adapters-db-mongo/src/seed/starting-roles.ts
---

# Answer customers in the Inbox, reviews and questions

Customers reach the shop in three ways that need a person's answer: they write an email or fill in the **Contact Us** form, they leave a review on something they bought, and they ask a question on a product page. This guide covers the three screens where those are answered: **Inbox**, **Reviews**, and **Products › Questions and answers**.

Mail is answered from the shop's own mailboxes and stays in Gmail. A review and a question stay hidden from shoppers until someone here decides.

## Who does this and what they need

The **Customer support** role holds everything below except deleting a question and setting up mailboxes. The **Store manager** role holds all of it except setting up mailboxes, which stays with the Administrator. The **Content and marketing** role holds the reviews and the questions, and not the Inbox. Permissions are shown as the Roles screen names them.

| To do this                                     | Permission                    | Code                          |
| ---------------------------------------------- | ----------------------------- | ----------------------------- |
| Open the **Inbox**                             | Open the Inbox                | `mailbox.use`                 |
| Open **Reviews** and look at a review's photos | See reviews                   | `review.index`                |
| Approve or reject a review                     | Approve or reject reviews     | `review.edit`                 |
| Open **Products › Questions and answers**      | See questions                 | `question_and_answer.index`   |
| Answer a question, or reject it                | Answer or turn down questions | `question_and_answer.edit`    |
| Delete a question                              | Delete questions              | `question_and_answer.destroy` |
| Connect a mailbox and say who may use it       | Set up mailboxes              | `mailbox.manage`              |

**Open the Inbox** opens the screen and nothing more. What a person sees in it depends on the mailboxes they were given and their rights in each, set on **Settings › Mailboxes** by someone who holds **Set up mailboxes**:

| Right in a mailbox | What it lets you do                                                    |
| ------------------ | ---------------------------------------------------------------------- |
| **Read**           | Open the mailbox, read mail, download attachments, mark read or unread |
| **Send**           | Write, reply, forward and keep drafts                                  |
| **Organise**       | Archive, move, mark spam, star and add labels                          |
| **Bin**            | Move to the Bin and restore                                            |
| **Delete forever** | Delete from the Bin for good, and empty the Bin                        |
| **Labels**         | Create, rename and delete labels                                       |
| **Settings**       | The mailbox's Gmail settings and its shared saved replies              |

With no mailbox given, the Inbox says "You have not been given any mailbox yet. Ask the super admin to give you access in Settings › Mailboxes."

## Answer mail in the Inbox

### Find what needs an answer

1. Open **Inbox** in the menu. The red number beside it is the unread mail in your mailboxes.
2. Pick the mailbox in the switcher beside the page title. Each entry shows its unread count and what you may do there. With two or more mailboxes, **All mailboxes** under Inbox shows the newest conversations of all of them, each marked with its mailbox.
3. Choose a folder on the left: **Inbox**, **Starred**, **Important**, **Sent**, **Drafts**, **All mail**, **Spam** or **Bin**. The mailbox's own labels are listed below the folders.
4. Press a conversation to read it. The messages shown are marked as read; the rest of the conversation stays unread until it is shown.

A message that came through the shop's Contact Us form is marked "Sent through the Contact Us form". It arrives unread, shows the customer as its sender, and says which language to reply in. When the address typed in the form is one of the shop's own, the sender is "Contact Us form" instead, and the mail's first line names the address that was typed: the form can't prove who wrote it.

The list checks for new mail every minute, and **Refresh** checks at once. New conversations wait behind "… new · Show" when you are not at the top of the first page, so the list never moves under your pointer.

To find older mail, type in the search box. It searches **All mail** and takes Gmail's own search words. The options button in the box opens the fields: From, To, Subject, Has the words, Doesn't have, Size, Date within, Search in, Has attachment and Unread only.

Pictures from other servers are hidden until you press **Show pictures**, because a picture can tell the sender that the message was opened.

### Reply

1. Open the conversation and press **Reply**, **Reply all** or **Forward**. The reply box opens under the conversation with the cursor in the message.
2. Check **From**. A reply goes out from the address the customer wrote to, so the conversation stays on one address.
3. Write the answer. The toolbar gives bold, italic, lists and links.
4. To use a ready answer, press **Saved replies** and choose one. It is put at the cursor for you to change; nothing is sent by choosing it. **Manage saved replies** adds one of your own (**Only me**), or one for everyone who sends from the mailbox when you hold the mailbox's Settings right.
5. To add files, press **Attach**: up to 10 files, 10 MB in all.
6. Press **Send**.

What you type is saved as a Gmail draft a few seconds after you stop typing, and the line beside **Send** says "Saved to Gmail" with the time. A draft is in the **Drafts** folder until it is sent or discarded.

**Send** does not send at once. The message waits ten seconds and a notice counts down, "Sending in … seconds", with **Undo**. Pressing **Undo** puts the message back in Drafts and opens it again. Closing the tab does not stop a message that is already waiting.

To write to a customer who has not written first, press **Compose**, fill **To** and **Subject**, and send the same way.

### When a colleague has answered meanwhile

Before a reply goes, the Inbox reads the conversation again. When someone else answered after you started, it stops and says who: "… has replied since you started this reply (… min ago)." Read what they wrote, then either change your reply, discard it, or press **Send anyway**.

When two people edit the same draft, the second save is offered **Use theirs** or **Keep mine**.

### Keep the Inbox tidy

Tick the box on one or more rows, or use the buttons above an open conversation:

- **Archive** takes a conversation out of the Inbox and keeps it in All mail. **Move to Inbox** brings it back.
- **Mark unread** leaves it for later, for you or a colleague.
- **Star** marks it; labels group conversations by subject, and one conversation can carry several.
- **Report spam** moves it to Spam, and **Not spam** brings it back.
- **Move to Bin** removes it. Gmail empties the Bin by itself after 30 days, and **Restore** brings a conversation back before then. Deleting from the Bin for good needs the **Delete forever** right.

"Select all about …" acts on every conversation that matches the folder or the search, not only the page shown. When part of a bulk action fails, the failed rows stay ticked with **Retry**.

## Approve or reject reviews

A review comes from a signed-in customer who bought the product. It has a star rating, words and sometimes photos, and shoppers do not see it until it is approved.

1. Open **Reviews** in the menu. The table shows **Consumer Name**, **Product Name**, **Review**, **Rating**, **Status**, **Photos** and **Created At**.
2. Read the review. When the **Photos** column is above 0, press the **Photos** icon on the row to open **Review photos** and look at each one.
3. Press **Approve** to publish the review, or **Reject** to keep it off the shop.

| You press   | What happens                                                                                                    |
| ----------- | --------------------------------------------------------------------------------------------------------------- |
| **Approve** | The review and its photos show on the product page, and the product's star rating counts it. "Review approved." |
| **Reject**  | The review stays hidden and its photos are discarded. "Review rejected."                                        |

Only approved reviews count in a product's rating. The rating is worked out again in the same step as the decision, so the stars on the shop always match the approved reviews.

A rejected review's photos cannot be brought back, so look at them before rejecting.

## Answer product questions

A shopper asks a question on a product page. It is saved as **Waiting for an answer** and is not shown on the shop. Only an answered question is public.

1. Open **Products › Questions and answers**. The filter on top starts on **Waiting for an answer**; the others are **Answered** and **Rejected**. The table shows **Question**, **Product Name**, **Asked by** (name and email), **Answer**, **Status** and **Created At**.
2. On a question, press **Answer**. The pop-up shows the product, the question and who asked.
3. Write the answer in the box marked "Write the answer the customer will see". Everyone who opens the product page reads it, so write it for every shopper, not only for the person who asked.
4. Press **Submit**.

| What you do                  | What happens                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Answer for the first time    | The question and its answer show on the product page, and the person who asked gets an email with a link to the product. "Answer published. The customer has been emailed." If the email did not go, the screen says "Email: Failed"; the answer is published all the same. "Email: Waiting" means it goes by itself. |
| Change an answer later       | The new answer replaces the old one on the shop. No second email is sent. "Answer updated."                                                                                                                                                                                                                           |
| **Reject** (asks to confirm) | The question is hidden for good. "Question rejected. It will not be shown."                                                                                                                                                                                                                                           |
| **Delete**                   | The question is removed. "Question deleted."                                                                                                                                                                                                                                                                          |

When the product was deleted after the question was asked, the answer is saved and no email is sent.

The email under **Asked by** is shown to staff only. A question that needs a private answer, such as one about a person's own order, can be answered from the Inbox at that address and rejected here.

## Other things the Customer support role does

The role also reads orders and customers, adds a note or the invoice address to an order, sends a customer a request to pay online, and starts a return. It does not create orders, record payments or give money back. Each of those is in its own guide:

- [Take an order for a customer](./take-an-order-for-a-customer.md): the order page, payment requests and open orders.
- [Returns, refunds and credit notes](./returns-refunds-and-credit-notes.md): starting a return, and who finishes it.
- [Customers and business accounts](./customers-and-business-accounts.md): a customer's page, their offers, wallet and gift cards.

## When something goes wrong

| What you see                                                                                                                 | Why                                                                                       | What to do                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| "You have not been given any mailbox yet…"                                                                                   | No mailbox's access list names you.                                                       | Ask whoever sets up mailboxes to add you in **Settings › Mailboxes**.                |
| "You can read this mailbox. Ask the super admin for Send access."                                                            | You hold the Read right and not Send.                                                     | Ask for the Send right in that mailbox.                                              |
| "… needs reconnecting. Ask the super admin to reconnect it in Settings › Mailboxes. Gmail on the web still works meanwhile." | The shop's link to that Gmail mailbox has lapsed.                                         | Ask for the mailbox to be reconnected. Mail is not lost; it is waiting in Gmail.     |
| "Gmail is not answering. Try again in a minute; Gmail on the web still works."                                               | Gmail did not answer.                                                                     | Wait a minute and press **Refresh**.                                                 |
| A mailbox's unread count shows "—"                                                                                           | Gmail did not answer for that mailbox, so the count is unknown.                           | Nothing. It is not zero; it fills in at the next check.                              |
| "Add at least one address in To." / "Add a subject."                                                                         | A new message has no recipient or no subject.                                             | Fill the field.                                                                      |
| "Attach at most 10 files." / "The attachments are over 10 MB in all."                                                        | Too many or too large files.                                                              | Send fewer or smaller files, or send a link.                                         |
| "Too late to undo: the message is already on its way."                                                                       | The ten seconds had passed.                                                               | Write a follow-up.                                                                   |
| "Gmail did not confirm the send. Check Sent in a minute before sending again."                                               | The answer to the send was lost on the way.                                               | Look in **Sent** first. Send again only when the message is not there.               |
| "This message went off the first time you pressed Send, as you had written it then. …"                                       | The answer to the first Send was lost, and you changed the text before pressing it again. | Look in **Sent** or **Drafts** for what went, and write a follow-up if it needs one. |
| "Not sent: Gmail did not answer."                                                                                            | The message could not be sent and is still in Drafts.                                     | Open it from **Drafts** and send again.                                              |
| "The review could not be approved or rejected. Try again."                                                                   | The decision was not saved.                                                               | Reload **Reviews** and try the row again.                                            |
| **Approve**, **Reject** or **Answer** is missing on a row                                                                    | You can see the list and may not change it.                                               | Ask for the permission in the table at the top.                                      |

## Behind this guide

- [Inbox and mailboxes](../admin/inbox-and-mailboxes.md): connecting a mailbox, the rights, how mail is shown and sent, drafts, saved replies and Contact Us.
- [Storefront content](../admin/storefront-content.md): reviews, questions and answers, and the FAQ, with their routes.
- [Users, roles and audit](../admin/users-roles-and-audit.md): roles, extra permissions and the audit trail.
- [Communications](../admin/communications.md): which messages the shop sends by itself, such as the email after an answer.
