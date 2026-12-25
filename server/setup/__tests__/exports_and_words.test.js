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

test("an OLD private chat review row still reads as a sentence", () => {
    // The feature is gone. Its audit rows are kept, by decision, and a kept
    // row that reads as a raw action name is a row nobody can audit. So the
    // English words for those actions stay in ACTIONS even though nothing
    // writes them any more, and this test is what stops somebody tidying
    // them away and turning history back into JSON.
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

const IST = "Asia/Kolkata";

test("the server writes a clock the same way the screens do", () => {
    const { clockWords, momentWords } = require("../../../src/backend_routes/utils/timewords");

    // The suffix is this file's to decide, in capitals, with no leading
    // zero on the hour. Midnight is 12 AM, not 0 AM.
    assert.equal(clockWords("2026-12-21T10:40:00Z", IST), "4:10 PM");
    assert.equal(clockWords("2026-12-21T04:12:00Z", IST), "9:42 AM");
    assert.equal(clockWords("2026-12-21T18:40:00Z", IST), "12:10 AM");
    assert.equal(clockWords("2026-12-21T06:30:00Z", IST), "12:00 PM");
    assert.equal(momentWords("2026-12-21T10:40:00Z", IST), "21/12/2026, 4:10 PM");
    assert.equal(momentWords("2026-12-21T10:40:12Z", IST, true), "21/12/2026, 4:10:12 PM");

    // Nothing in, nothing out: never "Invalid Date" in a cell.
    for (const bad of [null, undefined, "", "not a date"]) {
        assert.equal(clockWords(bad, IST), "");
        assert.equal(momentWords(bad, IST), "");
    }
});

// ════════════════════════════════════════════════════════════════════════
//  AN EXPORT FOLLOWS WHOEVER PRESSED EXPORT. Sir settled this on 22
//  December, rule G: the file uses the exporter's device zone and names it
//  once in the header.
//
//  These are the accuracy rules written down in the plan: the real IANA
//  zone and never a hard coded offset; New York in July AND in January so
//  daylight saving has to move on its own; a half hour zone; a time that
//  crosses midnight into another date; and a pure date that must NOT move.
// ════════════════════════════════════════════════════════════════════════

const words = require("../../../src/backend_routes/utils/timewords");

const ZONES = [
    "Asia/Kolkata", "America/New_York", "America/Los_Angeles",
    "Asia/Dubai", "Asia/Kathmandu",
];

test("the same moment is written differently for each exporter", () => {
    // 19 December 2026, 11:42 UTC.
    const at = "2026-12-19T11:42:00.000Z";
    assert.equal(words.momentWords(at, "Asia/Kolkata"), "19/12/2026, 5:12 PM");
    assert.equal(words.momentWords(at, "America/New_York"), "19/12/2026, 6:42 AM");
    assert.equal(words.momentWords(at, "America/Los_Angeles"), "19/12/2026, 3:42 AM");
    assert.equal(words.momentWords(at, "Asia/Dubai"), "19/12/2026, 3:42 PM");
    // The half hour zone, and then some: Kathmandu is +5:45.
    assert.equal(words.momentWords(at, "Asia/Kathmandu"), "19/12/2026, 5:27 PM");
});

test("daylight saving moves on its own, because the runtime owns it", () => {
    // The same wall clock in New York six months apart is two different
    // instants. A hard coded -5 would put one of these an hour out.
    assert.equal(words.momentWords("2026-01-15T17:00:00.000Z", "America/New_York"),
        "15/01/2026, 12:00 PM");
    assert.equal(words.momentWords("2026-07-15T16:00:00.000Z", "America/New_York"),
        "15/07/2026, 12:00 PM");
    assert.equal(words.offsetMinutes(new Date("2026-01-15T17:00:00.000Z"), "America/New_York"), -300);
    assert.equal(words.offsetMinutes(new Date("2026-07-15T16:00:00.000Z"), "America/New_York"), -240);
    assert.equal(words.offsetMinutes(new Date("2026-01-15T17:00:00.000Z"), "Asia/Kathmandu"), 345);
});

test("a moment that crosses midnight takes its date with it", () => {
    const at = "2026-12-20T01:30:00.000Z";
    assert.equal(words.momentWords(at, "America/New_York"), "19/12/2026, 8:30 PM");
    assert.equal(words.momentWords(at, "Asia/Kolkata"), "20/12/2026, 7:00 AM");
});

test("a pure date is refused by the moment formatter, never converted", () => {
    for (const zone of ZONES) {
        assert.equal(words.momentWords("2026-01-01", zone), "");
        assert.equal(words.clockWords("2026-01-01", zone), "");
    }
    assert.equal(words.isPureDate("2026-01-01"), true);
    assert.equal(words.isPureDate("2026-01-01 09:00:00"), false);
});

test("a pure date in a spreadsheet stays on its own day in every zone", () => {
    for (const zone of ZONES) {
        const cell = sheets.asDate("2026-01-01", zone);
        assert.equal(cell.getUTCFullYear(), 2026);
        assert.equal(cell.getUTCMonth(), 0);
        assert.equal(cell.getUTCDate(), 1, `a pure date moved in ${zone}`);
    }
});

test("a spreadsheet cell holds the exporter's wall clock", () => {
    const at = new Date("2026-12-21T06:39:41.000Z");
    const chennai = sheets.asDate(at, "Asia/Kolkata");
    assert.equal(chennai.getUTCHours(), 12);
    assert.equal(chennai.getUTCMinutes(), 9);

    const newYork = sheets.asDate(at, "America/New_York");
    assert.equal(newYork.getUTCHours(), 1);
    assert.equal(newYork.getUTCMinutes(), 39);
    assert.equal(newYork.getUTCDate(), 21);

    // Two hours earlier is still the 20th in New York and already the
    // 21st in Chennai.
    const earlier = new Date("2026-12-20T20:30:00.000Z");
    assert.equal(sheets.asDate(earlier, "Asia/Kolkata").getUTCDate(), 21);
    assert.equal(sheets.asDate(earlier, "America/New_York").getUTCDate(), 20);
});

test("a mysql datetime is India time and is re-read, not shifted twice", () => {
    // config/db sets the pool to +05:30, so "2026-12-21 12:09:41" from
    // the driver is 06:39:41 UTC. An exporter in Chennai sees the same
    // digits back; one in New York sees their own morning.
    assert.equal(sheets.asDate("2026-12-21 12:09:41", "Asia/Kolkata").getUTCHours(), 12);
    assert.equal(sheets.asDate("2026-12-21 12:09:41", "America/New_York").getUTCHours(), 1);
});

test("an unknown zone falls back to India rather than failing the export", () => {
    // An export that errors is worse than one with a stated zone on it.
    assert.equal(words.safeZone("Mars/Olympus"), "Asia/Kolkata");
    assert.equal(words.safeZone(""), "Asia/Kolkata");
    assert.equal(words.safeZone(undefined), "Asia/Kolkata");
    assert.equal(words.safeZone("Asia/Dubai"), "Asia/Dubai");
    assert.equal(words.momentWords("2026-12-19T11:42:00.000Z", "Mars/Olympus"),
        "19/12/2026, 5:12 PM");
});

test("the zone comes off the request, and is named in words for a header", () => {
    assert.equal(words.zoneOf({ query: { tz: "America/New_York" } }), "America/New_York");
    assert.equal(words.zoneOf({ query: {} }), "Asia/Kolkata");
    assert.equal(words.zoneOf({}), "Asia/Kolkata");
    assert.equal(words.zoneOf({ query: { tz: "nonsense" } }), "Asia/Kolkata");

    assert.equal(words.zoneLine("Asia/Kolkata"), "Times are in Asia/Kolkata (IST).");
    assert.equal(words.zoneLine("America/New_York"), "Times are in America/New_York (EST).");
    assert.equal(words.zoneTag("America/New_York", new Date("2026-07-15T16:00:00Z")), "EDT");
});

test("each of the three exports asks for the zone and says it on the file", () => {
    const src = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Admin_server.js"), "utf8");
    // The presence sheet, the audit sheet and the chat transcript.
    assert.equal((src.match(/zoneOf\(req\)/g) || []).length, 3,
        "an export is not reading the exporter's zone");
    // And each one names it where the reader will see it.
    assert.ok((src.match(/zoneLine\(/g) || []).length >= 3,
        "an export does not say which zone it was drawn in");

    const api = fs.readFileSync(path.join(ROOT, "src", "api.js"), "utf8");
    assert.match(api, /resolvedOptions\(\)\.timeZone/);
    assert.match(api, /tz=/);
});
