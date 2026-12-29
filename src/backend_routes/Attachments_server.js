// ============================================================================
//  ATTACHMENTS. Uploading a file, asking for a link to one, and downloading.
//
//  TWO ROUTERS, mounted the way the messages routes are:
//    byConversation  /api/v1/conversations/:id/attachments   upload, list mine
//    byId            /api/v1/attachments/:id                 link, cancel
//                    /api/v1/attachments/download/:token     the bytes
//
//  UPLOAD HAPPENS BEFORE SEND, ON PURPOSE. A person picks three files and
//  carries on typing; the files go up at once with a progress bar and a
//  cancel, and nothing appears in the conversation until Send. So an
//  uploaded file is a row with no message, owned by the person who uploaded
//  it, in the conversation they uploaded it for. Handover 015 is what makes
//  that row possible and its comment explains the three states.
//
//  THE PERMISSION CHECK IS THE CONVERSATION, EVERY TIME, FROM THE DATABASE.
//  Upload checks it. Minting a link checks it again. The link then lasts
//  five minutes. There is no path in this file from an attachment id to any
//  bytes that does not pass through utils/conversations.loadConversation,
//  which is the same door the conversation itself uses, and which answers
//  "not found" rather than "not allowed" for anything outside somebody's
//  teams.
//
//  TWO SETTINGS START BEING READ HERE and both come out of NOT_YET_IN_FORCE
//  in this same change, which is the contract in utils/settings.js:
//  max_file_mb and allowed_file_types.
//
//  NO FILE NAME IS EVER LOGGED. CLAUDE.md puts file names beside message
//  text, because in this business a file name carries a client, a condition
//  or a person. Errors here log a code and an id and nothing else.
// ============================================================================

const crypto = require("crypto");
const express = require("express");
const multer = require("multer");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const { getSetting } = require("./utils/settings");
const conv = require("./utils/conversations");
const storage = require("../../server/files/storage");
const inspect = require("../../server/files/inspect");
const links = require("../../server/files/links");
const bus = require("../../server/realtime/bus");
const { namerFor } = require("./utils/people");
const msg = require("./utils/messages");

const getDb = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        getDb().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const NOT_FOUND = "File not found.";

// The hard ceilings multer enforces while reading the request, before any
// of it is in memory. The real limits are the settings, checked below;
// these are the numbers that stop somebody streaming a gigabyte at the
// server to find out what the settings are. Deliberately above any sane
// setting value, and NOT the limits a person is told about.
const ABSOLUTE_MAX_BYTES = 64 * 1024 * 1024;
const ABSOLUTE_MAX_FILES = 50;

// In memory, not on disk. The bytes have to be inspected and, for an image,
// re-encoded before anything is written, so a disk temporary file would be
// an unexamined file on the server's disk with a name multer chose. Bounded
// by the limit above.
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: ABSOLUTE_MAX_BYTES, files: ABSOLUTE_MAX_FILES, fields: 4 },
});

// Uploading is heavier than anything else a person does here. Forty a
// minute is four messages of ten files, which nobody types, and well
// under what a script would want.
//
// The number is overridable so a test suite, which is one address making
// sixty uploads in two seconds, can exercise the routes rather than the
// limiter. It is NOT switched off in tests: a limit of forty and a limit
// of four thousand run the same code.
const uploadLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: Number(process.env.DCHAT_UPLOAD_LIMIT_PER_MIN) || 40,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many uploads. Give it a moment." },
});

const linkLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many downloads. Give it a moment." },
});

const byConversation = express.Router({ mergeParams: true });
const byId = express.Router();

byConversation.use(verifyJWT);
byId.use(verifyJWT);

// ── Shaping ──────────────────────────────────────────────────────────────
// What the browser is told about an attachment. The storage key is not in
// it and never will be.
function present(row) {
    return {
        attachment_id: Number(row.attachment_id),
        message_id: row.message_id === null || row.message_id === undefined
            ? null : Number(row.message_id),
        name: row.original_name,
        mime_type: row.mime_type,
        size_bytes: Number(row.size_bytes),
        width_px: row.width_px === null ? null : Number(row.width_px),
        height_px: row.height_px === null ? null : Number(row.height_px),
        duration_ms: row.duration_ms === null ? null : Number(row.duration_ms),
        is_image: String(row.mime_type || "").startsWith("image/"),
        // A RECORDING, NOT A FILE. Read from the column rather than guessed
        // from the mime type: an .m4a somebody attached on purpose is a
        // file and must not turn into a player.
        is_voice: Boolean(row.is_voice),
        waveform: row.waveform || "",
        // Said out loud rather than implied. The scanner is off until the
        // server has the memory for one, so every row says "skipped" and
        // means it.
        scan_status: row.scan_status,
        created_time: row.created_time,
    };
}

// The two settings, read fresh (the settings helper caches for ten seconds).
async function limitsNow() {
    const mb = Number(await getSetting("max_file_mb")) || 25;
    const count = Number(await getSetting("max_files_per_message")) || 10;
    const allowed = inspect.allowedFrom(await getSetting("allowed_file_types"));
    return {
        maxBytes: Math.max(1, mb) * 1024 * 1024,
        mb,
        maxFiles: Math.min(Math.max(1, Math.floor(count)), ABSOLUTE_MAX_FILES),
        allowed,
    };
}

// The sentence somebody sees when they pick one too many. Written once, so
// the upload route and the send route cannot disagree about the number.
const tooManyFiles = (n) => `Up to ${n} ${n === 1 ? "file" : "files"} per message.`;

// ── VOICE NOTES ──────────────────────────────────────────────────────────
//
// A voice note is an attachment and goes up the same way: uploaded first,
// sent with a message afterwards, through the same claim. Only four things
// differ, and all four are here.
//
//   ONE AT A TIME. A message carries one recording. Somebody with two
//   things to say records twice.
//
//   ITS OWN TYPES. inspect.VOICE_KINDS, never the admin's file types list:
//   these are browser recording containers and an admin allowing "webm"
//   for files must not be allowing video uploads.
//
//   ITS OWN LIMITS, from sir's screen: five minutes and 10 MB. The file
//   setting is 25 MB and the smaller one wins for a recording, which is
//   what the message says when it is hit.
//
//   A DURATION AND A WAVEFORM, measured in the browser while recording.
//   Reading them on the server would mean decoding every note.
//
// THE DURATION IS NOT TRUSTED, it is capped. A browser that claimed four
// hours gets five minutes written down, and the audio itself is already
// bounded by the byte limit.
const VOICE_MAX_MS = 5 * 60 * 1000;
const VOICE_MAX_BYTES = 10 * 1024 * 1024;

// One digit per bar, and at most sixty bars. Anything else in the string is
// dropped rather than refused: the bars are decoration and a note with a
// strange waveform still plays.
function cleanWave(raw) {
    const digits = String(raw || "").replace(/[^0-9]/g, "");
    return digits.slice(0, 60);
}

byConversation.post("/voice", uploadLimiter, upload.single("voice"), async (req, res) => {
    try {
        const conversation = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!conversation) return res.status(404).json({ message: "Conversation not found." });

        const rights = conv.can(conversation, req.actor);
        if (!rights.post) {
            return res.status(403).json({
                message: conversation.archived_time
                    ? "This conversation is archived."
                    : "You cannot post here. Join the channel first.",
            });
        }

        const file = req.file;
        if (!file || !file.buffer || !file.buffer.length) {
            return res.status(400).json({ message: "That recording did not arrive. Try again." });
        }

        const store = await storage.ensure();
        if (!store.ready) {
            console.error(`voice note refused, storage not ready: ${store.reason}`);
            return res.status(503).json({
                message: "Voice notes are not set up yet. Your message can still be sent as text.",
            });
        }

        const asked = Math.floor(Number(req.body.duration_ms) || 0);
        if (asked <= 0) {
            return res.status(400).json({ message: "That recording is empty." });
        }
        const duration = Math.min(asked, VOICE_MAX_MS);

        const verdict = await inspect.examine({
            buffer: file.buffer,
            name: file.originalname || "voice-note.webm",
            declaredType: file.mimetype,
            allowed: inspect.VOICE_KINDS,
            maxBytes: VOICE_MAX_BYTES,
        });
        if (!verdict.ok) {
            return res.status(400).json({
                message: verdict.not_allowed
                    ? "That recording is not in a format dChat can play."
                    : verdict.reason,
            });
        }

        const me = conv.memberKeyOf(req.actor);
        const checksum = crypto
            .createHash("sha256").update(verdict.bytes).digest("hex");
        const put = await storage.put(verdict.bytes);

        const made = await q(
            `INSERT INTO message_attachment
                  (message_id, conversation_id, uploaded_by, storage_key, original_name,
                   mime_type, size_bytes, checksum_sha256, duration_ms, is_voice,
                   waveform, scan_status)
             VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'skipped')`,
            [
                conversation.conversation_id, me, put.storage_key,
                inspect.safeName(file.originalname || `voice-note.${verdict.kind}`, verdict.kind),
                verdict.mime, put.size_bytes, checksum, duration,
                cleanWave(req.body.waveform),
            ]
        );

        const row = await q(
            `SELECT * FROM message_attachment WHERE attachment_id = ?`,
            [made.insertId]
        );

        // The id and the length. Never the room, never the person.
        console.log(`voice note ${made.insertId} stored, ${Math.round(duration / 1000)}s`);
        return res.status(201).json({ attachment: row[0] ? present(row[0]) : null });
    } catch (e) {
        if (e && e.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({
                message: "That recording is larger than the 10 MB limit. Record a shorter one.",
            });
        }
        console.error("voice note upload failed:", e.code || e.message);
        return res.status(503).json({ message: "Could not send that recording. Try again shortly." });
    }
});

// ── POST /api/v1/conversations/:id/attachments ───────────────────────────
// One or more files, multipart, field name "files".
//
// EVERY FILE IS JUDGED ON ITS OWN. One bad file in a batch of three does not
// refuse the other two: they are stored, and the answer names the one that
// was refused and why. Anything else makes a person re-pick three files
// because the fourth was a zip.
byConversation.post("/", uploadLimiter, upload.array("files", ABSOLUTE_MAX_FILES), async (req, res) => {
    try {
        const conversation = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!conversation) return res.status(404).json({ message: "Conversation not found." });

        const rights = conv.can(conversation, req.actor);
        if (!rights.post) {
            return res.status(403).json({
                message: conversation.archived_time
                    ? "This conversation is archived."
                    : "You cannot post here. Join the channel first.",
            });
        }

        const files = Array.isArray(req.files) ? req.files : [];
        if (!files.length) return res.status(400).json({ message: "Pick a file first." });

        // STORAGE NOT BEING SET UP IS NOT THE SENDER'S PROBLEM TO READ. The
        // person gets one plain sentence; the log gets the path, the reason
        // and what to do about it, because that sentence is for whoever
        // runs the server and the person sending a file cannot act on it.
        const store = await storage.ensure();
        if (!store.ready) {
            console.error(`attachment upload refused, storage not ready: ${store.reason}`);
            return res.status(503).json({
                message: "File sharing is not set up yet. Your message can still be sent as text.",
                storage_not_ready: true,
            });
        }

        const me = conv.memberKeyOf(req.actor);
        const { maxBytes, maxFiles, mb, allowed } = await limitsNow();

        // COUNTED AGAINST WHAT IS ALREADY WAITING, not against this batch.
        // Somebody who picks six files and then six more has picked
        // twelve, and the limit is about the message, not about how many
        // times they pressed the paperclip.
        const waiting = await q(
            `SELECT COUNT(*) AS n FROM message_attachment
              WHERE conversation_id = ? AND uploaded_by = ?
                AND message_id IS NULL AND claimed_time IS NULL AND deleted_time IS NULL`,
            [conversation.conversation_id, me]
        );
        const already = Number(waiting[0] ? waiting[0].n : 0);
        if (already + files.length > maxFiles) {
            return res.status(400).json({
                message: tooManyFiles(maxFiles),
                attachments: [],
                refused: files.map((f) => ({
                    name: String(f.originalname || "").slice(0, 180),
                    reason: tooManyFiles(maxFiles),
                })),
                max_file_mb: mb,
                max_files_per_message: maxFiles,
                allowed_types: inspect.allowedLabels(allowed),
            });
        }

        const stored = [];
        const refused = [];

        for (const file of files) {
            const verdict = await inspect.examine({
                buffer: file.buffer,
                name: file.originalname,
                declaredType: file.mimetype,
                allowed,
                maxBytes,
            });

            if (!verdict.ok) {
                // The name comes back to the person who just sent it, which
                // is not a log and not an email. It is how they know which
                // of their three files was refused.
                refused.push({
                    name: String(file.originalname || "").slice(0, 180),
                    reason: verdict.reason,
                    // The screen shows "See allowed types" beside this one
                    // and not beside "that file is too big".
                    not_allowed: Boolean(verdict.not_allowed),
                });
                continue;
            }

            const checksum = crypto
                .createHash("sha256").update(verdict.bytes).digest("hex");

            // THE SAME FILE TWICE IS ONE FILE. Somebody who picks a file,
            // picks it again, or drags a folder that holds it twice, has
            // attached it once. Matched on the checksum of the bytes we
            // are about to store, which catches the same picture saved
            // under two names as well as the same name picked twice.
            //
            // The existing row is returned rather than refused, so the
            // composer can say "Already attached" and point at the chip
            // that is already there.
            const twin = await q(
                `SELECT * FROM message_attachment
                  WHERE conversation_id = ? AND uploaded_by = ?
                    AND checksum_sha256 = ?
                    AND message_id IS NULL AND claimed_time IS NULL AND deleted_time IS NULL
                  LIMIT 1`,
                [conversation.conversation_id, me, checksum]
            );
            if (twin[0]) {
                stored.push({ ...present(twin[0]), already_attached: true });
                continue;
            }

            const put = await storage.put(verdict.bytes);

            const made = await q(
                `INSERT INTO message_attachment
                      (message_id, conversation_id, uploaded_by, storage_key, original_name,
                       mime_type, size_bytes, checksum_sha256, width_px, height_px, scan_status)
                 VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'skipped')`,
                [
                    conversation.conversation_id, me, put.storage_key,
                    inspect.safeName(file.originalname, verdict.kind),
                    verdict.mime, put.size_bytes, checksum,
                    verdict.width_px, verdict.height_px,
                ]
            );

            const row = await q(
                `SELECT * FROM message_attachment WHERE attachment_id = ?`,
                [made.insertId]
            );
            if (row[0]) stored.push(present(row[0]));
        }

        res.status(stored.length ? 201 : 400).json({
            attachments: stored,
            refused,
            // So the screen can say the limits rather than guess them,
            // and can show what IS allowed when something is not.
            max_file_mb: mb,
            max_files_per_message: maxFiles,
            allowed_types: inspect.allowedLabels(allowed),
        });
    } catch (e) {
        if (e && e.code === "LIMIT_FILE_SIZE") {
            const { mb } = await limitsNow().catch(() => ({ mb: 25 }));
            return res.status(413).json({ message: `That file is larger than the ${mb} MB limit.` });
        }
        console.error("attachment upload failed:", e.code || e.message);
        res.status(503).json({ message: "Could not upload that. Try again shortly." });
    }
});

// ── GET /api/v1/conversations/:id/attachments/pending ────────────────────
// What this person has uploaded here and not yet sent. Read on returning to
// a conversation, so files survive a reload rather than being lost with the
// tab that uploaded them.
byConversation.get("/pending", async (req, res) => {
    try {
        const conversation = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!conversation) return res.status(404).json({ message: "Conversation not found." });

        const rows = await q(
            `SELECT * FROM message_attachment
              WHERE conversation_id = ? AND uploaded_by = ?
                AND message_id IS NULL AND claimed_time IS NULL AND deleted_time IS NULL
              ORDER BY attachment_id ASC
              LIMIT ?`,
            [conversation.conversation_id, conv.memberKeyOf(req.actor), ABSOLUTE_MAX_FILES]
        );
        res.json({ attachments: rows.map(present) });
    } catch (e) {
        console.error("pending attachments failed:", e.code || e.message);
        res.status(503).json({ message: "Could not read that. Try again shortly." });
    }
});

// ── Finding one attachment, through the conversation door ────────────────
// Returns the row only if this person may read the conversation it is in.
// Everything else, including an id that does not exist and an id in another
// team, is the same answer: not found.
async function reachable(attachmentId, req) {
    const id = Number(attachmentId);
    if (!Number.isInteger(id) || id <= 0) return null;

    const rows = await q(
        `SELECT a.*, m.conversation_id AS message_conversation_id
           FROM message_attachment a
           LEFT JOIN message m ON m.message_id = a.message_id
          WHERE a.attachment_id = ? AND a.deleted_time IS NULL
          LIMIT 1`,
        [id]
    );
    const row = rows[0];
    if (!row) return null;

    // An unsent file belongs to the person who uploaded it and to nobody
    // else, not even the other people in the conversation. It is not in the
    // conversation yet; it is in a composer.
    if (row.message_id === null) {
        if (row.uploaded_by !== conv.memberKeyOf(req.actor)) return null;
    }

    // The conversation the file is really in: the message's, once it has
    // one, because that is the row that cannot be edited from a composer.
    const conversationId = row.message_id === null
        ? row.conversation_id
        : row.message_conversation_id;

    const conversation = await conv.loadConversation(conversationId, req.actor, req.teams);
    if (!conversation) return null;

    // A deleted message takes its files with it. The tombstone stays, the
    // attachment does not open.
    if (row.message_id !== null) {
        const deleted = await q(
            `SELECT deleted_time FROM message WHERE message_id = ? LIMIT 1`,
            [row.message_id]
        );
        if (deleted[0] && deleted[0].deleted_time) return null;
    }

    return { row, conversation };
}

// ── GET /api/v1/attachments/:id/link ─────────────────────────────────────
// The permission check, and then a link good for five minutes.
byId.get("/:id/link", linkLimiter, async (req, res) => {
    try {
        const found = await reachable(req.params.id, req);
        if (!found) return res.status(404).json({ message: NOT_FOUND });

        const inline = String(req.query.inline || "") === "1"
            && String(found.row.mime_type || "").startsWith("image/");

        const token = links.mint({
            attachmentId: Number(found.row.attachment_id),
            memberKey: conv.memberKeyOf(req.actor),
            inline,
        });

        res.json({
            url: `/api/v1/attachments/download/${token}`,
            expires_in: links.TTL_SECONDS,
            attachment: present(found.row),
        });
    } catch (e) {
        console.error("attachment link failed:", e.code || e.message);
        res.status(503).json({ message: "Could not open that. Try again shortly." });
    }
});

// ── GET /api/v1/attachments/download/:token ──────────────────────────────
// THE SESSION IS STILL REQUIRED. The signed link is not a second way in: it
// is a short-lived capability that only works for the person it was minted
// for, in their own session. So a link pasted into a chat, a ticket or a log
// gives the next reader nothing at all.
byId.get("/download/:token", linkLimiter, async (req, res) => {
    try {
        const claims = links.read(req.params.token);
        if (!claims) return res.status(404).json({ message: NOT_FOUND });

        if (claims.member_key !== conv.memberKeyOf(req.actor)) {
            return res.status(404).json({ message: NOT_FOUND });
        }

        // Checked again, against the live row, because five minutes is long
        // enough for somebody to be taken out of a conversation.
        const found = await reachable(claims.attachment_id, req);
        if (!found) return res.status(404).json({ message: NOT_FOUND });

        const { row } = found;
        if (!(await storage.exists(row.storage_key))) {
            console.error("attachment bytes missing for id", Number(row.attachment_id));
            return res.status(404).json({ message: NOT_FOUND });
        }

        // The name goes in the header twice: once plainly for old clients,
        // once UTF-8 encoded for everything else. Quotes and backslashes are
        // taken out of the plain copy so the header cannot be broken out of.
        const name = String(row.original_name || "file");
        const plain = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");

        res.setHeader("Content-Type", row.mime_type || "application/octet-stream");
        res.setHeader("Content-Length", String(row.size_bytes));
        res.setHeader(
            "Content-Disposition",
            `${claims.inline ? "inline" : "attachment"}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`
        );
        // Nothing here is a document the browser should run, and this header
        // is what stops it deciding otherwise about a file it half
        // recognises.
        res.setHeader("X-Content-Type-Options", "nosniff");
        // Private, and no longer than the link itself lives.
        res.setHeader("Cache-Control", `private, max-age=${links.TTL_SECONDS}, no-transform`);

        const stream = storage.openStream(row.storage_key);
        stream.on("error", (err) => {
            console.error("attachment read failed:", err.code || "error");
            if (!res.headersSent) res.status(503).end();
            else res.destroy();
        });
        stream.pipe(res);
    } catch (e) {
        console.error("attachment download failed:", e.code || e.message);
        res.status(503).json({ message: "Could not download that. Try again shortly." });
    }
});

// ── DELETE /api/v1/attachments/:id ───────────────────────────────────────
// Cancelling a file that has not been sent. Anything a person can create
// they can remove, and an upload they changed their mind about is the
// plainest case of that.
//
// A SENT ATTACHMENT IS NOT REMOVED HERE. It belongs to a message, and
// removing it is deleting the message, which is a different route with its
// own rules.
byId.delete("/:id", async (req, res) => {
    try {
        const found = await reachable(req.params.id, req);
        if (!found) return res.status(404).json({ message: NOT_FOUND });

        const { row } = found;
        if (row.message_id !== null) {
            return res.status(409).json({
                message: "That file has been sent. Delete the message instead.",
            });
        }
        if (row.uploaded_by !== conv.memberKeyOf(req.actor)) {
            return res.status(404).json({ message: NOT_FOUND });
        }

        await q(
            `UPDATE message_attachment SET deleted_time = NOW(3) WHERE attachment_id = ?`,
            [row.attachment_id]
        );
        await storage.remove(row.storage_key).catch(() => {});

        res.json({ removed: Number(row.attachment_id) });
    } catch (e) {
        console.error("attachment cancel failed:", e.code || e.message);
        res.status(503).json({ message: "Could not cancel that. Try again shortly." });
    }
});

// ── POST /api/v1/attachments/:id/played ──────────────────────────────────
//
// PLAYED IS NOT SEEN, which is sir's own line on F1 page 14: seen means the
// message was on the screen, played means somebody listened. So it is its
// own tick, its own table and its own moment, and nothing about reading a
// conversation writes one.
//
// IT GOES THROUGH THE SAME DOOR as the bytes do. A person who may not read
// the conversation gets "File not found", not "not allowed", exactly as
// every other route in this file answers.
//
// SENT ONCE, IN THE DATABASE. INSERT IGNORE against the unique key, rather
// than read-then-write: two taps a second apart would both get past a read.
// A second play is not a second tick and does not move the moment - the
// tick says "has listened", not "last listened".
byId.post("/:id/played", async (req, res) => {
    try {
        const found = await reachable(req.params.id, req);
        if (!found) return res.status(404).json({ message: NOT_FOUND });

        const { row } = found;
        if (!row.is_voice) {
            return res.status(400).json({ message: "That is not a voice note." });
        }

        const me = conv.memberKeyOf(req.actor);

        // YOUR OWN NOTE IS NOT PLAYED BY YOU. Listening back to what you
        // just recorded is not a receipt, and "Played by 1" the moment you
        // check your own note would be the feature lying.
        if (row.uploaded_by !== me) {
            await q(
                `INSERT IGNORE INTO attachment_play (attachment_id, member_key)
                 VALUES (?, ?)`,
                [row.attachment_id, me]
            );
        }

        const played = await playedOn([row.attachment_id], me);
        const mine = played.get(Number(row.attachment_id)) || { names: [], count: 0, me: false };

        // Everybody who may read the message sees the tick move, with no
        // reload. The payload carries names the audience may already see
        // on every message in the room.
        try {
            // THE AUDIENCE IS THE MESSAGE'S OWN, worked out the same way
            // every message event's is. A played tick must never reach
            // somebody who could not read the note it is about.
            const audience = await msg.audienceOf(row.conversation_id);
            bus.toMembers(audience, "attachment:played", {
                attachment_id: Number(row.attachment_id),
                message_id: row.message_id === null ? null : Number(row.message_id),
                conversation_id: Number(row.conversation_id),
                played: mine,
            });
        } catch (e) {
            console.error("played tick: could not reach the socket:", e.message);
        }

        return res.json({ played: mine });
    } catch (e) {
        console.error("played tick failed:", e.code || e.message);
        return res.status(503).json({ message: "Could not record that. Try again shortly." });
    }
});

// Who has played each of these notes. One query for a whole page of
// messages, because a list that asked per bubble would ask forty times.
// Returns names, a count and whether the asker is among them.
async function playedOn(attachmentIds, meKey) {
    const out = new Map();
    const ids = [...new Set(attachmentIds.map(Number).filter(Boolean))];
    if (!ids.length) return out;

    const rows = await q(
        `SELECT attachment_id, member_key FROM attachment_play
          WHERE attachment_id IN (?)
          ORDER BY played_time`,
        [ids]
    );
    if (!rows.length) return out;

    const nameOf = await namerFor(rows.map((r) => r.member_key));
    for (const r of rows) {
        const id = Number(r.attachment_id);
        if (!out.has(id)) out.set(id, { names: [], count: 0, me: false });
        const one = out.get(id);
        one.count += 1;
        if (r.member_key === meKey) one.me = true;
        else one.names.push(nameOf(r.member_key));
    }
    return out;
}

module.exports = {
    byConversation, byId, present, limitsNow, tooManyFiles, playedOn,
    ABSOLUTE_MAX_FILES, VOICE_MAX_MS, VOICE_MAX_BYTES,
};
