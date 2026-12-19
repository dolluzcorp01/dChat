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
// month and a 24 hour clock are what everybody at Dolluz reads, and a
// date is not a thing to leave to a laptop's regional settings when the
// same date is also printed in a document somebody files.

const LOCALE = "en-GB";

function parse(value) {
    if (!value) return null;
    // MySQL hands back "2026-12-19 17:12:12" through dateStrings, which
    // Safari refuses outright and Chrome reads as local time anyway.
    const d = value instanceof Date ? value : new Date(String(value).replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? null : d;
}

// "19/12/2026, 17:12"
export function when(value) {
    const d = parse(value);
    return d ? d.toLocaleString(LOCALE, {
        day: "2-digit", month: "2-digit", year: "numeric",
        hour: "2-digit", minute: "2-digit",
    }) : "";
}

// "19/12/2026, 17:12:12", where the second matters: an audit row, a
// timeline, anything somebody may have to line up against a log.
export function whenExact(value) {
    const d = parse(value);
    return d ? d.toLocaleString(LOCALE, {
        day: "2-digit", month: "2-digit", year: "numeric",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
    }) : "";
}

// "17:12", for a column that already says which day it is.
export function clock(value) {
    const d = parse(value);
    return d ? d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }) : "";
}
