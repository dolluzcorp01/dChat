// The screens and the exports have to write a date the same way.
//
// Found in the browser on 19 December: the escalation timeline said
// "12/19/2026, 5:12:12 PM" and the export of the same moment said
// "19/12/2026, 17:12". Both looked right on their own.

import fs from "fs";
import path from "path";
import { when, whenExact, clock, clockShort, day, weekdayShort, dayShort, dayLong, transcriptWhen } from "./when";

const AT = "2026-12-19 17:12:12";

describe("one way to write a date", () => {
    test("day before month, and the 12 hour clock the frozen screens draw", () => {
        expect(when(AT)).toBe("19/12/2026, 5:12 PM");
        expect(whenExact(AT)).toBe("19/12/2026, 5:12:12 PM");
        expect(clock(AT)).toBe("5:12 PM");
    });

    test("no leading zero on the hour, and the suffix in capitals", () => {
        expect(clock("2026-12-19 09:42:00")).toBe("9:42 AM");
        expect(clock("2026-12-19 16:10:00")).toBe("4:10 PM");
        expect(clock("2026-12-19 09:42:00")).not.toMatch(/\b0\d:/);
        expect(clock("2026-12-19 16:10:00")).not.toMatch(/pm|p\.m\./);
    });

    test("midnight is 12 AM and noon is 12 PM, never 0", () => {
        expect(clock("2026-12-19 00:05:00")).toBe("12:05 AM");
        expect(clock("2026-12-19 12:00:00")).toBe("12:00 PM");
        expect(clock("2026-12-19 00:05:00")).not.toContain("0:05");
    });

    // F1 page 2 draws the chat list as 11:02, 11:15, 10:05 and 09:50.
    // The padded hour is the design's, not an oversight: see the comment
    // on clockShort.
    test("the sidebar clock is the short padded one from F1, with no suffix", () => {
        expect(clockShort("2026-12-19 11:02:00")).toBe("11:02");
        expect(clockShort("2026-12-19 09:50:00")).toBe("09:50");
        expect(clockShort("2026-12-19 16:10:00")).toBe("16:10");
        expect(clockShort("2026-12-19 00:05:00")).toBe("00:05");
        expect(clockShort("2026-12-19 09:50:00")).not.toMatch(/[AP]M/);
    });

    test("the review transcript names the day, as F2 page 3 does", () => {
        const now = new Date(2026, 11, 21, 15, 0, 0);   // Monday 21 Dec
        // Today needs no day on it: the reader is looking at today.
        expect(transcriptWhen("2026-12-21 16:10:00", now)).toBe("4:10 PM");
        // Inside the week, the weekday, exactly as F2 writes it.
        expect(transcriptWhen("2026-12-18 16:10:00", now)).toBe("Fri 4:10 PM");
        expect(transcriptWhen("2026-12-16 09:05:00", now)).toBe("Wed 9:05 AM");
        expect(transcriptWhen("2026-12-15 09:05:00", now)).toBe("Tue 9:05 AM");
        // Seven days back is this same weekday, so "Mon" would be a trap.
        // That is where the date takes over.
        expect(transcriptWhen("2026-12-14 16:10:00", now)).toBe("14 Dec 4:10 PM");
        expect(transcriptWhen("2026-12-01 16:10:00", now)).toBe("1 Dec 4:10 PM");
        expect(transcriptWhen("", now)).toBe("");
    });

    test("a MySQL stamp with a space in it is read, not refused", () => {
        // Safari refuses "2026-12-19 17:12:12" outright.
        expect(when("2026-12-19 00:05:00")).toBe("19/12/2026, 12:05 AM");
    });

    test("nothing in, nothing out, and never the word Invalid", () => {
        for (const bad of [null, undefined, "", "not a date", 0]) {
            expect(when(bad)).toBe("");
            expect(whenExact(bad)).toBe("");
            expect(clock(bad)).toBe("");
        }
    });

    test("a Date object works as well as a string", () => {
        expect(when(new Date(2026, 11, 19, 17, 12))).toBe("19/12/2026, 5:12 PM");
    });

    test("no screen formats a date on its own any more", () => {
        const root = path.join(__dirname, "..");
        const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) return walk(full);
            return /\.js$/.test(e.name) && !/\.test\.js$/.test(e.name) ? [full] : [];
        });
        for (const file of walk(root)) {
            if (file.endsWith(path.join("utils", "when.js"))) continue;
            if (file.includes(path.join("src", "backend_routes"))) continue;  // the server, which is already en-GB
            const code = fs.readFileSync(file, "utf8");
            expect({ file, bare: /toLocale(String|TimeString|DateString)\(\s*\)/.test(code) })
                .toEqual({ file, bare: false });
        }
    });
});

// ── The shared date format ───────────────────────────────────────────────
// 21/12/2026, everywhere, on screen and in a spreadsheet. A column that
// says 2026-12-21 in a suite where every other date reads 21/12/2026 is
// the sort of thing a person stops trusting the whole page over.

describe("day", () => {
    test("a date-only value is rearranged, never parsed", () => {
        // Parsing "2026-12-21" gives midnight UTC, which is the day before
        // in half the world. Rearranging the string cannot drift.
        expect(day("2026-12-21")).toBe("21/12/2026");
        expect(day("2026-01-05")).toBe("05/01/2026");
    });

    test("a full timestamp still gives the day it happened here", () => {
        expect(day("2026-12-21T06:30:00.000Z")).toBe("21/12/2026");
    });

    test("nothing in gives nothing out, not the word null", () => {
        expect(day(null)).toBe("");
        expect(day("")).toBe("");
        expect(day(undefined)).toBe("");
    });
});

// ── The chat screens use these too, after two browsers wrote the same
//    minute as "01:17 pm" and "01:17 PM" ────────────────────────────────

test("the same minute reads the same in every browser", () => {
    // The bug: "01:17 pm" in one browser, "01:17 PM" in another. The
    // suffix is written by this file now, so there is nothing left for a
    // browser to disagree about.
    expect(clock("2026-12-21 13:17:00")).toBe("1:17 PM");
    expect(clock("2026-12-21 01:17:00")).toBe("1:17 AM");
    expect(clock("2026-12-21 13:17:00")).toMatch(/ (AM|PM)$/);
});

test("a weekday and a short day are written the same in every browser", () => {
    expect(weekdayShort("2026-12-21 13:17:00")).toBe("Mon");
    expect(dayShort("2026-12-14 13:17:00")).toBe("14 Dec");
    // The presence report's Date column hands over a plain date with no
    // time in it. Read as UTC it would land on the day before.
    expect(dayShort("2026-12-16")).toBe("16 Dec");
});

test("a day divider is the long form, day before month", () => {
    expect(dayLong("2026-12-14 13:17:00")).toBe("Monday 14 December");
});
