// ============================================================================
//  R2B: THE DOLLUZ LOGO, HOW LONG A SIGN-IN LASTS, AND TWO SMALL FIXES.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const bytes = (p) => fs.readFileSync(path.join(ROOT, p));
const exists = (p) => fs.existsSync(path.join(ROOT, p));

const settings = require("../../../src/backend_routes/utils/settings");

// ── 1. The logo and the favicon ──────────────────────────────────────────

test("the two Dolluz originals are COPIED into dChat, not pointed at", () => {
    assert.ok(exists("public/logo_eagle.png"), "the eagle");
    assert.ok(exists("src/assets/img/dolluz-lockup-reversed.png"), "the reversed lockup");

    // The whole point of copying them. A path into dAdmin's folder would
    // mean one app's tidy-up breaks the other, and dChat would not build
    // on a machine that has no dAdmin checkout at all.
    // Saying in a comment where the originals came from is the point.
    // What must not exist is a PATH that leaves this repository, which
    // is what would break dChat the day dAdmin is moved, renamed, or
    // simply not checked out on the machine doing the build.
    for (const f of [
        "src/AppShell.js", "src/SignIn.js",
        "src/backend_routes/utils/mailer.js",
        "scripts/make-brand-assets.js",
    ]) {
        const src = read(f);
        assert.ok(
            !/["'`][^"'`\n]*\.\.[\\/]+(dAdmin|dadmin)[\\/]/.test(src),
            `${f} reaches outside dChat for an image`
        );
        assert.ok(
            !/dadmin[\\/]+src[\\/]+assets/i.test(src),
            `${f} points into dAdmin's assets`
        );
    }
});


// ── The tab icon must be dAdmin's file, not a copy that looks like it ────

// Where dAdmin sits when somebody has it checked out beside dChat. This is
// the ONLY place in the suite allowed to name that path, and it is a test:
// nothing the app ships reads it, and the test steps aside when dAdmin is
// not on the machine rather than failing a build that is perfectly fine.
const DADMIN = path.join(ROOT, "..", "..", "dAdmin", "dadmin");

const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

test("the tab icon is dAdmin's own eagle, byte for byte", (t) => {
    const theirs = path.join(DADMIN, "public", "logo_eagle.png");
    if (!fs.existsSync(theirs)) {
        t.skip("no dAdmin checkout beside this one");
        return;
    }
    // A resized or re-exported eagle would pass every other check in this
    // file and still give dChat a tab that does not match dAdmin's. The
    // only way to prove "the same" is the bytes.
    assert.equal(
        sha(path.join(ROOT, "public", "logo_eagle.png")),
        sha(theirs),
        "public/logo_eagle.png has drifted from dAdmin's copy"
    );
});

test("the sign-in lockup is dAdmin's reversed artwork, byte for byte", (t) => {
    const theirs = path.join(DADMIN, "src", "assets", "img", "DOLLUZ_CORP_reversed.png");
    if (!fs.existsSync(theirs)) {
        t.skip("no dAdmin checkout beside this one");
        return;
    }
    assert.equal(
        sha(path.join(ROOT, "src", "assets", "img", "dolluz-lockup-reversed.png")),
        sha(theirs),
        "the sign-in lockup has drifted from dAdmin's copy"
    );
});

test("index.html serves the eagle in the tab and links it exactly once", () => {
    const html = read("public/index.html");
    const links = html.match(/<link[^>]*rel="icon"[^>]*>/g) || [];
    assert.equal(links.length, 1, "exactly one rel=icon, or the browser chooses");
    assert.ok(/href="%PUBLIC_URL%\/logo_eagle\.png"/.test(links[0]),
        "the tab icon must be logo_eagle.png, the same file dAdmin links");

    // The navy tile belongs on a home screen, never in a tab.
    assert.ok(!/rel="icon"[^>]*(apple-touch|maskable|logo192|logo512)/.test(html),
        "a tile is linked as a tab icon");
});

test("the navy tile is used for app icons only, and the tab PNG is gone", () => {
    const manifest = JSON.parse(read("public/manifest.json"));
    const srcs = manifest.icons.map((i) => i.src).sort();
    assert.deepEqual(srcs, [
        "apple-touch-icon.png", "logo192.png", "logo512.png", "maskable-512.png",
    ]);
    assert.ok(manifest.icons.some((i) => i.purpose === "maskable"), "a maskable icon");

    // Removed in the redo: it was a generated tab icon, and the tab now
    // serves dAdmin's file instead. Left behind it would be a second
    // answer to the question "what does the tab show".
    assert.ok(!exists("public/favicon-32.png"), "favicon-32.png should be gone");
    assert.ok(!exists("src/assets/img/dolluz-eagle.png"), "the duplicate eagle should be gone");
    assert.ok(!exists("src/assets/img/dolluz-logo-full.png"), "the unused stacked logo should be gone");
});

test("the sign-in panel shows the lockup instead of an eagle beside text", () => {
    const js = read("src/SignIn.js");
    assert.ok(/dolluz-lockup-reversed\.png/.test(js), "the reversed lockup is imported");
    assert.ok(!/dolluz-mark-96\.png/.test(js), "the small eagle is no longer on this screen");
    assert.ok(!/>Dolluz Corp</.test(js), "the live 'Dolluz Corp' text is part of the artwork now");

    const css = read("src/SignIn.css");
    const rule = css.slice(css.indexOf(".dz-signin-lockup"));
    assert.ok(/height:\s*58px/.test(rule), "58px tall, as dAdmin's login panel sets it");
    assert.ok(/width:\s*auto/.test(rule), "width must be left alone so it cannot squash");
});

test("every icon in the set exists and is a real PNG", () => {
    const icons = [
        "public/logo_eagle.png", "public/logo192.png", "public/logo512.png",
        "public/apple-touch-icon.png", "public/maskable-512.png",
        "src/assets/img/dolluz-mark-96.png", "src/assets/img/dolluz-mark-email.png",
        "src/assets/img/dolluz-lockup-reversed.png",
    ];
    for (const f of icons) {
        assert.ok(exists(f), `${f} is missing`);
        const b = bytes(f);
        // The PNG signature. A file that is there but is not a picture is
        // worse than one that is missing, because nothing complains.
        assert.deepEqual(
            [...b.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47],
            `${f} is not a PNG`
        );
        assert.ok(b.length > 200, `${f} is suspiciously small`);
    }
});

test("favicon.ico really holds three sizes", () => {
    const b = bytes("public/favicon.ico");
    assert.equal(b.readUInt16LE(0), 0, "reserved field");
    assert.equal(b.readUInt16LE(2), 1, "type 1 is an icon");
    const count = b.readUInt16LE(4);
    assert.equal(count, 3, "16, 32 and 48");

    const widths = [];
    for (let i = 0; i < count; i += 1) {
        const at = 6 + i * 16;
        widths.push(b.readUInt8(at) || 256);
        // Each entry must point inside the file, or the icon is corrupt
        // in a way only some browsers notice.
        const size = b.readUInt32LE(at + 8);
        const offset = b.readUInt32LE(at + 12);
        assert.ok(offset + size <= b.length, `entry ${i} points past the end`);
    }
    assert.deepEqual(widths, [16, 32, 48]);
});

// ── THE EMAIL HEADER IS WRITING, NOT A PICTURE ───────────────────────────
//
// It used to carry the Dolluz mark as an inline attachment. The mark went
// on 30 December: an image in an email is never instant, several clients
// hold pictures back until the reader presses "show pictures", and the
// first thing anybody saw in a one-time code email was a grey box where a
// logo was going to be. Every other dApp writes its header as text and
// dChat now matches them. These three tests are what the old logo tests
// became.

test("no email of ours carries a picture at all", () => {
    const src = read("src/backend_routes/utils/mailer.js");
    const shell = src.slice(src.indexOf("const shell ="), src.indexOf("const TEMPLATES"));

    // The markup, not the prose: the note above the shell explains what a
    // cid: address was and why the mark went, and that sentence is not a
    // picture.
    assert.ok(!/<img/i.test(shell), "there is an image in the email header again");
    assert.ok(!/src="cid:|src=\$\{/.test(src), "an email is carrying an attached picture again");
    assert.ok(!/attachments:\s*\[|attachments: logoAttachment/.test(src),
        "an email is being sent with an attachment");
});

test("and above all never a picture fetched from us", () => {
    // A remote image means the reader's mail client asks our server for it
    // the moment the email is opened, which is open tracking whether or not
    // anybody meant it to be. This is the rule that must outlive the design.
    const src = read("src/backend_routes/utils/mailer.js");
    const shell = src.slice(src.indexOf("const shell ="), src.indexOf("const TEMPLATES"));

    assert.ok(
        !/<img[^>]*src="https?:/.test(shell),
        "a remote image in an email tells us when it was opened"
    );
    assert.ok(
        !/background-image|url\(https?:/.test(shell),
        "a background image is fetched exactly like any other picture"
    );
});

test("the header still says who it is from, in words", () => {
    // Taking the picture out must not leave an unbranded navy strip. The
    // wordmark is the brand here: "Dolluz Corp." with the orange dot, over
    // the app's name in small capitals, the same shape dAssist uses.
    const src = read("src/backend_routes/utils/mailer.js");
    const shell = src.slice(src.indexOf("const shell ="), src.indexOf("const TEMPLATES"));

    assert.match(shell, /Dolluz Corp<span style="color:#E8520A">\.<\/span>/);
    assert.match(shell, /text-transform:uppercase[^"]*">dChat</);
    assert.match(shell, /background:#0D1B2A/, "the navy band has gone with the logo");
});

test("an email of ours is laid out like every other dApp email", () => {
    // Pavithran, 30 December: taking the logo out was not the job. The job
    // was for a dChat email to look like a dAssist one. These are the five
    // measurements that carry that look, copied from dAssist's own one-time
    // code email, and a drift in any of them is what this test is for.
    const src = read("src/backend_routes/utils/mailer.js");
    const shell = src.slice(src.indexOf("const shell ="), src.indexOf("const TEMPLATES"));

    assert.match(shell, /background:#F0F4F8/, "the page behind the card is not the suite's");
    assert.match(shell, /'DM Sans'/, "the suite's email face has gone");
    assert.match(shell, /box-shadow:0 4px 24px rgba\(0,0,0,\.10\)/,
        "the card is drawn with a border again instead of the suite's shadow");
    assert.ok(!/border:1px solid/.test(shell), "the card has a border, which no other dApp email has");
    assert.match(shell, /padding:32px 36px/, "the body padding is not the suite's");
});

test("the code sits in the dashed orange box, and the footer carries the contact", () => {
    const src = read("src/backend_routes/utils/mailer.js");
    const shell = src.slice(src.indexOf("const shell ="), src.indexOf("const TEMPLATES"));

    // The code box: pale panel, dashed orange edge, monospace digits. Both
    // sign-in templates use it, staff and client.
    const boxes = src.match(/border:2px dashed #E8520A/g) || [];
    assert.equal(boxes.length, 2, "a sign-in code is not in the suite's dashed box");
    assert.equal((src.match(/'Courier New',monospace/g) || []).length, 2,
        "the digits are not set in the suite's monospace face");

    // The footer strip, which is where dAssist puts the contact address.
    assert.match(shell, /background:#F8FAFC;padding:16px 36px;text-align:center/,
        "the grey footer strip has gone");
    assert.match(shell, /mailto:admin@dolluzcorp\.com/, "the footer no longer says who to ask");
    // And the privacy sentence CLAUDE.md requires is still in it.
    assert.match(shell, /never puts message text, file names or personal details/);
});

test("the tab title and the big dChat wordmark are untouched", () => {
    assert.match(read("public/index.html"), /<title>dChat<\/title>/);
    // The frozen F1 sign-in screen draws this and it stays.
    assert.match(read("src/SignIn.js"), /dChat<span className="dz-signin-dot">\.<\/span>/);
});

// ── 2. How long a sign-in lasts ──────────────────────────────────────────

test("the shipped lengths are the ones CLAUDE.md fixed", () => {
    assert.equal(settings.DEFAULTS.session_days_web, "7");
    assert.equal(settings.DEFAULTS.session_days_mobile, "30");
    // Read for real, so they are not marked as waiting for a feature.
    assert.equal(settings.NOT_YET_IN_FORCE.has("session_days_web"), false);
    assert.equal(settings.NOT_YET_IN_FORCE.has("session_days_mobile"), false);
});

test("a session length has a floor as well as a ceiling", () => {
    const { clampDays, SESSION_DAYS_MIN, SESSION_DAYS_MAX } = settings;
    assert.equal(SESSION_DAYS_MIN, 1);
    assert.equal(SESSION_DAYS_MAX, 90);

    // Too short is as much a bug as too long: a token that expires while
    // somebody is still at their desk gets worked around, not obeyed.
    assert.equal(clampDays("0", 7), 1);
    assert.equal(clampDays("-5", 7), 1);
    assert.equal(clampDays("0.4", 7), 1);
    // Too long.
    assert.equal(clampDays("365", 7), 90);
    assert.equal(clampDays("99999", 7), 90);
    // Sensible values pass through.
    assert.equal(clampDays("7", 7), 7);
    assert.equal(clampDays("30", 7), 30);
    assert.equal(clampDays("90", 7), 90);
    // Rounded, never fractional: a cookie age of half a day is nobody's
    // intention and reads as a bug in a log.
    assert.equal(clampDays("7.6", 7), 8);
    // Nonsense falls back rather than refusing, so a typo in a settings
    // box cannot stop the whole company signing in.
    for (const junk of ["", "soon", null, undefined, {}]) {
        assert.equal(clampDays(junk, 7), 7, `${JSON.stringify(junk)} should fall back`);
    }
});

test("both sign-ins read the same helper, so they cannot drift apart", () => {
    const staff = read("src/backend_routes/Login_server.js");
    const client = read("server/auth/client_token.js");

    assert.ok(/sessionDays\(\)\)\.web/.test(staff), "staff reads the setting");
    assert.ok(/sessionDays\(\)/.test(client), "the client login reads the setting");
    assert.ok(/set\.mobile : set\.web/.test(client), "and picks the right one of the two");

    // The old hard-coded length is gone from the place that issued tokens.
    assert.ok(
        !/expiresIn: `\$\{SESSION_DAYS\}d`/.test(staff),
        "the constant should no longer decide how long a token lives"
    );
    // A fallback is still there, and it is the shipped value.
    assert.ok(/const SESSION_DAYS_FALLBACK = 7;/.test(staff));
});

test("a token already issued is never reissued, so a change hits new sign-ins only", () => {
    const staff = read("src/backend_routes/Login_server.js");
    // issueSession is called from the two sign-in routes and nowhere
    // else. If something ever called it on an ordinary request, every
    // page load would quietly extend the session.
    const calls = staff.match(/await issueSession\(/g) || [];
    assert.equal(calls.length, 2, "the password route and the code route");
});

test("the trusted device length is NOT duplicated into a dChat setting", () => {
    // It lives in dadmin.login_app_config, which dChat may only SELECT:
    // handover 005 grants it no more than that. A second box here would
    // be a second value for one behaviour, and the one dChat could not
    // write would be the one that counted.
    for (const key of Object.keys(settings.DEFAULTS)) {
        assert.ok(
            !/trust/i.test(key),
            `${key} looks like a second home for the trusted device length`
        );
    }
    assert.match(
        read("sql/handover/005_dadmin_grants.sql"),
        /GRANT SELECT ON `dadmin`\.`login_app_config`/,
    );
});

// ── 4. No internal id in the spreadsheet ─────────────────────────────────

test("a client user never puts an internal id in the Employee id column", () => {
    const src = read("src/backend_routes/Admin_server.js");
    const body = src.slice(src.indexOf("function actorIdOf"));
    const fn = body.slice(0, body.indexOf("\n}") + 2);

    assert.ok(/key\.startsWith\("c:"\)\) return "Client"/.test(fn), fn);
    // And nothing falls through carrying the raw key, which is what the
    // bug was: "return key" at the end sent "c:1" into the file.
    assert.ok(!/return key;/.test(fn), `the raw key can still escape: ${fn}`);
});

test("the Employee id column, run over every shape of row", () => {
    // Rebuilt here rather than imported, because the real one is not
    // exported and the shapes are what matter. Kept in step by the test
    // above, which reads the real source.
    const actorIdOf = (row) => {
        let key = row.actor_id;
        if (!key) return "";
        if (row.actor_type === "employee" && !String(key).includes(":")) key = `e:${key}`;
        if (String(key).startsWith("e:")) return String(key).slice(2);
        if (String(key).startsWith("c:")) return "Client";
        return "";
    };

    assert.equal(actorIdOf({ actor_type: "employee", actor_id: "DZIND148" }), "DZIND148");
    assert.equal(actorIdOf({ actor_type: "employee", actor_id: "e:DZIND148" }), "DZIND148");
    assert.equal(actorIdOf({ actor_type: "client", actor_id: "c:1" }), "Client");
    assert.equal(actorIdOf({ actor_type: "client", actor_id: "c:999" }), "Client");
    // A system act has no actor at all.
    assert.equal(actorIdOf({ actor_type: "system", actor_id: null }), "");
    // And anything the app has never written stays out of the file
    // rather than being printed on the off chance.
    assert.equal(actorIdOf({ actor_type: "other", actor_id: "x:7" }), "");
});

// ── R2b needs no SQL ─────────────────────────────────────────────────────

test("R2b adds no handover file", () => {
    const files = fs.readdirSync(path.join(ROOT, "sql/handover"));
    for (const f of files) {
        // R2b's subjects only: how long a session LASTS, and the logo.
        // Written as the two session words rather than the bare word
        // "session", because handover 041 is about ENDING one, which is a
        // different round and a real table.
        assert.ok(
            !/session_days|session_length|logo|brand|favicon/i.test(f),
            `${f} should not exist: these are defaults in code`
        );
    }
    // R2b's own subject matter adds nothing: the logo is files on disk and
    // the two session lengths are rows in the settings table that already
    // exists, written by the Settings screen like every other setting.
    //
    // This deliberately does NOT assert that 021 is the highest file in
    // the folder. It was written when it was, and R3 then added 022 for
    // the escalation scope, which has nothing to do with R2b. A test that
    // fails because a later round did its own unrelated work is a test
    // that teaches people to edit tests.
    assert.ok(files.includes("021_dchat_drop_review.sql"));
});
