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
// EVERYTHING IS INDIA TIME. The app is read in Chennai, the pool is set
// to +05:30, and a report that quietly switched to the server's idea of
// midnight would be wrong by five and a half hours once a day.

const ZONE = "Asia/Kolkata";

function parse(value) {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    const text = String(value || "").trim();
    if (!text) return null;
    const at = new Date(text.replace(" ", "T"));
    return Number.isNaN(at.getTime()) ? null : at;
}

function partsOf(at, withSeconds) {
    const fmt = new Intl.DateTimeFormat("en-GB", {
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "numeric", minute: "2-digit",
        ...(withSeconds ? { second: "2-digit" } : {}),
        hour12: false,
        timeZone: ZONE,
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
function clockWords(value, withSeconds = false) {
    const at = parse(value);
    return at ? clockFrom(partsOf(at, withSeconds), withSeconds) : "";
}

// "21/12/2026, 4:10 PM"
function momentWords(value, withSeconds = false) {
    const at = parse(value);
    if (!at) return "";
    const p = partsOf(at, withSeconds);
    return `${p.day}/${p.month}/${p.year}, ${clockFrom(p, withSeconds)}`;
}

module.exports = { clockWords, momentWords };
