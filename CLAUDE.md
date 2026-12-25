# dChat - standing rules for Claude Code

Read this file at the start of every session. These rules win over anything older in the chat.

## SIR'S SCREENS WIN
The PDFs in `C:\Users\91638\Desktop\Dolluzcorp\dApps\dChat\Form sir\Screens` (F1, F2, dAdmin) are the spec. Never add a feature, an option or any UI that is not in them unless Pavithran asks for it. The only other exception is a later written instruction from sir, which overrides the screen it touches (for example: no member limit on a group, and sir is not auto-added to groups). Never copy the PDFs into the repo: it is public. Read them where they are.

### Channels, the way the screens have them
Channels are in sir's screens (F2 pages 6, 7, 9 and 10; F1 pages 2, 4 and 7) and they stay. What the screens never show is a user creating one, so:

- A channel is created in dAdmin only. The Create workspace form carries "Starter channels", pre-filled with `# general` and `# daily-updates` (F2 page 6), and a workspace card shows its channel count.
- Who may create one follows the "Who can create channels" setting (F2 page 9).
- Every member of a workspace is in all of its channels automatically, new members included, and nobody can leave one. A channel is the workspace talking to itself.
- The New chat dialog inside dChat offers Direct message and Group only (F1 page 3). There is no way to make a channel from inside dChat.

## What dChat is
- Private, invite-only chat for Dolluz Corp: clients talk with the Dolluz employees mapped to their team, and with Dolluz leadership. Main purpose: resolve escalations fast.
- Web app at dchat.dolluzcorp.com. Mobile apps come later (not in this build).
- Design references (frozen): "dChat F1" (chat app, everyone), "dChat F2" (admin features inside dChat), "dChat in dAdmin" (setup pages inside dAdmin).
- Build spec: dChat_Build_Prompt_for_Pavithran.txt (v6) plus dChat_Addendum_06_Fixes.txt. Where they differ, Addendum 06 wins.

## House pattern (copy dSlip exactly)
- Create React App (react-scripts 5.0.1), React 19, Express 5, mysql2. Same as dSlip.
- One folder holds front end and back end: root `server.js`, `config/db.js` (pool factory, copy dSlip's, timezone "+05:30", dateStrings ["DATE"]), routes in `src/backend_routes/*_server.js`, shared helpers in `src/backend_routes/utils/`.
- `.vscode/launch.json` "Run Backend" (F5) starts server.js. `npm start` runs the React app on 3000.
- Backend port: **4015**. Own database: **dchat**. Reads `dadmin` (employees, login tables) and `depr` (client companies and stakeholders) read-only, except the new rows/columns listed below.
- Add Socket.IO on the same Express server. Run as ONE pm2 process (fork mode, not cluster).
- CORS, error handler and crash guards: copy dSlip's server.js pattern; production origin https://dchat.dolluzcorp.com.

## Never break other apps
- Never change existing dAdmin, dSlip, dEpr, Inside D or dNews behaviour. dAdmin work happens on its own branch and only ADDS the dChat menu group, its pages, routes and the Access Center entry. List every dAdmin file you touch.
- Database changes to `dadmin` or `depr`: new columns/rows only, never touching old data. Write them as SQL files in `sql/handover/` for Shoban to run by hand. Never run them yourself.
- Never write to the dEpr database. Read only.

## Login and access (copy dSlip's Login_server.js pattern)
- APP_KEY = "dChat". New column `dadmin.employee.app_dChat` gates access (like app_dSlip). Every request and every socket event checks it.
- Accept `dChat_token` or the shared `dolluzcorp_token` cookie, verified with the shared JWT_SECRET. Reuse `login_app_config`, `login_otp` (bcrypt-hashed, attempt limit) and `login_session_revoke` from dadmin, keyed by app_key.
- Unlike dSlip, dChat tokens MUST carry an expiry: 7 days on web, 30 days on mobile.
- Revoke, deactivate or Block must cut access within 1 minute, including open sockets (re-check every 60 s and on every event).
- Client users: their own secret (CLIENT_JWT_SECRET), never the shared one. Email + OTP first; after the first OTP they set a password.
- All coupling to dAdmin lives in `server/auth/dadmin.js`. All coupling to dEpr lives in `server/auth/depr.js`.

## Privacy, security, HIPAA
- Build HIPAA-ready. Only demo data until Shoban confirms the DigitalOcean BAA is signed.
- Emails (SendGrid, dNews) NEVER contain message text, file names or patient details. Only "You have a new message, open dChat".
- Logs never contain message text, file contents, OTPs, tokens or passwords.
- Every query and socket event is scoped to the user's teams on the server. A client must never read, search, download, call or receive events from another team. Write tests that prove it.
- Files and voice notes: private storage, short-lived signed URLs after a permission check. Type allowlist + magic-byte check + EXIF strip. Virus scan sits behind a setting that stays OFF until the server RAM upgrade.
- Parameterized SQL only. Helmet, strict CSP, rate limits on login, OTP, send and upload.
- This repo is PUBLIC for now: never commit .env, keys, real emails, real names or real client data. Commit only .env.example with empty values.
- **No password, token or key in any committed file. Ever.** That includes test fixtures and example files: an example file is committed, so it holds empty values and says so in its first line. Before committing a file whose job is to hold credentials, open it and read it; the name is not proof it is empty.
- **The frozen design PDFs live outside the repo and are never copied into it.** Read them where they are.
- **Tests never touch real data.** The smoke suite works in a test client with a team of its own, created for that purpose, and refuses to run anywhere else. Never point it at a real client, a real team or a real person's account. Anything a test leaves behind that it cannot remove is reported, not left quietly.

## Text and style
- Never use em dash or en dash anywhere: UI text, code comments, emails, docs, commit messages, README. Use a plain hyphen "-".
- Brand: orange #E8520A (large/decorative), #C4430A (text on white), navy #0D1B2A, warm paper #FBFAF7. Fonts as in the F1 screens.
- Left rail shows icon + label on every page (Chats, Escalations, Files, People, Mailbox, Apps, Command centre).
- Think like a basic user: anything a user can create, they can edit, remove or cancel. Disabled buttons say what is missing. Every clickable thing has a pointer cursor and hover.

## "NO FILL" and "HAS FILL" are notes to me, not instructions to you
Every prompt written for me starts with one of these two words. They tell me
whether I have to edit the prompt before I paste it:

- **NO FILL** - nothing in it for me to replace. Paste as it is.
- **HAS FILL** - it contains `[FILL: ...]` parts I replace with my own values
  first.

They say nothing about how to do the work, and by the time you read one I have
already done what it asks of me. Ignore the word and read the rest.

## Working rules
- **IMPLEMENT ONLY. No smoke runs, no screenshots, no full test suites
  unless I ask for them.** Lint and the build must pass, and that is the
  bar before you report. I test by hand. One full smoke run only, before a
  push at the end of a phase. This rule wins over the screenshot and smoke
  rules further down.
- Plan first, code second. Send the plan and wait for "OK" before coding.
- Small commits on branch feature/dchat. No push to production, no deploy, until Shoban says so.
- **Never push. Never open a pull request. Never merge.** Local work stays local. Commit only when asked.
- **Commit each round once it has been tested and passed**, as its own commit with a message that says what changed and why. Do not commit a round before I have tested it.
- "RUN SQL" must list EVERY handover file not yet confirmed run, in order, and nothing else. Never run SQL yourself: the files are for Shoban to run by hand.
- **Every DELETE and every UPDATE in any SQL file, handover or local, saves `@@SQL_SAFE_UPDATES`, sets it to 0, runs, and restores it immediately after.** Workbench runs with safe update mode on by default and refuses any DELETE or UPDATE whose WHERE does not use a key, with error 1175. A file that stops halfway is worse than one that never started, so the file handles it rather than asking the person running it to. Save the old value into a variable and put it back, never just `SET SQL_SAFE_UPDATES = 1`: that would turn the guard ON for somebody who had it off on purpose.
- **The guard comes off as late as possible and goes back on at once: checks and SELECTs first, `SET SQL_SAFE_UPDATES = 0` on the line before the first write, the old value back on the line after the last one.** Never at the top of the file. A check that stops on an error must leave safe update mode exactly as it found it; a file that turns the guard off and then fails a check has left the person's session unguarded without telling them.
- **Every string variable or literal compared to a column carries `COLLATE utf8mb4_unicode_ci`.** The tables are `utf8mb4_unicode_ci` and a Workbench connection is usually `utf8mb4_0900_ai_ci`. A user variable takes the connection's collation, so comparing one to a column is a tie neither side wins and MySQL refuses it with error 1267, "illegal mix of collations". Pin it where the variable is set, once, rather than at every place it is read.
- **Never start or stop my dev servers.** The backend on 4015 and the React
  app on 3000 are mine and they are already running. Do not run them, do not
  restart them, do not kill them, and never take a port they are on. If one
  is down, or a change needs a restart, say so and wait for me.
- My laptop is slow. Reuse a few browser tabs for testing instead of opening new ones.
- After any change, report in this format: "I changed X on page Y (User side or Admin side). Log in as Z. Test it like this: 1, 2, 3."
- Never claim something works because tests pass. Open the screen and check the real behaviour.
- **Screenshots only when I ask for them** - see the implement-only rule at
  the top of this section. When I do ask: they are of the real screen, in the
  state I will see it, and a measurement is not proof. Take them with
  `npm run shots` or the same way, at 1920x1080, 1366x768 and 125% zoom, in
  every state the thing has: open, closed, hovered, empty, failed. Look at
  them yourself before reporting, and list the files. They go in
  `e2e/screens/`, which is gitignored and never committed.
- Change only what I asked. If a fix needs a shared file (styles, buttons, forms, login), say so before changing it and name every screen that uses it.
- Every report ends with "Also changed": each file and screen touched that I did not ask for, or "nothing else".
- After any change to shared code, re-check sign-in (staff and client) in the browser: empty form = button grey, autofill works, no error on load.

## Quality rules
- There is a Playwright smoke test in the repo, `npm run test:smoke`. It drives the real app in a browser with two accounts, staff and client, whose logins come from a seed or fixture file and are never real passwords. It checks the basics: sign-in (empty form = button disabled, no error on load, autofill enables it, wrong password shows an error, sign-out ends the session), send/edit/delete a message with both sides seeing it live, hover a message and move to the toolbar to add and remove a reaction, upload/preview/download/delete a file, the unread badge on the Chats rail and in the tab title clearing when read, raise/acknowledge/resolve an escalation with its badges and toast, every disabled button saying what is missing, and a pointer cursor on everything clickable.
- Run `npm run test:smoke` when I ask, and once before a push at the end of
  a phase. Not before every report: see the implement-only rule above.
- Every new feature adds its own smoke step in the same round it is built.
  The step is written then, even though it is not run then.
- Keep rounds small: at most 3 BIG items per round unless I say otherwise.
- **Small changes ride along with the next big round**, as add-ons on top of
  those 3 big items, rather than becoming a round of their own. A one line
  fix does not earn its own build, report and test sitting. Riding along
  means each sitting tests more at once. A small add-on is still reported
  and still gets its own smoke step; it just does not get its own round.
- Before reporting, use the changed screens like a basic user, not a developer: can I create, edit, delete, undo, cancel? Does anything look or behave differently from the F1 and F2 designs?
