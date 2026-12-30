// ============================================================================
//  WHAT dAdmin CHANGES, dChat SHOWS, WITHOUT A RELOAD. Round 1.
//
//  THE SHAPE OF THE FIX, and it is worth stating once. dAdmin never
//  touches the dChat database: its dChat pages are a pass-through to
//  these setup routes, which run in the same process as the socket
//  server. So the moment a change lands, the people it affects can be
//  told directly.
//
//  EVERY EVENT CARRIES THE NEWS AND NOT THE ANSWER. A team id and one
//  word for what sort of change it was, never "you are out" or "it is
//  called X now". The browser then asks the server what it may see. That
//  keeps the decision in one place: a payload with the answer in it would
//  be a second place, and the day the two disagreed the browser would
//  win, which is the wrong way round. These tests are mostly about that
//  rule holding.
//
//  AND NOTHING DEPENDS ON IT. The sixty second sweep is untouched, so a
//  browser that was asleep, disconnected or never got the event is still
//  corrected the way it always was.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

const setup = () => read("src/backend_routes/Setup_server.js");

// The body of one route, from its line to the next router. definition.
function routeBody(src, opening) {
    const at = src.indexOf(opening);
    assert.ok(at > -1, `route ${opening} has gone`);
    const next = src.indexOf("\nrouter.", at + 1);
    return src.slice(at, next === -1 ? src.length : next);
}

test("a renamed team tells the people in it, at once", () => {
    const body = routeBody(setup(), 'router.patch("/teams/:id"');
    assert.match(body, /tellTeamChanged\(team\.team_id, what\)/,
        "renaming a team no longer tells anybody, so the old name stays on the row");
    assert.match(body, /what = "renamed"/);
});

test("archiving and reopening say which of the two they are", () => {
    const body = routeBody(setup(), 'router.patch("/teams/:id"');
    assert.match(body, /what = String\(req\.body\.status\) === "archived" \? "archived" : "reopened"/);
});

test("the Include leadership switch is a membership change, both ways", () => {
    const body = routeBody(setup(), 'router.patch("/teams/:id"');
    // The switch adds and removes people. Both groups have to be told,
    // and the ones it removed are only in the list read BEFORE the change.
    assert.match(body, /const movesPeople = req\.body\?\.status !== undefined \|\| include !== null;/);
    assert.match(body, /const before = movesPeople \? await liveMemberKeys\(team\.team_id\) : \[\];/);
    assert.match(body, /tellTeamsMovedMany\(\[\.\.\.before, \.\.\.now\]\)/,
        "only one side of the switch is being told");

    // Read before the UPDATE, or the people it took out are already gone.
    const beforeAt = body.indexOf("const before = movesPeople");
    const updateAt = body.indexOf("await q(`UPDATE team SET");
    assert.ok(beforeAt > -1 && updateAt > beforeAt,
        "who was in the team is read after the change, so the people taken out are never told");
});

test("deleting a team tells the people who were in it", () => {
    const body = routeBody(setup(), 'router.delete("/teams/:id"');
    assert.match(body, /const wereIn = await liveMemberKeys\(team\.team_id\);/);
    assert.match(body, /tellTeamChanged\(team\.team_id, "deleted"\)/);
    assert.match(body, /tellTeamsMovedMany\(wereIn\)/);

    const readAt = body.indexOf("const wereIn");
    const goneAt = body.indexOf("UPDATE team SET deleted_time");
    assert.ok(readAt > -1 && goneAt > readAt, "the members are read after they are removed");
});

test("changing one person's invite rights tells that one person", () => {
    const body = routeBody(setup(), 'router.patch("/teams/:id/members/:memberId"');
    assert.match(body, /tellTeamsMoved\(`c:\$\{member\.client_user_id\}`\)/,
        "invite rights change without the person's screen hearing about it");
    // Not the whole team: nobody else's screen changes because of it.
    assert.ok(!/tellTeamChanged/.test(body), "a private change is being broadcast to the team");
});

test("an event says what changed and never what the answer is", () => {
    const src = setup();
    const teller = src.slice(src.indexOf("function tellTeamChanged"), src.indexOf("async function liveMemberKeys"));

    // team_id and one word. A name, a status or a member list in here
    // would be the browser's own copy of a decision the server owns.
    assert.match(teller, /bus\.toTeam\(id, "team:changed", \{ team_id: id, what: String\(what \|\| "changed"\) \}\)/);
    assert.ok(!/team\.name|status:|members:/.test(teller), "the event is carrying the answer");
});

test("telling people is best effort and can never fail a save", () => {
    const src = setup();
    for (const fn of ["tellTeamChanged", "liveMemberKeys", "tellTeamsMovedMany"]) {
        const at = src.indexOf(`function ${fn}`);
        assert.ok(at > -1, `${fn} has gone`);
        const body = src.slice(at, src.indexOf("\n}", at));
        assert.match(body, /try \{/, `${fn} can throw and lose the save behind it`);
        assert.match(body, /catch \(e\)/);
    }
});

test("the sweep is untouched, so nothing depends on the socket", () => {
    // The promise in CLAUDE.md is a minute, and it is kept by the sweep
    // whatever the events do. If this ever fails, the events have become
    // load bearing and a sleeping laptop is a security hole.
    const teams = read("src/backend_routes/utils/teams.js");
    assert.match(teams, /t\.status = 'active'/, "archived no longer counts as out of a team");
    const gateway = read("server/realtime/gateway.js");
    assert.match(gateway, /const DEADLINE_MAX_SECONDS = 60;/);
});

// ── The browser's half ───────────────────────────────────────────────────

test("the browser listens for it and re-asks rather than patching", () => {
    const realtime = read("src/realtime.js");
    assert.match(realtime, /socket\.on\("team:changed"/);

    const session = read("src/session.js");
    assert.match(session, /onTeamChanged: \(\) => \{ load\(\); \}/,
        "the rail and the Team filter keep the old team name");

    const chats = read("src/chat/Chats.js");
    assert.match(chats, /socket\.on\("team:changed", onTeamChanged\)/);
    assert.match(chats, /socket\.off\("team:changed", onTeamChanged\)/, "the listener is never removed");
    // The open room is re-read as well as the list, because the name, the
    // archived marker and the composer all come from the room.
    assert.match(chats, /if \(openId && movedTeam && Number\(openTeamRef\.current\) === movedTeam\) \{\s*loadRoom\(openId\);/);
});

test("coming back to the tab re-asks, and not more often than that", () => {
    const hook = read("src/utils/useRefetchOnFocus.js");
    assert.match(hook, /export const REFETCH_EVERY_MS = 10000;/);
    assert.match(hook, /if \(now - lastRun\.current < everyMs\) return;/, "the throttle has gone");
    assert.match(hook, /document\.visibilityState === "hidden"/, "a hidden tab is still polling");
    assert.match(hook, /window\.addEventListener\("focus", onFocus\)/);
    assert.match(hook, /socket\.on\("connect", onConnect\)/, "a reconnect no longer catches up");
    // A reconnect skips the throttle: whatever happened while the socket
    // was down was never sent to this browser at all.
    assert.match(hook, /lastRun\.current = 0;\s*run\("reconnect"\)/);
    // And every listener is taken off again.
    for (const off of ["removeEventListener\\(\"focus\"", "removeEventListener\\(\"visibilitychange\"", "socket\\.off\\(\"connect\""]) {
        assert.match(hook, new RegExp(off), "a listener is left behind on unmount");
    }
});

test("both screens that go stale use it", () => {
    assert.match(read("src/session.js"), /useRefetchOnFocus\(/);
    assert.match(read("src/chat/Chats.js"), /useRefetchOnFocus\(\(\) => \{\s*loadList\(\);/);
});

test("a refetch that fails does not stop the next one", () => {
    const hook = read("src/utils/useRefetchOnFocus.js");
    assert.match(hook, /out\.catch\(\(\) => \{\}\)/);
    assert.match(hook, /\} catch \(e\) \{/);
});
