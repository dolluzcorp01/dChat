// The screens and the exports have to write a date the same way.
//
// Found in the browser on 19 December: the escalation timeline said
// "12/19/2026, 5:12:12 PM" and the export of the same moment said
// "19/12/2026, 17:12". Both looked right on their own.

import fs from "fs";
import path from "path";
import { when, whenExact, clock } from "./when";

const AT = "2026-12-19 17:12:12";

describe("one way to write a date", () => {
    test("day before month, and a 24 hour clock", () => {
        expect(when(AT)).toBe("19/12/2026, 17:12");
        expect(whenExact(AT)).toBe("19/12/2026, 17:12:12");
        expect(clock(AT)).toBe("17:12");
    });

    test("a MySQL stamp with a space in it is read, not refused", () => {
        // Safari refuses "2026-12-19 17:12:12" outright.
        expect(when("2026-12-19 00:05:00")).toBe("19/12/2026, 00:05");
    });

    test("nothing in, nothing out, and never the word Invalid", () => {
        for (const bad of [null, undefined, "", "not a date", 0]) {
            expect(when(bad)).toBe("");
            expect(whenExact(bad)).toBe("");
            expect(clock(bad)).toBe("");
        }
    });

    test("a Date object works as well as a string", () => {
        expect(when(new Date(2026, 11, 19, 17, 12))).toBe("19/12/2026, 17:12");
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
