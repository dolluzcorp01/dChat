// THE TWO TABLES HAVE TO AGREE.
//
// The server decides which files may be uploaded at all (FORMATS in
// server/files/inspect.js). This front end decides what each one looks
// like. They are two files because Create React App will not import from
// outside src/, and two files drift.
//
// So this test reads the server's table as TEXT, which needs no database
// and no node-only module, and fails the build if either side knows
// about a format the other does not.

import fs from "fs";
import path from "path";
import { fileType, typeLabel, APPEARANCE_KEYS, EXTENSION_KEYS } from "./fileType";

// Line endings are not part of the code. A Windows checkout has CRLF, and
// the patterns below read the server's table line by line with $ at the
// end: a stray carriage return made every one of them miss, and the table
// came back empty rather than wrong.
const SOURCE = fs.readFileSync(
    path.join(__dirname, "..", "..", "server", "files", "inspect.js"),
    "utf8"
).replace(/\r\n/g, "\n");

// A VOICE FORMAT IS NOT A FILE TILE, and that is why these two functions
// leave them out. A recording is drawn as a player inside its message, it
// is kept off the Files page on purpose, and an admin cannot put one in
// the allowed file types setting however it is spelled. Asking the file
// type table for an appearance for "webm" would be asking it to describe
// something it must never be handed.
function isVoice(body, key) {
    const at = body.indexOf(`\n    ${key}: {`);
    if (at < 0) return false;
    const block = body.slice(at, body.indexOf("\n    },", at));
    return block.includes("voice: true");
}

// The keys of FORMATS, read out of the one object literal.
function serverFormats() {
    const start = SOURCE.indexOf("const FORMATS = {");
    const end = SOURCE.indexOf("\n};", start);
    const body = SOURCE.slice(start, end);
    const keys = [];
    for (const line of body.split("\n")) {
        const m = line.match(/^ {4}([a-z0-9]+): \{$/);
        if (m && !isVoice(body, m[1])) keys.push(m[1]);
    }
    return keys;
}

// Every extension the server accepts, for every format.
function serverExtensions() {
    const start = SOURCE.indexOf("const FORMATS = {");
    const end = SOURCE.indexOf("\n};", start);
    const body = SOURCE.slice(start, end);
    const out = {};
    let current = null;
    for (const line of body.split("\n")) {
        const key = line.match(/^ {4}([a-z0-9]+): \{$/);
        if (key) { current = isVoice(body, key[1]) ? null : key[1]; continue; }
        const exts = line.match(/^ {8}extensions: \[([^\]]*)\]/);
        if (exts && current) {
            out[current] = exts[1].split(",")
                .map((x) => x.trim().replace(/^"|"$/g, ""))
                .filter(Boolean);
        }
    }
    return out;
}

describe("the file type table", () => {
    test("the server's table can still be read, or this whole test means nothing", () => {
        const keys = serverFormats();
        expect(keys.length).toBeGreaterThan(8);
        expect(keys).toContain("pdf");
        expect(keys).toContain("xlsx");
    });

    test("every format the server accepts has an appearance here", () => {
        for (const key of serverFormats()) {
            expect(APPEARANCE_KEYS).toContain(key);
        }
    });

    test("no appearance here is for a format the server refuses", () => {
        const known = serverFormats();
        for (const key of APPEARANCE_KEYS) {
            expect(known).toContain(key);
        }
    });

    test("every extension the server accepts maps to the right tile", () => {
        const byFormat = serverExtensions();
        for (const [key, extensions] of Object.entries(byFormat)) {
            for (const ext of extensions) {
                const got = fileType(`a file.${ext}`);
                expect([ext, got.key]).toEqual([ext, key]);
            }
        }
    });

    test("no extension in this table is one the server has never heard of", () => {
        const accepted = new Set(Object.values(serverExtensions()).flat());
        // doc, xls and ppt are the old binary formats. The server refuses
        // them, and they are here on purpose so that somebody who sends
        // one still sees a sensible tile wherever a name survives.
        const deliberate = new Set(["doc", "xls", "ppt"]);
        for (const ext of Object.keys(EXTENSION_KEYS)) {
            if (deliberate.has(ext)) continue;
            expect(accepted.has(ext)).toBe(true);
        }
    });
});

describe("what a tile says", () => {
    test("the colours are the ones people expect from every other file list", () => {
        expect(fileType("report.pdf").tone).toBe("red");
        expect(fileType("budget.xlsx").tone).toBe("green");
        expect(fileType("rows.csv").tone).toBe("green");
        expect(fileType("letter.docx").tone).toBe("blue");
        expect(fileType("deck.pptx").tone).toBe("amber");
        expect(fileType("scan.png").tone).toBe("violet");
    });

    test("a tile never says only a colour: the short name is always there", () => {
        for (const name of ["a.pdf", "a.xlsx", "a.docx", "a.png", "a.txt", "a.wat", "noextension"]) {
            const t = fileType(name);
            expect(t.short.length).toBeGreaterThan(0);
            expect(t.short.length).toBeLessThanOrEqual(4);
            expect(t.label.length).toBeGreaterThan(t.short.length);
        }
    });

    test("the case of the extension does not matter", () => {
        expect(fileType("SCAN.PDF").key).toBe("pdf");
        expect(fileType("Budget.XlSx").key).toBe("xlsx");
    });

    test("a name with dots in it reads the last one", () => {
        expect(fileType("v1.2.final.pdf").key).toBe("pdf");
    });

    test("something the table does not know gets grey and its own letters", () => {
        const t = fileType("archive.rar");
        expect(t.key).toBe(null);
        expect(t.tone).toBe("slate");
        expect(t.short).toBe("RAR");
    });

    test("a name with no extension falls back to the declared type", () => {
        expect(fileType("just a name", "application/pdf").short).toBe("PDF");
        expect(fileType("", "").short).toBe("FILE");
    });

    test("a very long extension is cut rather than stretching the row", () => {
        expect(fileType("x.somethingverylong").short).toBe("SOME");
    });

    test("the meta line and the tile say the same word", () => {
        for (const name of ["a.pdf", "a.xlsx", "a.heic", "a.rar"]) {
            expect(typeLabel(name)).toBe(fileType(name).short);
        }
    });
});

// ── The sidebar and the chat must call a file the same thing ─────────────
//
// Reported on 19 December: the conversation list said "XLSX" and the tile
// in the chat said "XLS" for the same file, because the server built its
// own label out of the raw extension.

describe("one source for the type label", () => {
    const SERVER = fs.readFileSync(
        path.join(__dirname, "..", "..", "src", "backend_routes", "Conversations_server.js"),
        "utf8"
    ).replace(/\r\n/g, "\n");

    test("the server no longer spells out a file type for the sidebar", () => {
        expect(SERVER).not.toMatch(/slice\(dot \+ 1\)\.toUpperCase\(\)/);
        expect(SERVER).not.toContain("oneFileWord");
    });

    test("the server sends the name and the declared type, and lets the browser draw it", () => {
        expect(SERVER).toContain("function oneFilePreview(");
        expect(SERVER).toMatch(/name: String\(file\.original_name/);
        expect(SERVER).toMatch(/mime_type: String\(file\.mime_type/);
    });

    test("whatever the sidebar draws, it is the same word as the chat", () => {
        // Both go through this module, so the only way they can disagree
        // is if one of them stops using it.
        for (const name of ["Budget 2026.xlsx", "scan.heic", "notes.txt", "odd.rar"]) {
            expect(typeLabel(name)).toBe(fileType(name).short);
        }
        expect(typeLabel("Budget 2026.xlsx")).toBe("XLS");
    });
});
