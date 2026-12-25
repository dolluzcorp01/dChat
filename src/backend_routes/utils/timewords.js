// A moment, written the way every dChat screen writes one.
//
// The browser has its own copy of this in src/utils/when.js. This is the
// server's, for the two places the server writes a time into something a
// person reads: the text columns of an export, and the printed chat
// transcript. A cell or a line that disagrees with the screen it came
// from is the thing somebody notices in a review, which is the whole
// reason this is one function and not four.
//
// IT IS BUILT BY HAND. Asked for a 12 hour clock, runtimes disagree about
// the suffix - "4:10 pm", "4:10 PM", "4:10 p.m." - so the one part that
// is argued about is the one part nobody is allowed to decide.
//
// ── THE ZONE IS THE EXPORTER'S, NOT THE SERVER'S ─────────────────────────
//
// This file used to say "EVERYTHING IS INDIA TIME", and it meant it: the
// zone was a constant and the server drew every export in it whatever the
// person pressing Export was set to. Sir settled the rule on 22 December:
// an export uses the device zone of whoever pressed Export, and the sheet
// says which zone that was.
//
// So every function here TAKES a zone. The browser sends its own IANA
// name with the request; Admin_server reads it through zoneOf(req) and
// hands it down. A request with no zone on it, or a zone this runtime has
// never heard of, falls back to India rather than failing: an export that
// errors is worse than an export with a stated zone on it, and the zone
// IS stated, in the header, on every file.
//
// NOTHING HERE TOUCHES A PURE DATE. A date with no time in it is the same
// day everywhere and must never be turned into a moment. The spreadsheet
// builder handles those itself; see utils/workbook.js.

const FALLBACK_ZONE = "Asia/Kolkata";

// "2026-12-21" and nothing else.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const isPureDate = (value) =>
    typeof value === "string" && DATE_ONLY.test(value.trim());

// A zone this runtime will actually format in. Anything else, including
// nothing at all and including something a browser made up, is India.
function safeZone(zone) {
    const want = String(zone || "").trim();
    if (!want) return FALLBACK_ZONE;
    try {
        new Intl.DateTimeFormat("en-GB", { timeZone: want }).format(new Date());
        return want;
    } catch (e) {
        return FALLBACK_ZONE;
    }
}

// The zone the browser said it was in, off the export request. Sent as a
// query parameter by api.js downloadFile, on every download in the app.
function zoneOf(req) {
    return safeZone(req && req.query ? req.query.tz : "");
}

function parse(value) {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (isPureDate(value)) return null;
    const text = String(value || "").trim();
    if (!text) return null;
    const at = new Date(text.replace(" ", "T"));
    return Number.isNaN(at.getTime()) ? null : at;
}

function partsOf(at, zone, withSeconds) {
    const fmt = new Intl.DateTimeFormat("en-GB", {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "numeric", minute: "2-digit",
        ...(withSeconds ? { second: "2-digit" } : {}),
        hour12: false,
        timeZone: safeZone(zone),
    });
    const out = {};
    for (const p of fmt.formatToParts(at)) out[p.type] = p.value;
    return out;
}

function clockFrom(p, withSeconds) {
    const h24 = Number(p.hour) % 24;
    const suffix = h24 < 12 ? "AM" : "PM";
    const h = h24 % 12 === 0 ? 12 : h24 % 12;
    const ss = withSeconds ? `:${p.second}` : "";
    return `${h}:${p.minute}${ss} ${suffix}`;
}

// "4:10 PM"
function clockWords(value, zone, withSeconds = false) {
    const at = parse(value);
    return at ? clockFrom(partsOf(at, zone, withSeconds), withSeconds) : "";
}

// "21/12/2026, 4:10 PM"
function momentWords(value, zone, withSeconds = false) {
    const at = parse(value);
    if (!at) return "";
    const p = partsOf(at, zone, withSeconds);
    return `${p.day}/${p.month}/${p.year}, ${clockFrom(p, withSeconds)}`;
}

// The short tag for a zone at a moment: "IST", "EST", "EDT", "GST",
// "GMT+5:45". The same two-locale trick the browser copy uses, and the
// same reason: the letters are a naming choice each English locale makes
// for its own readers, so the American list is asked first and the Indian
// list second, and a bare offset is the honest answer when neither has a
// name for the place.
const TAG_LOCALES = ["en-US", "en-IN"];
const BARE_OFFSET = /^GMT[+-]/;

function zoneTag(zone, value = new Date()) {
    const at = parse(value) || new Date();
    const safe = safeZone(zone);
    let first = "";
    for (const locale of TAG_LOCALES) {
        let said = "";
        try {
            const fmt = new Intl.DateTimeFormat(locale, {
                hour: "numeric", timeZoneName: "short", timeZone: safe,
            });
            const found = fmt.formatToParts(at).find((x) => x.type === "timeZoneName");
            said = (found && found.value) || "";
        } catch (e) {
            said = "";
        }
        if (said && !BARE_OFFSET.test(said)) return said;
        if (said && !first) first = said;
    }
    return first;
}

// The line a file carries so nobody has to guess which clock they are
// reading: "Times are in Asia/Kolkata (IST)."
function zoneLine(zone) {
    const safe = safeZone(zone);
    const tag = zoneTag(safe);
    return `Times are in ${safe}${tag ? ` (${tag})` : ""}.`;
}

// How far `zone` is from UTC at that exact instant, in minutes. Worked
// out by asking the runtime what the wall clock says there and taking the
// difference, so daylight saving is the runtime's problem and not a
// number anybody typed. Used by the spreadsheet builder, which has to
// write a wall clock into a cell.
function offsetMinutes(at, zone) {
    const p = partsOf(at, zone, true);
    const wall = Date.UTC(
        Number(p.year), Number(p.month) - 1, Number(p.day),
        Number(p.hour) % 24, Number(p.minute), Number(p.second)
    );
    // To the nearest minute: the parts carry no milliseconds.
    return Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

module.exports = {
    clockWords, momentWords, zoneOf, safeZone, zoneTag, zoneLine,
    offsetMinutes, isPureDate, FALLBACK_ZONE,
};
