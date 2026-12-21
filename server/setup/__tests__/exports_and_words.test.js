// ============================================================================
//  WHAT A PERSON ACTUALLY READS: the words in the audit log, and the look
//  of the spreadsheets.
//
//  Neither is cosmetic. An audit row that reads {"to":"2026-12-21",
//  "rows":2} is a row nobody reads, so the log stops being a control and
//  becomes a table. A date column that is text sorts 1 November above 2
//  October, which turns an export into a wrong answer.
//
//  So: every action the app writes has to have English words, no row may
//  ever say "null", a name is always a name and never an employee id, and
//  every sheet carries the same header band, the same frozen row and real
//  dates.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";
process.env.DB_PASSWORD = "not-a-real-password";

const ROOT = path.join(__dirname, "..", "..", "..");
const audit = require(path.join(ROOT, "src", "backend_routes", "utils", "audit"));
const sheets = require(path.join(ROOT, "src", "backend_routes", "utils", "workbook"));
const ExcelJS = require("exceljs");

// ── The words ────────────────────────────────────────────────────────────

const said = (row) => audit.describe({ detail: null, ...row });

test("a date range is read back as dates, not as JSON", () => {
    const words = said({
        action: "audit_export",
        detail: JSON.stringify({ from: "2026-12-15", to: "2026-12-21", rows: 2 }),
    });
    assert.match(words, /15\/12\/2026/);
    assert.match(words, /21\/12\/2026/);
    assert.match(words, /2 rows/);
    assert.ok(!words.includes("{"), `still JSON: ${words}`);
    assert.ok(!words.includes('"'), `still JSON: ${words}`);
});

test("nothing a person reads ever says null", () => {
    const rows = [
        { action: "message_deleted", detail: JSON.stringify({ reason: null, sender_key: "system", conversation_id: 6 }) },
        { action: "escalation_raised", detail: JSON.stringify({ urgency: null, from_chat: null }) },
        { action: "presence_export", detail: JSON.stringify({ from: null, to: null, rows: 0 }) },
        { action: "dm_review_requested", detail: JSON.stringify({ request_id: 3, waiting_on: 2, reason: "x" }) },
    ];
    for (const r of rows) {
        const words = said(r);
        assert.ok(!/null/i.test(words), `"${words}" says null`);
        assert.ok(!/undefined/i.test(words), `"${words}" says undefined`);
        assert.ok(!words.includes("{"), `"${words}" is still JSON`);
    }
});

test("an action nobody wrote words for says nothing rather than JSON", () => {
    assert.equal(said({ action: "no_such_action_here", detail: '{"a":1}' }), "");
});

test("the audit DOES show the reason a private chat was read", () => {
    // The reason is the whole control. The two people are never shown it,
    // and the socket carries no trace of it, but the log a super admin
    // reads has to say why somebody read somebody else's messages: a
    // reason nobody can read is a box that was ticked.
    const words = said({
        action: "dm_review_requested",
        detail: JSON.stringify({ request_id: 9, escalation_id: 4, waiting_on: 2, reason: "the client said the invoice was wrong" }),
    });
    assert.match(words, /ESC-004/);
    assert.match(words, /invoice was wrong/);
    assert.ok(!words.includes("{"), `still JSON: ${words}`);
});

test("every action the app writes has words of its own", () => {
    const files = [
        path.join(ROOT, "src", "backend_routes", "Admin_server.js"),
        path.join(ROOT, "src", "backend_routes", "Escalations_server.js"),
        path.join(ROOT, "src", "backend_routes", "Messages_server.js"),
        path.join(ROOT, "src", "backend_routes", "Review_server.js"),
        path.join(ROOT, "server", "review", "expiry.js"),
    ];
    const used = new Set();
    for (const file of files) {
        const src = fs.readFileSync(file, "utf8");
        for (const m of src.matchAll(/action:\s*"([a-z_]+)"/g)) used.add(m[1]);
        for (const m of src.matchAll(/logIt\(req,[^,]+,\s*"([a-z_]+)"/g)) used.add(m[1]);
    }
    assert.ok(used.size >= 10, `only found ${used.size} actions`);
    for (const action of used) {
        assert.ok(audit.ACTIONS[action], `"${action}" has no words in ACTIONS`);
    }
});

test("an escalation leaves a trail: raised, taken on, resolved and the rest", () => {
    for (const action of [
        "escalation_raised", "escalation_acknowledged", "escalation_owner_set",
        "escalation_note_added", "escalation_resolved", "escalation_reopened",
        "escalation_withdrawn",
    ]) {
        assert.ok(audit.ACTIONS[action], `${action} cannot be named in the log`);
    }
    const src = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Escalations_server.js"), "utf8");
    for (const action of [
        "raised", "acknowledged", "owner_set", "note_added",
        "resolved", "reopened", "withdrawn",
    ]) {
        assert.match(src, new RegExp(`escalation_${action}`), `${action} is not logged`);
    }
    // The note itself never goes in. An internal note is the one thing in
    // an escalation a client must never see, and the log is exportable.
    const noteCall = (src.match(/logIt\([^\n]*escalation_note_added[^\n]*\)/) || [])[0];
    assert.ok(noteCall, "no note_added call to read");
    assert.ok(!/\bbody\b|\bnote_text\b|\btext\b/.test(noteCall),
        `the note's words went into the audit log: ${noteCall}`);
});

// ── The look ─────────────────────────────────────────────────────────────

async function build() {
    const book = sheets.workbookOf(ExcelJS);
    const { addRow, finish, sheet } = sheets.sheetOf(book, {
        name: "Test",
        title: "dChat test export",
        subtitle: "Two rows",
        columns: [
            { header: "Date", key: "date", width: 14, type: "date" },
            { header: "Who", key: "who", width: 22 },
            { header: "Emp id", key: "emp_id", width: 12 },
            { header: "Detail", key: "detail", width: 50, wrap: true },
            { header: "Time", key: "at", width: 20, type: "time" },
        ],
    });
    addRow({ date: "2026-12-21", who: "TEST Person", emp_id: "TEST001", detail: null, at: "2026-12-21 16:10:00" });
    addRow({ date: new Date("2026-12-15T06:00:00Z"), who: "TEST Other", emp_id: "TEST002", detail: "Something", at: "2026-12-15 09:42:00" });
    finish(["A footnote."]);
    const file = path.join(os.tmpdir(), `dchat-test-${process.pid}.xlsx`);
    await book.xlsx.writeFile(file);
    return { book, sheet, file };
}

test("the sheet carries the Dolluz look: logo, header band, frozen row, filters", async () => {
    const { sheet, file } = await build();
    try {
        // The header band, in the brand orange, on row 4.
        const head = sheet.getRow(4).getCell(1);
        assert.equal(head.value, "Date");
        assert.equal(head.fill.fgColor.argb, sheets.ORANGE);
        assert.equal(head.font.bold, true);

        // Frozen above the data, so the header stays while you scroll.
        assert.equal(sheet.views[0].state, "frozen");
        assert.equal(sheet.views[0].ySplit, 4);

        // A filter on every column, over the data only.
        assert.equal(sheet.autoFilter.from.row, 4);

        // Column widths were set, not left at Excel's default.
        assert.equal(sheet.getColumn(1).width, 14);
        assert.equal(sheet.getColumn(4).width, 50);
        assert.equal(sheet.autoFilter.to.column, 5);

        // The logo is in the file.
        assert.ok(sheet.getImages().length >= 1, "no logo in the sheet");
        assert.ok(fs.existsSync(path.join(ROOT, "src", "backend_routes", "assets", "DOLLUZ_CORP.png")));
        assert.ok(fs.statSync(file).size > 5000, "the file is suspiciously small");
    } finally {
        fs.rmSync(file, { force: true });
    }
});

test("a date in a sheet is a real date, shown the way the app shows it", async () => {
    const { sheet, file } = await build();
    try {
        const cell = sheet.getRow(5).getCell(1);
        assert.ok(cell.value instanceof Date, "the date went in as text");
        assert.equal(cell.numFmt, "dd/mm/yyyy");
        // Date only, read at midday, so no timezone can move it a day.
        assert.equal(cell.value.getUTCDate(), 21);
        assert.equal(cell.value.getUTCMonth(), 11);
        assert.equal(cell.value.getUTCFullYear(), 2026);
    } finally {
        fs.rmSync(file, { force: true });
    }
});

test("an empty cell is empty, and never the word null", async () => {
    const { sheet, file } = await build();
    try {
        assert.equal(sheet.getRow(5).getCell(4).value, null);
    } finally {
        fs.rmSync(file, { force: true });
    }
});

test("asDate refuses rubbish instead of inventing 1970", () => {
    assert.equal(sheets.asDate(""), null);
    assert.equal(sheets.asDate(null), null);
    assert.equal(sheets.asDate("not a date"), null);
    assert.ok(sheets.asDate("2026-12-21 10:30:00") instanceof Date);
});

test("every dChat export is built on the shared look, not its own", () => {
    const src = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Admin_server.js"), "utf8");
    const sheetsMade = (src.match(/addWorksheet\(/g) || []).length;
    assert.equal(sheetsMade, 0, "a sheet is being built outside utils/workbook.js");
    assert.ok((src.match(/sheets\.sheetOf\(/g) || []).length >= 2);
});

test("who did it is a name, and the employee id is its own column", () => {
    const src = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Admin_server.js"), "utf8");
    // Rows written before the writer was fixed hold a bare employee id.
    // They are repaired on the way out, so one list cannot show two
    // different things for the same person.
    assert.match(src, /function actorKeyOf/);
    assert.match(src, /who_id/);
});

// ── India time in every spreadsheet ──────────────────────────────────────
//
// A cell holds a moment with no timezone in it, and exceljs writes the UTC
// parts of a JavaScript date. So a row the screen showed as 12:09 came out
// of the file as 06:39, on every date and time column in the app. What
// goes in the cell is now the India wall clock, which is what the screen
// shows, and it is still a real date.

test("a moment is written in India time, not UTC", () => {
    const at = sheets.asDate(new Date("2026-12-21T06:39:41.000Z"));
    assert.ok(at instanceof Date);
    assert.equal(at.getUTCHours(), 12);
    assert.equal(at.getUTCMinutes(), 9);
    assert.equal(at.getUTCSeconds(), 41);
    assert.equal(at.getUTCDate(), 21);
});

test("a timestamp string with a zone in it is moved as well", () => {
    const at = sheets.asDate("2026-12-19T09:48:00.000Z");
    assert.equal(at.getUTCHours(), 15);
    assert.equal(at.getUTCMinutes(), 18);
});

test("a mysql datetime is already India time and is not moved twice", () => {
    // config/db sets the pool to +05:30, so a plain "2026-12-21 12:09:41"
    // from the driver is already the clock the screen shows. Shifting it
    // again would make it 17:39.
    const at = sheets.asDate("2026-12-21 12:09:41");
    assert.equal(at.getUTCHours(), 12);
    assert.equal(at.getUTCMinutes(), 9);
});

test("a date with no time in it stays on its own day", () => {
    const at = sheets.asDate("2026-12-21");
    assert.equal(at.getUTCDate(), 21);
    assert.equal(at.getUTCMonth(), 11);
    assert.equal(at.getUTCFullYear(), 2026);
});

test("a bare clock reading is taken as it is", () => {
    const at = sheets.asDate("15:18");
    assert.equal(at.getUTCHours(), 15);
    assert.equal(at.getUTCMinutes(), 18);
});

test("the day crossing works: late evening in India is the same day", () => {
    // 20:30 UTC on the 20th is 02:00 on the 21st in Chennai.
    const at = sheets.asDate(new Date("2026-12-20T20:30:00.000Z"));
    assert.equal(at.getUTCDate(), 21);
    assert.equal(at.getUTCHours(), 2);
});

test("every export leaves the clock to the shared builder", () => {
    const src = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Admin_server.js"), "utf8");
    // No screen may format an export time itself, except the one column
    // that is words rather than a time, and that one names the zone.
    for (const m of src.matchAll(/toLocaleTimeString\([^)]*\)/g)) {
        assert.match(m[0], /Asia\/Kolkata/, `an export time with no zone: ${m[0]}`);
    }
});

test("a time in a sheet is a real date, drawn as dd/mm/yyyy h:mm AM/PM", async () => {
    const { sheet, file } = await build();
    try {
        const cell = sheet.getRow(5).getCell(5);
        assert.ok(cell.value instanceof Date, "the time went in as text");
        // The CELL holds a moment, so it still sorts and filters as one.
        // The format is only how Excel draws it, and it draws it the way
        // the screens do: day first, 12 hour, suffix in capitals.
        assert.equal(cell.numFmt, "dd/mm/yyyy h:mm AM/PM");
        // Four ten in the afternoon, India time, in the fields exceljs reads.
        assert.equal(cell.value.getUTCHours(), 16);
        assert.equal(cell.value.getUTCMinutes(), 10);
    } finally {
        fs.rmSync(file, { force: true });
    }
});

test("the server writes a clock the same way the screens do", () => {
    const { clockWords, momentWords } = require("../../../src/backend_routes/utils/timewords");

    // The suffix is this file's to decide, in capitals, with no leading
    // zero on the hour. Midnight is 12 AM, not 0 AM.
    assert.equal(clockWords("2026-12-21T10:40:00Z"), "4:10 PM");
    assert.equal(clockWords("2026-12-21T04:12:00Z"), "9:42 AM");
    assert.equal(clockWords("2026-12-21T18:40:00Z"), "12:10 AM");
    assert.equal(clockWords("2026-12-21T06:30:00Z"), "12:00 PM");
    assert.equal(momentWords("2026-12-21T10:40:00Z"), "21/12/2026, 4:10 PM");
    assert.equal(momentWords("2026-12-21T10:40:12Z", true), "21/12/2026, 4:10:12 PM");

    // Nothing in, nothing out: never "Invalid Date" in a cell.
    for (const bad of [null, undefined, "", "not a date"]) {
        assert.equal(clockWords(bad), "");
        assert.equal(momentWords(bad), "");
    }
});
