// ============================================================================
//  OPEN, IN PROGRESS, DONE - AND A PAGE LAID OUT LIKE A TICKET TOOL.
//
//  Pavithran, 29 December, after using it:
//
//    "when i assing this as a task at that time itself the status is showing
//     in progress but tigerboogi didn't even change the status it is
//     assigned to tigerboogi right for him it should show open right"
//
//    "comments filed looks shit if we make it looks like jira i think it
//     will be better"
//
//  THE STATUSES, AND THERE ARE FOUR:
//
//    Open         assigned, nobody has started it
//    In progress  the person it is for pressed Start
//    Done         they finished it
//    Cancelled    the assigner asked, the owner accepted
//
//  Overdue is not one of them and never was: it is a live task with an ETA
//  that has gone, worked out when a row is drawn.
//
//  THE PAGE. The detail was five equal columns, so the comment thread - the
//  part people use - got a 240 pixel slot with a three word textarea in it.
//  It is two columns now: the work on the left, the facts on the right.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");

const read = (relative) =>
    fs.readFileSync(path.join(ROOT, ...relative.split("/")), "utf8").replace(/\r\n/g, "\n");

// ══ FOUR STATUSES, AND ONLY FOUR ═════════════════════════════════════════

test("the page knows exactly four statuses, and overdue is not one of them", () => {
    const tickets = read("src/tickets/Tickets.js");
    const words = tickets.slice(tickets.indexOf("const STATUS_WORD = {"));
    for (const [key, word] of [["open", "Open"], ["in_progress", "In progress"],
        ["done", "Done"], ["cancelled", "Cancelled"]]) {
        assert.ok(words.includes(`${key}: "${word}"`), `${key} is missing`);
    }
    assert.ok(!/overdue: "/.test(words.slice(0, 300)), "overdue is stored as a status");
    // It is in the filter chips, because that is where somebody looks.
    assert.match(tickets, /\{ value: "overdue", label: "Overdue" \}/);
    assert.match(tickets, /\{ value: "open", label: "Open" \}/);
});

test("the chat card knows them too, and Open is the quiet one", () => {
    const card = read("src/chat/TicketCard.js");
    assert.match(card, /open: "Open"/);
    const css = read("src/chat/Chats.css");
    assert.match(css, /\.dz-task-card-state\.is-open \{/);
});

test("a task nobody has started can still go late", () => {
    // Blue says somebody is working on it. Red says it is late. The two
    // are different questions, and the second one applies to Open.
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /const living = item\.status === "open" \|\| item\.status === "in_progress";/);
    const sweep = read("server/tickets/overdue.js");
    assert.match(sweep, /AND tk\.status IN \('open','in_progress'\)/);
});

test("Start is a button of its own, and the only orange one on an open task", () => {
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /right="start"/);
    assert.match(tickets, /label="Start it" working="Starting\."/);
    assert.match(tickets, /api\.post\(`\/api\/v1\/tickets\/\$\{item\.ticket_id\}\/start`\)/);
    // Done stops being the primary button while Start is on the screen:
    // two orange buttons side by side is two first choices.
    assert.match(tickets, /className=\{can\.start \? "" : "dz-button--primary"\}/);
});

// ══ THE THREE ROLE CHIPS SAY THREE DIFFERENT THINGS ══════════════════════

test("Assigned for me is every task that is mine, whatever its status", () => {
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /\{ value: "owned", label: "Assigned for me" \}/);
    assert.ok(!/label: "I own"/.test(tickets), "the old label is still there");
    const server = read("src/backend_routes/Tickets_server.js");
    assert.match(server, /owned: "tk\.owner_key = \?",/);
});

test("I am working on means started, not merely given to me", () => {
    // The worker column is filled the moment a task is assigned, so
    // without the status test an untouched task would sit under both
    // chips and the two would mean the same thing.
    const server = read("src/backend_routes/Tickets_server.js");
    assert.match(server, /working: "tk\.worker_key = \? AND tk\.status = 'in_progress'",/);
});

// ══ THE PAGE READS LIKE A TICKET TOOL ════════════════════════════════════

test("the detail is two columns, work on the left and facts on the right", () => {
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /<div className="dz-tkt-main">/);
    assert.match(tickets, /<aside className="dz-tkt-side">/);
    const css = read("src/tickets/Tickets.css");
    assert.match(css, /grid-template-columns: minmax\(0, 1fr\) 300px;/);
    // And it stacks rather than squeezing on a narrow screen.
    assert.match(css, /@media \(max-width: 1100px\)/);
});

test("the comment box is the width of the thread, with its button under it", () => {
    const css = read("src/tickets/Tickets.css");
    const form = css.slice(css.indexOf(".dz-tkt-comment-form {"));
    assert.match(form.slice(0, 300), /flex-direction: column;/);
    assert.match(form, /min-height: 76px;/);
    assert.match(css, /\.dz-tkt-comment-foot \{/);
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /<div className="dz-tkt-comment-foot">/);
    assert.match(tickets, /rows=\{3\}/);
});

test("a comment is a card, so one person's words end where the next begin", () => {
    const css = read("src/tickets/Tickets.css");
    const one = css.slice(css.indexOf(".dz-tkt-comment {"), css.indexOf(".dz-tkt-comment.is-gone"));
    assert.match(one, /border: 1px solid var\(--dz-line-2\);/);
    assert.match(one, /background: var\(--dz-surface\);/);
});

// ══ THE SERVER IS WHERE IT IS TRUE ═══════════════════════════════════════

test("nobody can start somebody else's task for them", () => {
    const server = read("src/backend_routes/Tickets_server.js");
    assert.match(server, /start: open && !waiting && \(worker \|\| owner\)/);
    // The assigner is not in that list, and the route refuses with a
    // sentence that names who can.
    assert.ok(server.includes(
        "Only the person it was assigned to, or whoever is working on it, can start it."
    ));
    assert.ok(server.includes("Somebody has already started this one."));
});

test("starting is one of the things people are told about, on the screen", () => {
    const notify = read("src/backend_routes/utils/ticket_notify.js");
    const list = notify.slice(notify.indexOf("const EVENTS = Object.freeze(["));
    assert.match(list.slice(0, 500), /"started",/);
    // On the socket, which is the only way a task tells anybody anything
    // since 29 December.
    assert.match(notify, /bus\.toMembers\(audience, "ticket:update"/);
});

// ══ A BUTTON THAT CANNOT APPLY IS NOT DRAWN AT ALL ═══════════════════════

test("a right that cannot apply to this task carries no reason at all", () => {
    // Pavithran, 29 December: "we dont have to show useless info right -
    // the task is not finished no need to reopen kind of then there is no
    // cancecl request etcc..". A disabled button says what is missing when
    // something IS missing; "there is no cancel request waiting" is the
    // app describing its own empty state.
    const server = read("src/backend_routes/Tickets_server.js");
    assert.match(server, /const MOOT = \{/);
    assert.match(server, /reopen: \(row\) => row\.status !== "done"/);
    assert.match(server, /answerCancel: \(row, me\) => row\.cancel_state !== "pending"/);
    assert.match(server, /if \(MOOT\[right\] && MOOT\[right\]\(row, me\)\) return;/);
});

test("the ones a person can act on are still drawn, greyed, with the sentence", () => {
    // A waiting cancel request and "only the assigner can" are both things
    // somebody does something about, so they stay. CLAUDE.md.
    const server = read("src/backend_routes/Tickets_server.js");
    assert.ok(server.includes("There is a cancel request waiting. Answer that first."));
    assert.ok(server.includes("Only the person who assigned it can change the ETA."));
    // And a task with no buttons and no reasons says one line instead of
    // showing an empty row.
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /const silent = nothing && RIGHTS\.every\(\(r\) => !why\[r\]\);/);
    assert.ok(tickets.includes("Nothing for you to press on this task. You can still comment."));
});

// ══ A BUTTON THAT WORKED SAYS SO ═════════════════════════════════════════

test("every action says what it did, and the line fades", () => {
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /const act = useCallback\(async \(label, run, worked\) => \{/);
    assert.match(tickets, /setTimeout\(\(\) => setSaid\(""\), 6000\)/);
    for (const line of [
        "Started. It reads In progress for everybody on it now.",
        "Marked done. The person who assigned it has been told.",
        "Asked. It is with the other person now, and they decide.",
    ]) {
        assert.ok(tickets.includes(line), `no confirmation for: ${line}`);
    }
    // Handing on names the person the SERVER ended up putting on the task.
    assert.match(tickets, /Handed to \$\{to\}\. The task is still yours/);
    assert.match(read("src/tickets/Tickets.css"), /\.dz-tkt-worked \{/);
});

test("the name on the right lights up when the work moves", () => {
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /className=\{workerMoved \? "is-fresh" : ""\}/);
    const css = read("src/tickets/Tickets.css");
    assert.match(css, /@keyframes dz-tkt-lit/);
    // And it is colour, not movement, for anybody who asked for that.
    assert.match(css, /prefers-reduced-motion: reduce/);
});

// ══ THE THREAD MOVES ON BOTH SCREENS AT ONCE ═════════════════════════════

test("all four things that move a thread tell the other screens", () => {
    // A comment, an edit, a removal and a face. Only the first one sent
    // anything before, which is why a thumbs up needed a reload.
    const server = read("src/backend_routes/Tickets_server.js");
    assert.match(server, /function tellThread\(g\) \{/);
    assert.equal((server.match(/tellThread\(g\);/g) || []).length, 4,
        "one of the four thread writes is silent");
    // It carries the id and nothing anybody typed.
    const fn = server.slice(server.indexOf("function tellThread(g) {"));
    assert.match(fn.slice(0, 600), /ticket_id: g\.id, reference: referenceOf\(g\.id\)/);
    assert.ok(!/body|emoji/.test(fn.slice(0, 600)), "the event carries what somebody typed");
    // And never the person who did it: their own screen already redrew.
    assert.match(fn.slice(0, 600), /filter\(\(k\) => k !== g\.me\)/);
});

test("the open task listens for its own thread and nobody else's", () => {
    const tickets = read("src/tickets/Tickets.js");
    const detail = tickets.slice(tickets.indexOf("function TicketDetail"));
    assert.match(detail.slice(0, 3000), /socket\.on\("ticket:comment", mine\)/);
    assert.match(detail.slice(0, 3000), /socket\.on\("ticket:update", mine\)/);
    // Only this task, and it asks the server rather than drawing the
    // payload: the fence decides what this person may read.
    assert.match(detail.slice(0, 3000), /Number\(payload\.ticket_id\) !== Number\(ticketId\)/);
    assert.match(detail.slice(0, 3000), /socket\.off\("ticket:comment", mine\)/);
});

// ══ THE PAGE SAYS WHAT HAPPENED, NOT JUST SHOWS IT ═══════════════════════

test("every event on a task is said out loud on the page", () => {
    // Pavithran, 29 December: "i commented in a task by the assigned
    // didn't got any notification in that task inisde the ticket page
    // every action should get notified". The list reloading quietly is
    // not the same as being told.
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /const HAPPENED = \{/);
    for (const event of ["comment", "assigned", "started", "eta_changed", "handed_on",
        "done", "reopened", "cancel_requested", "cancel_accepted", "cancel_declined",
        "overdue"]) {
        assert.match(tickets, new RegExp(`${event}: "`), `nothing is said for ${event}`);
    }
    // 31 December: the line now carries a tone as well, green when a task
    // has been finished, so the class is built rather than written out.
    assert.match(tickets, /className=\{`dz-tkt-told\$\{told\.tone === "done" \? " is-done" : ""\}`\}/);
    assert.match(tickets, /role="status"/);
    assert.match(read("src/tickets/Tickets.css"), /\.dz-tkt-told \{/);
});

test("the line carries the reference and the verb, never the words", () => {
    // A line reading out somebody's comment would put their sentence on a
    // screen that may be in a meeting room. Same rule as the email.
    const tickets = read("src/tickets/Tickets.js");
    const said = tickets.slice(tickets.indexOf("const HAPPENED = {"),
        tickets.indexOf("const TOLD_MS"));
    assert.ok(!/body|title|comment_body/.test(said.replace(/\/\/.*/g, "")),
        "the line reaches for something somebody typed");
    assert.match(tickets, /told\.reference/);
});

test("a mark stays on the row until the task is opened", () => {
    // A line that fades is no use to somebody who was away from the
    // screen when it appeared.
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /setFresh\(\(was\) => \(\{ \.\.\.was, \[id\]: true \}\)\)/);
    assert.match(tickets, /if \(!openId\) return;/);
    assert.match(tickets, /<span className="dz-tkt-newmark">New<\/span>/);
    assert.match(read("src/tickets/Tickets.css"), /\.dz-tkt-item\.is-fresh \{/);
});

// ══ EITHER SIDE MAY ASK TO CANCEL, NEITHER MAY CANCEL ════════════════════

test("both people on a task can ask, and never the one who asked answers", () => {
    // Pavithran, 29 December: "why the assigne have ask to cancel the
    // owner only should have the ask to cancel right". Both of them find
    // out a task is pointless, differently. Correction 4 survives in the
    // part that mattered: asking is not cancelling.
    const server = read("src/backend_routes/Tickets_server.js");
    assert.match(server, /requestCancel: live && \(assigner \|\| owner\) && !waiting,/);
    assert.match(server, /answerCancel: waiting && \(assigner \|\| owner\) && row\.cancel_asked_by !== me,/);
    // Both roles own both rights, so a greyed one explains itself.
    assert.match(server, /assigner: \["reopen", "changeEta", "requestCancel", "answerCancel"\]/);
    assert.match(server, /owner: \["start", "markDone", "handOn", "requestCancel", "answerCancel"\]/);
});

test("the sentences know who is reading them", () => {
    const server = read("src/backend_routes/Tickets_server.js");
    assert.ok(server.includes("You have already asked. It is with them now."));
    assert.ok(server.includes("They have asked to cancel it. Answer that first."));
    assert.ok(server.includes("Only the other person on this task can answer a cancel request."));
    // And the screen names whoever asked rather than assuming.
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /asked for this to be cancelled/);
});

// ══ THE LABELS ON THE RIGHT ARE READABLE ═════════════════════════════════

test("Owner and Working on it are labels, not grey whispers", () => {
    const css = read("src/tickets/Tickets.css");
    const dt = css.slice(css.indexOf(".dz-tkt-facts dt {"), css.indexOf(".dz-tkt-facts dd {"));
    assert.match(dt, /font-size: var\(--dz-text-sm\);/);
    assert.match(dt, /font-weight: 700;/);
    const title = css.slice(css.indexOf(".dz-tkt-panel-title {"));
    assert.match(title.slice(0, 400), /font-size: var\(--dz-text-sm\);/);
    assert.match(title.slice(0, 400), /color: var\(--dz-navy\);/);
});

// ── THE SMOKE STEPS FOR THIS ROUND ───────────────────────────────────────
//
//   1. dChat > Chats > a DM. Type a line and assign it as a task. The card
//      in the chat says OPEN, in grey, not IN PROGRESS.
//   2. dChat > Tickets as the person who assigned it. The row is OPEN with
//      a grey edge. Open it: there is no Start button for you, and nothing
//      greyed pretending there is.
//   3. Sign in as the person it is for. The same task shows Start it in
//      orange. Mark it done is there too but plain, not orange.
//   4. Press Start it. The status goes to IN PROGRESS, blue, on both
//      screens and on the card in the chat, within a second.
//   5. Press Mark it done. DONE, green. The assigner presses Reopen: it
//      goes back to OPEN, not to In progress, and Start comes back.
//   6. Filter chips: Open lists only the ones nobody has started, In
//      progress only the started ones, Overdue only the late ones.
//   7. Give an open task an ETA an hour in the past (set one, then wait or
//      use one already late). It turns red and is counted in Overdue even
//      though nobody started it.
//   8. Open any task: the comment box is as wide as the thread, three rows
//      tall, with the Comment button under it on the right. Type a
//      comment: it appears as its own card with a border.
//   9. Narrow the window below about 1100 pixels: Who, When and Workspace
//      move under the comments instead of squeezing them.
//  10. At 1920 and at 1366 nothing in the detail is clipped, squashed or
//      wrapped onto four lines.
//  17. As the person a task is FOR, press Ask to cancel and say why. The
//      assigner sees "<your name> asked for this to be cancelled" with
//      Accept and Decline; you see the banner and no buttons.
//  18. The same the other way round, assigner asking. Neither of you can
//      answer your own request.
//  15. Two browsers on the Tickets page. From one, comment on a shared
//      task. The other shows an orange line at the top naming the
//      reference, and a NEW mark on that row. The line goes after nine
//      seconds; the mark goes when the task is opened.
//  16. Same for Start, Mark it done, an ETA and a cancel request: each one
//      names what happened in its own words.
//  14. Two browsers, both with the same task open. From one, leave a
//      thumbs up on a comment: it appears on the other within a second,
//      with no reload. Press it again to take it off: it goes on both.
//      Same for writing a comment, editing one and removing one.
//  12. Open a task that is Done: no grey rectangles explaining that there
//      is nothing to reopen or no cancel request waiting. One line, or the
//      Reopen button if it is yours to press.
//  13. Hand the work on to somebody. A green line says who it went to, the
//      name under "Working on it" lights up for a moment, and the line
//      fades after six seconds.
//  11. As the person a task was assigned to: it is under "Assigned for me"
//      while it is Open and NOT under "I am working on". Press Start it:
//      it appears under "I am working on" as well. Mark it done: it leaves
//      "I am working on" and stays under "Assigned for me".

test("the smoke steps for this round are written down", () => {
    const self = read("server/setup/__tests__/ticket_page.test.js");
    const steps = self.slice(self.indexOf("THE SMOKE STEPS"));
    for (const n of ["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8.", "9.", "10.", "11.", "12.", "13.", "14.", "15.", "16.", "17.", "18."]) {
        assert.ok(steps.includes(n), `step ${n} is written`);
    }
});
