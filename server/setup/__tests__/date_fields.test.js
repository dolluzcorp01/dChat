// ============================================================================
//  EVERY DATE AND TIME BOX OPENS WHEN THE BOX IS CLICKED.
//
//  The Command centre had a shared component for this and the other six
//  fields did not, so four of them only opened from the little icon at the
//  right end and looked broken when somebody clicked the middle. The rule
//  is in CLAUDE.md now, and this is what stops the next raw input getting
//  in: a test that fails the moment a date or time input is written by
//  hand anywhere in dChat.
//
//  It also pins the second half of the rule: a field that picks a future
//  moment refuses the past, in the calendar and in words.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");

const read = (relative) =>
    fs.readFileSync(path.join(ROOT, ...relative.split("/")), "utf8").replace(/\r\n/g, "\n");

// Every front-end file in dChat, so a new one cannot quietly add a raw box.
function everyScreen(dir = path.join(ROOT, "src"), out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === "backend_routes" || entry.name === "__tests__") continue;
            everyScreen(full, out);
        } else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
            out.push(full);
        }
    }
    return out;
}

// ══ NOT ONE RAW BOX LEFT ═════════════════════════════════════════════════

test("no screen in dChat writes a date or time input by hand", () => {
    const offenders = [];
    for (const file of everyScreen()) {
        // The shared component is the one place allowed to write one.
        if (file.endsWith(path.join("utils", "DateField.js"))) continue;
        // An <input> tag of its own, not the type prop handed to the
        // shared component, which is how a time field asks for a clock.
        const source = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
        if (/<input[^>]*type="(date|time|datetime-local|month|week)"/.test(source)) {
            offenders.push(path.relative(ROOT, file));
        }
    }
    assert.deepStrictEqual(offenders, [],
        "these screens have a raw date or time box: use utils/DateField.js");
});

test("the shared field opens on a click, on focus and on a key", () => {
    const field = read("src/utils/DateField.js");
    assert.match(field, /onClick=\{open\}/);
    assert.match(field, /onFocus=\{open\}/);
    assert.match(field, /e\.key === "Enter" \|\| e\.key === " "/);
    assert.match(field, /node\.showPicker\(\)/);
    // A browser without it, or one that refuses, must not break the field.
    assert.match(field, /typeof node\.showPicker !== "function"/);
    assert.match(field, /catch \(e\)/);
});

test("every field that uses it is drawn by it", () => {
    // Send later: a date and a time.
    const later = read("src/chat/SendLater.js");
    assert.match(later, /import DateField, \{ deviceDay \} from "\.\.\/utils\/DateField"/);
    assert.match(later, /ariaLabel="Date to send it"/);
    assert.match(later, /ariaLabel="Time to send it"/);
    // And wears the form it stands in, rather than the Command centre one.
    assert.match(later, /fieldClassName="dz-tkt-field"/);

    // Tickets: New task and Change ETA, a date and a time each.
    const tickets = read("src/tickets/Tickets.js");
    assert.match(tickets, /import DateField, \{ deviceDay \} from "\.\.\/utils\/DateField"/);
    // Four boxes, two forms. The New task ones say "(optional)" since the
    // ETA stopped being compulsory, and the Change ETA ones are written as
    // an expression because the form sets as well as moves an ETA now.
    for (const label of ["ETA date (optional)", "ETA time (optional)"]) {
        // Plainly, not as a pattern: the brackets in the label are brackets.
        assert.ok(tickets.includes(`label="${label}"`), `${label} is not a shared field`);
    }
    for (const label of ["New ETA date", "New ETA time"]) {
        assert.match(tickets, new RegExp(`label=\\{had \\? "${label}"`), `${label} is not a shared field`);
    }
    assert.strictEqual((tickets.match(/<DateField/g) || []).length, 4);

    // The Command centre's four filters, which had it first.
    const cc = read("src/command/CommandCentre.js");
    assert.strictEqual((cc.match(/<DateField/g) || []).length, 4);
});

test("the pointer says the box opens something", () => {
    assert.match(read("src/index.css"), /\.dz-datefield \{\n {4}cursor: pointer;/);
});

// ══ NO MOMENT IN THE PAST ════════════════════════════════════════════════

test("Send later will not offer a day that has gone, or accept one", () => {
    const later = read("src/chat/SendLater.js");
    // The calendar refuses it.
    assert.match(later, /min=\{deviceDay\(\)\}/);
    // And so does the sentence under the greyed button, in two cases that
    // are different mistakes: a past day, and a past time today.
    assert.match(later, /That day has already gone\. Pick today or later/);
    assert.match(later, /That time has already gone today\. Pick a later time/);
});

test("both ticket ETAs refuse the past the same way, in the same words", () => {
    const tickets = read("src/tickets/Tickets.js");
    assert.strictEqual((tickets.match(/min=\{deviceDay\(\)\}/g) || []).length, 2,
        "one of the two ETA date boxes still offers days that have gone");
    assert.strictEqual(
        (tickets.match(/That day has already gone\. Pick today or later/g) || []).length, 2);
    assert.strictEqual(
        (tickets.match(/That time has already gone today\. Pick a later time/g) || []).length, 2);
});

test("a time box is never given a floor it cannot keep", () => {
    // A time box has no idea what day it is, so a min on it would refuse
    // 9am tomorrow as readily as 9am today. The day box carries the floor
    // and the sentence carries the rest.
    const later = read("src/chat/SendLater.js");
    const timeField = later.slice(later.indexOf('type="time"'));
    assert.ok(!timeField.slice(0, 400).includes("min="),
        "the time box has a min, which would refuse a valid time on a later day");
});

// ══ THE RULE IS WRITTEN DOWN ═════════════════════════════════════════════

test("CLAUDE.md carries the rule, so the next field gets it too", () => {
    const rules = read("CLAUDE.md");
    assert.match(rules, /Every date and time field opens its picker on a click anywhere in the field/);
    assert.match(rules, /src\/utils\/DateField\.js/);
});

// ── THE SMOKE STEPS FOR THIS ROUND ───────────────────────────────────────
//
//   1. dChat > Chats > a direct message. Open the Send later panel from
//      the chevron. Click the MIDDLE of the date box: the calendar opens.
//      Click the middle of the time box: the clock opens.
//   2. In that calendar, yesterday and every day before it are greyed and
//      cannot be picked.
//   3. Pick today and a time that has already passed. Schedule stays grey
//      and reads "That time has already gone today. Pick a later time".
//      Move the time forward an hour: the button comes alive.
//   4. dChat > Tickets > New task. Both ETA boxes open from the middle,
//      past days are greyed, and a past time today greys Assign task with
//      the same sentence.
//   5. dChat > Tickets > an open task > Change ETA. Same two boxes, same
//      two refusals. On a task that is already overdue the form opens on
//      the old ETA and says the day has gone until you move it.
//   6. dChat > Command centre > Presence, and then Audit. All four From
//      and To boxes open from the middle. These are report filters, not
//      future moments, so past days are offered on purpose.
//   7. dAdmin > dChat > Setup History. The From box opens from the middle,
//      not only from its icon, and the Export to Excel button still
//      exports what the filter shows.
//   8. Every one of these boxes shows a pointer when the mouse is over it.
//   9. Tab to each box with the keyboard and press Enter: it opens. The
//      boxes can still be typed into.

test("the smoke steps for this round are written down", () => {
    const self = read("server/setup/__tests__/date_fields.test.js");
    const steps = self.slice(self.indexOf("THE SMOKE STEPS"));
    for (const n of ["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8.", "9."]) {
        assert.ok(steps.includes(n), `step ${n} is written`);
    }
});
