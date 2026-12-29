// EVERY COLUMN A QUERY NAMES MUST EXIST.
//
// Written after a real outage of our own making. The chat list asked for
// message.ticket_id and the Files page asked for message_attachment.is_voice,
// both columns added by a handover file. Where the handover had not reached a
// database, MySQL answered "unknown column", the route turned that into a 503,
// and the sidebar sat empty saying the server was busy. Every test we had
// passed throughout, because every one of them hands the query to a fake pool
// that never reads it.
//
// So this reads the real thing from both ends: the tables as the handover
// files build them, and the queries as the route files write them. A column
// name that is wrong, or one that depends on a handover nobody has run, fails
// here instead of at somebody's screen.
//
// It is a reader, not a database. Nothing here connects to anything.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const HANDOVER = path.join(ROOT, "sql", "handover");

// ── The tables, as the handover files build them ─────────────────────────
// Only dChat's own database. The dadmin and depr files build tables dChat
// reads through its own helpers, and those are somebody else's schema.
function schemaFromHandover() {
    const tables = new Map();
    const add = (table, column) => {
        const key = table.toLowerCase();
        if (!tables.has(key)) tables.set(key, new Set());
        tables.get(key).add(column.toLowerCase());
    };

    const files = fs
        .readdirSync(HANDOVER)
        .filter((f) => f.endsWith(".sql") && f.includes("dchat"))
        .sort();

    for (const file of files) {
        const sql = fs.readFileSync(path.join(HANDOVER, file), "utf8");

        // CREATE TABLE `x` ( ... ) - every line that starts with a backticked
        // name is a column. A KEY, an INDEX or a CONSTRAINT is not.
        const creates = sql.matchAll(
            /CREATE TABLE(?:\s+IF NOT EXISTS)?\s+`(\w+)`\s*\(([\s\S]*?)\n\s*\)\s*ENGINE/gi
        );
        for (const [, table, body] of creates) {
            for (const line of body.split("\n")) {
                const m = line.match(/^\s*`(\w+)`\s+[A-Za-z]/);
                if (m) add(table, m[1]);
            }
        }

        // ALTER TABLE `x` ADD COLUMN `y`, and the two ways a column leaves or
        // is renamed. Read in file order, so a later file wins.
        const alters = sql.matchAll(
            /ALTER TABLE\s+`(\w+)`\s*\n?\s*(ADD COLUMN|DROP COLUMN|CHANGE(?: COLUMN)?)\s+`(\w+)`(?:\s+`(\w+)`)?/gi
        );
        for (const [, table, what, first, second] of alters) {
            const key = table.toLowerCase();
            const verb = what.toUpperCase();
            if (verb === "ADD COLUMN") add(table, first);
            else if (verb === "DROP COLUMN") {
                if (tables.has(key)) tables.get(key).delete(first.toLowerCase());
            } else {
                if (tables.has(key)) tables.get(key).delete(first.toLowerCase());
                if (second) add(table, second);
            }
        }
    }
    return tables;
}

// ── The queries, as the route files write them ───────────────────────────
// Every backtick string that holds a SELECT. Good enough, and deliberately
// so: a query this cannot see is a query this cannot judge, and a false
// alarm here would teach people to ignore the test.
function queriesIn(file) {
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    const out = [];
    for (const m of src.matchAll(/`([^`]*\bSELECT\b[\s\S]*?)`/gi)) {
        if (/\bFROM\b/i.test(m[1])) out.push(m[1]);
    }
    return out;
}

// Which table each alias stands for. A derived table - "( ... ) AS n" - and
// anything in information_schema are recorded as unknown, and every column
// read through them is left alone.
function aliasesOf(sql) {
    const bound = new Map();

    for (const m of sql.matchAll(/\)\s*(?:AS\s+)?(\w+)\b/gi)) bound.set(m[1].toLowerCase(), null);

    const after = "(?!ON\\b|WHERE\\b|SET\\b|USING\\b|GROUP\\b|ORDER\\b|LEFT\\b|RIGHT\\b|INNER\\b|JOIN\\b|AND\\b|LIMIT\\b|HAVING\\b)";
    for (const m of sql.matchAll(
        new RegExp(`(?:FROM|JOIN)\\s+\`?(\\w+)\`?(?:\\s+(?:AS\\s+)?${after}(\\w+))?`, "gi")
    )) {
        const table = m[1].toLowerCase();
        const alias = (m[2] || m[1]).toLowerCase();
        if (table === "information_schema" || table === "dual") bound.set(alias, null);
        else bound.set(alias, table);
    }
    return bound;
}

// ── The check ────────────────────────────────────────────────────────────
// The two files that went wrong, and the message routes beside them, which
// read the same tables and would fail the same way.
const WATCHED = [
    "src/backend_routes/utils/conversations.js",
    "src/backend_routes/utils/messages.js",
    "src/backend_routes/utils/post_message.js",
    "src/backend_routes/Conversations_server.js",
    "src/backend_routes/Messages_server.js",
    "src/backend_routes/Files_server.js",
    "src/backend_routes/Attachments_server.js",
    "src/backend_routes/Search_server.js",
    "src/backend_routes/Tickets_server.js",
    "src/backend_routes/Scheduled_server.js",
    "src/backend_routes/People_server.js",
];

const schema = schemaFromHandover();

test("the handover files were read at all", () => {
    // If the reader above stops matching, every check below passes by
    // knowing nothing. This is the test that notices.
    assert.ok(schema.has("message"), "no message table was found in sql/handover");
    assert.ok(schema.has("conversation"), "no conversation table was found");
    assert.ok(schema.get("message").has("message_id"), "message has no message_id");
    assert.ok(schema.size > 10, `only ${schema.size} tables were read`);
});

for (const file of WATCHED) {
    test(`every column ${file} asks for exists`, () => {
        const wrong = [];

        // The aliases of every query in the file, together. A route builds
        // its WHERE out of ordinary strings and glues them into the query
        // later - "a.is_voice = 0" is one of them - so looking only inside
        // the backticks would miss exactly the kind of mistake this is for.
        const bound = new Map();
        for (const sql of queriesIn(file)) {
            for (const [alias, table] of aliasesOf(sql)) {
                if (bound.has(alias) && bound.get(alias) !== table) bound.set(alias, null);
                else bound.set(alias, table);
            }
        }

        // SQL ONLY, never the JavaScript around it. A loop variable called
        // m is not the message table, and reading the whole file would say
        // it was.
        const src = fs.readFileSync(path.join(ROOT, file), "utf8");
        const text = [...src.matchAll(/`[^`]*`|"[^"\n]*"|'[^'\n]*'/g)]
            .map((piece) => piece[0])
            // A ${...} inside a template literal is JavaScript, not SQL. It
            // is where a row's own fields are read, and a row field often
            // shares its name with a table alias.
            .map((piece) => piece.replace(/\$\{[^}]*\}/g, " "))
            .join("\n");

        for (const m of text.matchAll(/\b(\w+)\.(\w+)\b/g)) {
            const alias = m[1].toLowerCase();
            const column = m[2].toLowerCase();
            if (!bound.has(alias)) continue;          // not a table here
            const table = bound.get(alias);
            if (!table) continue;                      // derived, or not ours
            if (!schema.has(table)) continue;          // a dadmin or depr table
            if (schema.get(table).has(column)) continue;
            wrong.push(`${alias}.${column} (${table} has no ${column})`);
        }

        assert.deepStrictEqual(
            [...new Set(wrong)],
            [],
            `columns no handover file creates: ${[...new Set(wrong)].join(", ")}`
        );
    });
}
