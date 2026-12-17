# Bug report

Updated 16 December 2026. Everything under "Fixed" is fixed in the test copy and in the real code, and went live on 16 December 2026.

## Fixed: login, sign-up and password reset

| # | What happens now |
|---|---|
| L1 | A wrong current password says "Current password is wrong" and you stay on the Account page |
| L2 | Sign-up lists every problem at once |
| L3 | The username rules are written under the box, and the error says "English letters" |
| L4 | No total limit on tries, for the password or the emailed code. After 10 tries within a minute there is a short pause, which stops programs that guess fast. The limit on how many codes are emailed (1 a minute, 5 an hour) can no longer be bypassed |
| L5 | If the email can't be sent, the app says so and you can ask again straight away |
| L6 | Asking for a second code within a minute says the first one is still the one to use |
| L7 | One account per email, at sign-up and when changing your email |
| L8 | "Forgot password?" from an invite link also joins the budget |
| L9 | An expired or cancelled invite no longer blocks a correct login |
| L10 | A code pasted with a space works |
| L11 | "Email me a code" with nothing typed asks for your username or email |
| L12 | Too-short usernames and passwords say how long they must be |
| L13 | You can log in with your email as well as your username |
| L14 | Switching between "Log in" and "Create account" keeps what you typed |

## Fixed: rest of the app

| # | What happens now |
|---|---|
| A1 | One tap opens one edit window, and one X closes it (the bug in the video) |
| A2 | Moving a category keeps the past spending of its removed subcategories |
| A3 | On a slow connection, a page or month you already left can't appear over the new one |
| A4 | Amounts too wide for the Income / Spent / Balance boxes shrink to fit. Trial: keep it only if it looks good |
| A5 | `12,50` is saved as 12.50 |
| A6 | Removing someone also cancels the budget's open invite links |
| A7 | A monthly email that fails to send is tried again the next day |
| A8 | Entries and maaser payments dated before 2026 are refused. Older entries can still be viewed and edited |

## Going live

No database changes are needed. Rehearsed on 16 December 2026 with a made-up database: old code to new, and back.

## Leaving as is

- Partner's new entries appear after reloading the app.
- "Budget not found" for someone who has no budget.
- Badly formed requests that the app itself never sends get a "Something went wrong" error. No data is affected. Its test was removed on 17 December 2026 at Eli's request, so it doesn't show up in every run. If we ever fix it, test these four, which should answer 400 and not 500:
  - a new expense whose `category_id` is `{}`
  - a new default expense with no `category_id`
  - a new default expense whose `category_id` is `{}`
  - a new category whose `parent_id` is `{}`
