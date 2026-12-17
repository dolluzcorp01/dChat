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

Phase 1, step 1 of 10: the runtime. There are no features yet. The server
starts, answers a health check and refuses anything else. Sign-in arrives in
step 5.

## What is in here

One folder holds both halves, as every other dApp does.

| Path | What it is |
|---|---|
| `server.js` | The Express server. Port 4015. |
| `config/db.js` | Connection pool factory, one pool per database. |
| `src/` | The React front end. |
| `src/backend_routes/` | API route modules. Empty until step 5. |
| `server/auth/` | All coupling to dAdmin and dEpr. Empty until step 4. |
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

You get back the app name, whether the database is reachable, and how long the
process has been up. It answers 200 whenever the process is alive, even when
the database is not, because those are two different questions and collapsing
them hides which one failed.

## Scripts

| Command | What it does |
|---|---|
| `npm start` | React dev server on 3000 |
| `npm run build` | Production bundle into `build/` |
| `npm test` | Tests |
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
