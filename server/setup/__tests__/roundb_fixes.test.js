// ============================================================================
//  THE FIVE FIXES SIR ASKED FOR AFTER TESTING ROUND B.
//
//  Three of them are about what a phone shows and are proved in the browser,
//  in e2e/13-roundb-fixes.spec.js, because a measurement on a real screen is
//  the only thing that settles a layout. What is proved here is the part a
//  browser cannot show: the rules behind them.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const audit = require("../../../src/backend_routes/utils/audit");

const read = (p) => fs.readFileSync(path.join(__dirname, "../../..", p), "utf8");

// ── 5. The resolved escalation detail ────────────────────────────────────

test("a resolved escalation reads Resolved, not a line about a chat", () => {
    const row = {
        action: "escalation_resolved",
        detail: JSON.stringify({ minutes: 12, told_in_chat: false }),
    };
    const words = audit.describe(row, () => null);

    assert.match(words, /Resolved/);
    assert.ok(
        !/no chat to post/i.test(words),
        "an escalation belongs to no chat now, so this line said nothing true"
    );
    assert.ok(!/posted in the chat/i.test(words));
    // How long it took is still worth saying.
    assert.match(words, /12 minutes to resolve/);
});

test("an old row that WAS posted in a chat also reads Resolved", () => {
    // Rows written before R2 carry the flag set. They are kept exactly as
    // they are, by decision, and simply read the new way.
    const row = {
        action: "escalation_resolved",
        detail: JSON.stringify({ minutes: 3, told_in_chat: true }),
    };
    const words = audit.describe(row, () => null);
    assert.match(words, /Resolved/);
    assert.ok(!/chat/i.test(words), `still mentions a chat: ${words}`);
});

// ── 4. Hide test data ────────────────────────────────────────────────────

test("the test clients are named in one place, and the smoke client is one", () => {
    assert.ok(Array.isArray(audit.TEST_CLIENT_NAMES));
    assert.ok(audit.TEST_CLIENT_NAMES.includes("Smoke Test Client"));
    // Frozen, so nothing can quietly add a real client to the hidden list.
    assert.ok(Object.isFrozen(audit.TEST_CLIENT_NAMES));
});

test("hiding test data is ON unless the request says 0", () => {
    const src = read("src/backend_routes/Admin_server.js");

    // Absent means on, so an old saved link opens on the tidy view.
    assert.ok(
        /String\(req\.query\.hidetest \?\? "1"\) !== "0"/.test(src),
        "the default must be on, and only an explicit 0 may turn it off"
    );
    // Written as a WHERE clause, so the rows never reach the browser, as
    // opposed to being filtered after they arrive.
    assert.ok(
        /c\.name NOT IN \(\?\)/.test(src),
        "the rows are left out by the query, not hidden by the screen"
    );
    // A row with no client at all is a system-wide act and must survive
    // the filter: it belongs to nobody, test client included.
    assert.ok(
        /a\.client_id = 0 OR a\.client_id IS NULL/.test(src),
        "a system-wide row has no client and must not be swept up"
    );
});

test("the filter is in one query, so the screen and the spreadsheet agree", () => {
    const src = read("src/backend_routes/Admin_server.js");
    // Both routes build their rows the same way.
    const calls = src.match(/await auditRows\(req, /g) || [];
    assert.equal(calls.length, 2, "the screen and the export, and nothing else");
    // Exactly one place decides what a test row is.
    const clauses = src.match(/TEST_CLIENT_NAMES/g) || [];
    assert.ok(clauses.length >= 1);
});

test("the spreadsheet says on its face that rows were left out", () => {
    const src = read("src/backend_routes/Admin_server.js");
    assert.ok(
        /Test data hidden/.test(src) && /Test data included/.test(src),
        "a file that leaves the screen has to carry the filter it was taken under"
    );
    assert.ok(
        /Nothing was deleted/.test(src),
        "an audit log that hides a row must say the row is still there"
    );
    // And the trail records which of the two files somebody took.
    assert.ok(/hid_tests: hidingTests/.test(src));
});

// ── 2. The mailbox setting reaching open browsers ────────────────────────

// THE WATCHER GREW A SECOND SETTING in the R3 fix round: the longest
// message. The shape being pinned is the same, so these two tests were
// widened rather than copied, and they still forbid the thing that
// matters, which is a value travelling in the event.
test("the server watches the mailbox setting and nudges open browsers", () => {
    const src = read("server/realtime/gateway.js");

    assert.ok(/session:settings/.test(src), "there must be an event to send");
    assert.ok(
        /"mailbox_url"/.test(src) && /getSetting\(k\)/.test(src),
        "it watches the settings themselves, not something derived from them"
    );
    assert.ok(
        /"message_max_chars"/.test(src),
        "the longest-message setting must reach an open chat box too"
    );
    // The first reading is a baseline, so a restart does not broadcast.
    assert.ok(/lastSettings === null/.test(src));
    // And the watcher is stopped with everything else.
    assert.ok(/if \(settingsTimer\) clearTimeout\(settingsTimer\);/.test(src));
});

test("the nudge carries no answer, only the news", () => {
    const src = read("server/realtime/gateway.js");
    // The payload must not contain a VALUE. A browser told the value
    // would be a second place deciding what a person may see, and on a
    // client's socket an address is a staff-only thing to leak. The name
    // of the key that moved is not a value and is what tells the browser
    // which answer to go and ask for.
    const emit = /io\.emit\("session:settings", (\{[\s\S]*?\})\)/.exec(src);
    assert.ok(emit, "the emit should be findable");
    assert.ok(
        !/http|now\[|lastSettings\[|readSetting/.test(emit[1]),
        `the event must not carry a setting's value: ${emit[1]}`
    );

    // And the browser answers it by asking the server again.
    const client = read("src/session.js");
    assert.ok(
        /onSettings: \(\) => \{ load\(\); \}/.test(client),
        "the browser must re-ask rather than patch its own state"
    );
});

// ── 3. The toolbar on a touch screen ─────────────────────────────────────

test("on touch the message toolbar is hidden until the message is opened", () => {
    const css = read("src/chat/Chats.css");
    const block = css.slice(css.indexOf("@media (hover: none), (max-width: 720px)"));

    // Hidden by default inside the touch block.
    assert.ok(
        /\.dz-message-tools \{[^}]*display: none;/.test(block),
        "the bar must not be drawn under every message any more"
    );
    // And brought back by the class a hold, a focus or a hover sets.
    assert.ok(
        /\.dz-message\.is-tools-open \.dz-message-tools \{[^}]*display: flex;/.test(block),
        "holding a message must bring it back"
    );
});

test("the three ways of opening the bar are all still wired", () => {
    const src = read("src/chat/MessageList.js");
    // A hold, for a thumb.
    assert.ok(/onPointerDown=\{\(e\) => startPress\(message\.message_id, e\)\}/.test(src));
    assert.ok(/e\.pointerType === "mouse"/.test(src), "a mouse must not trigger a long press");
    // Focus, for a keyboard. This is the one that made hiding the bar safe:
    // the MESSAGE takes focus, so it does not need a visible button to
    // focus into.
    assert.ok(/tabIndex=\{message\.deleted \? undefined : 0\}/.test(src));
    assert.ok(/onFocus=\{\(\) => showTools\(message\.message_id\)\}/.test(src));
    // Hover, for a pointer. It waits about a second now, so the three
    // ways in are a hold, focus and a dwell.
    assert.ok(/onMouseEnter=\{\(\) => showToolsAfterDwell\(message\.message_id\)\}/.test(src));
});

// ── 1. The chat header name ──────────────────────────────────────────────

test("the chat header name is allowed to shrink, so its ellipsis can happen", () => {
    const css = read("src/chat/Chats.css");

    // The box the ellipsis is measured against.
    assert.ok(
        /\.dz-room-head-text \{[^}]*min-width: 0;/.test(css),
        "an unnamed flex child is as wide as its text, which is the bug"
    );
    // The row that holds it.
    assert.ok(/\.dz-room-head-main \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;/.test(css));
    // The buttons never give way.
    assert.ok(/\.dz-room-head-tools \{[^}]*flex: 0 0 auto;/.test(css));

    // And the markup actually carries the class.
    const js = read("src/chat/Chats.js");
    assert.ok(/className="dz-room-head-text"/.test(js));
    // The whole name is still reachable, in the tooltip.
    assert.ok(/className="dz-room-head-name" title=\{nameFor\(open\)\}/.test(js));
});
