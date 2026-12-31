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
// TABLES dCHAT CREATES, as opposed to tables it only adds a column to.
//
//  dadmin.employee is in the handover files, because handover 009 adds
//  app_dChat to it. That one ALTER was enough to put "employee" into the
//  map below with a single column in it, and from then on any script that
//  named a real dAdmin column - emp_id, emp_mail_id, anything - was
//  reported as naming a column that does not exist. It does exist; dChat
//  simply does not own the table and has never been told its shape.
//
//  So the checks below judge only the tables a handover file CREATEs.
//  Everything else - dadmin's tables, dEpr's - is left alone, which is
//  the same answer the rest of this file already gives for them.
const created = new Set();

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
            created.add(table.toLowerCase());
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
    // ADDED 30 DECEMBER, after the Invite people panel never appeared for
    // a client lead who had been given the tick. The route read the
    // settings table with columns called `key` and `value`, which do not
    // exist, and turned the resulting error into a 503 that the menu read
    // as "no". None of these files was watched, so nothing noticed.
    "src/backend_routes/TeamInvites_server.js",
    "src/backend_routes/Workspaces_server.js",
    "src/backend_routes/Escalations_server.js",
    "src/backend_routes/Admin_server.js",
    "src/backend_routes/Setup_server.js",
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

        // NOT A CSS SELECTOR. The command centre's export builds a page
        // with a stylesheet in it, and ".m.reply" there is two class
        // names, not the message table. A dot in front of the alias says
        // this is a selector or part of a longer path, so it is skipped.
        for (const m of text.matchAll(/(^|[^\w.$-])(\w+)\.(\w+)\b/g)) {
            const alias = m[2].toLowerCase();
            const column = m[3].toLowerCase();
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

// ── AND THE SAME CHECK FOR THE LOCAL SQL SCRIPTS ─────────────────────────
//
// Added after recreate_smoke_fixture.sql stopped at error 1054 in Workbench:
// it set client.allowed_email_domain, which handover 008 dropped when domains
// moved into a table of their own. The file was read twice, written against
// the create table in handover 007, and nothing caught it until it was pasted
// into Workbench with somebody waiting.
//
// The handover files are the schema, the scripts in sql/local are run by hand
// against that schema, and until now nothing compared the two. A wrong column
// in one of them should fail here, where it costs a second, rather than there,
// where it costs a sitting and leaves a script half run.
//
// It reads the same way as everything above it: no database, no connection.

const LOCAL = path.join(ROOT, "sql", "local");

// Comments first, because a banner that names a column it is warning about
// would otherwise read as code. The DELIMITER lines and the $$ that ends each
// statement inside them go too, leaving the body of a guard procedure as
// ordinary statements: those read real tables and can name a real column
// wrongly, so they are checked like everything else.
function statementsIn(sql) {
    const clean = sql
        .replace(/\r\n/g, "\n")
        .replace(/^\s*--.*$/gm, "")
        .replace(/^\s*DELIMITER\s+\S+\s*$/gim, "")
        .replace(/\$\$/g, ";")
        // An output column name is a label, not a column: SELECT x AS `Rows`.
        .replace(/\bAS\s+`[^`]*`/gi, " ");
    return clean.split(";").filter((s) => /\S/.test(s));
}

// Every name a statement can bring into scope: what it selects from, what it
// joins, what it updates and what it inserts into.
function tablesOf(statement) {
    const bound = new Map();
    const unknown = (alias) => bound.set(alias.toLowerCase(), null);

    // A derived table is not ours to judge, and neither is anything read out
    // of information_schema.
    for (const m of statement.matchAll(/\)\s*(?:AS\s+)?(\w+)\b/gi)) unknown(m[1]);

    const after = "(?!ON\\b|WHERE\\b|SET\\b|USING\\b|GROUP\\b|ORDER\\b|LEFT\\b|RIGHT\\b|INNER\\b|JOIN\\b|AND\\b|LIMIT\\b|HAVING\\b|VALUES\\b|SELECT\\b)";
    for (const m of statement.matchAll(
        new RegExp(`(?:FROM|JOIN|UPDATE|INSERT INTO)\\s+\`?(\\w+)\`?(?:\\s+(?:AS\\s+)?${after}(\\w+))?`, "gi")
    )) {
        const table = m[1].toLowerCase();
        const alias = (m[2] || m[1]).toLowerCase();
        if (table === "information_schema" || table === "dual") unknown(alias);
        else bound.set(alias, table);
    }
    return bound;
}

const { why } = require("./local_only");

const localFiles = fs.existsSync(LOCAL)
    ? fs.readdirSync(LOCAL).filter((f) => f.endsWith(".sql")).sort()
    : [];

test("the local scripts were found at all", (t) => {
    // SKIPPED ON A FRESH CLONE, FAILED ANYWHERE ELSE. sql/local is
    // gitignored, so a clone genuinely has none and this is not a fault.
    // A machine that HAS the folder and finds nothing in it is a fault:
    // a reader that silently finds nothing would turn every check below
    // into a pass. See local_only.js.
    if (!fs.existsSync(LOCAL)) {
        t.skip(why("sql/local"));
        return;
    }
    assert.ok(localFiles.length > 0, "no .sql files were found in sql/local");
});

for (const file of localFiles) {
    test(`every column sql/local/${file} names exists`, () => {
        const sql = fs.readFileSync(path.join(LOCAL, file), "utf8");
        const wrong = [];
        const complain = (table, column, where) => {
            // dadmin, depr, gone, or a table dChat only adds a column
            // to and therefore does not know the shape of.
            if (!schema.has(table) || !created.has(table)) return;
            if (schema.get(table).has(column)) return;
            wrong.push(`${where}: ${table} has no ${column}`);
        };

        for (const statement of statementsIn(sql)) {
            const bound = tablesOf(statement);

            // 1. The column list of an insert. This is the one that bit.
            const insert = statement.match(
                /INSERT\s+(?:IGNORE\s+)?INTO\s+`?(\w+)`?\s*\(([^)]*)\)/i
            );
            if (insert) {
                const table = insert[1].toLowerCase();
                for (const m of insert[2].matchAll(/`(\w+)`/g)) {
                    complain(table, m[1].toLowerCase(), "insert");
                }
            }

            // 2. What an update sets, where the column is written plainly.
            //    An alias-qualified one is caught by the pass below.
            const sets = statement.match(/\bSET\b([\s\S]*?)(?:\bWHERE\b|$)/i);
            if (sets && /\bUPDATE\b/i.test(statement)) {
                const target = statement.match(/UPDATE\s+`?(\w+)`?/i);
                const table = target ? target[1].toLowerCase() : null;
                if (table) {
                    // Backticks optional: both `status` = and status = are
                    // written in these scripts. A name reached through an
                    // alias, tm.removed_time =, is left to the pass below,
                    // because the dot says which table it belongs to.
                    for (const m of sets[1].matchAll(/(^|[,(\s])`?(\w+)`?\s*=/g)) {
                        complain(table, m[2].toLowerCase(), "update");
                    }
                }
            }

            // 3. Every alias.column anywhere in the statement. The
            //    backticks come off first: c.`is_team_chat` and
            //    c.is_team_chat are the same read, and both are written here.
            const plain = statement.replace(/`(\w+)`/g, "$1");
            for (const m of plain.matchAll(/\b(\w+)\.(\w+)\b/g)) {
                const alias = m[1].toLowerCase();
                if (!bound.has(alias)) continue;        // not a table here
                const table = bound.get(alias);
                if (!table) continue;                   // derived, or not ours
                complain(table, m[2].toLowerCase(), "read");
            }
        }

        assert.deepStrictEqual(
            [...new Set(wrong)],
            [],
            `sql/local/${file} names columns no handover file creates: ${[...new Set(wrong)].join("; ")}`
        );
    });
}

// ── AND THE SAME QUESTION ASKED OF COLUMN TYPES ──────────────────────────
//
// Names were not enough. message_attachment.waveform was created as JSON in
// handover 012, when the plan was an array of amplitudes. Handover 032 built
// voice notes, decided it was a short string of digits, and wrote it as
// VARCHAR(255) - but only added the column if it was missing, which on every
// database that had run 012 it was not. So the column stayed JSON, the server
// wrote digits into it, MySQL refused them as invalid JSON, and nobody could
// send a voice note for as long as that lasted. Every name in both files was
// right. The test above passed throughout.
//
// This reads the type beside every name, in file order, and complains when
// one file declares a column that an earlier file already declared with a
// different type. Declaring is adding or creating; a MODIFY or a CHANGE is
// how a type is meant to be altered, so either of those settles the question
// and clears the complaint. Handover 042 is what settles waveform.
//
// It knows nothing about any database. Two files disagreeing with each other
// is the whole of what it looks for, because that disagreement is the bug.

// Only real column types. Without this, a line inside a CHECK constraint -
// "`emp_id` IS NOT NULL" - reads as a column of type IS.
const TYPE_WORDS = new RegExp(
    "^(TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT|DECIMAL|NUMERIC|FLOAT|DOUBLE|BIT"
    + "|CHAR|VARCHAR|BINARY|VARBINARY|TINYTEXT|TEXT|MEDIUMTEXT|LONGTEXT"
    + "|TINYBLOB|BLOB|MEDIUMBLOB|LONGBLOB|ENUM|SET|JSON"
    + "|DATE|DATETIME|TIMESTAMP|TIME|YEAR)$",
    "i"
);

const sameType = (t) => t.replace(/\s+/g, " ").trim().toUpperCase();
const isType = (t) => TYPE_WORDS.test(t.replace(/\(.*$/s, "").trim());

function typeTrouble() {
    const types = new Map();        // table.column -> type
    const from = new Map();         // table.column -> the file that said so
    const trouble = new Map();      // table.column -> what is unsettled

    const note = (table, column, type, file, declaring) => {
        if (!isType(type)) return;
        const key = `${table.toLowerCase()}.${column.toLowerCase()}`;
        const now = sameType(type);

        if (declaring) {
            if (types.has(key) && types.get(key) !== now) {
                trouble.set(
                    key,
                    `${key}: ${from.get(key)} makes it ${types.get(key)}, `
                    + `${file} makes it ${now}. Whichever is right, the second `
                    + "one only runs where the column is missing, so a database "
                    + "that ran the first keeps the first. Settle it with "
                    + "MODIFY COLUMN in a later handover."
                );
                return;             // the earlier type is what a database has
            }
        } else {
            // A MODIFY or a CHANGE is the one thing that reaches a database
            // which already has the column, so it settles the argument.
            trouble.delete(key);
        }

        types.set(key, now);
        from.set(key, file);
    };

    const files = fs
        .readdirSync(HANDOVER)
        .filter((f) => f.endsWith(".sql") && f.includes("dchat"))
        .sort();

    for (const file of files) {
        const sql = fs.readFileSync(path.join(HANDOVER, file), "utf8").replace(/\r\n/g, "\n");

        for (const [, table, body] of sql.matchAll(
            /CREATE TABLE(?:\s+IF NOT EXISTS)?\s+`(\w+)`\s*\(([\s\S]*?)\n\s*\)\s*ENGINE/gi
        )) {
            for (const line of body.split("\n")) {
                const m = line.match(/^\s*`(\w+)`\s+([A-Za-z]+(?:\([^)]*\))?(?:\s+UNSIGNED)?)/);
                if (m) note(table, m[1], m[2], file, true);
            }
        }

        for (const [, table, verb, column, type] of sql.matchAll(
            /ALTER TABLE\s+`(\w+)`\s*\n?\s*(ADD COLUMN|MODIFY COLUMN|MODIFY|CHANGE COLUMN|CHANGE)\s+`(\w+)`\s+([A-Za-z]+(?:\([^)]*\))?(?:\s+UNSIGNED)?)/gi
        )) {
            note(table, column, type, file, /^ADD/i.test(verb));
        }
    }

    return [...trouble.values()];
}

test("no two handover files give the same column two different types", () => {
    const trouble = typeTrouble();
    assert.deepStrictEqual(trouble, [], trouble.join("\n"));
});

test("the type reader was reading at all", () => {
    // The same guard as everywhere else here. A reader that finds nothing
    // reports no trouble, and would have reported none about waveform.
    const sql = fs.readFileSync(path.join(HANDOVER, "012_dchat_messages.sql"), "utf8");
    assert.ok(/`waveform`\s+JSON/i.test(sql), "012 no longer declares waveform, so this test is stale");
    assert.ok(isType("VARCHAR(255)"), "VARCHAR is not being recognised as a type");
    assert.ok(!isType("IS"), "a CHECK constraint is being read as a column");
});
