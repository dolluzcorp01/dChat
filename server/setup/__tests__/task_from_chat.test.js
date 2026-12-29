// ============================================================================
//  A TASK MADE OUT OF A LINE YOU TYPED.
//
//  Pavithran, 29 December: "i should be able to text something and inside dm
//  itself if i assign that as a task means in the dm itself that should be
//  sent as a message but there should be a diff design thats a task then if
//  i click that task then only it should redirect to ticket page ... task
//  should have feature but it should be very very easy to use".
//
//  What it was before: Assign as task redirected to the Tickets page, opened
//  the New task form and asked for a title, a description, a person and a
//  date and time. Four answers to say "remember this", and the line you had
//  already typed was left in the box.
//
//  What it is now:
//
//    - the typed line IS the task, made where it was typed;
//    - the ETA is optional everywhere, and a task without one is never late
//      (handover 038 made the column nullable);
//    - the description box is gone, because a task has comments;
//    - the line lands in the chat as the sender's own message, drawn with
//      the task's edge and the card under it, and the card is what opens
//      the task page.
//
//  And the menu item, like every other, says what it is waiting for rather
//  than working quietly while it looks dead.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");

const read = (relative) =>
    fs.readFileSync(path.join(ROOT, ...relative.split("/")), "utf8").replace(/\r\n/g, "\n");

// ══ THE MENU ITEM ════════════════════════════════════════════════════════

test("Assign as task needs words, and says so when there are none", () => {
    const composer = read("src/chat/Composer.js");
    assert.match(composer, /const taskLine = text\.trim\(\);/);
    assert.match(composer, /const taskTooLong = taskLine\.length > TASK_TITLE_MAX;/);
    assert.match(composer, /disabled=\{!taskLine \|\| taskTooLong\}/);
    // CLAUDE.md: a disabled button says what is missing.
    assert.ok(composer.includes("Assign as task - type it first"));
    assert.ok(composer.includes("Assign as task - that line is too long"));
});

test("the title limit the menu uses is the one the table has", () => {
    const composer = read("src/chat/Composer.js");
    assert.match(composer, /const TASK_TITLE_MAX = 200;/);
    const server = read("src/backend_routes/Tickets_server.js");
    assert.match(server, /const MAX_TITLE = 200;/);
});

test("the box clears only when the task was really made", () => {
    const composer = read("src/chat/Composer.js");
    assert.match(composer, /const made = await onAssignTask\(text\.trim\(\)\);/);
    assert.match(composer, /if \(made\) setText\(""\);/);
});

// ══ IT HAPPENS WHERE IT WAS TYPED ════════════════════════════════════════

test("Assign as task makes the task and never navigates away", () => {
    const chats = read("src/chat/Chats.js");
    const fn = chats.slice(chats.indexOf("async function assignAsTask"));
    const body = fn.slice(0, fn.indexOf("\n    }"));
    assert.match(body, /api\.post\("\/api\/v1\/tickets"/);
    assert.match(body, /title: words/);
    assert.match(body, /conversation_id: open\.conversation_id/);
    // The redirect to the New task form is gone.
    assert.ok(!/navigate\(/.test(body), "it still redirects to the Tickets page");
    // And it has no ETA to answer for.
    assert.ok(!/eta_ms/.test(body), "it asks for an ETA");
});

test("a line that failed to become a task is not thrown away", () => {
    const chats = read("src/chat/Chats.js");
    const fn = chats.slice(chats.indexOf("async function assignAsTask"));
    const body = fn.slice(0, fn.indexOf("\n    }"));
    assert.match(body, /return false;/);
    assert.match(body, /setNotice\(e\.message \|\| "Could not make that a task\."\)/);
});

// ══ IT ASKS FIRST ════════════════════════════════════════════════════════

test("assigning from the chat asks before it does it", () => {
    // Pavithran, 29 December: "for assingning taks please ask are you sure
    // kind of". Assign as task sits one item under Send now in the same
    // small menu, and the two do very different things.
    const chats = read("src/chat/Chats.js");
    const fn = chats.slice(chats.indexOf("async function assignAsTask"));
    const body = fn.slice(0, fn.indexOf("\n    }"));
    assert.match(body, /await dzConfirm\(\{/);
    // The question names the person and repeats the words, and the answer
    // comes BEFORE anything is written.
    assert.ok(body.indexOf("dzConfirm") < body.indexOf("api.post"),
        "it asks after it has already made the task");
    assert.match(body, /if \(!yes\) return false;/);
    assert.match(body, /Make this a task for/);
    assert.match(body, /confirmLabel: "Assign the task"/);
});

test("the New task form asks too, and names who it is for", () => {
    const tickets = read("src/tickets/Tickets.js");
    const fn = tickets.slice(tickets.indexOf("const submit = async (e) => {"));
    const body = fn.slice(0, 1600);
    assert.match(body, /await dzConfirm\(\{/);
    assert.ok(body.indexOf("dzConfirm") < body.indexOf("api.post"),
        "it asks after it has already made the task");
    assert.match(body, /Assign this task to/);
    // And it says whether there is a deadline, because that is the thing
    // somebody is most likely to have left empty by accident.
    assert.match(body, /has no deadline/);
});

// ══ IT LOOKS LIKE A TASK IN THE STREAM ═══════════════════════════════════

test("a message carrying a task is drawn as one", () => {
    const list = read("src/chat/MessageList.js");
    assert.match(list, /message\.ticket_id \? " is-task" : ""/);
    const css = read("src/chat/Chats.css");
    assert.match(css, /\.dz-message-body\.is-task \{\n {4}box-shadow: inset 3px 0 0 var\(--dz-orange\);/);
});

test("the card is still the only thing that opens the task page", () => {
    const card = read("src/chat/TicketCard.js");
    assert.match(card, /navigate\(`\/tickets\?open=\$\{live\.ticket_id\}`\)/);
    // One button, the whole card: a small link inside a card is a target
    // nobody hits.
    assert.match(read("src/chat/Chats.css"), /\.dz-task-card \{/);
});

// ══ NO DEADLINE IS A REAL ANSWER ═════════════════════════════════════════

test("handover 038 makes the ETA nullable and says what NULL means", () => {
    const sql = read("sql/handover/038_dchat_ticket_eta_optional.sql");
    assert.match(sql, /MODIFY COLUMN `eta_ms` BIGINT NULL/);
    assert.match(sql, /MODIFY COLUMN `eta_zone` VARCHAR\(64\) NULL/);
    // The floor from 027 survives, for a task that DOES carry one.
    assert.match(sql, /`eta_ms` > 1000000000000 AND `eta_zone` IS NOT NULL/);
    assert.match(sql, /`eta_ms` IS NULL AND `eta_zone` IS NULL/);
    // Safe to run twice, and it writes to no row, so the guard is not
    // touched at all.
    assert.match(sql, /SAFE TO RUN TWICE: yes/);
    assert.ok(!/SET SQL_SAFE_UPDATES/.test(sql), "it turns a guard off with nothing to guard");
    assert.ok(!/\bUPDATE `?ticket`?\b|\bDELETE FROM\b/.test(sql), "it writes to a row");
});

test("no screen reads a missing ETA as 1970", () => {
    // Number(null) is 0, which is 1970, which is late. Four places read an
    // ETA and every one of them asks whether there is one first.
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /if \(item\.eta_ms === null \|\| item\.eta_ms === undefined\) return false;/);
    assert.match(tickets, /const NO_ETA = "No ETA";/);

    const card = read("src/chat/TicketCard.js");
    assert.match(card, /payload\.eta_ms !== null/);

    const messages = read("src/backend_routes/Messages_server.js");
    assert.match(messages, /t\.eta_ms !== null/);

    const notify = read("src/backend_routes/utils/ticket_notify.js");
    assert.match(notify, /row\.eta_ms === null \|\| row\.eta_ms === undefined \? null : Number\(row\.eta_ms\)/);
});

test("a task with no ETA can be given one, and one can be taken off", () => {
    const tickets = read("src/tickets/Tickets.js");
    // The button says which of the two it is about to do.
    assert.match(tickets, /hasEta\(item\) \? "Change the ETA" : "Set an ETA"/);
    // Anything a person can set they can take off again.
    assert.match(tickets, /onClick=\{\(\) => onSave\(null, null\)\}/);
    assert.ok(tickets.includes("Take the ETA off"));
});

test("the New task form asks for an ETA and does not insist", () => {
    const tickets = read("src/tickets/Tickets.js");
    assert.ok(tickets.includes('label="ETA date (optional)"'));
    assert.ok(tickets.includes('label="ETA time (optional)"'));
    // Both empty is an answer. One of the two is half an answer and is
    // still refused, naming which half.
    assert.match(tickets, /if \(!date && !time\) return "";/);
    assert.ok(tickets.includes("Pick an ETA date, or clear the time"));
    assert.ok(tickets.includes("Pick an ETA time, or clear the date"));
});

// ══ THE DESCRIPTION IS GONE ══════════════════════════════════════════════

test("the New task form has no description box", () => {
    const tickets = read("src/tickets/Tickets.js");
    assert.ok(!/<textarea/.test(tickets.slice(tickets.indexOf("function NewTask"))),
        "the New task form still has a text area");
    assert.ok(!/setDescription/.test(tickets), "the description state is still there");
    // A task written before today keeps its own, and the panel still shows
    // it: nothing anybody typed is taken away from them.
    assert.match(tickets, /\{live\.description && \(/);
});

test("the server lets a task be made with no description", () => {
    const server = read("src/backend_routes/Tickets_server.js");
    assert.match(server, /const description = text\(req\.body\?\.description, MAX_DESCRIPTION\) \|\| null;/);
});

// ── THE SMOKE STEPS FOR THIS ROUND ───────────────────────────────────────
//
//   1. dChat > Chats > a direct message, with an empty box. Open the
//      chevron menu: all three items are greyed, and Assign as task reads
//      "Assign as task - type it first".
//   2. Type "send the April invoice" and open the menu again: every item
//      is live. Press Assign as task. The box clears, the line appears in
//      the chat as your own message with an orange edge and a TKT card
//      under it, and a note says the reference and who it went to. No
//      screen changes: you are still in the chat.
//   3. The other person's open chat shows the same message and the same
//      card within a second, without a reload.
//   4. Click the card. It opens the Tickets page on that task. The task
//      has the typed line as its title, no description, and the When panel
//      says "No ETA" with "This one has no deadline, so it is never late."
//   5. That task is never red and never counted in Overdue, however long
//      it sits there.
//   6. On that task press Set an ETA. Both boxes open from the middle, past
//      days are greyed, a past time today is refused in words. Set one an
//      hour ahead: the panel now shows the moment and the zone, and the
//      button says Change the ETA from then on.
//   7. Press Change the ETA again and press Take the ETA off. It goes back
//      to "No ETA" and stops being red if it was.
//   8. dChat > Tickets > New task. There is no Description box. Fill only
//      the title and a person: Assign task is live. The note under the two
//      ETA boxes says leaving them empty means no deadline.
//   9. In that form fill the date and leave the time empty: the button
//      greys and says "Pick an ETA time, or clear the date".
//  11. Press Assign as task and then Cancel on the question: nothing is
//      sent, the line stays in the box exactly as you typed it.
//  12. Tickets > New task, fill it in and press Assign task: the question
//      names the person and repeats the title, and says it has no
//      deadline when you left the ETA empty. Cancel leaves the form open
//      with everything still filled in.
//  10. Paste a line longer than 200 characters in a DM and open the menu:
//      Assign as task is greyed and says the line is too long. Send still
//      works.

test("the smoke steps for this round are written down", () => {
    const self = read("server/setup/__tests__/task_from_chat.test.js");
    const steps = self.slice(self.indexOf("THE SMOKE STEPS"));
    for (const n of ["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8.", "9.", "10.", "11.", "12."]) {
        assert.ok(steps.includes(n), `step ${n} is written`);
    }
});
