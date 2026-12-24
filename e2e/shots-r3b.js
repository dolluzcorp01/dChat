// Screenshots for R3b, BIG 2 and BIG 3, and for the add-ons.
//
//   node e2e/shots-r3b.js        (or: npm run shots:r3b)
//
// WHAT IS PHOTOGRAPHED, AND WHY EACH ONE IS HERE:
//
//   The escalation form, on General and on Team, so the locked recipients
//   and the free ones can be seen side by side rather than described.
//
//   "Who is in this chat", which is the whole of BIG 2 on screen.
//
//   A message with its bar open, and the same bar measured against the
//   message above it: the complaint was that the bar covered the message
//   before it, and a picture of a bar is not proof that it does not.
//
//   The menu, opened both ways, with no Copy in it.
//
//   The watermark close up, because the id used to be cut off every other
//   line and a full page shot at 1920 hides that.
//
//   The away note on top of the blur, which is the other add-on.
//
//   AND THE dAdmin PAGE, which this suite could not reach until this round:
//   the sign-in now comes from e2e/accounts.json. With no dAdmin account in
//   that file the dAdmin shots are SKIPPED with the reason printed, not
//   failed - a missing local fixture is not a broken app.
//
// MEASURED, NOT JUST PHOTOGRAPHED. Several of these check a number in the
// real browser and fail the script when it is wrong, because CLAUDE.md is
// right that a measurement is not proof and the reverse is also true: a
// picture nobody measured is not proof either.
//
// NOTHING IS SENT AND NOTHING IS RAISED. The form is filled in and left.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");
const accounts = require("./accounts");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.SMOKE_URL || "http://localhost:3000";
const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768-at-125", width: 1093, height: 518 },
];

const written = [];
const notes = [];

async function shot(page, name, opts = {}) {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file, ...opts });
    written.push(path.relative(path.join(__dirname, ".."), file).replace(/\\/g, "/"));
}

// Local only. A screenshot run must not reach the internet: no analytics, no
// fonts from a CDN, nothing that makes the picture depend on a network.
const onlyLocal = (ctx) => ctx.route("**/*", (route) => {
    const url = route.request().url();
    if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url)
        || url.startsWith("data:") || url.startsWith("file:")) {
        return route.continue();
    }
    return route.abort();
});

const rectOf = async (page, selector) => page.$eval(selector, (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
});

async function openRoom(page) {
    await page.goto(`${BASE}/chats`);
    await page.waitForSelector(".dz-room", { timeout: 30000 });
    await page.click(".dz-room");
    await page.waitForSelector(".dz-messages", { timeout: 20000 });
    await page.waitForTimeout(900);
}

// ── The escalation form ──────────────────────────────────────────────────

async function escalationShots(page, tag) {
    await page.goto(`${BASE}/escalations`);
    await page.waitForSelector(".dz-esc-card", { timeout: 30000 });
    await page.waitForTimeout(600);

    // "Everyone" became "General".
    const chips = await page.$$eval(".dz-chips .dz-chip",
        (nodes) => nodes.map((n) => n.textContent.trim()));
    if (chips.includes("Everyone")) throw new Error(`${tag}: the form still says Everyone`);
    if (!chips.includes("General")) throw new Error(`${tag}: the form has no General chip`);

    await page.fill(".dz-esc-textarea", "The invoice run has not finished and the client is waiting");
    await page.waitForTimeout(250);

    // Team: the always-included recipients are locked on and the rest are
    // free. Counted rather than eyeballed.
    const teamChip = await page.$('.dz-chip:has-text("Team")');
    if (teamChip) await teamChip.click();
    await page.waitForTimeout(350);

    const onTeam = await page.$$eval(".dz-esc-people input[type=checkbox]",
        (nodes) => nodes.map((n) => ({ on: n.checked, locked: n.disabled })));
    console.log(`  ${tag}: Escalate to on a team escalation - `
        + `${onTeam.filter((b) => b.locked).length} locked, ${onTeam.length - onTeam.filter((b) => b.locked).length} free`);

    await shot(page, `r3b-${tag}-1-escalation-form-team`);

    // General: every one of them locked.
    const generalChip = await page.$('.dz-chip:has-text("General")');
    if (generalChip) await generalChip.click();
    await page.waitForTimeout(350);

    const onGeneral = await page.$$eval(".dz-esc-people input[type=checkbox]",
        (nodes) => nodes.map((n) => ({ on: n.checked, locked: n.disabled })));
    if (onGeneral.length && onGeneral.some((b) => !b.locked)) {
        throw new Error(`${tag}: a general escalation leaves a recipient unlocked`);
    }
    console.log(`  ${tag}: a general escalation locks all ${onGeneral.length} of them`);

    await shot(page, `r3b-${tag}-2-escalation-form-general`);

    // Resource: a dropdown of the people this person works with, and no
    // team field at all. A form that let somebody pick Resource and then
    // a team would be a form contradicting itself.
    const resourceChip = await page.$('.dz-chip:has-text("Resource")');
    if (resourceChip) await resourceChip.click();
    await page.waitForTimeout(700);

    const teamFields = await page.$$("#dz-esc-team, .dz-esc-one-team");
    if (teamFields.length) {
        throw new Error(`${tag}: a resource escalation is still asking for a team`);
    }
    const picker = await page.$("#dz-esc-resource");
    if (picker) {
        await picker.click();
        await page.waitForTimeout(250);
        const options = await page.$$eval("[role=option]",
            (nodes) => nodes.map((n) => n.textContent.trim()));
        const withEmail = options.filter((o) => o.includes("@"));
        if (withEmail.length) {
            throw new Error(`${tag}: an email address reached the resource list`);
        }
        console.log(`  ${tag}: the resource dropdown offers ${Math.max(0, options.length - 1)} people`);
    } else {
        console.log(`  ${tag}: nobody is on this account's teams, so no resource dropdown was drawn`);
    }

    await shot(page, `r3b-${tag}-2b-escalation-form-resource`);
    await page.keyboard.press("Escape");
}

// ── Who is in this chat ──────────────────────────────────────────────────

async function peoplePanelShot(page, tag) {
    const rooms = await page.request.get(`${API}/api/v1/conversations`)
        .then(async (r) => (await r.json()).conversations || []);
    const room = rooms.find((c) => c.kind !== "dm" && !c.archived);
    if (!room) {
        notes.push(`${tag}: no channel or group open, so the people panel was not photographed`);
        return;
    }

    await page.goto(`${BASE}/chats/${room.conversation_id}`);
    await page.waitForSelector(".dz-messages", { timeout: 20000 });
    await page.waitForTimeout(700);

    const menuButton = await page.$(".dz-menu-holder > .dz-icon-button");
    if (!menuButton) {
        notes.push(`${tag}: no room menu button found`);
        return;
    }
    await menuButton.click();
    await page.waitForTimeout(250);

    const item = await page.$('[role="menuitem"]:has-text("Who is in this chat")');
    if (!item) {
        notes.push(`${tag}: the room menu has no "Who is in this chat"`);
        return;
    }
    await item.click();
    await page.waitForSelector(".dz-modal", { timeout: 10000 });
    await page.waitForTimeout(500);

    await shot(page, `r3b-${tag}-3-who-is-in-this-chat`);

    // The add picker open, which is the other state the panel has.
    const add = await page.$('.dz-modal button:has-text("Add people")');
    if (add) {
        await add.click();
        await page.waitForTimeout(700);
        await shot(page, `r3b-${tag}-4-who-is-in-adding`);
    }

    const close = await page.$('.dz-modal-foot button:has-text("Close")');
    if (close) await close.click();
    await page.waitForTimeout(250);
}

// ── The message actions ──────────────────────────────────────────────────

async function messageShots(page, tag) {
    await openRoom(page);

    const rows = await page.$$(".dz-message:not(.is-system)");
    if (!rows.length) {
        notes.push(`${tag}: no messages in the first room, so the bar was not photographed`);
        return;
    }

    const last = rows[rows.length - 1];
    const bubble = await last.$(".dz-message-body");
    await bubble.hover();
    await page.waitForTimeout(400);

    // THE MEASUREMENT THE COMPLAINT WAS ABOUT. The bar hangs above the
    // bubble; its top edge must not reach into the message above it, where
    // that message's own time and "Seen by" line live.
    if (rows.length > 1) {
        const bar = await rectOf(page, ".dz-message.is-tools-open .dz-message-tools");
        const above = await rows[rows.length - 2].boundingBox();
        const overlap = Math.round((above.y + above.height) - bar.y);
        console.log(`  ${tag}: the bar hangs ${overlap <= 0 ? `${-overlap}px clear of` : `${overlap}px INTO`} the message above it`);
        if (overlap > 1) throw new Error(`${tag}: the bar covers the message above it by ${overlap}px`);
    }

    await shot(page, `r3b-${tag}-5-hover-bar`);

    // The menu, from the three-dot.
    const more = await last.$('button[title="More"]');
    if (more) {
        await more.click();
        await page.waitForSelector(".dz-msg-menu", { timeout: 5000 });
        await page.waitForTimeout(350);

        const items = await page.$$eval('.dz-msg-menu [role="menuitem"]',
            (nodes) => nodes.map((n) => n.textContent.trim()));
        console.log(`  ${tag}: the message menu offers ${items.join(", ")}`);
        if (items.some((t) => /copy/i.test(t))) throw new Error(`${tag}: the message menu offers Copy`);

        await shot(page, `r3b-${tag}-6-message-menu`);

        // And "More" open, which is what it is for.
        const expand = await page.$('.dz-msg-menu [role="menuitem"]:has-text("More")');
        if (expand) {
            await expand.click();
            await page.waitForTimeout(300);
            await shot(page, `r3b-${tag}-7-message-menu-more`);
        }
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
    }

    // The watermark, close up, because the id used to be cut off.
    const me = await page.request.get(`${API}/api/v1/login/me`)
        .then(async (r) => (await r.json()).viewer);
    const mine = me.kind === "client" ? `C-${me.client_user_id}` : me.emp_id;
    const drawn = decodeURIComponent(
        await page.$eval(".dz-messages", (el) => getComputedStyle(el).backgroundImage) || ""
    );
    if (!drawn.includes(`${me.name} - ${mine}`)) {
        throw new Error(`${tag}: the watermark does not carry "${me.name} - ${mine}"`);
    }
    const tiles = (drawn.match(/<text/g) || []).length;
    console.log(`  ${tag}: the watermark says "${me.name} - ${mine}", ${tiles} line per tile`);

    const box = await rectOf(page, ".dz-messages");
    await shot(page, `r3b-${tag}-8-watermark-close`, {
        clip: { ...box, height: Math.min(box.height, 420) },
    });

    // Away, with the note standing on paper rather than on a blur.
    await page.evaluate(() => {
        Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true });
        window.dispatchEvent(new Event("blur"));
    });
    await page.waitForTimeout(450);

    const note = await page.$eval(".dz-away-note", (el) => {
        const s = getComputedStyle(el);
        return { filter: s.filter, background: s.backgroundColor, image: s.backgroundImage };
    });
    console.log(`  ${tag}: the away note - filter ${note.filter}, background ${note.background}`);
    if (note.filter !== "none") throw new Error(`${tag}: the away note is blurred`);
    if (/rgba\(0, 0, 0, 0\)|transparent/.test(note.background)) {
        throw new Error(`${tag}: the away note has no background, so the blur shows through it`);
    }
    if (note.image !== "none") throw new Error(`${tag}: the watermark tiles across the away note`);

    await shot(page, `r3b-${tag}-9-away-note`);

    await page.evaluate(() => {
        Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true });
        window.dispatchEvent(new Event("focus"));
    });
    await page.waitForTimeout(250);
}

// ── dAdmin ───────────────────────────────────────────────────────────────
//
// A separate app on a separate port with a separate session, which is why it
// gets its own context and its own sign-in rather than riding on dChat's.

async function dadminShots(browser, size) {
    if (!accounts.dadmin.ready) {
        notes.push(`${size.tag}: no dAdmin sign-in in e2e/accounts.json, so the dAdmin pages were not photographed`);
        return;
    }

    const ctx = await browser.newContext({
        viewport: { width: size.width, height: size.height },
    });
    const page = await ctx.newPage();

    try {
        await page.goto(`${accounts.dadmin.url}/login`, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(1200);

        // dAdmin's own sign-in. The selectors are kept loose on purpose:
        // this script is a guest in that app and must not break the day a
        // class name there changes.
        const email = await page.$('input[type="email"], input[name="email"], input[placeholder*="mail" i]');
        const pass = await page.$('input[type="password"]');
        if (!email || !pass) {
            notes.push(`${size.tag}: could not find the dAdmin sign-in boxes, so nothing was photographed`);
            return;
        }
        await email.fill(accounts.dadmin.email);
        await pass.fill(accounts.dadmin.password);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(3500);

        await page.goto(`${accounts.dadmin.url}/dchat-settings`, { waitUntil: "domcontentloaded", timeout: 30000 });
        await page.waitForTimeout(2500);

        const section = await page.$('h3:has-text("ESCALATION RECIPIENTS")');
        if (!section) {
            notes.push(`${size.tag}: the dChat Settings page did not show ESCALATION RECIPIENTS`
                + " (wrong sign-in, wrong path, or the page needs Access Center rights)");
            await shot(page, `r3b-dadmin-${size.tag}-0-whatever-loaded`);
            return;
        }

        await section.scrollIntoViewIfNeeded();
        await page.waitForTimeout(400);
        await shot(page, `r3b-dadmin-${size.tag}-1-escalation-recipients`);

        // The retired row must be gone from the page, not merely hidden.
        const retired = await page.$('text=Escalation alerts go to');
        console.log(`  ${size.tag}: dAdmin - "Escalation alerts go to" `
            + (retired ? "IS STILL THERE" : "is gone"));
        if (retired) throw new Error(`${size.tag}: dAdmin still shows the retired setting`);

        // Full page too, so the section can be seen where it sits.
        await shot(page, `r3b-dadmin-${size.tag}-2-settings-page`, { fullPage: true });
    } finally {
        await ctx.close();
    }
}

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ channel: "chrome" });
    let trouble = null;

    try {
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await escalationShots(page, size.tag);
            await peoplePanelShot(page, size.tag);
            await messageShots(page, size.tag);

            await ctx.close();

            await dadminShots(browser, size);
        }
    } catch (e) {
        trouble = e;
    } finally {
        await browser.close();
    }

    console.log("\nWritten:");
    for (const f of written) console.log(`  ${f}`);
    if (notes.length) {
        console.log("\nSkipped, and why:");
        for (const n of notes) console.log(`  ${n}`);
    }
    if (trouble) {
        console.log(`\nFAILED: ${trouble.message}`);
        process.exitCode = 1;
    }
}

run();
