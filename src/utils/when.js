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

const LOCALE = "en-GB";

function parse(value) {
    if (!value) return null;
    // MySQL hands back "2026-12-19 17:12:12" through dateStrings, which
    // Safari refuses outright and Chrome reads as local time anyway.
    const d = value instanceof Date ? value : new Date(String(value).replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? null : d;
}

// "19/12/2026, 5:12 PM"
export function when(value) {
    const d = parse(value);
    return d ? `${dateOf(d)}, ${timeOf(d, false)}` : "";
}

// The day, day first, the one way it is written everywhere.
function dateOf(d) {
    return d.toLocaleDateString(LOCALE, {
        day: "2-digit", month: "2-digit", year: "numeric",
    });
}

// "19/12/2026, 5:12:12 PM", where the second matters: an audit row, a
// timeline, anything somebody may have to line up against a log.
export function whenExact(value) {
    const d = parse(value);
    return d ? `${dateOf(d)}, ${timeOf(d, true)}` : "";
}

// The clock, written out: "9:42 AM", "4:10 PM", "12:05 AM".
function timeOf(d, withSeconds) {
    const h24 = d.getHours();
    const suffix = h24 < 12 ? "AM" : "PM";
    // Midnight is 12 AM and noon is 12 PM. Neither is "0".
    const h = h24 % 12 === 0 ? 12 : h24 % 12;
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = withSeconds ? `:${String(d.getSeconds()).padStart(2, "0")}` : "";
    return `${h}:${mm}${ss} ${suffix}`;
}

// "4:10 PM", for a column or a bubble that already says which day it is.
export function clock(value) {
    const d = parse(value);
    return d ? timeOf(d, false) : "";
}

// "4:10", the short form the F1 chat list draws on a row from today.
// There is no AM or PM on it: the row is about today, the reader knows
// roughly what time it is, and the sidebar is the one place in the app
// where room is tight.
export function clockShort(value) {
    const d = parse(value);
    if (!d) return "";
    const h24 = d.getHours();
    const h = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// "21/12/2026", for a column that holds a day and no time. The presence
// report printed the stored "2026-12-21" straight onto the screen, which
// is the database's format and nobody's reading format.
export function day(value) {
    // A date-only string is read as UTC by the Date constructor, so
    // parsing it and formatting it in a timezone behind UTC lands on the
    // day before. Rearranged directly instead: there is no time in it to
    // get wrong.
    const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").slice(0, 10));
    if (plain) return `${plain[3]}/${plain[2]}/${plain[1]}`;

    const d = parse(value);
    return d ? d.toLocaleDateString(LOCALE, {
        day: "2-digit", month: "2-digit", year: "numeric",
    }) : "";
}

// "Mon", for a sidebar row inside the last week.
export function weekdayShort(value) {
    const d = parse(value);
    return d ? d.toLocaleDateString(LOCALE, { weekday: "short" }) : "";
}

// "14 Dec", for a row older than a week, where the year is still obvious.
export function dayShort(value) {
    const d = parse(value);
    return d ? d.toLocaleDateString(LOCALE, { day: "numeric", month: "short" }) : "";
}

// "Monday, 14 December", for the divider between two days of messages.
export function dayLong(value) {
    const d = parse(value);
    return d ? d.toLocaleDateString(LOCALE, {
        weekday: "long", day: "numeric", month: "long",
    }) : "";
}
