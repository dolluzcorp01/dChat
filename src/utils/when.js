// ONE WAY TO WRITE A DATE ON A SCREEN.
//
// Found in the browser on 19 December: the escalation timeline said
// "12/19/2026, 5:12:12 PM" while the Excel and PDF exports of the same
// moment said "19/12/2026, 17:12". Both were right by their own lights.
// The screens used toLocaleString() with no locale, which follows
// whatever the browser is set to, and the server used "en-GB".
//
// An export that disagrees with the screen it came from is the kind of
// difference somebody notices at the worst moment, in a review. So the
// screens now say it the way the server does.
//
// "en-GB" rather than a guess at the reader's own setting: day before
// month is what everybody at Dolluz reads, and a date is not a thing to
// leave to a laptop's regional settings when the same date is also
// printed in a document somebody files.
//
// THE CLOCK IS 12 HOUR, because that is what the frozen F1 and F2 screens
// draw: "9:42 AM", "4:10 PM". No leading zero on the hour, and the AM and
// PM in capitals.
//
// THE TIME IS BUILT BY HAND, not handed to toLocaleTimeString. Asked for
// a 12 hour clock, browsers disagree about the suffix: "4:10 pm", "4:10
// PM", "4:10 p.m.", and Chrome has changed its mind between versions.
// That disagreement is the bug this file exists for, so the one part that
// browsers argue about is the one part nobody is allowed to decide.
//
// ── TIME ZONES. Shoban settled these on 22 December. ─────────────────────
//
// THE SHAPE IS en-GB. THE ZONE IS THE READER'S OWN DEVICE, like WhatsApp.
// Those are two different decisions and only the first one is fixed here.
// A message sent at 9 PM in New York is read at India time in India, and
// the same message is read at New York time in New York. Nothing in this
// file names a zone: every moment is taken apart with getHours(),
// getDate() and the rest, which are the device's own clock, so the
// conversion happens because the browser is where the drawing happens.
//
// That was already true by accident, and nothing proved it. It is proved
// now: when.test.js runs the same assertions with the zone pinned to
// Asia/Kolkata, America/New_York in July and in January, Asia/Dubai and a
// half hour zone, and fails if any of them drifts.
//
// A PURE DATE IS NEVER CONVERTED, and this is the rule the file used to
// leave to luck. "2026-01-01" is New Year everywhere. The Date
// constructor reads a bare date as midnight UTC, so a reader in Chennai
// turning one into a moment lands on the right day and a reader in Los
// Angeles lands on the day before. day() and dayShort() already took one
// apart by hand rather than parsing it. Now the MOMENT formatters refuse
// one outright: parse() returns null for a date with no time in it, so
// clock("2026-01-01") is "" rather than a quietly wrong "5:30 AM". A
// pure date belongs in day() and dayShort() and nowhere else, and an
// empty cell is the honest answer when somebody sends one here.
//
// THE ZONE TAG IS NEVER CHOSEN BY ANYBODY. withZone() prints the reader's
// own tag - IST in Chennai, EST in New York - beside the moment, and it
// is used on an ETA and on the sender's own pending Send later message.
// An ordinary message time carries no tag at all.

const LOCALE = "en-GB";

// "2026-12-21" and nothing else: a day with no time in it.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isPureDate(value) {
    return typeof value === "string" && DATE_ONLY.test(value.trim());
}

// ── WHICH ZONE WE ARE DRAWING IN ─────────────────────────────────────────
// The browser's real IANA name, asked of Intl, never a hard coded offset
// and never a number anybody typed. Daylight saving therefore moves by
// itself, because the runtime owns the table and we do not.
//
// `pinned` is for the tests and nothing else. jsdom reads TZ once when it
// starts and never looks again, so the zone matrix in when.test.js cannot
// pin a zone the way a Node test would. It pins it here instead, and the
// app never calls pinZone.
let pinned = null;

export function pinZone(zone) {
    pinned = zone || null;
}

export function deviceZone() {
    if (pinned) return pinned;
    try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (zone) return zone;
    } catch (e) {
        // Fall through to India, below.
    }
    return "Asia/Kolkata";
}

// A MOMENT IN MILLISECONDS SINCE 1970, the way a BIGINT column holds one.
// Not a wall clock and not a date: a number of this size can only be an
// instant, which is why the floor below is safe to apply.
//
// The floor is the same one the ticket route uses, and it is here for the
// same reason: a moment handed over in SECONDS by mistake lands in 1970,
// which is a real date and would be drawn as one rather than refused. The
// ceiling catches a year typed with a digit too many. Between them, any
// number that reaches a formatter is a date somebody meant.
const MS_FLOOR = 1000000000000;     // 2001
const MS_CEILING = 4102444800000;   // 2100

function parse(value) {
    if (!value) return null;
    // AN EPOCH MOMENT, AS A NUMBER. R7 stores the ETA as milliseconds in a
    // BIGINT, because the pool runs on "+05:30" and a DATETIME holding UTC
    // would be read back five and a half hours wrong. Send later stores its
    // send time the same way. Both are moments and both belong here: this
    // helper exists so there is one place that turns a moment into words,
    // and a second conversion in the Tickets page would be the beginning of
    // two of them.
    //
    // A STRING OF DIGITS IS NOT ACCEPTED, deliberately. Only a real number
    // is, so "20261219" from somewhere unexpected cannot be read as a
    // moment in 1970 and quietly drawn.
    if (typeof value === "number") {
        if (!Number.isFinite(value)) return null;
        if (value < MS_FLOOR || value > MS_CEILING) return null;
        const at = new Date(value);
        return Number.isNaN(at.getTime()) ? null : at;
    }
    // A PURE DATE IS REFUSED HERE. See the header. It is not a moment, so
    // no moment formatter may have it, and null means the screen shows
    // nothing rather than a time that is right in one zone only.
    if (isPureDate(value)) return null;
    // MySQL hands back "2026-12-19 17:12:12" through dateStrings, which
    // Safari refuses outright and Chrome reads as local time anyway.
    const d = value instanceof Date ? value : new Date(String(value).replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? null : d;
}

// Every piece of a moment, in the reader's zone. One place asks Intl, so
// one place is all there is to get wrong.
function partsOf(at, options) {
    let fmt;
    try {
        fmt = new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: deviceZone() });
    } catch (e) {
        // A zone name the runtime will not take. Draw it rather than
        // showing an empty screen.
        fmt = new Intl.DateTimeFormat(LOCALE, options);
    }
    const out = {};
    for (const p of fmt.formatToParts(at)) out[p.type] = p.value;
    return out;
}

const NUMERIC_DAY = { year: "numeric", month: "2-digit", day: "2-digit" };
const CLOCK = { hour: "2-digit", minute: "2-digit", hour12: false };
const CLOCK_SECONDS = { ...CLOCK, second: "2-digit" };

// "19/12/2026, 5:12 PM"
export function when(value) {
    const d = parse(value);
    return d ? `${dateOf(d)}, ${timeOf(d, false)}` : "";
}

// The day, day first, the one way it is written everywhere.
function dateOf(d) {
    const p = partsOf(d, NUMERIC_DAY);
    return `${p.day}/${p.month}/${p.year}`;
}

// "19/12/2026, 5:12:12 PM", where the second matters: an audit row, a
// timeline, anything somebody may have to line up against a log.
export function whenExact(value) {
    const d = parse(value);
    return d ? `${dateOf(d)}, ${timeOf(d, true)}` : "";
}

// The clock, written out: "9:42 AM", "4:10 PM", "12:05 AM".
function timeOf(d, withSeconds) {
    const p = partsOf(d, withSeconds ? CLOCK_SECONDS : CLOCK);
    // hour12 is off, so this is 0 to 23. Some runtimes say "24" for
    // midnight on a 24 hour clock, which is why it is taken modulo.
    const h24 = Number(p.hour) % 24;
    const suffix = h24 < 12 ? "AM" : "PM";
    // Midnight is 12 AM and noon is 12 PM. Neither is "0".
    const h = h24 % 12 === 0 ? 12 : h24 % 12;
    const ss = withSeconds ? `:${p.second}` : "";
    return `${h}:${p.minute}${ss} ${suffix}`;
}

// "4:10 PM", for a column or a bubble that already says which day it is.
export function clock(value) {
    const d = parse(value);
    return d ? timeOf(d, false) : "";
}

// "09:50", the short form the F1 chat list draws on a row from today.
// Read F1 page 2 before changing this. There is no AM or PM on it and
// the hour is padded: the rows sit in a narrow column one under another,
// and a padded hour keeps the colons in a line. It is the one clock in
// the app that is not the 12-hour one, and the design is why.
export function clockShort(value) {
    const d = parse(value);
    if (!d) return "";
    const p = partsOf(d, CLOCK);
    return `${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute}`;
}

// "21/12/2026", for a column that holds a day and no time. The presence
// report printed the stored "2026-12-21" straight onto the screen, which
// is the database's format and nobody's reading format.
export function day(value) {
    // A date-only string is read as UTC by the Date constructor, so
    // parsing it and formatting it in a timezone behind UTC lands on the
    // day before. Rearranged directly instead: there is no time in it to
    // get wrong, and rule C says it must never move.
    const plain = DATE_ONLY.exec(String(value || "").trim().slice(0, 10));
    if (plain) {
        const [, y, m, dd] = plain[0].match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return `${dd}/${m}/${y}`;
    }

    const d = parse(value);
    return d ? dateOf(d) : "";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "Mon", for a sidebar row inside the last week.
export function weekdayShort(value) {
    const d = parse(value);
    return d ? partsOf(d, { weekday: "short" }).weekday : "";
}

// "14 Dec", for a row older than a week, where the year is still obvious,
// and for the Date column of the presence report in F2 page 4.
export function dayShort(value) {
    // As in day() above: a pure date never moves, so it is taken apart by
    // hand rather than turned into a moment and shifted.
    const plain = DATE_ONLY.exec(String(value || "").trim().slice(0, 10));
    if (plain) {
        const [, , m, dd] = plain[0].match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return `${Number(dd)} ${MONTHS[Number(m) - 1]}`;
    }
    const d = parse(value);
    if (!d) return "";
    const p = partsOf(d, { day: "numeric", month: "short" });
    return `${p.day} ${p.month}`;
}

// The reader's own day for a moment, as "2026-12-19". Used to tell one
// day from another without turning anything into a local Date, which is
// what would pull the answer back to the machine's zone.
export function dayKey(value) {
    const d = parse(value);
    if (!d) return "";
    const p = partsOf(d, NUMERIC_DAY);
    return `${p.year}-${p.month}-${p.day}`;
}

// "4:10 PM" today, "Mon 4:10 PM" inside the last week, "14 Dec 4:10 PM"
// before that. F2 page 3 names the day rather than the date on a
// read-only review, because a review is read as a short story about one
// week. A bare weekday a month back would say nothing, so beyond the
// week it becomes a date.
export function transcriptWhen(value, now = new Date()) {
    const d = parse(value);
    if (!d) return "";
    const time = timeOf(d, false);
    // Both days worked out in the reader's zone, so "today" means the
    // reader's today and not the machine's.
    const midnight = (key) => Date.UTC(
        Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))
    );
    const days = Math.round((midnight(dayKey(now)) - midnight(dayKey(d))) / 86400000);
    if (days === 0) return time;
    if (days > 0 && days < 7) return `${weekdayShort(d)} ${time}`;
    return `${dayShort(d)} ${time}`;
}

// "Monday 14 December", for the divider between two days of messages.
export function dayLong(value) {
    const d = parse(value);
    if (!d) return "";
    const p = partsOf(d, { weekday: "long", day: "numeric", month: "long" });
    return `${p.weekday} ${p.day} ${p.month}`;
}

// The short tag for the reader's own zone at a given moment: "IST",
// "EST", "EDT", "GST", "GMT+5:45". Asked of the runtime for that exact
// instant, so daylight saving moves it and nobody keeps a table of
// offsets.
//
// TWO LOCALES, AND THIS IS WHY. The letters are a naming choice, not a
// time: each English locale knows the abbreviations its own readers use
// and writes "GMT+5:30" for everybody else's. Asked in en-GB, which is
// what the rest of this file draws in, Chennai comes out as "GMT+5:30"
// and New York as "GMT-5", so sir's own example - "11:30 PM IST" and
// "1:00 PM EST" - would be in neither. So the American list is asked
// first, which knows EST, EDT, PST and PDT, and the Indian list second,
// which knows IST and GST. If both only have an offset to offer, the
// offset is the honest answer and it is what gets drawn.
const TAG_LOCALES = ["en-US", "en-IN"];
const BARE_OFFSET = /^GMT[+-]/;

export function zoneTag(value = new Date()) {
    const at = value instanceof Date ? value : parse(value);
    if (!at) return "";
    let first = "";
    for (const locale of TAG_LOCALES) {
        let said = "";
        try {
            const fmt = new Intl.DateTimeFormat(locale, {
                hour: "numeric", timeZoneName: "short", timeZone: deviceZone(),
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

// "19/12/2026, 5:12 PM IST". The reader's own tag, filled in by the
// runtime and never chosen by anyone.
//
// NOT FOR AN ORDINARY MESSAGE TIME, which carries no tag. This is for the
// two places a tag is wanted: an ETA, and a Send later message that has
// not gone yet, shown to its sender. Both arrive in R7 and R9; the helper
// is here now so there is one of it rather than two.
export function whenWithZone(value, withSeconds = false) {
    const d = parse(value);
    if (!d) return "";
    const tag = zoneTag(d);
    const text = `${dateOf(d)}, ${timeOf(d, withSeconds)}`;
    return tag ? `${text} ${tag}` : text;
}

// "5:12 PM IST", for the same two places where the day is already said.
export function clockWithZone(value, withSeconds = false) {
    const d = parse(value);
    if (!d) return "";
    const tag = zoneTag(d);
    const text = timeOf(d, withSeconds);
    return tag ? `${text} ${tag}` : text;
}

// "That's 7:30 PM for Pavithran", the line under a time picker when a
// time is being chosen for somebody else.
//
// NO GUESSING. `zone` is the device zone that person's own dChat session
// last reported. If dChat has never heard from them, or the runtime does
// not know the zone, there is NO HINT: an empty string, and the caller
// draws nothing. A wrong hint about when somebody will be disturbed is
// worse than no hint at all.
export function hintFor(value, zone, name) {
    const d = parse(value);
    if (!d || !zone || !name) return "";
    let text = "";
    try {
        const fmt = new Intl.DateTimeFormat(LOCALE, {
            hour: "2-digit", minute: "2-digit", hour12: false, timeZone: zone,
        });
        const got = {};
        for (const part of fmt.formatToParts(d)) got[part.type] = part.value;
        const h24 = Number(got.hour) % 24;
        if (!Number.isFinite(h24)) return "";
        const suffix = h24 < 12 ? "AM" : "PM";
        const h = h24 % 12 === 0 ? 12 : h24 % 12;
        text = `${h}:${got.minute} ${suffix}`;
    } catch (e) {
        // A zone name the runtime refuses. No hint, and no crash.
        return "";
    }
    return `That's ${text} for ${name}`;
}
