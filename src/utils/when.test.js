// The screens and the exports have to write a date the same way.
//
// Found in the browser on 19 December: the escalation timeline said
// "12/19/2026, 5:12:12 PM" and the export of the same moment said
// "19/12/2026, 17:12". Both looked right on their own.

import fs from "fs";
import path from "path";
import {
    when, whenExact, clock, clockShort, day, weekdayShort, dayShort, dayLong,
    transcriptWhen, deviceZone, zoneTag, whenWithZone, clockWithZone, hintFor,
    isPureDate, pinZone,
} from "./when";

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


// ════════════════════════════════════════════════════════════════════════
//  TIME ZONES. Shoban settled these on 22 December, and this block is
//  what proves them rather than assuming them.
//
//  Rule A: every time follows the viewer's own device zone, like WhatsApp.
//  Rule C: a pure date is never converted.
//  Rule D: when a conversion lands on another day, the date moves with it.
//
//  The zone is pinned per test with process.env.TZ and the formatter cache
//  is dropped, which is how Node is told to change its mind about local
//  time. New York appears TWICE, July and January, so daylight saving has
//  to be worked out by the runtime instead of by a number somebody typed.
// ════════════════════════════════════════════════════════════════════════

const ZONES = [
    "Asia/Kolkata",        // +5:30, no daylight saving
    "America/New_York",    // -5 in winter, -4 in summer
    "America/Los_Angeles", // -8 / -7
    "Asia/Dubai",          // +4, no daylight saving
    "Asia/Kathmandu",      // +5:45, the half hour zone, and then some
];

function inZone(zone, body) {
    // jsdom reads TZ once when it starts and never looks again, so
    // process.env.TZ cannot move it mid-run. when.js takes its zone from
    // Intl through one function, and pinZone is how a test replaces that
    // one answer. Nothing in the app ever calls it.
    pinZone(zone);
    try {
        body();
    } finally {
        pinZone(null);
    }
}

describe("rule A - the viewer's own device zone, like WhatsApp", () => {
    // One instant, written as UTC so there is nothing local about it.
    // 19 December 2026, 11:42 UTC.
    const MOMENT = "2026-12-19T11:42:00.000Z";

    const expected = {
        "Asia/Kolkata": "19/12/2026, 5:12 PM",
        "America/New_York": "19/12/2026, 6:42 AM",
        "America/Los_Angeles": "19/12/2026, 3:42 AM",
        "Asia/Dubai": "19/12/2026, 3:42 PM",
        "Asia/Kathmandu": "19/12/2026, 5:27 PM",
    };

    for (const zone of ZONES) {
        test(`the same moment reads as ${expected[zone]} in ${zone}`, () => {
            inZone(zone, () => {
                expect(when(MOMENT)).toBe(expected[zone]);
            });
        });
    }

    test("daylight saving is worked out by the runtime, not by a number", () => {
        // The SAME wall clock in New York, six months apart, is two
        // different instants. If anything here held -5 as a constant, one
        // of these two would be an hour out.
        inZone("America/New_York", () => {
            expect(when("2026-01-15T17:00:00.000Z")).toBe("15/01/2026, 12:00 PM");  // EST, -5
            expect(when("2026-07-15T16:00:00.000Z")).toBe("15/07/2026, 12:00 PM");  // EDT, -4
        });
    });

    test("rule D - a conversion that crosses midnight moves the date with it", () => {
        // 19 December, 8:30 PM in New York is already the 20th in Chennai.
        const at = "2026-12-20T01:30:00.000Z";
        inZone("America/New_York", () => {
            expect(when(at)).toBe("19/12/2026, 8:30 PM");
            expect(dayLong(at)).toBe("Saturday 19 December");
        });
        inZone("Asia/Kolkata", () => {
            expect(when(at)).toBe("20/12/2026, 7:00 AM");
            expect(dayLong(at)).toBe("Sunday 20 December");
        });
    });

    test("the sidebar's short clock follows the reader too", () => {
        const at = "2026-12-19T11:42:00.000Z";
        inZone("Asia/Kolkata", () => expect(clockShort(at)).toBe("17:12"));
        inZone("America/New_York", () => expect(clockShort(at)).toBe("06:42"));
    });

    test("the zone the browser reports is a real IANA name", () => {
        inZone("America/Los_Angeles", () => {
            expect(deviceZone()).toBe("America/Los_Angeles");
        });
        // Unpinned it is whatever this machine is set to, and it is a
        // name rather than an offset somebody wrote down.
        expect(deviceZone()).toMatch(/^([A-Za-z_]+\/[A-Za-z_+-]+|UTC)$/);
    });
});

describe("rule C - a pure date is never converted", () => {
    const PURE = "2026-01-01";

    test("New Year is New Year everywhere", () => {
        for (const zone of ZONES) {
            inZone(zone, () => {
                expect(day(PURE)).toBe("01/01/2026");
                expect(dayShort(PURE)).toBe("1 Jan");
            });
        }
    });

    test("a moment formatter REFUSES a pure date rather than shifting it", () => {
        // It used to be read as midnight UTC, which is 5:30 AM in Chennai
        // and the day before in Los Angeles. An empty string is the honest
        // answer: a date with no time in it has no time to show.
        for (const zone of ZONES) {
            inZone(zone, () => {
                expect(clock(PURE)).toBe("");
                expect(when(PURE)).toBe("");
                expect(whenExact(PURE)).toBe("");
                expect(clockShort(PURE)).toBe("");
                expect(dayLong(PURE)).toBe("");
            });
        }
    });

    test("isPureDate knows one from a moment", () => {
        expect(isPureDate("2026-01-01")).toBe(true);
        expect(isPureDate("2026-01-01 09:00:00")).toBe(false);
        expect(isPureDate("2026-01-01T00:00:00.000Z")).toBe(false);
        expect(isPureDate(new Date())).toBe(false);
        expect(isPureDate(null)).toBe(false);
    });
});

describe("rule E - the tag is the viewer's own, and only where it is wanted", () => {
    const WINTER = "2026-12-19T11:42:00.000Z";

    test("an ordinary message time carries NO tag", () => {
        inZone("America/New_York", () => {
            expect(clock(WINTER)).toBe("6:42 AM");
            expect(when(WINTER)).not.toMatch(/EST|IST/);
        });
    });

    test("the ETA and the pending Send later carry the reader's own tag", () => {
        inZone("Asia/Kolkata", () => {
            expect(whenWithZone(WINTER)).toBe("19/12/2026, 5:12 PM IST");
            expect(clockWithZone(WINTER)).toBe("5:12 PM IST");
        });
        inZone("America/New_York", () => {
            expect(whenWithZone(WINTER)).toBe("19/12/2026, 6:42 AM EST");
        });
    });

    test("the tag moves with daylight saving on its own", () => {
        inZone("America/New_York", () => {
            expect(zoneTag(new Date("2026-01-15T17:00:00.000Z"))).toBe("EST");
            expect(zoneTag(new Date("2026-07-15T16:00:00.000Z"))).toBe("EDT");
        });
    });

    test("a pure date gets no tagged line either", () => {
        inZone("Asia/Kolkata", () => {
            expect(whenWithZone("2026-01-01")).toBe("");
            expect(clockWithZone("2026-01-01")).toBe("");
        });
    });
});

describe("rule F - the scheduling hint, or no hint at all", () => {
    const AT = "2026-12-19T14:00:00.000Z";

    test("it reads the other person's zone, not the chooser's", () => {
        inZone("America/New_York", () => {
            expect(hintFor(AT, "Asia/Kolkata", "Pavithran")).toBe("That's 7:30 PM for Pavithran");
            expect(hintFor(AT, "Asia/Dubai", "Pavithran")).toBe("That's 6:00 PM for Pavithran");
        });
    });

    test("NO HINT when dChat has never heard that person's zone", () => {
        expect(hintFor(AT, "", "Pavithran")).toBe("");
        expect(hintFor(AT, null, "Pavithran")).toBe("");
        expect(hintFor(AT, "Asia/Kolkata", "")).toBe("");
    });

    test("NO HINT, and no crash, on a zone the runtime does not know", () => {
        expect(hintFor(AT, "Mars/Olympus", "Pavithran")).toBe("");
    });

    test("no hint for a pure date, because a date has no time to hint at", () => {
        expect(hintFor("2026-12-19", "Asia/Kolkata", "Pavithran")).toBe("");
    });
});

// ── A MOMENT AS A NUMBER ─────────────────────────────────────────────────
//
// R7 stores the ETA as milliseconds in a BIGINT, because the pool runs on
// "+05:30" and a DATETIME holding UTC would be read back five and a half
// hours wrong. The helper used to take only a Date or a database string, so
// every ETA on the Tickets page drew as an empty string and the line under
// the picker read " for you." with nothing in front of it. The smoke suite
// caught it on its first run.
describe("a moment handed over as epoch milliseconds", () => {
    // 2026-12-19 17:12:12 IST, the same instant as AT above.
    const MS = new Date("2026-12-19T17:12:12+05:30").getTime();

    test("a number reads as the same instant as the string does", () => {
        inZone("Asia/Kolkata", () => {
            expect(whenExact(MS)).toBe(whenExact(AT));
            expect(clock(MS)).toBe(clock(AT));
            expect(day(MS)).toBe(day(AT));
        });
    });

    test("and it moves with the reader, like every other time", () => {
        inZone("Asia/Kolkata", () => {
            expect(clockWithZone(MS)).toBe("5:12 PM IST");
        });
        inZone("America/Chicago", () => {
            // The same instant, five and a half hours and a date earlier.
            expect(clockWithZone(MS)).toBe("5:42 AM CST");
            expect(day(MS)).toBe("19/12/2026");
        });
    });

    test("whenWithZone draws it with the zone named, which is what an ETA needs", () => {
        inZone("Asia/Kolkata", () => {
            expect(whenWithZone(MS)).toBe("19/12/2026, 5:12 PM IST");
            // The bug: this used to be "".
            expect(whenWithZone(MS)).not.toBe("");
        });
    });

    test("a moment handed over in SECONDS is refused, not drawn as 1970", () => {
        // The one that matters. 1970 is a real date, so without a floor it
        // would be formatted rather than refused, and an ETA set for next
        // June would quietly read as overdue for ever.
        expect(whenWithZone(1798196147)).toBe("");
        expect(clock(1798196147)).toBe("");
        expect(whenExact(0)).toBe("");
    });

    test("a year with a digit too many is refused too", () => {
        expect(whenWithZone(41024448000000)).toBe("");
    });

    test("a string of digits is NOT a moment", () => {
        // Deliberate. Only a real number is taken, so a stray "20261219"
        // from somewhere unexpected cannot be read as an instant in 1970.
        expect(whenWithZone("1798196147112")).toBe("");
    });

    test("nothing that used to work has changed", () => {
        inZone("Asia/Kolkata", () => {
            expect(whenExact(AT)).not.toBe("");
            expect(whenExact(new Date(MS))).toBe(whenExact(AT));
            // A pure date is still refused by every moment formatter.
            expect(clock("2026-12-19")).toBe("");
            expect(isPureDate("2026-12-19")).toBe(true);
        });
    });
});
