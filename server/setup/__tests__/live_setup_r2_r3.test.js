// ============================================================================
//  ROUNDS 2 AND 3 OF "WITHOUT A RELOAD".
//
//  ROUND 2 IS ABOUT TAKING ACCESS AWAY, which is the half that matters.
//  Suspending a client, blocking an address and switching somebody off all
//  already stamp sessions_revoked_at, and the sixty second sweep closes the
//  sockets. THAT IS STILL THE PROMISE AND THESE TESTS SAY SO. What is new
//  is the hurry: the same people are told and disconnected in the same
//  breath as the save, so nobody sits in an open conversation for another
//  fifty seconds.
//
//  The two rules every test here is really about:
//
//    1. WHO IS LIVE IS READ BEFORE THE WRITE. Afterwards the rows say
//       blocked and the people are still connected, so a list taken late
//       is a list of nobody.
//    2. THE EVENT CARRIES THE NEWS AND NEVER THE ANSWER. One word. The
//       browser asks the server, which is the only thing allowed to decide
//       what somebody may see.
//
//  ROUND 3 IS INSIDE dCHAT and needed almost no new server work, which is
//  the point: the People roster rides on the team event rounds 1 and 2
//  already send, and the Files page rides on the message events it is
//  already allowed to receive. Only the Apps rail needed something new,
//  because Access Center is a dAdmin page that never calls dChat.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

const setup = () => read("src/backend_routes/Setup_server.js");

function routeBody(src, opening) {
    const at = src.indexOf(opening);
    assert.ok(at > -1, `route ${opening} has gone`);
    const next = src.indexOf("\nrouter.", at + 1);
    return src.slice(at, next === -1 ? src.length : next);
}

function fnBody(src, opening) {
    const at = src.indexOf(opening);
    assert.ok(at > -1, `${opening} has gone`);
    return src.slice(at, src.indexOf("\n}\n", at) + 2);
}

// ── Round 2: access taken away reaches the open tab ──────────────────────

test("suspending a client signs its people out, and reads them first", () => {
    const body = routeBody(setup(), 'router.patch("/clients/:id"');

    assert.match(body, /const signedIn = nowClosed \? await clientUserKeys\(client\.client_id\) : \[\];/);
    assert.match(body, /endSessionsFor\(\s*signedIn,/);

    // Before the UPDATE that revokes them, or there is nobody left to tell.
    const readAt = body.indexOf("const signedIn");
    const writeAt = body.indexOf("UPDATE client_user\n                SET sessions_revoked_at");
    assert.ok(readAt > -1 && writeAt > readAt,
        "who was signed in is read after the revoke, so nobody is told");

    // The stamp itself has not gone anywhere: the sweep is the guarantee.
    assert.match(body, /SET sessions_revoked_at = NOW\(3\)/);
});

test("nobody is signed out for a change that is not a closure", () => {
    const body = routeBody(setup(), 'router.patch("/clients/:id"');
    // Renaming a client must not throw its people out, so both the read
    // and the telling hang off nowClosed and nothing else.
    assert.match(body, /nowClosed \? await clientUserKeys/);
    assert.match(body, /if \(nowClosed\) \{\s*endSessionsFor\(/);
});

test("blocking or deactivating one person signs that one person out", () => {
    const body = routeBody(setup(), 'router.patch("/users/:id"');
    assert.match(body, /if \(ending\) \{\s*endSessionsFor\(\s*\[`c:\$\{userId\}`\],/);
    // Reactivating is not a sign-out.
    assert.ok(!/endSessionsFor\(\[`c:\$\{userId\}`\], ""/.test(body));
    assert.match(body, /, sessions_revoked_at = NOW\(3\)/, "the sweep's half has gone");
});

test("the sentence somebody is shown tells them what to do next", () => {
    const src = setup();
    const said = [...src.matchAll(/endSessionsFor\(\s*(?:\[[^\]]*\]|signedIn),\s*\n?\s*([^)]*)\)/g)]
        .map((m) => m[1]);
    assert.ok(said.length >= 3, "the sign-out messages have moved");
    // Every one of them points at a person, rather than stopping at "no".
    assert.match(src, /Talk to your Dolluz contact/);
    // And none of them says why in a way that is somebody else's business.
    assert.ok(!/suspended for non-payment|unpaid|invoice/i.test(src));
});

test("blocking an address reads who is live before it blocks them", () => {
    const src = setup();
    const body = fnBody(src, "async function blockAddress(req, {");

    assert.match(body, /const signedIn = await clientUserKeys\(client_id, email\);/);
    const readAt = body.indexOf("const signedIn");
    const writeAt = body.indexOf("SET status = 'blocked', sessions_revoked_at");
    assert.ok(readAt > -1 && writeAt > readAt, "the list is taken after they are blocked");

    assert.match(body, /endSessionsFor\(\s*signedIn,/);
    assert.match(body, /tellSetupChanged\("invites"\)/);
});

test("every way an invite can move tells the other admins", () => {
    const src = setup();
    // Made (which covers send, add and resend, because all three go
    // through createInvite), revoked, blocked, unblocked.
    const made = fnBody(src, "async function createInvite(req, {");
    assert.match(made, /tellSetupChanged\("invites"\)/,
        "an invite can be made without anybody else's screen hearing");
    // Both ways out of createInvite: mailed and not mailed.
    assert.equal((made.match(/tellSetupChanged\("invites"\)/g) || []).length, 2,
        "an invite whose email failed is exactly the one another admin needs to see");

    assert.match(routeBody(src, 'router.post("/invites/:id/revoke"'), /tellSetupChanged\("invites"\)/);
    assert.match(routeBody(src, 'router.post("/blocks/:id/unblock"'), /tellSetupChanged\("invites"\)/);
});

test("changing who escalations go to reaches every screen that asks", () => {
    const src = setup();
    for (const route of [
        'router.post("/escalation-recipients"',
        'router.patch("/escalation-recipients/:empId"',
        'router.delete("/escalation-recipients/:empId"',
    ]) {
        assert.match(routeBody(src, route), /tellSetupChanged\("escalation-recipients"\)/,
            `${route} changes the list in silence`);
    }
});

test("a saved setting is announced at once, and the watcher stays", () => {
    assert.match(routeBody(setup(), 'router.put("/settings"'), /tellSetupChanged\("settings"\)/);
    // The ten second watcher is what catches a row written any other way,
    // so the announcement is the hurry and not the mechanism.
    assert.match(read("server/realtime/gateway.js"), /async function watchSettings\(\)/);
});

test("a fanout carries one word and is allowed nothing else", () => {
    const teller = fnBody(setup(), "function tellSetupChanged(what)");
    assert.match(teller, /bus\.toEveryone\("setup:changed", \{ what: String\(what \|\| "changed"\) \}\)/);

    const bus = read("server/realtime/bus.js");
    const everyone = fnBody(bus, "function toEveryone(event, payload)");
    assert.match(everyone, /attached\.io\.emit\(event, payload\)/);
    // Three lines, and no reading of anything. A helper that could look
    // something up is a helper that could put it in the payload.
    assert.ok(!/query|SELECT|require\(/.test(everyone));
});

test("telling people is best effort and can never fail a save", () => {
    const src = setup();
    for (const fn of ["function tellSetupChanged(what)", "function endSessionsFor(memberKeys, message)",
        "async function clientUserKeys(clientId, email = null)"]) {
        const body = fnBody(src, fn);
        assert.match(body, /try \{/, `${fn} can throw and lose the save behind it`);
        assert.match(body, /catch \(e\)/);
    }
});

test("the settings watcher covers every key a screen reads", () => {
    const src = read("server/realtime/gateway.js");
    const list = /const ALL = \[([\s\S]*?)\];/.exec(src);
    assert.ok(list, "the watched list has gone");
    for (const key of [
        "mailbox_url", "message_max_chars", "message_edit_window_hours",
        "allow_delete_own", "max_file_mb", "max_files_per_message",
        "allowed_file_types", "away_after_minutes",
    ]) {
        assert.match(list[1], new RegExp(`"${key}"`), `${key} can change without any screen hearing`);
    }
    // And the word it sends is still only a word.
    assert.match(src, /io\.emit\("session:settings", \{ what \}\)/);
});

// ── Round 3: the screens inside dChat ────────────────────────────────────

test("joining or leaving a team tells the rest of the team", () => {
    const src = setup();
    assert.match(routeBody(src, 'router.post("/teams/:id/members"'),
        /tellTeamChanged\(team\.team_id, "members"\)/,
        "somebody arrives and nobody else's People page knows");
    assert.match(routeBody(src, 'router.delete("/teams/:id/members/:memberId"'),
        /tellTeamChanged\(team\.team_id, "members"\)/);
    // A client user created with a team named is an arrival too.
    assert.ok((src.match(/tellTeamChanged\(team\.team_id, "members"\)/g) || []).length >= 4,
        "one of the ways into a team is still silent");
});

test("the People roster re-reads rather than patching itself", () => {
    const people = read("src/people/People.js");
    assert.match(people, /socket\.on\("team:changed", onTeamChanged\)/);
    assert.match(people, /socket\.off\("team:changed", onTeamChanged\)/, "the listener is left behind");
    assert.match(people, /const onTeamChanged = \(\) => \{ load\(\); \};/,
        "the roster is being patched from the event instead of re-read");
    assert.match(people, /useRefetchOnFocus\(\(\) => load\(\)\)/);
    // The dot is still patched in place: a list that flickered every time
    // anybody opened a laptop would be unreadable.
    assert.match(people, /socket\.on\("presence:changed", onPresence\)/);
});

test("Files listens to the message events it already receives", () => {
    const files = read("src/files/Files.js");
    // No new file event: a file arrives by being sent and leaves with its
    // message, and those events are already scoped to what this person
    // may read.
    for (const ev of ["message:new", "message:updated", "message:deleted"]) {
        assert.match(files, new RegExp(`socket\\.on\\("${ev}", catchUp\\)`));
        assert.match(files, new RegExp(`socket\\.off\\("${ev}", catchUp\\)`), "a listener is left behind");
    }
    // Quietly, and not while somebody is deep in the list.
    assert.match(files, /const catchUp = \(\) => \{ if \(!paged\.current\) load\(true\); \};/);
    assert.match(files, /if \(!quiet\) setLoading\(true\);/);
    assert.match(files, /if \(quiet\) return;/, "a background fetch that failed empties the screen");
});

test("the Apps rail is noticed by the sweep, not announced by a route", () => {
    const src = read("server/realtime/gateway.js");
    assert.match(src, /async function checkTiles\(socket, cache\)/);
    assert.match(src, /socket\.emit\("session:apps", \{ reason: "access" \}\)/);

    // A client has no Access Center row, so there is nothing to read.
    assert.match(src, /if \(!actor \|\| actor\.kind === "client"\) return;/);
    // One read per person per sweep, however many tabs they have.
    assert.match(src, /let signature = cache\.get\(key\);/);
    // The first sweep learns it and says nothing.
    assert.match(src, /if \(socket\.data\.tileSig === undefined\) \{/);
    // And it can never fail a sweep: the sweep's job is access.
    assert.match(src, /sweep could not read somebody's apps/);
});

test("the browser re-asks for its apps rather than drawing the payload", () => {
    assert.match(read("src/realtime.js"), /socket\.on\("session:apps", \(\) => \{/);
    assert.match(read("src/session.js"), /onApps: \(\) => \{ load\(\); \}/);
    // The Apps page draws what the session was given and decides nothing.
    assert.match(read("src/apps/Apps.js"), /const \{ tiles \} = useSession\(\);/);
});

test("one place knows the name of the admin event", () => {
    const realtime = read("src/realtime.js");
    assert.match(realtime, /export function onSetupChanged\(want, handler\)/);
    assert.match(realtime, /socket\.on\("setup:changed", listener\)/);
    assert.match(realtime, /socket\.off\("setup:changed", listener\)/);
    // The handler is called with nothing: there is nothing in the payload
    // worth passing on, and a screen that got one might draw from it.
    assert.match(realtime, /handler\(\);/);

    // And every screen goes through it rather than naming the event again.
    for (const screen of [
        "src/command/CommandCentre.js",
        "src/escalations/Escalations.js",
        "src/chat/InvitePeople.js",
    ]) {
        const src = read(screen);
        assert.match(src, /onSetupChanged\(/, `${screen} does not listen`);
        assert.ok(!/socket\.on\("setup:changed"/.test(src),
            `${screen} names the event itself instead of using the one helper`);
    }
});

test("the admin screens re-read when another admin changes something", () => {
    const cc = read("src/command/CommandCentre.js");
    assert.equal((cc.match(/onSetupChanged\(null, load\)/g) || []).length, 2,
        "the overview and the trail should both listen");
    assert.match(cc, /useRefetchOnFocus\(\(\) => load\(\)\)/);

    const esc = read("src/escalations/Escalations.js");
    assert.match(esc, /onSetupChanged\("escalation-recipients", loadRecipients\)/);

    const invite = read("src/chat/InvitePeople.js");
    assert.match(invite, /onSetupChanged\("invites", load\)/);
});
