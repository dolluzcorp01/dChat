# dChat

Private, invite-only chat for Dolluz Corp. Clients talk with the Dolluz
employees mapped to their team, and with Dolluz leadership. The point of it is
to resolve escalations fast.

Web app at dchat.dolluzcorp.com. Mobile comes later, not in this build.

Setup lives in dAdmin, under Management Apps, the same way dSlip's and
dAttendance's does. The chat app itself is this repository.

Read `CLAUDE.md` before changing anything. It is the standing brief and it wins
over anything older.

## Status

Phase 1 is built: all ten steps. The runtime, the design tokens and app
shell, the handover SQL, the two coupling modules, staff sign-in, the one
minute cut-off, dChat's place inside dAdmin, the setup API, all five admin
screens, teams and membership, invites and blocks, and the isolation tests
that guard the lot. A Dolluz employee with dChat access can sign in with
their password and an emailed code, see the left rail the server allows
them, and sign out. An admin can set up a client end to end in dAdmin:
create the workspace from dEpr, give it teams, map employees to them and
invite the client's own people. The destinations behind the rail are still
placeholders: conversations arrive in phase 2.

Taking somebody's access away now reaches them while they are sitting there.
Revoking a session, deactivating an employee or switching dChat off for them
ends their open connection and returns their browser to the sign-in screen,
with the reason, inside the minute. Removing somebody from a team does not
sign them out, but it does stop that team's events reaching them, just as
quickly.

dChat's setup lives on five pages inside dAdmin, under Management Apps. Those
screens call dAdmin's own backend, which forwards to dChat server to server
with a shared key and the acting admin's employee id. dChat checks that admin
against the directory itself, limits a Sub Admin to the clients listed for
them, and records every change in a trail that cannot be edited or deleted.
dAdmin never reads or writes the dchat database.

Configure Clients, Settings and Setup History are built. Teams and Mapping
and Invites and Access are not: an invite cannot exist without a team to
point at, so both screens land with the teams work in step 10, along with
the isolation tests that prove a Sub Admin cannot see past their own scope.

Most of what the Settings screen offers is marked "Not in force yet". Those
settings are saved now and read when messaging, files and calls arrive in
phase 2. The marker comes from a list on the dChat server rather than from
the screen, so a setting stops being marked in the same change that starts
reading it.

## What is in here

One folder holds both halves, as every other dApp does.

| Path | What it is |
|---|---|
| `server.js` | The Express server. Port 4015. |
| `config/db.js` | Connection pool factory, one pool per database. |
| `src/` | The React front end. |
| `src/backend_routes/` | API route modules, and shared helpers under `utils/`. |
| `server/auth/` | All coupling to dAdmin and dEpr, and the gate: the one place that decides whether somebody is still allowed. |
| `server/realtime/` | The Socket.IO gateway and the sixty second sweep. Same Express server, same process. |
| `server/setup/` | The setup gate: who may change dChat's setup, and over which clients. Called only by dAdmin's backend. |
| `sql/handover/` | Database changes for someone to run by hand. |
| `docs/` | The build plan. Not committed while this repo is public. |

## Running it locally

You need Node 18 or newer and a local MySQL. Node 22 is what this was built
against.

**1. Install.**

```
npm install
```

**2. Make your .env.**

```
cp .env.example .env
```

Then fill it in. Every value is empty on purpose. The two signing keys are
explained in the file itself: one is shared with the rest of the suite and one
must be generated fresh for dChat.

Generate the two values that are dChat's own, one at a time, and paste each
into `.env` yourself:

```
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

That is `CLIENT_JWT_SECRET` and `DCHAT_SETUP_KEY`. Run it twice and use a
different value for each: they protect different things, and one leaking must
not hand over the other.

**`DCHAT_SETUP_KEY` goes in dAdmin's `.env` too, with the same value**, next to
`DCHAT_API_URL` (locally `http://localhost:4015`, in production
`https://dchat.dolluzcorp.com`). dAdmin's setup screens are refused by dChat
without it. dChat itself will not start without the key, on purpose: a missing
key and a wrong key look identical from dAdmin, and the difference is an
afternoon.

**DB_USER must not be root.** The server refuses to start as root, and says so.
Root bypasses every grant in `sql/handover`, so the limits dChat relies on
would not be in force and nothing would look wrong. Run handover 005 to create
the `dchat_app` account and use that.

**The database connection is always encrypted.** Locally that needs no setup:
MySQL 8 enables TLS with a certificate it signs for itself at install time, and
dChat uses it without checking it, because the connection does not leave the
machine. In production `DB_SSL_CA` is required and the server refuses to start
without it.

The server refuses to start if the database settings are missing, and tells you
which ones. That is deliberate: a missing value that only surfaces when
somebody tries to sign in is a value that looks present for as long as nobody
looks.

**3. Set up the databases.**

Not needed for step 1, and the health check will simply report the database as
unreachable until you do it. From step 4 onward it is required.

The files in `sql/handover/` change `dadmin` and `depr`. **Run them against
local copies only, never against production.** The order and the exact commands
are in the build plan, and each file says at the top whether it is safe to run
twice.

**4. Start the backend.**

Press F5 in VS Code and pick "Run Backend", or:

```
node server.js
```

It listens on 4015 and prints the health URL.

**5. Start the front end.**

```
npm start
```

React runs on 3000 and talks to the backend on 4015. In development the two are
separate; in production the backend serves the built bundle from the same
origin.

## Checking it works

```
curl http://localhost:4015/api/health
```

You get back the app name, whether each of the three databases is reachable
(dChat's own, plus dAdmin and dEpr reported separately), and how long the
process has been up. It answers 200 whenever the process is alive, even when a
database is not, because those are two different questions and collapsing them
hides which one failed. dChat can be perfectly alive and unable to sign anybody
in, and that is worth seeing in one request.

## Scripts

| Command | What it does |
|---|---|
| `npm start` | React dev server on 3000 |
| `npm run build` | Production bundle into `build/` |
| `npm test` | Front end tests |
| `npm run test:server` | Boundary tests and the timed cut-off tests. No database, runs anywhere. Takes about eight seconds, because some of it is genuinely waiting on a clock. |
| `npm run test:grants` | Asks MySQL whether the grants really hold. Needs a local database with every handover file applied. Writes nothing. |
| `npm run test:isolation` | Asks MySQL whether the team and scope isolation really holds, with the real joins, the real generated columns and the real constraints. Needs the same local database. Writes TEST rows and deletes them again, before it starts as well as after it finishes. Never touches dadmin or depr. |
| `node server.js` | API on 4015 |

## House rules worth knowing before you commit

- **This repository is public.** Never commit `.env`, keys, real email
  addresses, real names or real client data. Only `.env.example`, with empty
  values.
- **No em dashes or en dashes anywhere.** Plain hyphens, in UI text, comments,
  emails, docs and commit messages.
- Work on `feature/dchat`. Small commits. No push and no deploy until asked.
- Parameterized SQL only, everywhere, with no exceptions.
- Logs never carry message text, file contents, one-time codes, tokens or
  passwords.
