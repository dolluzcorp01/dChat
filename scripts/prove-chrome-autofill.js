/* eslint-env node, es2020 */
// PROVE THE AUTOFILL FIX IN REAL CHROME, WITH A REAL SAVED PASSWORD.
//
// Not a simulated fill. This builds a THROWAWAY Chrome profile, lets Chrome
// create its own password-encryption key, writes a saved credential into
// Chrome's own Login Data database using that key, and then opens the dChat
// sign-in page in that profile. Chrome fills the form by itself, exactly as
// it does for sir, and the page is read WITHOUT clicking, moving the mouse
// or pressing a key.
//
// The user's real Chrome profile is never opened or read. The password put
// in the throwaway profile is a made-up string, generated fresh each run, and
// is not a credential for anything; nothing is written into this repository.
// The throwaway profile is deleted at the end, pass or fail.
//
//     npm run prove:autofill          (add TRACE=1 for the event timeline)
//
// WHY THIS IS NOT PART OF THE SMOKE SUITE. It drives Chrome's own password
// store, needs a visible browser and a Windows user who can unwrap their own
// DPAPI key, and takes the better part of a minute. It is the proof you run
// when the sign-in button is touched, not on every round. The regression
// guards that DO run every time are in e2e/01-signin.spec.js and
// src/utils/useAutofillSync.test.js.

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { chromium } = require("@playwright/test");
const { DatabaseSync } = require("node:sqlite");

const HERE = __dirname;
const PROFILE = path.join(os.tmpdir(), "dchat-autofill-probe");
const ORIGIN = process.env.SMOKE_URL || "http://localhost:3000";

// Not a credential for anything. Chrome needs some bytes to fill in.
const FAKE_USER = "autofill.probe@smoketest.invalid";
const FAKE_PASS = "not-a-real-password-" + crypto.randomBytes(4).toString("hex");

const rm = (p) => fs.rmSync(p, { recursive: true, force: true });

// ── Chrome's key, unwrapped with DPAPI, which only this Windows user can do
function chromeAesKey(userDataDir) {
    const localState = JSON.parse(fs.readFileSync(path.join(userDataDir, "Local State"), "utf8"));
    const wrapped = Buffer.from(localState.os_crypt.encrypted_key, "base64");
    if (wrapped.subarray(0, 5).toString() !== "DPAPI") throw new Error("not a DPAPI key");
    const blob = wrapped.subarray(5);

    const b64 = blob.toString("base64");
    const ps = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$b=[Convert]::FromBase64String('${b64}')
$k=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')
[Convert]::ToBase64String($k)
`;
    const out = execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" });
    return Buffer.from(out.trim(), "base64");
}

// ── Chrome's v10 password blob: "v10" + 12-byte nonce + AES-GCM + tag
function sealPassword(key, plain) {
    const nonce = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return Buffer.concat([Buffer.from("v10"), nonce, body, c.getAuthTag()]);
}

function saveCredential(userDataDir, key) {
    const db = new DatabaseSync(path.join(userDataDir, "Default", "Login Data"));

    const cols = db.prepare("PRAGMA table_info(logins)").all().map((r) => r.name);
    const now = BigInt(Date.now()) * 1000n + 11644473600000000n; // Chrome epoch, microseconds

    const row = {
        origin_url: `${ORIGIN}/signin`,
        action_url: `${ORIGIN}/signin`,
        username_element: "email",
        username_value: FAKE_USER,
        password_element: "password",
        password_value: sealPassword(key, FAKE_PASS),
        signon_realm: `${ORIGIN}/`,
        date_created: now,
        date_last_used: now,
        date_password_modified: now,
        blacklisted_by_user: 0,
        scheme: 0,
        password_type: 0,
        times_used: 5,
        form_data: Buffer.alloc(0),
        display_name: "",
        icon_url: "",
        federation_url: "",
        skip_zero_click: 0,
        generation_upload_status: 0,
        possible_username_pairs: Buffer.alloc(0),
        id: null,
        moving_blocked_for: Buffer.alloc(0),
        sender_email: "",
        sender_name: "",
        date_received: now,
        sharing_notification_displayed: 0,
        keychain_identifier: Buffer.alloc(0),
        sender_profile_image_url: "",
    };

    const use = cols.filter((c) => c !== "id" && c in row);
    const sql = `INSERT INTO logins (${use.join(",")}) VALUES (${use.map(() => "?").join(",")})`;
    db.prepare(sql).run(...use.map((c) => row[c]));
    const n = db.prepare("SELECT COUNT(*) AS n FROM logins").get().n;
    db.close();
    return { columns: cols.length, saved: n };
}

const LAUNCH = {
    channel: "chrome",
    headless: false,
    // Chrome's password manager behaves differently under the automation
    // banner, so that flag is dropped. Everything else is Playwright's
    // default, because the point is to watch ordinary Chrome.
    ignoreDefaultArgs: ["--enable-automation"],
    args: ["--no-first-run", "--no-default-browser-check"],
};

(async () => {
    rm(PROFILE);
    fs.mkdirSync(PROFILE, { recursive: true });

    // 1. Let Chrome build the profile and mint its own encryption key.
    let ctx = await chromium.launchPersistentContext(PROFILE, LAUNCH);
    await ctx.newPage().then((p) => p.goto("about:blank"));
    await new Promise((r) => setTimeout(r, 2500));
    await ctx.close();
    await new Promise((r) => setTimeout(r, 1500));

    const key = chromeAesKey(PROFILE);
    console.log(`Chrome's own key unwrapped: ${key.length} bytes`);

    const info = saveCredential(PROFILE, key);
    console.log(`Saved one credential into Chrome's Login Data (${info.columns} columns, ${info.saved} row)`);

    // 2. Open the sign-in page in that profile and DO NOT TOUCH ANYTHING.
    ctx = await chromium.launchPersistentContext(PROFILE, { ...LAUNCH, viewport: { width: 1366, height: 768 } });
    const page = await ctx.newPage();

    // A recorder, installed before the page runs, so the timeline of what
    // Chrome does is visible instead of guessed at.
    if (process.env.TRACE) {
        await page.addInitScript(() => {
            window.__log = [];
            const t0 = Date.now();
            const note = (s) => window.__log.push(`${String(Date.now() - t0).padStart(5)}ms  ${s}`);
            const watch = () => {
                const els = [...document.querySelectorAll("input")];
                if (!els.length) return setTimeout(watch, 50);
                for (const el of els) {
                    const tag = el.type;
                    for (const ev of ["input", "change", "animationstart", "focus"]) {
                        el.addEventListener(ev, () => note(`${tag}: ${ev}  value=${JSON.stringify(el.value)}`), true);
                    }
                }
                let last = "";
                setInterval(() => {
                    const now = els.map((el) => {
                        let m = "?";
                        try { m = el.matches(":-webkit-autofill") ? "AF" : "--"; } catch (_) { m = "!!"; }
                        return `${el.type}=${m}/${JSON.stringify(el.value)}`;
                    }).join("  ");
                    const btn = [...document.querySelectorAll("button")].find((b) => /^\s*Sign in\s*$/.test(b.textContent || ""));
                    const line = `${now}  button=${btn ? (btn.disabled ? "GREY" : "LIVE") : "?"}`;
                    if (line !== last) { note(line); last = line; }
                }, 100);
            };
            watch();
        });
    }

    await page.goto(`${ORIGIN}/signin`, { waitUntil: "load" });

    // Chrome fills a moment after paint. Wait, without interacting.
    await page.waitForTimeout(4000);

    const seen = await page.evaluate(() => {
        const q = (s) => document.querySelector(s);
        const email = q('input[type="email"]');
        const pass = q('input[type="password"]');
        const btn = [...document.querySelectorAll("button")]
            .find((b) => /^\s*Sign in\s*$/.test(b.textContent || ""));
        const hint = q(".dz-signin-missing");
        const seal = (el) => {
            if (!el) return null;
            let autofilled = null;
            try { autofilled = el.matches(":-webkit-autofill"); } catch (_) { autofilled = "unsupported"; }
            return { readable: el.value, autofilled };
        };
        return {
            email: seal(email),
            password: seal(pass),
            buttonDisabled: btn ? btn.disabled : null,
            buttonText: btn ? btn.textContent.trim() : null,
            hint: hint ? hint.textContent.trim() : null,
        };
    });

    if (process.env.TRACE) {
        const log = await page.evaluate(() => window.__log || []);
        console.log("");
        console.log("TIMELINE, from page load:");
        for (const line of log) console.log("  " + line);
    }

    console.log("");
    console.log("WITH NOTHING CLICKED, NOTHING TYPED, NO MOUSE MOVED:");
    console.log(`  email    : value=${JSON.stringify(seen.email && seen.email.readable)}  :-webkit-autofill=${seen.email && seen.email.autofilled}`);
    console.log(`  password : value=${JSON.stringify(seen.password && seen.password.readable)}  :-webkit-autofill=${seen.password && seen.password.autofilled}`);
    console.log(`  Sign in button disabled: ${seen.buttonDisabled}`);
    console.log(`  grey line under it     : ${JSON.stringify(seen.hint)}`);

    const shots = process.env.SHOT_DIR || path.join(HERE, "..", "e2e", "screens");
    if (shots) {
        fs.mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: path.join(shots, "r2c-chrome-autofill-untouched.png") });
        console.log(`  screenshot: r2c-chrome-autofill-untouched.png`);
    }

    // ── Three more things, now that touching the page is allowed ───────
    const follow = {};
    {
        // 1. Pressing the button really sends what Chrome put there. The
        //    account does not exist, so a refusal from the server is the
        //    proof: the form posted rather than doing nothing.
        await page.getByRole("button", { name: /^Sign in$/ }).click();
        await page.waitForTimeout(2500);
        follow.afterClick = await page.evaluate(() => {
            const alert = document.querySelector('[role="alert"]');
            const hint = document.querySelector(".dz-signin-missing");
            return {
                error: alert ? alert.textContent.trim() : null,
                hint: hint ? hint.textContent.trim() : null,
            };
        });

        // 2. Emptying the email must turn the button grey again. A flag
        //    that cannot be let go of is a worse bug than the one fixed.
        const email = page.locator('input[type="email"]');
        await email.click();
        await email.fill("");
        await page.waitForTimeout(600);
        follow.afterEmptying = await page.evaluate(() => {
            const btn = [...document.querySelectorAll("button")]
                .find((b) => /^\s*Sign in\s*$/.test(b.textContent || ""));
            const hint = document.querySelector(".dz-signin-missing");
            return { disabled: btn ? btn.disabled : null, hint: hint ? hint.textContent.trim() : null };
        });

        // 3. And typing a real address brings it back.
        await email.fill("someone@dolluzcorp.com");
        await page.waitForTimeout(400);
        follow.afterTyping = await page.evaluate(() => {
            const btn = [...document.querySelectorAll("button")]
                .find((b) => /^\s*Sign in\s*$/.test(b.textContent || ""));
            return { disabled: btn ? btn.disabled : null };
        });
    }

    console.log("");
    console.log("THEN, once touching the page is allowed:");
    console.log(`  clicking Sign in     : error=${JSON.stringify(follow.afterClick.error)}`);
    console.log(`  after emptying email : button disabled=${follow.afterEmptying.disabled}, hint=${JSON.stringify(follow.afterEmptying.hint)}`);
    console.log(`  after typing one     : button disabled=${follow.afterTyping.disabled}`);

    const sealedEmail = seen.email && seen.email.autofilled === true && seen.email.readable === "";
    const filled = seen.email && (seen.email.autofilled === true || seen.email.readable !== "");

    console.log("");
    if (!filled) {
        console.log("INCONCLUSIVE: Chrome did not autofill at all in this profile.");
        process.exitCode = 2;
    } else if (seen.buttonDisabled) {
        console.log("FAILED: Chrome filled the form and the button is still grey.");
        process.exitCode = 1;
    } else {
        console.log("PASSED: Chrome filled the form and the button is live, untouched.");
        if (sealedEmail) {
            console.log("        And the value really was sealed: Chrome filled it while");
            console.log("        reporting an empty string, which is the exact condition");
            console.log("        the old code could not see.");
        }
    }

    await ctx.close();
    rm(PROFILE);
    console.log("Throwaway profile deleted.");
})().catch(async (e) => {
    console.error("ERROR:", e.message);
    rm(PROFILE);
    process.exitCode = 1;
});
