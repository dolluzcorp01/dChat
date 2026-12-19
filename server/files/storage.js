// ============================================================================
//  STORAGE. Where the bytes of an attachment actually live.
//
//  ONE ADAPTER, TWO BACKENDS, ONE OF THEM NOT WRITTEN YET. Today the bytes
//  go to a private folder on the server. Later they go to DigitalOcean
//  Spaces. Everything above this file asks for put, open, size and remove
//  and is told nothing about which it got, so the move is this file and
//  nothing else.
//
//  THE FOLDER IS OUTSIDE THE PROJECT, and the app refuses to start if it is
//  not. A folder inside the repository is one `git add -A` away from a
//  client's file being committed to a public repository, and one static
//  middleware away from being served to anybody who guesses a name. Neither
//  is a mistake worth leaving available: DCHAT_FILES_DIR must be an
//  absolute path that is not inside this project.
//
//  A STORAGE KEY IS NOT A URL AND NEVER BECOMES ONE. It is built here from
//  random bytes, it is never taken from anything a person typed, and it is
//  never handed to a browser. A reader gets a signed link, minted after a
//  permission check, from server/files/links.js. So a key that leaked opens
//  nothing: there is no route that takes one.
//
//  THE KEY CARRIES NO MEANING. Not the file name, not the extension, not
//  the conversation, not the person. A directory listing of this folder
//  tells somebody who got it how many files there are and nothing else.
//  Two characters of the key are used as a subfolder so one directory does
//  not end up with a hundred thousand entries in it.
// ============================================================================

const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

// Set once, at first use, so a test can point it somewhere else by setting
// the variable before it loads the first route.
let rootCache = null;

function root() {
    if (rootCache) return rootCache;

    const given = String(process.env.DCHAT_FILES_DIR || "").trim();
    if (!given) {
        throw new Error(
            "DCHAT_FILES_DIR is not set. Attachments need a private folder outside the project; see .env.example."
        );
    }

    const dir = path.resolve(given);
    if (!path.isAbsolute(dir)) {
        throw new Error("DCHAT_FILES_DIR must be an absolute path.");
    }

    // Inside the project is refused, including the project itself. Compared
    // with path.relative rather than startsWith, so a sibling folder whose
    // name begins with the project's name is not caught by mistake.
    const project = path.resolve(__dirname, "..", "..");
    const rel = path.relative(project, dir);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
        throw new Error(
            "DCHAT_FILES_DIR is inside the project folder. Put it somewhere else: this repository is public."
        );
    }

    rootCache = dir;
    return rootCache;
}

// For tests, which point the folder at a temporary directory per run.
function resetRoot() {
    rootCache = null;
}

// 32 random bytes as hex, split "ab/cdef...". No name, no extension, no id.
function newKey() {
    const raw = crypto.randomBytes(32).toString("hex");
    return `${raw.slice(0, 2)}/${raw.slice(2)}`;
}

// A key that came back from the database is still checked before it is
// turned into a path. The database is not an attacker, but a bug that wrote
// "../../etc/passwd" into the column should fail here rather than read it.
const KEY_SHAPE = /^[0-9a-f]{2}\/[0-9a-f]{62}$/;

function pathFor(key) {
    if (!KEY_SHAPE.test(String(key || ""))) {
        throw new Error("Bad storage key.");
    }
    return path.join(root(), key);
}

// ── Writing ──────────────────────────────────────────────────────────────
// Written to a temporary name in the same folder and then renamed, so a
// crash halfway through leaves a stray temporary file rather than a
// half-written attachment that the database believes is whole.
//
// 0o600: the account the app runs as, and nobody else on the machine.
async function put(buffer) {
    const key = newKey();
    const full = pathFor(key);
    await fsp.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });

    const temp = `${full}.${crypto.randomBytes(6).toString("hex")}.part`;
    await fsp.writeFile(temp, buffer, { mode: 0o600 });
    await fsp.rename(temp, full);

    return { storage_key: key, size_bytes: buffer.length };
}

// ── Reading ──────────────────────────────────────────────────────────────
// A stream, not a buffer. A twenty-five megabyte file read into memory for
// every download is how a server with little RAM falls over, and this one
// has little RAM until the upgrade.
function openStream(key) {
    return fs.createReadStream(pathFor(key));
}

async function sizeOf(key) {
    const stat = await fsp.stat(pathFor(key));
    return stat.size;
}

async function exists(key) {
    try {
        await fsp.access(pathFor(key));
        return true;
    } catch {
        return false;
    }
}

// ── Deleting ─────────────────────────────────────────────────────────────
// A file that is already gone is a success, not an error: the caller wanted
// it gone and it is gone. Anything else makes the sweeper stop on its first
// half-finished delete and never reach the rest.
async function remove(key) {
    try {
        await fsp.unlink(pathFor(key));
        return true;
    } catch (e) {
        if (e && e.code === "ENOENT") return true;
        throw e;
    }
}

// ── Is storage usable, and if not, exactly why ───────────────────────────
//
// CHECKED AT START-UP, AND REMEMBERED. A missing or unwritable folder is a
// line in the console while somebody is looking at it, not a 503 for the
// first person who tries to send a file. The answer is kept so every
// upload route can ask it without touching the disk, and so the person on
// the screen gets one plain sentence while the log gets the real reason.
//
// DEVELOPMENT CREATES THE FOLDER, PRODUCTION DOES NOT. On a laptop, a
// folder that does not exist yet is an empty folder waiting to be made,
// and making somebody create it by hand is a step that teaches nothing.
// On the server it is the opposite: a path that does not exist usually
// means a disk that did not mount, and creating a folder on the root
// volume would quietly put client files somewhere that is not backed up
// and will fill up. So production says what is wrong and refuses.
let state = { ready: false, dir: null, reason: "Storage has not been checked yet." };
let checkedAt = 0;

function status() {
    return { ...state };
}

// For tests, which point the folder somewhere else between cases.
function resetStatus() {
    state = { ready: false, dir: null, reason: "Storage has not been checked yet." };
    checkedAt = 0;
}

// WHAT A ROUTE ASKS, rather than status() or check(). Once storage is
// ready the answer is a field read. While it is not, it is re-checked at
// most twice a minute, because a folder that was missing at boot may have
// been created since and nobody should have to restart dChat to make a
// folder work. The throttle lives here, beside the state it guards, so
// resetting one resets the other.
const RECHECK_MS = 30 * 1000;

async function ensure() {
    if (state.ready) return status();
    if (checkedAt && Date.now() - checkedAt < RECHECK_MS) return status();
    return check();
}

async function check() {
    checkedAt = Date.now();
    const isProd = String(process.env.NODE_ENV || "") === "production";

    let dir;
    try {
        dir = root();
    } catch (e) {
        state = { ready: false, dir: null, reason: e.message };
        return state;
    }

    let there = false;
    try {
        const stat = await fsp.stat(dir);
        if (!stat.isDirectory()) {
            state = { ready: false, dir, reason: `${dir} exists but is a file, not a folder.` };
            return state;
        }
        there = true;
    } catch (e) {
        if (e.code !== "ENOENT") {
            state = { ready: false, dir, reason: `${dir} could not be read (${e.code}).` };
            return state;
        }
    }

    if (!there) {
        if (isProd) {
            state = {
                ready: false,
                dir,
                reason: `${dir} does not exist. Create it, give it to the account this app runs as, and chmod 700. It is NOT created automatically in production, because a path that is missing on a server usually means a disk that did not mount.`,
            };
            return state;
        }
        try {
            await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
        } catch (e) {
            state = { ready: false, dir, reason: `${dir} could not be created (${e.code}).` };
            return state;
        }
    }

    // Writable, proved rather than assumed. A folder can exist and belong
    // to somebody else, which looks fine until the first upload.
    const probe = path.join(dir, `.write-probe-${crypto.randomBytes(4).toString("hex")}`);
    try {
        await fsp.writeFile(probe, "ok");
        await fsp.unlink(probe);
    } catch (e) {
        state = { ready: false, dir, reason: `${dir} is not writable by this account (${e.code}).` };
        return state;
    }

    state = { ready: true, dir, reason: "" };
    return state;
}

module.exports = {
    put, openStream, sizeOf, exists, remove,
    check, ensure, status, resetStatus, root, resetRoot, newKey,
};
