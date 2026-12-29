// ============================================================================
//  ATTACHMENTS: the wall, the bytes, and the link.
//
//  WHAT THIS SUITE IS FOR. A file is the one thing in dChat that leaves the
//  database and lands on a disk, and the one thing a person can be handed a
//  URL to. So the promises worth proving are:
//
//    1. THE WALL. Somebody in another team cannot download a file, by its
//       id or with a link minted for somebody else, and gets "not found"
//       rather than "not allowed".
//    2. THE BYTES DECIDE WHAT A FILE IS. A Windows program renamed
//       invoice.pdf is refused, by its first two bytes, not by its name.
//    3. THE LIMIT IS THE SETTING. Changing max_file_mb changes what is
//       accepted, which is the whole reason it came out of the not-yet-in-
//       force list in this change.
//    4. A PHOTOGRAPH LOSES ITS METADATA. The one in the fixture carries a
//       GPS position, and what comes back out of storage must not.
//    5. A LINK IS SHORT-LIVED AND SINGLE USE BY ONE PERSON.
//
//  Real bytes, real disk, in a temporary folder removed at the end. The
//  database is the same fake approach as the other suites. No MySQL is
//  contacted and nothing real appears: the fixtures are a one-pixel image
//  this file generates and a few bytes of made-up text.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const os = require("node:os");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const Module = require("node:module");

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), "dchat-files-test-"));

process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";
process.env.DB_PASSWORD = "not-a-real-password";
process.env.JWT_SECRET = "test-jwt-secret-gggggggggggggggggggggggg";
process.env.CLIENT_JWT_SECRET = "test-client-secret-hhhhhhhhhhhhhhhhhhhh";
process.env.DCHAT_FILES_DIR = TEMP;
process.env.NODE_ENV = "test";
// One address making sixty uploads in two seconds is what a suite looks
// like and what the limiter exists to stop. Raised so these tests reach
// the routes; the limiter itself still runs.
process.env.DCHAT_UPLOAD_LIMIT_PER_MIN = "5000";

// ── The small world ──────────────────────────────────────────────────────

const TEAMS = [
    { team_id: 11, client_id: 1, name: "Alpha One", status: "active", deleted_time: null },
    { team_id: 21, client_id: 2, name: "Beta One", status: "active", deleted_time: null },
];

const TEAM_MEMBERS = [
    { team_id: 11, member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, removed_time: null },
    { team_id: 21, member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, removed_time: null },
];

const CONVERSATIONS = [
    { conversation_id: 1001, team_id: 11, kind: "channel", name: "alpha-general", is_private: 0, dm_key: null, archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null, created_by: "e:TEST_EMP1" },
    { conversation_id: 2001, team_id: 21, kind: "channel", name: "beta-general", is_private: 0, dm_key: null, archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null, created_by: "e:TEST_EMP2" },
];

// A one to one chat, which has no name of its own. It is here so the
// Files screen can be tested on the case it would otherwise get wrong.
CONVERSATIONS.push({ conversation_id: 1501, team_id: 11, kind: "dm", name: null, is_private: 1, dm_key: "e:TEST_EMP1|e:TEST_EMP2", archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null, created_by: "e:TEST_EMP1" });

const CONV_MEMBERS = [
    { conv_member_id: 1, conversation_id: 1001, member_key: "e:TEST_EMP1", member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, role: "owner", auto_added: 0, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
    { conv_member_id: 2, conversation_id: 2001, member_key: "e:TEST_EMP2", member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, role: "owner", auto_added: 0, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
];

CONV_MEMBERS.push(
    { conv_member_id: 3, conversation_id: 1501, member_key: "e:TEST_EMP1", member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, role: "member", auto_added: 0, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
    { conv_member_id: 4, conversation_id: 1501, member_key: "e:TEST_EMP2", member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, role: "member", auto_added: 0, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
);

const MESSAGES = [];
const ATTACHMENTS = [];
let nextId = 5000;

const SETTINGS = {
    max_file_mb: "25",
    max_files_per_message: "10",
    allowed_file_types: "pdf, docx, xlsx, csv, png, jpg",
    always_in_every_team: "",
    group_member_limit: "12",
    message_edit_window_hours: "24",
    allow_delete_own: "1",
};

const nowStamp = () => new Date().toISOString().slice(0, 19).replace("T", " ") + ".000";

// ── The fake database ────────────────────────────────────────────────────

function list(value) {
    return Array.isArray(value) ? value : [value];
}

function answer(sql, params) {
    const s = sql.replace(/\s+/g, " ").trim();

    // ── Teams ────────────────────────────────────────────────────────────
    if (/SELECT tm.team_id FROM team_member tm JOIN team t/.test(s)) {
        const [kind, id] = params;
        return TEAM_MEMBERS.filter((m) => {
            if (m.removed_time) return false;
            if (m.member_type !== kind) return false;
            const t = TEAMS.find((x) => Number(x.team_id) === Number(m.team_id));
            if (!t || t.deleted_time || t.status !== "active") return false;
            return kind === "employee" ? m.emp_id === id : Number(m.client_user_id) === Number(id);
        }).map((m) => ({ team_id: m.team_id }));
    }
    if (/FROM team_member tm JOIN team t/.test(s)) return [];
    if (/SELECT emp_id FROM team_member/.test(s)) {
        return TEAM_MEMBERS.filter(
            (m) => Number(m.team_id) === Number(params[0]) && m.member_type === "employee" && !m.removed_time
        ).map((m) => ({ emp_id: m.emp_id }));
    }

    // ── Conversations ────────────────────────────────────────────────────
    if (/FROM conversation c JOIN team t/.test(s) && /c.conversation_id = \?/.test(s)) {
        const [key, id, teams] = params;
        const c = CONVERSATIONS.find((x) => Number(x.conversation_id) === Number(id) && !x.deleted_time);
        if (!c || !list(teams).includes(Number(c.team_id))) return [];
        const t = TEAMS.find((x) => Number(x.team_id) === Number(c.team_id));
        const cm = CONV_MEMBERS.find(
            (m) => Number(m.conversation_id) === Number(c.conversation_id) &&
                   m.member_key === key && !m.removed_time
        );
        return [{ ...c, team_name: t.name, client_id: t.client_id, ...(cm || {}),
                  conv_member_id: cm ? cm.conv_member_id : null,
                  conversation_id: c.conversation_id, team_id: c.team_id }];
    }

    if (/FROM setting/.test(s)) {
        const key = params[0];
        return key in SETTINGS ? [{ setting_value: String(SETTINGS[key]) }] : [];
    }
    if (/FROM login_session_revoke/.test(s)) return [];
    // The sign-out stamp, from handover 040. Nobody in this world has
    // signed out, so it answers the way an empty table does.
    if (/FROM staff_signout/.test(s)) return [];

    // The sidebar's list of conversations, which is also the wall the
    // Files screen is built inside. One query in the real helper, one
    // branch here.
    // The members of several conversations at once, for naming a DM.
    if (/FROM conversation_member WHERE conversation_id IN/.test(s)) {
        const ids = list(params[0]).map(Number);
        return CONV_MEMBERS.filter(
            (m) => ids.includes(Number(m.conversation_id)) && !m.removed_time
        );
    }

    if (/FROM conversation c JOIN team t/.test(s)) {
        // key (unread), key (the membership join), then the scope. The
        // chips are a separate query now and bind nothing here.
        const [key, , teams] = params;
        const wanted = list(teams).map(Number);
        return CONVERSATIONS.filter((c) => {
            if (c.deleted_time) return false;
            if (!wanted.includes(Number(c.team_id))) return false;
            const mine = CONV_MEMBERS.some(
                (m) => Number(m.conversation_id) === Number(c.conversation_id)
                    && m.member_key === key && !m.removed_time
            );
            return mine || (c.kind === "channel" && !c.is_private);
        }).map((c) => {
            const team = TEAMS.find((t) => Number(t.team_id) === Number(c.team_id));
            return { ...c, team_name: team ? team.name : null, client_id: team ? team.client_id : null, unread: 0, member_count: 1 };
        });
    }

    // ── Attachments ──────────────────────────────────────────────────────
    if (/^INSERT INTO message_attachment/i.test(s)) {
        const id = ++nextId;
        ATTACHMENTS.push({
            attachment_id: id,
            message_id: null,
            conversation_id: Number(params[0]),
            uploaded_by: params[1],
            storage_key: params[2],
            original_name: params[3],
            mime_type: params[4],
            size_bytes: Number(params[5]),
            checksum_sha256: params[6],
            width_px: params[7] === null ? null : Number(params[7]),
            height_px: params[8] === null ? null : Number(params[8]),
            duration_ms: null,
            scan_status: "skipped",
            created_time: nowStamp(),
            claimed_time: null,
            deleted_time: null,
        });
        return { insertId: id, affectedRows: 1 };
    }

    // The Files screen: a page of sent files, newest first, inside the
    // wall. Written out rather than waved at, because what this suite is
    // really testing is which rows come back and which never do.
    if (/FROM message_attachment a JOIN message m/.test(s)) {
        const rest = [...params];
        const allowed = list(rest.shift()).map(Number);
        const before = /a\.attachment_id < \?/.test(s) ? Number(rest.shift()) : null;
        const words = rest.map((v) =>
            String(v).replace(/^%/, "").replace(/%$/, "").replace(/\\(.)/g, "$1").toLowerCase());
        const limit = Number((s.match(/LIMIT (\d+)/) || [])[1] || 40);

        const wantImages = s.includes("AND a.mime_type LIKE 'image/%'");
        const wantDocs = s.includes("NOT LIKE 'image/%'");
        const wantVoice = s.includes("AND a.mime_type LIKE 'audio/%'");

        const rows = ATTACHMENTS
            .filter((a) => {
                if (a.deleted_time || a.message_id === null) return false;
                if (!allowed.includes(Number(a.conversation_id))) return false;
                const m = MESSAGES.find((x) => Number(x.message_id) === Number(a.message_id));
                if (!m || m.deleted_time) return false;
                if (before !== null && Number(a.attachment_id) >= before) return false;

                const mime = String(a.mime_type || "");
                if (wantImages && !mime.startsWith("image/")) return false;
                if (wantVoice && !mime.startsWith("audio/")) return false;
                if (wantDocs && (mime.startsWith("image/") || mime.startsWith("audio/"))) return false;

                const name = String(a.original_name || "").toLowerCase();
                return words.every((w) => name.includes(w));
            })
            .sort((a, b) => Number(b.attachment_id) - Number(a.attachment_id))
            .slice(0, limit)
            .map((a) => ({
                ...a,
                sender_key: (MESSAGES.find((m) => Number(m.message_id) === Number(a.message_id)) || {}).sender_key,
            }));
        return rows;
    }

    if (/FROM message_attachment a/.test(s)) {
        const row = ATTACHMENTS.find(
            (a) => Number(a.attachment_id) === Number(params[0]) && !a.deleted_time
        );
        if (!row) return [];
        const message = row.message_id === null
            ? null
            : MESSAGES.find((m) => Number(m.message_id) === Number(row.message_id));
        return [{ ...row, message_conversation_id: message ? message.conversation_id : null }];
    }

    if (/FROM message_attachment WHERE attachment_id = \?/.test(s)) {
        return ATTACHMENTS.filter((a) => Number(a.attachment_id) === Number(params[0]));
    }

    // The upload route looking for the same bytes already waiting.
    if (/FROM message_attachment/.test(s) && /checksum_sha256 = \?/.test(s)) {
        return ATTACHMENTS.filter(
            (a) => Number(a.conversation_id) === Number(params[0])
                && a.uploaded_by === params[1]
                && a.checksum_sha256 === params[2]
                && a.message_id === null
                && a.claimed_time === null
                && !a.deleted_time
        ).slice(0, 1);
    }

    // The upload route counting what is already waiting to be sent.
    if (/SELECT COUNT\(\*\) AS n FROM message_attachment/.test(s)) {
        return [{
            n: ATTACHMENTS.filter(
                (a) => Number(a.conversation_id) === Number(params[0])
                    && a.uploaded_by === params[1]
                    && a.message_id === null
                    && a.claimed_time === null
                    && !a.deleted_time
            ).length,
        }];
    }

    if (/FROM message_attachment/.test(s) && /conversation_id = \?/.test(s) && /uploaded_by = \?/.test(s)) {
        return ATTACHMENTS.filter(
            (a) => Number(a.conversation_id) === Number(params[0])
                && a.uploaded_by === params[1]
                && a.message_id === null
                && a.claimed_time === null
                && !a.deleted_time
        );
    }

    if (/^UPDATE message_attachment SET deleted_time/i.test(s)) {
        const row = ATTACHMENTS.find((a) => Number(a.attachment_id) === Number(params[0]));
        if (row) { row.deleted_time = nowStamp(); row.original_name = ""; }
        return { affectedRows: row ? 1 : 0 };
    }

    throw new Error(`the fake database was asked something it does not know: ${s.slice(0, 180)}`);
}

const fakePool = {
    query(sql, params, cb) {
        const callback = typeof params === "function" ? params : cb;
        const values = typeof params === "function" ? [] : params;
        setImmediate(() => {
            try {
                callback(null, answer(sql, values));
            } catch (e) {
                callback(e);
            }
        });
    },
};

const PEOPLE = {
    TEST_EMP1: { kind: "employee", emp_id: "TEST_EMP1", name: "TEST EmpOne", email: "emp1@example.invalid", role: "user", has_app_access: true },
    TEST_EMP2: { kind: "employee", emp_id: "TEST_EMP2", name: "TEST EmpTwo", email: "emp2@example.invalid", role: "user", has_app_access: true },
};

function preload(request, exports) {
    const resolved = require.resolve(request);
    const mod = new Module(resolved, null);
    mod.filename = resolved;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[resolved] = mod;
}

preload(path.join("..", "..", "..", "config", "db"), () => fakePool);
preload(path.join("..", "..", "auth", "dadmin"), {
    APP_KEY: "dChat",
    liveEmployee: async (emp_id) => PEOPLE[emp_id] || null,
    revokedAtSeconds: async () => null,
    listLiveEmployees: async () => Object.values(PEOPLE),
    listActiveEmployees: async () => Object.values(PEOPLE),
});

const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const sharp = require("sharp");

const files = require("../../../src/backend_routes/Attachments_server");
const fileList = require("../../../src/backend_routes/Files_server");
const links = require("../links");
const storage = require("../storage");
const inspect = require("../inspect");
const { clearSettingCache } = require("../../../src/backend_routes/utils/settings");

async function withServer(fn) {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/v1/conversations/:id/attachments", files.byConversation);
    app.use("/api/v1/attachments", files.byId);
    app.use("/api/v1/files", fileList);

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    try {
        return await fn(base);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const tokenFor = (emp_id) => jwt.sign({ emp_id }, process.env.JWT_SECRET, { expiresIn: "7d" });
const cookieFor = (emp_id) => `dChat_token=${tokenFor(emp_id)}`;

const as = (base, emp_id) => (method, pathname, body) =>
    fetch(`${base}${pathname}`, {
        method,
        headers: {
            cookie: cookieFor(emp_id),
            ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

// One upload, as a person, into a conversation.
async function upload(base, emp_id, conversationId, file) {
    const form = new FormData();
    form.append(
        "files",
        new Blob([file.bytes], { type: file.type || "application/octet-stream" }),
        file.name
    );
    const r = await fetch(`${base}/conversations/${conversationId}/attachments`, {
        method: "POST",
        headers: { cookie: cookieFor(emp_id) },
        body: form,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
}

// ── The fixtures, built rather than committed ────────────────────────────

// A real JPEG, two pixels, carrying a GPS position in its EXIF. Built here
// so no binary fixture is committed to a public repository.
async function photoWithLocation() {
    const plain = await sharp({
        create: { width: 2, height: 2, channels: 3, background: { r: 10, g: 20, b: 30 } },
    }).jpeg().toBuffer();

    // A minimal EXIF APP1 segment with one GPS tag is fiddly to assemble by
    // hand; sharp writes one for us from a description, which is enough to
    // prove the stripper removes what was there.
    return sharp(plain)
        .withMetadata({
            exif: {
                IFD0: { Copyright: "TEST", Artist: "TEST Person" },
                IFD3: { GPSLatitudeRef: "N", GPSLongitudeRef: "E" },
            },
        })
        .jpeg()
        .toBuffer();
}

const PDF_BYTES = Buffer.concat([
    Buffer.from("%PDF-1.4\n", "ascii"),
    Buffer.from("1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n", "ascii"),
]);

// A real PDF that is not the same bytes as any other. The same bytes are
// now one file however many times they are picked, so a test about how
// MANY files fit has to send files that genuinely differ.
const uniquePdf = (tag) =>
    Buffer.concat([PDF_BYTES, Buffer.from(`% ${tag}\n`, "ascii")]);

// MZ: a Windows executable. The whole point is that it is called a pdf.
const EXE_BYTES = Buffer.concat([
    Buffer.from("MZ", "ascii"),
    Buffer.alloc(200, 0x90),
]);

// EVERY TEST STARTS WITH AN EMPTY QUEUE. Uploading without sending leaves
// a row waiting, and once the "how many files per message" limit existed,
// a dozen leftovers from earlier tests made the next upload fail for a
// reason that had nothing to do with the test. Each case gets a clean
// composer, which is also what a person gets.
test.beforeEach(() => {
    for (const a of ATTACHMENTS) {
        if (a.message_id === null && !a.deleted_time) a.deleted_time = nowStamp();
    }
    SETTINGS.max_files_per_message = "10";
    SETTINGS.max_file_mb = "25";
    SETTINGS.allowed_file_types = "pdf, docx, xlsx, csv, png, jpg";
    clearSettingCache();
});

test.after(async () => {
    await fsp.rm(TEMP, { recursive: true, force: true });
});

// ── The wall ─────────────────────────────────────────────────────────────

test("a file cannot be uploaded into another team's conversation", async () => {
    const r = await withServer(async (base) =>
        upload(base, "TEST_EMP1", 2001, { name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES })
    );
    assert.equal(r.status, 404, "an upload reached another team");
});

test("a file cannot be opened by somebody in another team", async () => {
    const r = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        assert.equal(made.status, 201);
        const id = made.body.attachments[0].attachment_id;
        return as(base, "TEST_EMP2")("GET", `/attachments/${id}/link`);
    });
    assert.equal(r.status, 404);
    assert.equal(r.body.message, "File not found.", "the answer told them the file exists");
});

test("a link minted for one person does not work for another", async () => {
    const out = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        const id = made.body.attachments[0].attachment_id;
        const link = await as(base, "TEST_EMP1")("GET", `/attachments/${id}/link`);
        assert.equal(link.status, 200);

        // The same URL, in the other person's session.
        const theirs = await fetch(`http://127.0.0.1${new URL(base).port ? "" : ""}`, {}).catch(() => null);
        void theirs;
        const r = await fetch(`${base.replace("/api/v1", "")}${link.body.url}`, {
            headers: { cookie: cookieFor("TEST_EMP2") },
        });
        return { status: r.status };
    });
    assert.equal(out.status, 404);
});

test("a signed link stops working when it expires", async () => {
    const out = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        const id = made.body.attachments[0].attachment_id;

        // Minted by hand with a lifetime already in the past, which is the
        // only way to test five minutes without waiting five minutes.
        const stale = links.mint({ attachmentId: id, memberKey: "e:TEST_EMP1", ttl: -1 });
        const r = await fetch(`${base.replace("/api/v1", "")}/api/v1/attachments/download/${stale}`, {
            headers: { cookie: cookieFor("TEST_EMP1") },
        });
        return { status: r.status };
    });
    assert.equal(out.status, 404);
});

test("a tampered link is refused", async () => {
    const good = links.mint({ attachmentId: 7, memberKey: "e:TEST_EMP1" });
    assert.ok(links.read(good), "a link this file just minted did not verify");

    const [payload, signature] = good.split(".");
    assert.equal(links.read(`${payload}x.${signature}`), null, "a changed payload verified");
    assert.equal(links.read(`${payload}.${signature.slice(0, -2)}AA`), null, "a changed signature verified");
    assert.equal(links.read(payload), null);
    assert.equal(links.read(""), null);
});

// ── What a file actually is ──────────────────────────────────────────────

test("a program renamed invoice.pdf is refused by its first bytes", async () => {
    const r = await withServer(async (base) =>
        upload(base, "TEST_EMP1", 1001, {
            name: "invoice.pdf", type: "application/pdf", bytes: EXE_BYTES,
        })
    );
    assert.equal(r.status, 400);
    assert.deepEqual(r.body.attachments, []);
    assert.equal(r.body.refused.length, 1);
    assert.match(r.body.refused[0].reason, /not allowed/i);
    // The reason does not say what the file really was.
    assert.ok(!/exe|executable|windows|MZ/i.test(r.body.refused[0].reason));
});

test("a type the admin has not allowed is refused", async () => {
    SETTINGS.allowed_file_types = "png, jpg";
    clearSettingCache();
    try {
        const r = await withServer(async (base) =>
            upload(base, "TEST_EMP1", 1001, {
                name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
            })
        );
        assert.equal(r.status, 400);
        assert.match(r.body.refused[0].reason, /not allowed \(\.pdf\)/i);
    } finally {
        SETTINGS.allowed_file_types = "pdf, docx, xlsx, csv, png, jpg";
        clearSettingCache();
    }
});

test("one bad file in a batch does not refuse the good ones", async () => {
    const out = await withServer(async (base) => {
        const form = new FormData();
        form.append("files", new Blob([PDF_BYTES], { type: "application/pdf" }), "good.pdf");
        form.append("files", new Blob([EXE_BYTES], { type: "application/pdf" }), "bad.pdf");
        const r = await fetch(`${base}/conversations/1001/attachments`, {
            method: "POST",
            headers: { cookie: cookieFor("TEST_EMP1") },
            body: form,
        });
        return { status: r.status, body: await r.json() };
    });
    assert.equal(out.status, 201);
    assert.equal(out.body.attachments.length, 1);
    assert.equal(out.body.attachments[0].name, "good.pdf");
    assert.equal(out.body.refused.length, 1);
    assert.equal(out.body.refused[0].name, "bad.pdf");
});

// ── The limit is the setting ─────────────────────────────────────────────

test("the size limit is the setting, not a constant", async () => {
    // Two megabytes of nothing after a real PDF header.
    const big = Buffer.concat([PDF_BYTES, Buffer.alloc(2 * 1024 * 1024, 0x20)]);

    SETTINGS.max_file_mb = "25";
    clearSettingCache();
    const allowed = await withServer(async (base) =>
        upload(base, "TEST_EMP1", 1001, { name: "big.pdf", type: "application/pdf", bytes: big })
    );
    assert.equal(allowed.status, 201, "a file inside the limit was refused");

    // The same file, with the limit turned down below its size.
    SETTINGS.max_file_mb = "1";
    clearSettingCache();
    try {
        const refused = await withServer(async (base) =>
            upload(base, "TEST_EMP1", 1001, { name: "big.pdf", type: "application/pdf", bytes: big })
        );
        assert.equal(refused.status, 400);
        assert.match(refused.body.refused[0].reason, /larger than/i);
    } finally {
        SETTINGS.max_file_mb = "25";
        clearSettingCache();
    }
});

// ── Metadata ─────────────────────────────────────────────────────────────

test("a photograph loses its metadata on the way in", async () => {
    const photo = await photoWithLocation();
    const before = await sharp(photo).metadata();
    assert.ok(before.exif && before.exif.length, "the fixture had no metadata to strip");

    const out = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "holiday.jpg", type: "image/jpeg", bytes: photo,
        });
        assert.equal(made.status, 201, JSON.stringify(made.body));
        const row = ATTACHMENTS.find(
            (a) => Number(a.attachment_id) === Number(made.body.attachments[0].attachment_id)
        );
        // Read back from the disk the server wrote to, not from the answer.
        return fsp.readFile(path.join(storage.root(), row.storage_key));
    });

    const after = await sharp(out).metadata();
    assert.ok(!after.exif, "the stored image still carries EXIF");
    assert.ok(!after.xmp, "the stored image still carries XMP");
    assert.equal(after.format, "jpeg");
});

test("an image's size is recorded, so it can be drawn without jumping", async () => {
    const photo = await photoWithLocation();
    const r = await withServer(async (base) =>
        upload(base, "TEST_EMP1", 1001, { name: "holiday.jpg", type: "image/jpeg", bytes: photo })
    );
    assert.equal(r.status, 201);
    assert.equal(r.body.attachments[0].width_px, 2);
    assert.equal(r.body.attachments[0].height_px, 2);
    assert.equal(r.body.attachments[0].is_image, true);
});

// ── The round trip ───────────────────────────────────────────────────────

test("a file goes up and comes back the same, with its own name", async () => {
    const out = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "Quarter report.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        assert.equal(made.status, 201);
        const id = made.body.attachments[0].attachment_id;

        const link = await as(base, "TEST_EMP1")("GET", `/attachments/${id}/link`);
        const r = await fetch(`${base.replace("/api/v1", "")}${link.body.url}`, {
            headers: { cookie: cookieFor("TEST_EMP1") },
        });
        return {
            status: r.status,
            disposition: r.headers.get("content-disposition"),
            type: r.headers.get("content-type"),
            sniff: r.headers.get("x-content-type-options"),
            bytes: Buffer.from(await r.arrayBuffer()),
        };
    });

    assert.equal(out.status, 200);
    assert.equal(out.type, "application/pdf");
    assert.equal(out.sniff, "nosniff");
    assert.match(out.disposition, /^attachment;/);
    assert.match(out.disposition, /Quarter%20report\.pdf/);
    assert.ok(out.bytes.equals(PDF_BYTES), "the bytes that came back are not the bytes that went in");
});

test("the storage key never reaches the browser", async () => {
    const r = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        const id = made.body.attachments[0].attachment_id;
        const link = await as(base, "TEST_EMP1")("GET", `/attachments/${id}/link`);
        return JSON.stringify(made.body) + JSON.stringify(link.body);
    });
    assert.ok(!/storage_key/.test(r), "a storage key was sent to the browser");
    assert.ok(!/[0-9a-f]{2}\/[0-9a-f]{62}/.test(r), "something shaped like a storage key was sent");
});

test("cancelling an upload takes the bytes off the disk", async () => {
    const out = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        const id = made.body.attachments[0].attachment_id;
        const row = ATTACHMENTS.find((a) => Number(a.attachment_id) === Number(id));
        const key = row.storage_key;

        const before = await storage.exists(key);
        const gone = await as(base, "TEST_EMP1")("DELETE", `/attachments/${id}`);
        const after = await storage.exists(key);
        return { before, after, status: gone.status };
    });
    assert.equal(out.status, 200);
    assert.equal(out.before, true);
    assert.equal(out.after, false, "the bytes are still on the disk after a cancel");
});

test("somebody else cannot cancel your upload", async () => {
    const r = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        const id = made.body.attachments[0].attachment_id;
        return as(base, "TEST_EMP2")("DELETE", `/attachments/${id}`);
    });
    assert.equal(r.status, 404);
});

test("a download needs a session as well as a link", async () => {
    const out = await withServer(async (base) => {
        const made = await upload(base, "TEST_EMP1", 1001, {
            name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        const id = made.body.attachments[0].attachment_id;
        const link = await as(base, "TEST_EMP1")("GET", `/attachments/${id}/link`);
        const r = await fetch(`${base.replace("/api/v1", "")}${link.body.url}`);  // no cookie
        return { status: r.status };
    });
    assert.equal(out.status, 401);
});

// ── The folder itself ────────────────────────────────────────────────────

test("a storage folder inside the project is refused", () => {
    const was = process.env.DCHAT_FILES_DIR;
    storage.resetRoot();
    process.env.DCHAT_FILES_DIR = path.join(__dirname, "..", "..", "..", "uploads");
    try {
        assert.throws(() => storage.root(), /inside the project/i);
    } finally {
        process.env.DCHAT_FILES_DIR = was;
        storage.resetRoot();
    }
});

test("a storage key cannot be made to walk out of the folder", async () => {
    await assert.rejects(() => storage.sizeOf("../../etc/passwd"), /Bad storage key/);
    await assert.rejects(() => storage.remove("ab/" + "../".repeat(8) + "secret"), /Bad storage key/);
});

// ── How many files one message may carry ─────────────────────────────────

test("the eleventh file is refused, and the limit is a setting", async () => {
    SETTINGS.max_files_per_message = "10";
    clearSettingCache();

    const out = await withServer(async (base) => {
        // Ten, one at a time, the way the composer sends them.
        for (let i = 0; i < 10; i += 1) {
            const one = await upload(base, "TEST_EMP1", 1001, {
                name: `note-${i}.pdf`, type: "application/pdf", bytes: uniquePdf(i),
            });
            assert.equal(one.status, 201, `file ${i} was refused: ${JSON.stringify(one.body)}`);
        }
        return upload(base, "TEST_EMP1", 1001, {
            name: "one-too-many.pdf", type: "application/pdf", bytes: uniquePdf("extra"),
        });
    });

    assert.equal(out.status, 400);
    assert.equal(out.body.message, "Up to 10 files per message.");
    assert.deepEqual(out.body.attachments, []);
    assert.equal(out.body.max_files_per_message, 10);

    // And the eleventh really was not stored.
    const waiting = ATTACHMENTS.filter(
        (a) => a.uploaded_by === "e:TEST_EMP1" && a.message_id === null && !a.deleted_time
    );
    assert.equal(waiting.length, 10);

    // Clean up, so the next test does not start with a full queue.
    for (const a of waiting) a.deleted_time = nowStamp();
});

test("turning the setting down turns the limit down", async () => {
    SETTINGS.max_files_per_message = "2";
    clearSettingCache();
    try {
        const out = await withServer(async (base) => {
            await upload(base, "TEST_EMP1", 1001, { name: "a.pdf", type: "application/pdf", bytes: uniquePdf("a") });
            await upload(base, "TEST_EMP1", 1001, { name: "b.pdf", type: "application/pdf", bytes: uniquePdf("b") });
            return upload(base, "TEST_EMP1", 1001, { name: "c.pdf", type: "application/pdf", bytes: uniquePdf("c") });
        });
        assert.equal(out.status, 400);
        assert.equal(out.body.message, "Up to 2 files per message.");
    } finally {
        for (const a of ATTACHMENTS) {
            if (a.uploaded_by === "e:TEST_EMP1" && a.message_id === null) a.deleted_time = nowStamp();
        }
        SETTINGS.max_files_per_message = "10";
        clearSettingCache();
    }
});

test("picking three then eight is eleven, not three and eight", async () => {
    SETTINGS.max_files_per_message = "10";
    clearSettingCache();
    try {
        const out = await withServer(async (base) => {
            // Three in one batch.
            const form = new FormData();
            for (const name of ["a.pdf", "b.pdf", "c.pdf"]) {
                form.append("files", new Blob([uniquePdf(name)], { type: "application/pdf" }), name);
            }
            const first = await fetch(`${base}/conversations/1001/attachments`, {
                method: "POST", headers: { cookie: cookieFor("TEST_EMP1") }, body: form,
            });
            assert.equal(first.status, 201);

            // Eight in the next. Three plus eight is over ten, so the whole
            // second batch is refused rather than five of it landing.
            const more = new FormData();
            for (let i = 0; i < 8; i += 1) {
                more.append("files", new Blob([uniquePdf(`d-${i}`)], { type: "application/pdf" }), `d-${i}.pdf`);
            }
            const second = await fetch(`${base}/conversations/1001/attachments`, {
                method: "POST", headers: { cookie: cookieFor("TEST_EMP1") }, body: more,
            });
            return { status: second.status, body: await second.json() };
        });

        assert.equal(out.status, 400);
        assert.equal(out.body.message, "Up to 10 files per message.");
        assert.equal(out.body.refused.length, 8, "the batch was part accepted");
    } finally {
        for (const a of ATTACHMENTS) {
            if (a.uploaded_by === "e:TEST_EMP1" && a.message_id === null) a.deleted_time = nowStamp();
        }
    }
});

test("a file that was refused does not take up one of the ten places", async () => {
    // Nine good files and three refused ones. The refused ones are not
    // attached to anything, so the tenth good file must still fit. This
    // is the shape of the bug where nine files on the screen answered
    // "one file was left out".
    const out = await withServer(async (base) => {
        for (let i = 0; i < 9; i += 1) {
            const good = await upload(base, "TEST_EMP1", 1001, {
                name: `good-${i}.pdf`, type: "application/pdf", bytes: uniquePdf(`good-${i}`),
            });
            assert.equal(good.status, 201, `good file ${i} was refused`);
        }
        for (let i = 0; i < 3; i += 1) {
            const bad = await upload(base, "TEST_EMP1", 1001, {
                name: `bad-${i}.pdf`, type: "application/pdf", bytes: EXE_BYTES,
            });
            assert.equal(bad.status, 400, "a renamed program was accepted");
        }
        return upload(base, "TEST_EMP1", 1001, {
            name: "the-tenth.pdf", type: "application/pdf", bytes: uniquePdf("tenth"),
        });
    });

    assert.equal(out.status, 201, `the tenth good file was refused: ${JSON.stringify(out.body)}`);
    assert.equal(out.body.attachments.length, 1);
});

test("a cancelled file does not take up one of the ten places", async () => {
    const out = await withServer(async (base) => {
        const made = [];
        for (let i = 0; i < 10; i += 1) {
            const one = await upload(base, "TEST_EMP1", 1001, {
                name: `note-${i}.pdf`, type: "application/pdf", bytes: uniquePdf(i),
            });
            made.push(one.body.attachments[0].attachment_id);
        }
        // Full. The eleventh is refused.
        const full = await upload(base, "TEST_EMP1", 1001, {
            name: "eleven.pdf", type: "application/pdf", bytes: uniquePdf("eleven"),
        });
        assert.equal(full.status, 400);

        // Take two off, the way the cross in the composer does.
        await as(base, "TEST_EMP1")("DELETE", `/attachments/${made[0]}`);
        await as(base, "TEST_EMP1")("DELETE", `/attachments/${made[1]}`);

        return upload(base, "TEST_EMP1", 1001, {
            name: "eleven.pdf", type: "application/pdf", bytes: uniquePdf("eleven"),
        });
    });
    assert.equal(out.status, 201, "a place freed by the cross was not given back");
});

test("the pending list is what the limit counts, so it can be reconciled", async () => {
    const out = await withServer(async (base) => {
        await upload(base, "TEST_EMP1", 1001, { name: "a.pdf", type: "application/pdf", bytes: uniquePdf("a") });
        await upload(base, "TEST_EMP1", 1001, { name: "b.pdf", type: "application/pdf", bytes: uniquePdf("b") });
        return as(base, "TEST_EMP1")("GET", "/conversations/1001/attachments/pending");
    });
    assert.equal(out.status, 200);
    assert.equal(out.body.attachments.length, 2);
    // And it is the person's own, not the room's.
    const theirs = await withServer(async (base) =>
        as(base, "TEST_EMP2")("GET", "/conversations/1001/attachments/pending"));
    assert.equal(theirs.status, 404, "somebody outside the team read a pending list");
});

// ── The same file twice ──────────────────────────────────────────────────

test("the same file attached twice is attached once", async () => {
    const out = await withServer(async (base) => {
        const first = await upload(base, "TEST_EMP1", 1001, {
            name: "Quarter report.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        const second = await upload(base, "TEST_EMP1", 1001, {
            name: "Quarter report.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        return { first, second };
    });

    assert.equal(out.first.status, 201);
    assert.equal(out.second.status, 201);
    assert.equal(
        out.second.body.attachments[0].attachment_id,
        out.first.body.attachments[0].attachment_id,
        "the same bytes were stored twice"
    );
    assert.equal(out.second.body.attachments[0].already_attached, true);

    // One row, and one file on the disk.
    const rows = ATTACHMENTS.filter(
        (a) => a.uploaded_by === "e:TEST_EMP1" && a.message_id === null && !a.deleted_time
    );
    assert.equal(rows.length, 1);
});

test("the same picture under two names is still the same picture", async () => {
    const photo = await photoWithLocation();
    const out = await withServer(async (base) => {
        const first = await upload(base, "TEST_EMP1", 1001, {
            name: "scan.jpg", type: "image/jpeg", bytes: photo,
        });
        const second = await upload(base, "TEST_EMP1", 1001, {
            name: "copy of scan.jpg", type: "image/jpeg", bytes: photo,
        });
        return { first, second };
    });
    assert.equal(out.second.body.attachments[0].attachment_id,
        out.first.body.attachments[0].attachment_id);
    assert.equal(out.second.body.attachments[0].already_attached, true);
});

test("two different files that happen to share a name are both kept", async () => {
    const out = await withServer(async (base) => {
        const first = await upload(base, "TEST_EMP1", 1001, {
            name: "report.pdf", type: "application/pdf", bytes: PDF_BYTES,
        });
        const second = await upload(base, "TEST_EMP1", 1001, {
            name: "report.pdf", type: "application/pdf", bytes: uniquePdf("different"),
        });
        return { first, second };
    });
    assert.notEqual(out.second.body.attachments[0].attachment_id,
        out.first.body.attachments[0].attachment_id);
    assert.ok(!out.second.body.attachments[0].already_attached);
});

// ── Saying why ───────────────────────────────────────────────────────────

test("a type that is not allowed says which type, and offers the list", async () => {
    const out = await withServer(async (base) =>
        upload(base, "TEST_EMP1", 1001, {
            name: "component.jsx", type: "text/plain", bytes: Buffer.from("export default () => null;\n"),
        })
    );
    assert.equal(out.status, 400);
    assert.equal(out.body.refused[0].reason, "This file type is not allowed (.jsx)");
    assert.equal(out.body.refused[0].not_allowed, true);
    // The list is sent, so the screen can show it behind a link rather
    // than printing ten words into the refusal itself.
    assert.ok(Array.isArray(out.body.allowed_types));
    assert.ok(out.body.allowed_types.includes("PDF"));
    assert.ok(out.body.allowed_types.includes("JPEG image"));
});

test("a .json file is refused the same way", async () => {
    const out = await withServer(async (base) =>
        upload(base, "TEST_EMP1", 1001, {
            name: "package.json", type: "application/json", bytes: Buffer.from('{"a":1}\n'),
        })
    );
    assert.equal(out.status, 400);
    assert.equal(out.body.refused[0].reason, "This file type is not allowed (.json)");
});

// ── When storage is not set up ───────────────────────────────────────────

test("development makes the folder; production refuses and says why", async () => {
    const wasDir = process.env.DCHAT_FILES_DIR;
    const wasEnv = process.env.NODE_ENV;
    const wanted = path.join(TEMP, "not-made-yet");

    try {
        // On a laptop, a folder that is not there yet is made.
        storage.resetRoot();
        storage.resetStatus();
        process.env.NODE_ENV = "development";
        process.env.DCHAT_FILES_DIR = wanted;
        const made = await storage.check();
        assert.equal(made.ready, true, made.reason);
        assert.equal(fs.existsSync(wanted), true);

        // On the server it is not, and the reason says what to do.
        await fsp.rm(wanted, { recursive: true, force: true });
        storage.resetRoot();
        storage.resetStatus();
        process.env.NODE_ENV = "production";
        const refused = await storage.check();
        assert.equal(refused.ready, false);
        assert.match(refused.reason, /does not exist/i);
        assert.match(refused.reason, /NOT created automatically in production/i);
        assert.equal(fs.existsSync(wanted), false, "production created the folder anyway");
    } finally {
        process.env.NODE_ENV = wasEnv;
        process.env.DCHAT_FILES_DIR = wasDir;
        storage.resetRoot();
        storage.resetStatus();
        await storage.check();
    }
});

test("an unset folder is a reason, not a crash", async () => {
    const was = process.env.DCHAT_FILES_DIR;
    try {
        storage.resetRoot();
        storage.resetStatus();
        delete process.env.DCHAT_FILES_DIR;
        const state = await storage.check();
        assert.equal(state.ready, false);
        assert.match(state.reason, /DCHAT_FILES_DIR is not set/);
    } finally {
        process.env.DCHAT_FILES_DIR = was;
        storage.resetRoot();
        storage.resetStatus();
        await storage.check();
    }
});

test("with storage unset, an upload says so plainly and logs the reason", async () => {
    const was = process.env.DCHAT_FILES_DIR;
    const errors = [];
    const realError = console.error;
    console.error = (...args) => errors.push(args.join(" "));

    try {
        storage.resetRoot();
        storage.resetStatus();
        delete process.env.DCHAT_FILES_DIR;

        const r = await withServer(async (base) =>
            upload(base, "TEST_EMP1", 1001, {
                name: "note.pdf", type: "application/pdf", bytes: PDF_BYTES,
            })
        );

        assert.equal(r.status, 503);
        assert.equal(r.body.message, "File sharing is not set up yet. Your message can still be sent as text.");
        assert.equal(r.body.storage_not_ready, true);

        // The person is told one sentence; the log is told the real reason.
        const line = errors.find((e) => /storage not ready/.test(e));
        assert.ok(line, "nothing was logged about why uploads are refused");
        assert.match(line, /DCHAT_FILES_DIR is not set/);
        // And no file name went into the log, which is the standing rule.
        assert.ok(!/note\.pdf/.test(errors.join(" ")), "a file name reached the log");
    } finally {
        console.error = realError;
        process.env.DCHAT_FILES_DIR = was;
        storage.resetRoot();
        storage.resetStatus();
        await storage.check();
    }
});

// ── The allowlist reader ─────────────────────────────────────────────────

test("a type the server has never been taught cannot be allowed by typing it", () => {
    const allowed = inspect.allowedFrom("pdf, exe, zip, svg, png, something");
    assert.deepEqual([...allowed].sort(), ["pdf", "png"]);
});

test("the allowlist reads the spellings a person would write", () => {
    assert.deepEqual([...inspect.allowedFrom("JPEG, .PDF")].sort(), ["jpg", "pdf"]);
});

// ── iPhone photos, PowerPoint and plain text ─────────────────────────────

// The first bytes of an iPhone photo: a length, the word ftyp, and the
// brand that says which flavour of the container this is. What follows in
// a real photograph is HEVC-coded image data, which cannot be made here,
// so these bytes prove the file is RECOGNISED as a photo; whether a real
// photograph decodes is a thing to check with a real photograph.
function heicHeader(brand = "heic") {
    const head = Buffer.alloc(32);
    head.writeUInt32BE(24, 0);
    head.write("ftyp", 4, "ascii");
    head.write(brand, 8, "ascii");
    head.write("mif1heic", 16, "ascii");
    return head;
}

test("an iPhone photo is recognised rather than called a forbidden type", async () => {
    SETTINGS.allowed_file_types = "pdf, png, jpg, heic";
    clearSettingCache();

    const out = await withServer((base) => upload(base, "TEST_EMP1", 1001, {
        name: "IMG_4821.HEIC", type: "image/heic", bytes: heicHeader(),
    }));

    assert.equal(out.status, 400);
    // NOT "this file type is not allowed". The server knows what it is; it
    // could not read this particular one, and says so in a way that tells
    // the person what to do instead.
    assert.match(out.body.refused[0].reason, /could not be read/i);
    assert.notEqual(out.body.refused[0].not_allowed, true);
});

test("a heic is refused outright when the admin has not allowed it", async () => {
    SETTINGS.allowed_file_types = "pdf, png, jpg";
    clearSettingCache();

    const out = await withServer((base) => upload(base, "TEST_EMP1", 1001, {
        name: "IMG_4821.HEIC", type: "image/heic", bytes: heicHeader(),
    }));

    assert.equal(out.status, 400);
    assert.equal(out.body.refused[0].reason, "This file type is not allowed (.heic)");
});

test("a heic becomes a jpg, by name and by type", () => {
    // The table, not the decoder: whatever comes out of the decode is
    // stored, named and served as a JPEG.
    assert.equal(inspect.FORMATS.heic.becomes, "jpg");
    assert.equal(inspect.safeName("IMG_4821.HEIC", "jpg"), "IMG_4821.HEIC.jpg");
    assert.equal(inspect.FORMATS.jpg.mimes[0], "image/jpeg");
});

test("heif and heic are the same word to the allowlist", () => {
    assert.deepEqual([...inspect.allowedFrom("heic")], ["heic"]);
    assert.deepEqual([...inspect.allowedFrom("HEIF")], ["heic"]);
});

test("a PowerPoint deck is accepted when allowed", async () => {
    SETTINGS.allowed_file_types = "pptx";
    clearSettingCache();

    const zip = Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.from("slides go here")]);
    const out = await withServer((base) => upload(base, "TEST_EMP1", 1001, {
        name: "quarter.pptx",
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        bytes: zip,
    }));

    assert.equal(out.status, 201);
    assert.equal(out.body.attachments.length, 1);
});

test("a plain text file is accepted when allowed, and a binary named .txt is not", async () => {
    SETTINGS.allowed_file_types = "txt";
    clearSettingCache();

    const { good, bad } = await withServer(async (base) => ({
        good: await upload(base, "TEST_EMP1", 1001, {
            name: "notes.txt", type: "text/plain", bytes: Buffer.from("just words\n"),
        }),
        bad: await upload(base, "TEST_EMP1", 1001, {
            name: "notes.txt", type: "text/plain", bytes: Buffer.from([0x4d, 0x5a, 0x00, 0x01]),
        }),
    }));
    assert.equal(good.status, 201);
    assert.equal(bad.status, 400);
    assert.match(bad.body.refused[0].reason, /not allowed/i);
});

test("the shipped default list is the one that was asked for, and no more", () => {
    const DEFAULTS = require("../../../src/backend_routes/utils/settings").DEFAULTS;
    assert.deepEqual(
        [...inspect.allowedFrom(DEFAULTS.allowed_file_types)].sort(),
        ["csv", "docx", "heic", "jpg", "pdf", "png", "pptx", "txt", "xlsx"]
    );
});

test("pictures that can carry script, and containers, stay out of the table", () => {
    for (const word of ["svg", "html", "htm", "js", "jsx", "zip", "rar", "7z", "exe", "bat"]) {
        assert.equal(inspect.formatNamed(word), null, `${word} must not be a known format`);
    }
});

// ── The Files screen ─────────────────────────────────────────────────────
//
// The page that lists everything shared in the chats somebody is in. What
// matters here is not the ordering or the paging, pleasant as those are to
// get right: it is which rows can possibly come back. A file in a team the
// viewer is not in must not be listed, counted, paged past or found by
// typing its name, and these tests are what says so.

let nextMessageId = 90000;

// Turn an uploaded file into a sent one, the way pressing Send does.
function sendIt(attachmentId, { conversationId, sender }) {
    const message_id = ++nextMessageId;
    MESSAGES.push({
        message_id,
        conversation_id: conversationId,
        sender_key: sender,
        body_text: "",
        kind: "file",
        created_time: nowStamp(),
        deleted_time: null,
    });
    const row = ATTACHMENTS.find((a) => Number(a.attachment_id) === Number(attachmentId));
    row.message_id = message_id;
    row.claimed_time = nowStamp();
    return message_id;
}

async function putFile(base, { name, type, bytes, emp = "TEST_EMP1", room = 1001 }) {
    const out = await upload(base, emp, room, { name, type, bytes });
    assert.equal(out.status, 201, `upload of ${name} failed: ${JSON.stringify(out.body)}`);
    const id = out.body.attachments[0].attachment_id;
    sendIt(id, { conversationId: room, sender: `e:${emp}` });
    return id;
}

const listFiles = (base, emp, query = "") =>
    fetch(`${base}/files${query}`, { headers: { cookie: cookieFor(emp) } })
        .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

test("the list holds the files sent in this person's chats, newest first", async () => {
    const out = await withServer(async (base) => {
        await putFile(base, { name: "one.pdf", type: "application/pdf", bytes: uniquePdf("l1") });
        await putFile(base, { name: "two.pdf", type: "application/pdf", bytes: uniquePdf("l2") });
        return listFiles(base, "TEST_EMP1");
    });

    assert.equal(out.status, 200);
    assert.deepEqual(out.body.files.map((f) => f.name), ["two.pdf", "one.pdf"]);

    const first = out.body.files[0];
    assert.equal(first.conversation_id, 1001);
    assert.equal(first.conversation_name, "alpha-general");
    assert.equal(first.sender.name, "TEST EmpOne");
    assert.ok(first.message_id > 0);
    // The key to the bytes is never in a list.
    assert.equal(first.storage_key, undefined);
});

test("another team's files are not in the list, not even as a count", async () => {
    const out = await withServer(async (base) => {
        await putFile(base, { name: "alpha-secret.pdf", type: "application/pdf", bytes: uniquePdf("w1") });
        return {
            mine: await listFiles(base, "TEST_EMP1"),
            theirs: await listFiles(base, "TEST_EMP2"),
        };
    });

    assert.ok(out.mine.body.files.some((f) => f.name === "alpha-secret.pdf"));
    assert.equal(out.theirs.body.files.length, 0);
    assert.equal(out.theirs.body.has_more, false);
});

test("asking for another team's conversation by id gives an empty list, not an error", async () => {
    const out = await withServer(async (base) => {
        await putFile(base, { name: "alpha-only.pdf", type: "application/pdf", bytes: uniquePdf("w2") });
        return listFiles(base, "TEST_EMP2", "?conversation_id=1001");
    });

    // THE SAME ANSWER AS A CHAT WITH NO FILES. A different answer here -
    // a 403, or "that chat is not yours" - would say that the chat exists.
    assert.equal(out.status, 200);
    assert.deepEqual(out.body.files, []);
});

test("a file still sitting in a composer is not on the Files screen", async () => {
    const out = await withServer(async (base) => {
        const up = await upload(base, "TEST_EMP1", 1001, {
            name: "draft.pdf", type: "application/pdf", bytes: uniquePdf("d1"),
        });
        assert.equal(up.status, 201);
        return listFiles(base, "TEST_EMP1");
    });

    assert.equal(out.body.files.some((f) => f.name === "draft.pdf"), false);
});

test("a file whose message was deleted leaves the list with it", async () => {
    const out = await withServer(async (base) => {
        const id = await putFile(base, { name: "regret.pdf", type: "application/pdf", bytes: uniquePdf("r1") });
        const row = ATTACHMENTS.find((a) => Number(a.attachment_id) === Number(id));
        MESSAGES.find((m) => Number(m.message_id) === Number(row.message_id)).deleted_time = nowStamp();
        return listFiles(base, "TEST_EMP1");
    });

    assert.equal(out.body.files.some((f) => f.name === "regret.pdf"), false);
});

test("the kind buttons split pictures from documents", async () => {
    const out = await withServer(async (base) => {
        const png = await sharp({
            create: { width: 3, height: 3, channels: 3, background: { r: 1, g: 2, b: 3 } },
        }).png().toBuffer();

        await putFile(base, { name: "sheet.pdf", type: "application/pdf", bytes: uniquePdf("k1") });
        await putFile(base, { name: "scan.png", type: "image/png", bytes: png });

        return {
            all: await listFiles(base, "TEST_EMP1"),
            images: await listFiles(base, "TEST_EMP1", "?type=images"),
            documents: await listFiles(base, "TEST_EMP1", "?type=documents"),
        };
    });

    assert.ok(out.all.body.files.length >= 2);
    assert.deepEqual(out.images.body.files.map((f) => f.name), ["scan.png"]);
    assert.ok(out.images.body.files[0].is_image);
    assert.ok(out.documents.body.files.every((f) => !f.is_image));
    assert.ok(out.documents.body.files.some((f) => f.name === "sheet.pdf"));
});

test("a name search matches every word, in any order", async () => {
    const out = await withServer(async (base) => {
        await putFile(base, { name: "Mercy quarterly report.pdf", type: "application/pdf", bytes: uniquePdf("n1") });
        await putFile(base, { name: "quarterly notes.pdf", type: "application/pdf", bytes: uniquePdf("n2") });

        return {
            both: await listFiles(base, "TEST_EMP1", "?q=report%20mercy"),
            one: await listFiles(base, "TEST_EMP1", "?q=quarterly"),
            none: await listFiles(base, "TEST_EMP1", "?q=pelican"),
        };
    });

    assert.deepEqual(out.both.body.files.map((f) => f.name), ["Mercy quarterly report.pdf"]);
    assert.equal(out.one.body.files.length, 2);
    assert.deepEqual(out.none.body.files, []);
});

test("a search for a wildcard character looks for that character", async () => {
    const out = await withServer(async (base) => {
        await putFile(base, { name: "100% done.pdf", type: "application/pdf", bytes: uniquePdf("p1") });
        await putFile(base, { name: "plain.pdf", type: "application/pdf", bytes: uniquePdf("p2") });
        return listFiles(base, "TEST_EMP1", `?q=${encodeURIComponent("100%")}`);
    });

    // If the % were passed through to LIKE it would mean "anything" and
    // both files would match.
    assert.deepEqual(out.body.files.map((f) => f.name), ["100% done.pdf"]);
});

test("a page says there is more, and the cursor walks past it without repeating", async () => {
    const out = await withServer(async (base) => {
        for (let i = 0; i < 3; i += 1) {
            await putFile(base, { name: `page-${i}.pdf`, type: "application/pdf", bytes: uniquePdf(`pg${i}`) });
        }
        const first = await listFiles(base, "TEST_EMP1", "?limit=2");
        const second = await listFiles(base, "TEST_EMP1", `?limit=2&before=${first.body.next_before}`);
        return { first, second };
    });

    assert.equal(out.first.body.files.length, 2);
    assert.equal(out.first.body.has_more, true);

    const seen = new Set(out.first.body.files.map((f) => f.attachment_id));
    assert.ok(out.second.body.files.length >= 1);
    assert.ok(out.second.body.files.every((f) => !seen.has(f.attachment_id)));
});

test("the list is for people who are signed in", async () => {
    const out = await withServer(async (base) =>
        fetch(`${base}/files`).then((r) => r.status)
    );
    assert.equal(out, 401);
});

test("a one to one chat is named after the other person, not 'Direct message'", async () => {
    const out = await withServer(async (base) => {
        await putFile(base, {
            name: "between us.pdf", type: "application/pdf", bytes: uniquePdf("dm1"), room: 1501,
        });
        return listFiles(base, "TEST_EMP1", "?q=between");
    });

    assert.equal(out.body.files.length, 1);
    // Without this the screen says "Direct message" on every one to one
    // chat, and a file says nothing about where it came from.
    assert.equal(out.body.files[0].conversation_name, "TEST EmpTwo");
});
