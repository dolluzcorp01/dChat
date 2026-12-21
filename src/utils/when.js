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

// "09:50", the short form the F1 chat list draws on a row from today.
// Read F1 page 2 before changing this. There is no AM or PM on it and
// the hour is padded: the rows sit in a narrow column one under another,
// and a padded hour keeps the colons in a line. It is the one clock in
// the app that is not the 12-hour one, and the design is why.
export function clockShort(value) {
    const d = parse(value);
    if (!d) return "";
    return `${String(d.getHours()).padStart(2, "0")}`
        + `:${String(d.getMinutes()).padStart(2, "0")}`;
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

// "14 Dec", for a row older than a week, where the year is still obvious,
// and for the Date column of the presence report in F2 page 4.
export function dayShort(value) {
    // As in day() above: a date with no time in it is read as UTC, so it
    // is taken apart by hand rather than shifted into the day before.
    const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").slice(0, 10));
    const d = plain
        ? new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3]))
        : parse(value);
    return d ? d.toLocaleDateString(LOCALE, { day: "numeric", month: "short" }) : "";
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
    const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((midnight(now) - midnight(d)) / 86400000);
    if (days === 0) return time;
    if (days > 0 && days < 7) return `${weekdayShort(d)} ${time}`;
    return `${dayShort(d)} ${time}`;
}

// "Monday, 14 December", for the divider between two days of messages.
export function dayLong(value) {
    const d = parse(value);
    return d ? d.toLocaleDateString(LOCALE, {
        weekday: "long", day: "numeric", month: "long",
    }) : "";
}
