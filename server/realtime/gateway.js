// ============================================================================
//  The Socket.IO gateway, and the one minute cut-off.
//
//  THE PROBLEM THIS SOLVES. A REST request is checked when it arrives, so
//  revoking somebody takes effect on their very next click. A socket is
//  checked when it OPENS and then stays open for hours. Without something
//  here, an administrator could revoke an account at nine o'clock and the
//  browser already connected would keep receiving every message in every
//  team until the person closed the tab. CLAUDE.md gives that one minute,
//  and this file is the whole of how that is kept.
//
//  THREE CHECKS, NOT ONE:
//
//    1. On connect. Same gate as a REST request. A socket cannot be opened
//       by a token that would be refused by a page load.
//
//    2. On every inbound event. An event arriving on an open connection is
//       a request like any other and is treated as one. Answered from a
//       five second memory of the last check, so a burst of typing is not a
//       burst of queries, and five seconds is well inside the minute.
//
//    3. On a sweep, every sixty seconds. This is the one that matters,
//       because a connection sitting there receiving messages sends nothing
//       and would never trip check 2. The sweep re-asks for every open
//       connection whether that person is still allowed and still in the
//       same teams, with no cache at all.
//
//  WHAT THE SWEEP CATCHES. Revoked, deactivated, dChat access switched off,
//  the employee record deleted, a client user blocked, and removal from a
//  team. The first five end the connection. The last one does not: being
//  taken off one team is not being thrown out of dChat, so the connection
//  stays and simply leaves that team's room, which stops the events.
//
//  TWO THINGS THAT LIVE ON THIS CONNECTION AND NOWHERE ELSE: who is online,
//  and who is typing. Both are true only while a socket is open, so neither
//  is written down. See realtime/presence.js for why that is the honest
//  answer rather than the lazy one.
//
//  TYPING IS SCOPED LIKE EVERYTHING ELSE. "X is typing" names a person in a
//  conversation, so it is only ever sent to people who may read that
//  conversation, and the right to read it is re-read from the database
//  rather than taken from the event. CLAUDE.md: every socket event is
//  scoped to the user's teams on the server.
//
//  ONE PROCESS. pm2 fork mode, never cluster. Socket.IO in cluster mode
//  needs an adapter to pass events between workers, and without one the
//  symptom is messages that arrive for some people and not others,
//  intermittently. CLAUDE.md says one process and this is why.
// ============================================================================

const { Server } = require("socket.io");

const sessionGate = require("../auth/session");
const presence = require("./presence");
const lastSeen = require("../../src/backend_routes/utils/last_seen");
const presenceDay = require("./presence_day");
const conv = require("../../src/backend_routes/utils/conversations");
const { sameTeams } = require("../../src/backend_routes/utils/teams");
const { getSetting } = require("../../src/backend_routes/utils/settings");
const personPref = require("../../src/backend_routes/utils/person_pref");
const launcher = require("../../src/backend_routes/utils/launcher");

const isProd = () => process.env.NODE_ENV === "production";

// How long a connection may answer an event from its last check before it
// has to ask again. Short enough to be invisible inside the one minute
// promise, long enough that a busy conversation is not a query per keypress.
const EVENT_CACHE_MS = 5 * 1000;

// THE DEADLINE IS NOT THE INTERVAL, and conflating the two is how a promise
// of "within a minute" quietly becomes "a minute and a bit".
//
// session_recheck_seconds is the DEADLINE: the longest anybody may keep a
// connection after their access is taken away. The worst case for a single
// connection is a revoke landing one millisecond after a sweep passed it,
// so it waits a whole interval, plus however long that sweep then takes to
// reach it. Sweeping every sixty seconds therefore misses a sixty second
// deadline, every time, by the duration of the sweep.
//
// So the sweep runs at a fraction of the deadline, leaving the rest as room
// for the sweep itself. At the shipped sixty seconds that is a sweep every
// forty eight, and twelve seconds of headroom for a server with a lot of
// connections and a slow moment.
const DEADLINE_MIN_SECONDS = 5;
const DEADLINE_MAX_SECONDS = 60;
const SWEEP_FRACTION = 0.8;

const intervalFor = (deadlineSeconds) =>
    Math.max(1, Math.round(deadlineSeconds * SWEEP_FRACTION));

// ── Cookies off a raw header ─────────────────────────────────────────────
// A socket handshake is not an Express request, so cookie-parser has not run
// and there is no req.cookies. Six lines rather than a dependency.
//
// Split on the FIRST "=" only: a cookie value may contain more of them.
function cookiesFrom(header) {
    const out = {};
    if (!header || typeof header !== "string") return out;
    for (const part of header.split(";")) {
        const at = part.indexOf("=");
        if (at < 1) continue;
        const name = part.slice(0, at).trim();
        if (!name) continue;
        try {
            out[name] = decodeURIComponent(part.slice(at + 1).trim());
        } catch (e) {
            out[name] = part.slice(at + 1).trim();
        }
    }
    return out;
}

// ── Rooms ────────────────────────────────────────────────────────────────
// Two kinds, and both are prefixed so a team id can never be mistaken for a
// person's id. Everything dChat ever emits goes to one of these, never to a
// bare socket id, so an event cannot be addressed to a connection whose
// right to receive it has not been established.
const personRoom = (actor) =>
    actor.kind === "client" ? `user:c:${actor.client_user_id}` : `user:e:${actor.emp_id}`;

const teamRoom = (teamId) => `team:${teamId}`;

// member_key -> the zone last written. One pm2 process in fork mode holds
// every connection, so this map is enough to keep a reconnect from being
// a write.
const zoneSeen = new Map();

function rememberZone(memberKey, zone) {
    const want = String(zone || "").trim();
    if (!memberKey || !want) return;
    if (zoneSeen.get(memberKey) === want) return;
    zoneSeen.set(memberKey, want);
    personPref.setPref(memberKey, "device_zone", want)
        .then((said) => {
            // Refused, so do not remember it as written: the next
            // connection should try again rather than stay silent.
            if (!said || !said.ok) zoneSeen.delete(memberKey);
        })
        .catch((e) => {
            zoneSeen.delete(memberKey);
            console.error("device zone could not be written:", e.message);
        });
}

// How long a socket may say "X is typing" into one conversation before its
// right to be in that conversation is read again. Typing fires every few
// seconds while somebody types, and a database read per keystroke would
// make the cheapest event in the app the most expensive one. Ten seconds is
// well inside the minute CLAUDE.md gives for cutting access, and being
// taken out of a conversation mid-sentence costs at most one stray dot.
const TYPING_SCOPE_CACHE_MS = 10 * 1000;

// Nobody's "typing" flag outlives this without being said again. A browser
// that is closed mid-sentence never sends the stop, so the receiver expires
// it rather than leaving somebody typing forever.
const TYPING_TTL_MS = 6 * 1000;

// ── How often to sweep ───────────────────────────────────────────────────
// Re-read each time round, so changing the setting takes effect on the next
// sweep rather than at the next restart. Falls back to the promise itself if
// the setting cannot be read.
async function deadlineSeconds() {
    try {
        const raw = Number(await getSetting("session_recheck_seconds"));
        if (!Number.isFinite(raw)) return DEADLINE_MAX_SECONDS;
        return Math.min(DEADLINE_MAX_SECONDS, Math.max(DEADLINE_MIN_SECONDS, Math.round(raw)));
    } catch (e) {
        return DEADLINE_MAX_SECONDS;
    }
}

// ── Cutting somebody off ─────────────────────────────────────────────────
// Told, then disconnected. A socket that simply vanishes makes the front end
// show a reconnecting spinner for somebody who will never be let back in,
// and they are left guessing. One event carrying the server's own wording,
// then the connection closes.
function cutOff(socket, message) {
    try {
        socket.emit("session:ended", { message });
    } catch (e) {
        // Already gone. Nothing to say.
    }
    socket.disconnect(true);
}

// ── Attach ───────────────────────────────────────────────────────────────
// options.gate and options.principalFromCookies exist so a test can drive
// the cut-off with a directory it controls, and so the timing can be proved
// in seconds rather than in minutes. Neither is used in production: the
// defaults are the real gate and the real cookie reader.
function attach(httpServer, options = {}) {
    const gate = options.gate || sessionGate.gate;
    const readPrincipal =
        options.principalFromCookies ||
        require("../../src/backend_routes/Login_server").principalFromCookies;
    const fixedSweep = options.recheckSeconds;
    // Also test-only. A real connection may answer five seconds of events
    // from one check; a test that had to sit through that for every case
    // would take a minute to run and would stop being run.
    const eventCacheMs =
        options.eventCacheMs === undefined ? EVENT_CACHE_MS : options.eventCacheMs;

    const allowedOrigins = [
        "https://dchat.dolluzcorp.com",
        "https://dadmin.dolluzcorp.com",
    ];

    // One answer about origins, asked by two things: the CORS headers below
    // and the handshake check beside them.
    const originOk = (origin) => {
        if (!origin) return true;          // no Origin: not a browser page
        const normalized = String(origin).replace(/\/$/, "");
        if (allowedOrigins.includes(normalized)) return true;
        if (!isProd() && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) {
            return true;
        }
        return false;
    };

    const io = new Server(httpServer, {
        // THE HANDSHAKE ITSELF, before anything else looks at it.
        //
        // The CORS block below is what a BROWSER obeys, and it covers the
        // first call because that one is ordinary HTTP. A websocket upgrade
        // is not refused by the browser's own rules in the same way, so the
        // origin is checked here as well, by the server, where nothing can
        // decline to enforce it. Belt and braces, from the security review
        // of 29 December.
        allowRequest: (req, done) => {
            if (originOk(req.headers.origin)) return done(null, true);
            console.error("❌ Socket handshake refused by origin:", req.headers.origin);
            // The second argument is "allowed". false sends the client a
            // plain refusal with nothing in it about why.
            return done(null, false);
        },
        // Same answer as the Express CORS delegate, for the same reasons. A
        // websocket handshake is a cross-origin request and is refused by
        // default, so this is not optional.
        cors: {
            origin: (origin, cb) => (
                originOk(origin) ? cb(null, true) : cb(new Error("Not allowed by CORS"))
            ),
            credentials: true,
        },
        // The cookie has to come with the handshake or there is nobody to
        // check. Polling first, then an upgrade, because a corporate proxy
        // that blocks websockets should degrade rather than fail.
        transports: ["polling", "websocket"],
        // A dead connection should be noticed in well under the minute this
        // file is about, so a sweep is not counting sockets that are already
        // gone.
        pingInterval: 20 * 1000,
        pingTimeout: 20 * 1000,
        maxHttpBufferSize: 1e6,
    });

    // ── Check 1: on connect ──────────────────────────────────────────────
    io.use(async (socket, next) => {
        const cookies = cookiesFrom(socket.handshake.headers.cookie);
        const read = readPrincipal(cookies);
        if (read.error) return next(new Error(read.error.message));

        const decision = await gate(read.principal);
        if (!decision.ok) return next(new Error(decision.message));

        socket.data.principal = read.principal;
        socket.data.actor = decision.actor;
        socket.data.teams = decision.teams;
        socket.data.checkedAt = Date.now();
        next();
    });

    io.on("connection", (socket) => {
        const actor = socket.data.actor;

        socket.join(personRoom(actor));
        for (const id of socket.data.teams) socket.join(teamRoom(id));

        // ── Check 2: every inbound event ─────────────────────────────────
        // Socket.IO runs this before the handler for anything the client
        // sends. A refused event does not just fail: the connection is cut,
        // because an event from somebody who is no longer allowed means the
        // sweep has not come round yet and there is no reason to wait for it.
        socket.use(async (packet, next) => {
            const age = Date.now() - (socket.data.checkedAt || 0);
            if (age < eventCacheMs) return next();

            try {
                const decision = await gate(socket.data.principal);
                if (!decision.ok) {
                    // A directory we cannot reach is not a reason to throw
                    // somebody out. The event is refused, the connection
                    // stays, and the sweep will try again.
                    if (decision.reason === "unreachable") {
                        return next(new Error(decision.message));
                    }
                    cutOff(socket, decision.message);
                    return next(new Error(decision.message));
                }
                applyDecision(socket, decision);
                next();
            } catch (e) {
                console.error("socket event check failed:", e.message);
                next(new Error("dChat cannot reach its directory right now. Try again shortly."));
            }
        });

        // Who the server thinks you are, and which teams it is currently
        // willing to deliver to you. A real event, and the one a test uses
        // to prove the per-event check without waiting for a sweep.
        socket.on("session:whoami", (ack) => {
            if (typeof ack !== "function") return;
            ack({
                name: actor.name,
                kind: actor.kind,
                teams: socket.data.teams,
            });
        });

        // ── Who is online ────────────────────────────────────────────────
        // Announced to the team rooms this person is in, and only those. A
        // dot is a small thing to leak, but "everybody at Dolluz who is at
        // their desk" is not something a client should be able to collect.
        const myKey = conv.memberKeyOf(actor);

        function announcePresence() {
            const status = presence.statusOf(myKey);
            // THE STATUS MESSAGE RIDES WITH THE DOT. It is a short line this
            // person wrote about themselves and it goes to the same audience
            // the dot goes to - their own teams - so a screen that draws one
            // does not need a second request for the other.
            const note = presence.noteOf(myKey);
            const payload = {
                member_key: myKey,
                status,
                status_message: note.status_message,
                dnd_until_ms: note.dnd_until_ms,
            };
            for (const id of socket.data.teams) {
                socket.to(teamRoom(id)).emit("presence:changed", payload);
            }
            // THE ROLLUP THE F2 PRESENCE REPORT READS, and the only thing
            // written down about when anybody was online. Employees only,
            // refused for a client in presence_day.js and again by a CHECK
            // on the table. Never awaited and it cannot throw in here: a
            // dot must not be able to break a socket.
            presenceDay.record(myKey, status).catch(() => {});
        }

        // ── THE DEVICE ZONE THIS PERSON IS CONNECTING FROM ───────────────
        // Nobody chooses it and nobody is shown it: the browser reports
        // what it is set to and the server writes it down. Its ONLY use
        // is the scheduling hint sir settled on 22 December - "That's
        // 7:30 PM for Pavithran" under a time picker - so somebody
        // setting an ETA can see what hour it lands on for the person who
        // has to meet it.
        //
        // It is not used to draw anybody's own screen. Their screen
        // follows their own device and asks the server nothing, which is
        // the whole of rule A.
        //
        // Written only when it has CHANGED, because a laptop reconnecting
        // every time its lid opens must not be a write every time. An
        // unknown name is refused by person_pref rather than stored, and
        // a failure here is logged and swallowed: a hint nobody has
        // noticed yet must never be able to break a connection.
        rememberZone(myKey, socket.handshake.auth && socket.handshake.auth.zone);

        // ── WHAT THEY LAST SAID ABOUT THEMSELVES ─────────────────────────
        // Away, or do not disturb until a moment, or a status message: all
        // three are decisions kept in person_pref, and presence holds only a
        // fast copy. Loaded here, once, so a restart does not forget that
        // somebody went quiet at 4:55 and so the first dot this connection
        // announces is already right.
        //
        // Not awaited: a dot must not hold up a connection, and the default
        // while it is in flight is the ordinary one.
        personPref.prefsFor(myKey)
            .then((prefs) => {
                if (presence.setNote(myKey, personPref.noteOf(prefs))) announcePresence();
            })
            .catch((e) => console.error("could not read a status:", e.message));

        if (presence.join(myKey, socket.id)) announcePresence();
        // On the way in as well as on the way out: see utils/last_seen.js.
        lastSeen.touch(myKey);

        // The browser says when its tab has been hidden long enough to call
        // somebody away. The server does not guess it: a server-side idle
        // timer would be measuring the connection, not the person.
        socket.on("presence:away", (payload) => {
            const away = Boolean(payload && payload.away);
            if (presence.setAway(myKey, socket.id, away)) announcePresence();
        });

        // The status of named people, asked for once when a screen opens so
        // it does not have to wait for somebody to change. Only people the
        // asker already knows about: the keys come back from routes that
        // have done their own scoping, and an unknown key simply answers
        // offline rather than saying whether it exists.
        socket.on("presence:ask", (payload, ack) => {
            if (typeof ack !== "function") return;
            const keys = Array.isArray(payload && payload.member_keys)
                ? payload.member_keys.slice(0, 200).map((k) => String(k).slice(0, 40))
                : [];
            // THE NOTES COME WITH THE DOTS. The People page draws a status
            // message and a do not disturb beside every name, and asking for
            // the two separately would be two requests for one row of
            // screen. Same audience rule: the caller has already decided who
            // this person may know about.
            ack({
                presence: presence.statusFor(keys),
                notes: presence.notesFor(keys),
            });
        });

        // ── Who is typing ────────────────────────────────────────────────
        // The only inbound event in dChat that fans out to other people, so
        // it is the only one that needs its own scope check. It asks
        // utils/conversations, the same wall every REST route goes through,
        // and caches the answer for ten seconds per conversation.
        const typingScope = new Map();   // conversation_id -> { at, ok, members }

        socket.on("typing", async (payload) => {
            const id = Number(payload && payload.conversation_id);
            if (!Number.isInteger(id) || id <= 0) return;
            const typing = Boolean(payload && payload.typing);

            let scope = typingScope.get(id);
            if (!scope || Date.now() - scope.at > TYPING_SCOPE_CACHE_MS) {
                try {
                    const row = await conv.loadConversation(id, socket.data.actor, socket.data.teams);
                    // Reading is not enough. Somebody who may read a public
                    // channel they have not joined is not in it, and should
                    // not be able to put their name at the bottom of it.
                    const ok = Boolean(row && row.conv_member_id && !row.archived_time);
                    const members = ok
                        ? (await conv.memberKeysOf(id)).map((m) => m.member_key)
                        : [];
                    scope = { at: Date.now(), ok, members };
                    typingScope.set(id, scope);
                } catch (e) {
                    // A database that cannot answer is not a reason to
                    // guess. No dot is the safe answer.
                    console.error("typing scope check failed:", e.message);
                    return;
                }
            }
            if (!scope.ok) return;

            for (const key of scope.members) {
                if (key === myKey) continue;
                socket.to(`user:${key}`).emit("typing:changed", {
                    conversation_id: id,
                    member_key: myKey,
                    name: actor.name,
                    typing,
                    // So the receiver can expire it without a stop event.
                    expires_in_ms: TYPING_TTL_MS,
                });
            }
        });

        socket.on("disconnect", () => {
            // Everybody this person was typing to is told at once, rather
            // than waiting out the six seconds, because a closed tab is a
            // definite answer and the expiry is only there for the cases
            // that are not.
            for (const [id, scope] of typingScope) {
                if (!scope.ok) continue;
                for (const key of scope.members) {
                    if (key === myKey) continue;
                    socket.to(`user:${key}`).emit("typing:changed", {
                        conversation_id: id, member_key: myKey, name: actor.name, typing: false,
                    });
                }
            }
            typingScope.clear();
            lastSeen.touch(myKey);
            if (presence.leave(myKey, socket.id)) announcePresence();
        });

        socket.emit("session:ready", { teams: socket.data.teams });
    });

    // ── Check 3: the sweep ───────────────────────────────────────────────
    // Every open connection, re-asked from scratch. This is the check that
    // keeps the promise, because the connections that matter most are the
    // quiet ones: somebody who has the tab open and is only receiving.
    let timer = null;
    let stopped = false;
    let running = false;

    // ── WHICH APPS THIS PERSON MAY OPEN ──────────────────────────────────
    //
    //  The Apps rail item and the tiles behind it come from Access Center,
    //  which is dAdmin's own grid and is written in dAdmin's own database
    //  by a page that never calls dChat. There is no route here to hang an
    //  event on, so this is the one thing in rounds 1 to 3 that is noticed
    //  rather than announced: the sweep already re-reads every connection,
    //  so it reads the tile list at the same time and says so when it moves.
    //
    //  WHAT IT COSTS. One small read per signed-in employee per sweep, and
    //  once per person however many tabs they have open, because the answer
    //  is cached for the length of the sweep. Clients have no Access Center
    //  row and are skipped entirely.
    //
    //  THE EVENT CARRIES NO ANSWER, like every other one: the browser asks
    //  who it is again and redraws the rail from that. A payload with the
    //  tiles in it would be this file deciding what somebody may open, and
    //  that decision belongs to the launcher and to nothing else.
    const readTiles = options.readTiles || ((actor) => launcher.tilesFor(actor));

    const tileSignature = (tiles) => (tiles || [])
        .map((t) => `${t.app}${t.maintenance ? "!" : ""}`)
        .join(",");

    async function checkTiles(socket, cache) {
        const actor = socket.data.actor;
        if (!actor || actor.kind === "client") return;

        const key = conv.memberKeyOf(actor);
        let signature = cache.get(key);
        if (signature === undefined) {
            signature = tileSignature(await readTiles(actor));
            cache.set(key, signature);
        }

        // The first sweep only learns it. Emitting then would tell every
        // browser its apps had changed a minute after it signed in, when
        // nothing had.
        if (socket.data.tileSig === undefined) {
            socket.data.tileSig = signature;
            return;
        }
        if (socket.data.tileSig === signature) return;

        socket.data.tileSig = signature;
        socket.emit("session:apps", { reason: "access" });
    }

    async function sweep() {
        // Never two at once. If the directory is slow, overlapping sweeps
        // would multiply the queries at exactly the moment it can least
        // afford them.
        if (running || stopped) return;
        running = true;

        // One answer per person for the length of this sweep, so three tabs
        // are one read rather than three.
        const tiles = new Map();

        try {
            const sockets = Array.from(io.sockets.sockets.values());
            for (const socket of sockets) {
                if (stopped) break;
                if (!socket.connected || !socket.data.principal) continue;

                let decision;
                try {
                    decision = await gate(socket.data.principal);
                } catch (e) {
                    console.error("sweep could not check a connection:", e.message);
                    continue;
                }

                if (!decision.ok) {
                    // Same rule as above: unreachable is not a verdict.
                    if (decision.reason === "unreachable") continue;
                    cutOff(socket, decision.message);
                    continue;
                }

                applyDecision(socket, decision);

                // Never a reason to fail a sweep: the sweep's job is access
                // and this is a rail item.
                try {
                    await checkTiles(socket, tiles);
                } catch (err) {
                    console.error("sweep could not read somebody's apps:", err.message);
                }
            }
        } finally {
            running = false;
        }
    }

    // Joining and leaving rooms when a membership changes, in one place so
    // the event check and the sweep cannot do it differently.
    function applyDecision(socket, decision) {
        socket.data.actor = decision.actor;
        socket.data.checkedAt = Date.now();

        if (sameTeams(socket.data.teams, decision.teams)) return;

        const before = new Set(socket.data.teams);
        const after = new Set(decision.teams);

        // Left first. Being removed from a team has to stop the events at
        // once, and a slow join should never delay it.
        for (const id of before) if (!after.has(id)) socket.leave(teamRoom(id));
        for (const id of after) if (!before.has(id)) socket.join(teamRoom(id));

        socket.data.teams = decision.teams;
        socket.emit("session:teams", { teams: decision.teams });
    }

    async function loop() {
        if (stopped) return;

        // Timed from the START of the sweep, not the end, so a sweep that
        // takes four seconds does not push the next one four seconds later
        // and the cadence out past the deadline. A sweep slower than its own
        // interval starts the next one at once, which is the right answer:
        // at that point the server is the bottleneck and the promise is
        // what matters.
        const startedAt = Date.now();
        await sweep();
        if (stopped) return;

        const deadline = fixedSweep || (await deadlineSeconds());
        const wait = Math.max(0, intervalFor(deadline) * 1000 - (Date.now() - startedAt));

        timer = setTimeout(loop, wait);
        // Never hold the process open for a sweep.
        if (timer.unref) timer.unref();
    }

    // The first sweep is one interval away, not immediate: everything
    // currently connected was checked on connect.
    const first = setTimeout(loop, intervalFor(fixedSweep || DEADLINE_MAX_SECONDS) * 1000);
    if (first.unref) first.unref();
    timer = first;

    // ── Check 4: settings that change what the rail shows ────────────────
    //
    // The Mailbox address is set in dAdmin, which is a different app with
    // a different process. There is no event it can send: the only thing
    // the two share is the database. So dChat watches the value and tells
    // every open browser when it moves, instead of making somebody reload
    // a chat app to find out that a link appeared.
    //
    // WHY NOT THE SWEEP ABOVE. That one runs at a fraction of a sixty
    // second deadline because it asks the directory about every open
    // connection, which is expensive. This asks one question, once, for
    // the whole server, and the settings helper caches the answer for ten
    // seconds anyway, so running it on the same beat costs at most one
    // query every ten seconds no matter how many people are signed in.
    //
    // IT ONLY SPEAKS WHEN SOMETHING CHANGED. The first reading is taken
    // quietly and becomes the baseline, so starting the server does not
    // broadcast to everybody who is already connected.
    //
    // WHAT IT SENDS IS A NUDGE, NOT AN ANSWER. The event carries no value.
    // Each browser asks the server who it is again, and the server decides
    // what that person may see, exactly as it does at sign-in. A client
    // being told "the mailbox moved" therefore learns nothing: their own
    // answer still says no mailbox and no address.
    //
    // readMailbox and settingsWatchMs are injectable for the same reason
    // gate is, a few lines up: a test drives the watcher with a value it
    // controls and a beat it can wait for, instead of writing a real
    // setting into a real database to see whether an event comes out.
    // Neither is passed in production.
    //
    // MORE THAN ONE SETTING IS WATCHED NOW. The longest-message length
    // joined the list after a real miss in testing: the limit was changed
    // in dAdmin, the open chat box kept counting against the old number,
    // and the first anybody heard of it was the server refusing a message
    // that looked fine in the box. A box that disagrees with the server
    // about what it will accept is worse than no box at all.
    const SETTINGS_WATCH_MS = Number(options.settingsWatchMs) || 10 * 1000;
    //
    // An older test injects readMailbox and knows about one setting only.
    // It keeps working, and watches that one, rather than being handed a
    // second key it would answer for the real database.
    // EVERY KEY A SCREEN READS, not only the three that had already caught
    // somebody out. The rule for what belongs here: if changing it in
    // dAdmin changes what a browser draws, offers or refuses, it is
    // watched. If it only changes what the SERVER does - the sweep
    // interval, how long a token lives, whether a file is scanned - it is
    // not, because no open screen is wrong until it asks again anyway.
    //
    //   mailbox_url ................ the rail item, and where it goes
    //   message_max_chars .......... the composer's counter and its refusal
    //   message_edit_window_hours .. whether Edit is offered on a message
    //   allow_delete_own ........... whether Delete is offered
    //   max_file_mb ................ what the upload box says and refuses
    //   max_files_per_message ...... the same, by count
    //   allowed_file_types ......... which files the picker accepts
    //   away_after_minutes ......... when a dot turns to Away
    //
    // A BOX THAT DISAGREES WITH THE SERVER ABOUT WHAT IT WILL ACCEPT IS
    // WORSE THAN NO BOX AT ALL, which is the whole reason this list exists.
    const ALL = [
        "mailbox_url",
        "message_max_chars",
        "message_edit_window_hours",
        "allow_delete_own",
        "max_file_mb",
        "max_files_per_message",
        "allowed_file_types",
        "away_after_minutes",
    ];
    const FILE_KEYS = ["max_file_mb", "max_files_per_message", "allowed_file_types"];
    const readSetting = options.readSetting
        || (options.readMailbox ? () => options.readMailbox() : (k) => getSetting(k));
    const WATCHED = options.readSetting || !options.readMailbox ? ALL : ["mailbox_url"];
    let lastSettings = null;
    let settingsTimer = null;

    async function watchSettings() {
        if (stopped) return;
        try {
            const now = {};
            for (const key of WATCHED) {
                // eslint-disable-next-line no-await-in-loop
                now[key] = String(await readSetting(key) || "").trim();
            }
            if (lastSettings === null) {
                lastSettings = now;
            } else {
                const moved = WATCHED.filter((key) => now[key] !== lastSettings[key]);
                lastSettings = now;
                if (moved.length) {
                    // ONE WORD, AND IT IS STILL NOT THE ANSWER. The browser
                    // asks who it is again and redraws from that; the word
                    // only tells a screen whether it is worth asking.
                    let what = "limits";
                    if (moved.includes("mailbox_url")) what = "mailbox";
                    else if (moved.every((k) => FILE_KEYS.includes(k))) what = "files";
                    io.emit("session:settings", { what });
                }
            }
        } catch (e) {
            // A setting that cannot be read changes nothing. The next turn
            // round tries again, and nobody is told anything was wrong,
            // because from a browser's point of view nothing was.
        }
        if (stopped) return;
        settingsTimer = setTimeout(watchSettings, SETTINGS_WATCH_MS);
        if (settingsTimer.unref) settingsTimer.unref();
    }

    settingsTimer = setTimeout(watchSettings, SETTINGS_WATCH_MS);
    if (settingsTimer.unref) settingsTimer.unref();

    async function stop() {
        stopped = true;
        if (timer) clearTimeout(timer);
        if (settingsTimer) clearTimeout(settingsTimer);
        await io.close();
    }

    // Exposed so later steps can emit into a team room without reaching for
    // a global, and so a test can force a sweep, or a settings check,
    // rather than wait for one.
    return { io, stop, sweep, watchSettings, teamRoom, personRoom };
}

module.exports = {
    attach, cookiesFrom, teamRoom, personRoom, presence,
    EVENT_CACHE_MS, DEADLINE_MAX_SECONDS, SWEEP_FRACTION, intervalFor,
};
