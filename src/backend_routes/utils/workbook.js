// ============================================================================
//  EVERY dCHAT SPREADSHEET LOOKS LIKE EVERY OTHER DOLLUZ SPREADSHEET.
//
//  dChat's exports went out as a bold first row on white. dAdmin's go out
//  with the company logo, a coloured header band, set column widths, a
//  frozen header and a filter on every column. Two apps in one suite
//  producing two different looking files is a thing somebody notices the
//  moment they sit next to each other in a folder.
//
//  So the shape here is dAdmin's, read off its Employees report rather
//  than guessed: logo across the first three rows, the header band on row
//  four, 9pt body text, hairline borders, frozen above the data, filters
//  on. The colours are dChat's own brand tokens, which are the same orange
//  and navy dAdmin uses.
//
//  WHAT THIS DOES NOT DO: decide what goes in a sheet. Each export still
//  says what its columns are and what a row holds. This only makes them
//  all look the same, and gives them real dates instead of text that
//  happens to look like a date.
// ============================================================================

const fs = require("fs");
const { momentWords } = require("./timewords");
const path = require("path");

// Brand, as Excel wants it: AARRGGBB.
const ORANGE = "FFE8520A";   // the header band
const NAVY = "FF0D1B2A";     // the title line
const INK = "FF374151";      // body text, dAdmin's grey
const LINE = "FFE5E7EB";     // hairline between cells
const HEADLINE = "FFD1D5DB"; // hairline inside the header band
const STRIPE = "FFFAFAFA";   // every other row

const LOGO = path.join(__dirname, "..", "assets", "DOLLUZ_CORP.png");

// dd/mm/yyyy and dd/mm/yyyy hh:mm, the format the whole app shows. Applied
// as a NUMBER FORMAT on a real date, so the column sorts and filters as a
// date in Excel instead of sorting "21/12/2026" next to "15/12/2026" as
// text.
const DATE_FORMAT = "dd/mm/yyyy";
// A real Excel date, shown the way every dChat screen shows one: day
// first, then a 12 hour clock with the suffix in capitals. The cell still
// sorts and filters as a date, because the format is how it is DRAWN and
// not what it holds.
const TIME_FORMAT = "dd/mm/yyyy h:mm AM/PM";

// INDIA TIME, BECAUSE THAT IS WHAT THE SCREEN SAYS. A spreadsheet holds a
// moment with no timezone in it, and Excel shows whatever number is in the
// cell. exceljs turns a JavaScript date into that number by its UTC parts,
// so a row the screen shows as 12:09 came out of the file as 06:39, five
// and a half hours out, on every date and time column in the app.
//
// So the moment is shifted into Asia/Kolkata before it is written, and
// what the cell holds is the local wall clock: the same digits as the
// screen, still a real date that Excel sorts and filters as a date.
const IST_MINUTES = 330;

// A value Excel will treat as a date, or null. Takes "2026-12-21", a
// DATETIME string from mysql2 and a Date, and refuses anything else rather
// than turning it into 1 January 1970.
function asDate(value) {
    if (!value) return null;

    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : local(value);
    }

    const text = String(value).trim();
    const dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (dayOnly) {
        // A date with no time in it is already a local date: 21/12/2026 is
        // the 21st in Chennai whatever the server thinks. Midday, so no
        // shift anywhere can move it onto the day before.
        return new Date(Date.UTC(+dayOnly[1], +dayOnly[2] - 1, +dayOnly[3], 12, 0, 0));
    }

    // "HH:MM" and "HH:MM:SS" on their own: a clock reading the app has
    // already worked out in India time. It is not a moment, so it is not
    // shifted; it is pinned to today's date only so Excel will take it.
    const clockOnly = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    if (clockOnly) {
        const now = new Date(Date.now() + IST_MINUTES * 60 * 1000);
        return new Date(Date.UTC(
            now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(),
            Number(clockOnly[1]), Number(clockOnly[2]), Number(clockOnly[3] || 0)
        ));
    }

    // A DATETIME string from mysql2 carries no zone, and the pool is set
    // to +05:30, so it is already India time: reading it as UTC keeps the
    // digits. Anything with a zone in it is a real moment and is moved.
    const naive = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text) && !/[Zz]|[+-]\d{2}:?\d{2}$/.test(text);
    const parsed = new Date(text.replace(" ", "T") + (naive ? "Z" : ""));
    if (Number.isNaN(parsed.getTime())) return null;
    return naive ? parsed : local(parsed);
}

// The same moment, with its India time wall clock in the UTC fields that
// exceljs reads.
function local(when) {
    return new Date(when.getTime() + IST_MINUTES * 60 * 1000);
}

// Builds the sheet down to the first data row and hands it back. `columns`
// is [{ header, key, width, type }] where type is "date", "time" or
// nothing.
//
// Returns { sheet, addRow, finish }.
function sheetOf(book, { name, title, subtitle, columns }) {
    const sheet = book.addWorksheet(name, {
        views: [{ state: "frozen", ySplit: 4 }],
        pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    });

    sheet.columns = columns.map((c) => ({ key: c.key, width: c.width || 18 }));

    // ── Rows 1 to 3: the logo, and the title beside it ───────────────────
    for (const r of [1, 2, 3]) sheet.getRow(r).height = 16;
    try {
        if (fs.existsSync(LOGO)) {
            const id = book.addImage({ buffer: fs.readFileSync(LOGO), extension: "png" });
            sheet.addImage(id, { tl: { col: 0, row: 0 }, ext: { width: 220, height: 60 } });
        }
    } catch (e) {
        // A spreadsheet without a logo is a spreadsheet. One that failed to
        // build is not.
        console.error("export logo could not be embedded:", e.message);
    }

    // The title sits to the right of the logo, clear of it.
    const titleAt = Math.min(columns.length, 4);
    const titleCell = sheet.getRow(1).getCell(titleAt);
    titleCell.value = title;
    titleCell.font = { bold: true, size: 14, color: { argb: NAVY } };
    titleCell.alignment = { vertical: "middle" };

    if (subtitle) {
        const subCell = sheet.getRow(2).getCell(titleAt);
        subCell.value = subtitle;
        subCell.font = { size: 9, italic: true, color: { argb: INK } };
    }

    const stamp = sheet.getRow(3).getCell(titleAt);
    stamp.value = `Exported ${momentWords(new Date(), true)}`;
    stamp.font = { size: 9, color: { argb: INK } };

    // ── Row 4: the header band ───────────────────────────────────────────
    const head = sheet.getRow(4);
    head.height = 26;
    columns.forEach((c, i) => {
        const cell = head.getCell(i + 1);
        cell.value = c.header;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ORANGE } };
        cell.font = { bold: true, size: 9, color: { argb: "FFFFFFFF" } };
        cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
        cell.border = {
            top: { style: "thin", color: { argb: HEADLINE } },
            left: { style: "thin", color: { argb: HEADLINE } },
            bottom: { style: "thin", color: { argb: HEADLINE } },
            right: { style: "thin", color: { argb: HEADLINE } },
        };
    });

    let at = 4;

    function addRow(values) {
        at += 1;
        const row = sheet.getRow(at);
        const stripe = at % 2 === 0 ? STRIPE : "FFFFFFFF";

        columns.forEach((c, i) => {
            const cell = row.getCell(i + 1);
            const raw = values[c.key];

            if (c.type === "date" || c.type === "time") {
                const when = asDate(raw);
                cell.value = when;
                if (when) cell.numFmt = c.type === "date" ? DATE_FORMAT : TIME_FORMAT;
            } else {
                // Never the word "null" and never "undefined". An empty
                // cell is the honest way to say there was nothing.
                cell.value = raw === null || raw === undefined || raw === "" ? null : raw;
            }

            cell.font = { size: 9, color: { argb: INK } };
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: stripe } };
            cell.alignment = { vertical: "middle", wrapText: Boolean(c.wrap) };
            cell.border = {
                top: { style: "thin", color: { argb: LINE } },
                left: { style: "thin", color: { argb: LINE } },
                bottom: { style: "thin", color: { argb: LINE } },
                right: { style: "thin", color: { argb: LINE } },
            };
        });
        return row;
    }

    // Filters go on at the end, because they need to know where the data
    // stops, and the footnotes go below them.
    function finish(notes = []) {
        const lastDataRow = at;
        if (lastDataRow > 4) {
            sheet.autoFilter = {
                from: { row: 4, column: 1 },
                to: { row: lastDataRow, column: columns.length },
            };
        }
        let noteAt = lastDataRow + 2;
        for (const line of notes) {
            const cell = sheet.getRow(noteAt).getCell(1);
            cell.value = line;
            cell.font = { size: 9, italic: true, color: { argb: INK } };
            noteAt += 1;
        }
    }

    return { sheet, addRow, finish };
}

// The one place a dChat workbook is created, so creator and properties
// match across the app.
function workbookOf(ExcelJS) {
    const book = new ExcelJS.Workbook();
    book.creator = "Dolluz Corp dChat";
    book.created = new Date();
    book.views = [{ firstSheet: 0, activeTab: 0, visibility: "visible" }];
    return book;
}

module.exports = {
    workbookOf, sheetOf, asDate, DATE_FORMAT, TIME_FORMAT, ORANGE, NAVY, IST_MINUTES,
};
