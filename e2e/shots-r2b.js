// Screenshots for R2b: the Dolluz logo and favicon, and the two places the
// brand now shows other than the rail.
//
//   node e2e/shots-r2b.js        (or: npm run shots:r2b)
//
// Same rules as the other shots scripts: the same Chrome the smoke suite
// drives, the stored staff session, everything that is not localhost
// refused at the door, and output into e2e/screens, which is gitignored.
//
// THE EMAIL IS RENDERED, NOT SENT. The template is asked for its HTML
// directly and written to a file, so nothing is emailed, no sign-in code
// is generated and nothing reaches the outbox. The cid: address a real
// message uses becomes the picture itself for the local copy, exactly as
// the development mail writer does it, so the shot shows what the header
// will look like in a mail client.
//
// dADMIN'S LOGIN PAGE IS READ, NOT SIGNED INTO. It is the one dAdmin
// screen that is public, which is what makes the side by side possible.
// Nothing is typed into it and no dAdmin session is created.
//
// WHAT IS NOT HERE: the dAdmin Settings page. That one needs a dAdmin
// sign-in this script does not have. Its two changes are covered by
// component tests instead, and sir looks at the real page when testing.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.SMOKE_URL || "http://localhost:3000";

// dAdmin's login page, for the side by side. Public, so no password.
const DADMIN = process.env.DADMIN_URL || "http://localhost:3001/Login";

// Half the width each, so the pair adds up to the real screen size.
const SIDE_BY_SIDE = [
    { tag: "1920x1080", width: 1920, height: 1080 },
    { tag: "1366x768", width: 1366, height: 768 },
];

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768-at-125", width: 1093, height: 518 },
];

const written = [];

async function shot(page, name, opts = {}) {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file, ...opts });
    written.push(path.relative(path.join(__dirname, ".."), file).replace(/\\/g, "/"));
}

const onlyLocal = (ctx) => ctx.route("**/*", (route) => {
    const url = route.request().url();
    if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url)
        || url.startsWith("data:") || url.startsWith("file:")) {
        return route.continue();
    }
    return route.abort();
});

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    const browser = await chromium.launch({ channel: "chrome" });
    let trouble = null;

    try {
        // ── The rail, signed in, at the three sizes ─────────────────────
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: STATE.staff,
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await page.goto(`${BASE}/chats`);
            await page.waitForSelector(".dz-rail-mark img", { timeout: 30000 });
            await page.waitForTimeout(1200);

            const mark = await page.$eval(".dz-rail-mark img", (el) => ({
                loaded: el.complete && el.naturalWidth > 0,
                drawn: `${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`,
                natural: `${el.naturalWidth}x${el.naturalHeight}`,
            }));
            console.log(`  ${size.tag}: rail mark ${mark.drawn} from ${mark.natural}, loaded=${mark.loaded}`);
            if (!mark.loaded) throw new Error(`${size.tag}: the rail mark did not load`);

            await shot(page, `r2b-${size.tag}-1-rail-with-logo`);

            // Close up on the brand square, which is the thing that
            // changed and is 44px in a 1920px picture otherwise.
            await shot(page, `r2b-${size.tag}-2-rail-mark-close`, {
                clip: { x: 0, y: 0, width: 110, height: 170 },
            });

            await ctx.close();
        }

        // ── The sign-in page, signed out ────────────────────────────────
        for (const size of SIZES) {
            const ctx = await browser.newContext({
                storageState: { cookies: [], origins: [] },
                viewport: { width: size.width, height: size.height },
            });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            await page.goto(`${BASE}/signin`);
            await page.waitForSelector(".dz-signin-lockup", { timeout: 30000 });
            await page.waitForTimeout(1200);

            const seen = await page.$eval(".dz-signin-lockup", (el) => ({
                ok: el.complete && el.naturalWidth > 0,
                w: Math.round(el.getBoundingClientRect().width),
                h: Math.round(el.getBoundingClientRect().height),
                natW: el.naturalWidth,
                natH: el.naturalHeight,
            }));
            if (!seen.ok) throw new Error(`${size.tag}: the sign-in lockup did not load`);
            console.log(`  ${size.tag}: lockup ${seen.w}x${seen.h} drawn from ${seen.natW}x${seen.natH}`);

            await shot(page, `r2b-${size.tag}-3-signin-with-logo`);
            await ctx.close();
        }

        // ── dChat's sign-in beside dAdmin's login ───────────────────────
        // The point of the redo is that these two panels carry the same
        // lockup in the same corner at the same height, so the only
        // honest way to show it is the two screens in one picture.
        // dAdmin's LOGIN page is public, unlike the rest of dAdmin, so
        // this needs no dAdmin password.
        for (const size of SIDE_BY_SIDE) {
            // EACH SCREEN IS SHOT AT ITS FULL SIZE and only then scaled
            // down to sit beside the other. Shooting each one into half a
            // viewport would show both apps reflowing to a width nobody
            // uses, and dAdmin in particular stacks its panel there, so
            // the picture would be comparing two layouts that neither
            // screen actually has at this resolution.
            const half = Math.round(size.width / 2);
            const scaled = Math.round(size.height / 2);
            const ctx = await browser.newContext({
                storageState: { cookies: [], origins: [] },
                viewport: { width: size.width, height: size.height },
            });
            // dAdmin runs on another local port, so this one lets any
            // localhost through, which the helper above already does.
            await onlyLocal(ctx);

            const mine = await ctx.newPage();
            await mine.goto(`${BASE}/signin`);
            await mine.waitForSelector(".dz-signin-lockup", { timeout: 30000 });

            const theirs = await ctx.newPage();
            let theirShot = null;
            try {
                await theirs.goto(DADMIN, { timeout: 20000 });
                await theirs.waitForSelector(".lg-lock--dark img", { timeout: 20000 });
                await theirs.waitForTimeout(1200);
                theirShot = path.join(OUT, `.tmp-dadmin-${size.tag}.png`);
                await theirs.screenshot({ path: theirShot });
            } catch (e) {
                console.log(`  ${size.tag}: dAdmin's login could not be reached (${e.message.split("\n")[0]})`);
            }

            await mine.waitForTimeout(600);
            const myShot = path.join(OUT, `.tmp-dchat-${size.tag}.png`);
            await mine.screenshot({ path: myShot });

            if (theirShot) {
                // Two full screens, each at half scale, dChat on the left
                // and dAdmin on the right, with a hairline between so
                // nobody has to guess where one screen stops.
                const sharp = require("sharp");
                const out = path.join(OUT, `r2b-${size.tag}-5-signin-beside-dadmin.png`);
                const shrink = async (f) => sharp(f).resize(half, scaled).png().toBuffer();
                await sharp({
                    create: {
                        width: half * 2 + 4, height: scaled,
                        channels: 4, background: { r: 0xc4, g: 0x43, b: 0x0a, alpha: 1 },
                    },
                })
                    .composite([
                        { input: await shrink(myShot), left: 0, top: 0 },
                        { input: await shrink(theirShot), left: half + 4, top: 0 },
                    ])
                    .png()
                    .toFile(out);
                written.push(path.relative(path.join(__dirname, ".."), out).replace(/\\/g, "/"));
                console.log(`  ${size.tag}: dChat and dAdmin side by side`);
                fs.unlinkSync(theirShot);
            }
            fs.unlinkSync(myShot);
            await ctx.close();
        }

        // ── The email header, rendered rather than sent ─────────────────
        {
            const { TEMPLATES } = require("../src/backend_routes/utils/mailer");
            const built = TEMPLATES.client_invite.build({
                inviterName: "A Dolluz colleague",
                clientName: "Example Workspace",
                link: "https://dchat.dolluzcorp.com/invite/example",
                hours: 72,
            });

            // The local copy swaps the cid: address for the picture, the
            // same way the development mail writer does, so a browser can
            // show what a mail client will.
            const markFile = path.join(__dirname, "..", "src", "assets", "img", "dolluz-mark-email.png");
            const inline = fs.readFileSync(markFile).toString("base64");
            const html = built.html.replace(/cid:dolluz-mark/g, `data:image/png;base64,${inline}`);

            const tmp = path.join(OUT, "r2b-email-preview.html");
            fs.writeFileSync(tmp, html, "utf8");

            const ctx = await browser.newContext({ viewport: { width: 760, height: 620 } });
            await onlyLocal(ctx);
            const page = await ctx.newPage();
            await page.goto(`file://${tmp.replace(/\\/g, "/")}`);
            await page.waitForTimeout(800);

            const header = await page.$eval("img", (el) => ({
                loaded: el.complete && el.naturalWidth > 0,
                w: Math.round(el.getBoundingClientRect().width),
            }));
            console.log(`  email header: mark loaded=${header.loaded}, drawn ${header.w}px wide`);
            if (!header.loaded) throw new Error("the email header mark did not render");

            await shot(page, "r2b-email-header-with-logo");
            fs.unlinkSync(tmp);
            await ctx.close();
        }

        // ── The tab icon, at tab size, beside dAdmin's ──────────────────
        // A headless browser cannot photograph its own tab strip, so
        // this draws what the tab draws: each app's OWN served icon file,
        // fetched over http from each app, at the sizes a tab actually
        // uses. If the two rows differ, the tabs differ.
        {
            const ctx = await browser.newContext({ viewport: { width: 760, height: 360 } });
            await onlyLocal(ctx);
            const page = await ctx.newPage();

            const grab = async (url) => {
                const res = await page.request.get(url);
                if (!res.ok()) return null;
                return (await res.body()).toString("base64");
            };

            const mine = await grab(`${BASE}/logo_eagle.png`);
            const theirs = await grab(new URL("/logo_eagle.png", DADMIN).toString());

            const row = (label, data) => {
                if (!data) {
                    return `<div style="font:13px Arial;color:#C4430A">${label}: could not be fetched</div>`;
                }
                const at = (px) => `<span style="display:inline-flex;align-items:center;gap:7px;margin-right:22px">`
                    + `<img src="data:image/png;base64,${data}" width="${px}" height="${px}" style="object-fit:contain">`
                    + `<span style="font:11px Arial;color:#7A8795">${px}px</span></span>`;
                return `<div style="margin:14px 0">
                    <div style="font:700 13px Arial;color:#0D1B2A;margin-bottom:8px">${label}</div>
                    <div style="background:#fff;border:1px solid #E3DED4;border-radius:10px;padding:14px">
                      ${at(16)}${at(24)}${at(32)}${at(48)}
                    </div></div>`;
            };

            const html = `<!DOCTYPE html><html><body style="margin:0;background:#FBFAF7;font-family:Arial">
              <div style="padding:26px">
                <div style="font:700 18px Arial;color:#0D1B2A;margin-bottom:4px">The browser tab icon, at the sizes a tab uses</div>
                <div style="font:13px Arial;color:#7A8795;margin-bottom:6px">Each row is that app's own file, fetched from that app over http. Same file means the same tab.</div>
                ${row("dChat, from localhost:3000", mine)}
                ${row("dAdmin, from localhost:3001", theirs)}
                <div style="font:12px Arial;color:#7A8795">${mine && theirs && mine === theirs ? "The two files are identical, byte for byte." : "The two files are NOT identical."}</div>
              </div></body></html>`;

            const tmp = path.join(OUT, "r2b-tabicon.html");
            fs.writeFileSync(tmp, html, "utf8");
            await page.goto(`file://${tmp.replace(/\\/g, "/")}`);
            await page.waitForTimeout(600);
            await shot(page, "r2b-tab-icon-beside-dadmin");
            fs.unlinkSync(tmp);
            console.log(`  tab icon: dChat and dAdmin files ${mine && theirs && mine === theirs ? "identical" : "DIFFERENT"}`);
            await ctx.close();
        }

        // ── The icon set itself, on one page ────────────────────────────
        {
            // READ FROM DISK, not fetched over http. These are the
            // files themselves, which is what the picture is meant to
            // show, and it keeps a file:// page from having to reach a
            // dev server for six subresources.
            const files = [
                ["logo_eagle.png", "image/png"],
                ["favicon.ico", "image/x-icon"],
                ["apple-touch-icon.png", "image/png"],
                ["logo192.png", "image/png"],
                ["logo512.png", "image/png"],
                ["maskable-512.png", "image/png"],
            ];
            const cells = files.map(([f, type]) => {
                const data = fs.readFileSync(path.join(__dirname, "..", "public", f)).toString("base64");
                return `
                <figure style="margin:0;text-align:center">
                  <div style="background:#fff;border:1px solid #E3DED4;border-radius:12px;padding:14px;display:flex;align-items:center;justify-content:center;height:120px">
                    <img data-name="${f}" src="data:${type};base64,${data}" style="max-width:96px;max-height:96px">
                  </div>
                  <figcaption style="font:12px Arial;color:#0D1B2A;margin-top:8px">${f}</figcaption>
                </figure>`;
            }).join("");

            const html = `<!DOCTYPE html><html><body style="margin:0;background:#FBFAF7;font-family:Arial">
              <div style="padding:28px">
                <div style="font:700 18px Arial;color:#0D1B2A;margin-bottom:6px">dChat icon set. One file in the tab, tiles for the home screen</div>
                <div style="font:13px Arial;color:#7A8795;margin-bottom:20px">logo_eagle.png is what the browser tab shows: dAdmin's own file, served as it is. The tiles below it are for a phone home screen and an app list, where transparency is wrong.</div>
                <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:18px;max-width:640px">${cells}</div>
              </div></body></html>`;

            const tmp = path.join(OUT, "r2b-icons.html");
            fs.writeFileSync(tmp, html, "utf8");

            const ctx = await browser.newContext({ viewport: { width: 760, height: 620 } });
            await onlyLocal(ctx);
            const page = await ctx.newPage();
            await page.goto(`file://${tmp.replace(/\\/g, "/")}`);
            await page.waitForFunction(
                () => [...document.images].every((el) => el.complete),
                null,
                { timeout: 20000 }
            );
            await page.waitForTimeout(300);

            // NAMED, not counted. "5 of 6" sent me looking at the wrong
            // thing once already.
            const bad = await page.$$eval("img", (all) => all
                .filter((el) => !(el.complete && el.naturalWidth > 0))
                .map((el) => el.dataset.name));
            console.log(`  icon sheet: ${files.length - bad.length} of ${files.length} drawn`
                + (bad.length ? `, missing ${bad.join(", ")}` : ""));
            if (bad.length) throw new Error(`these icons did not draw: ${bad.join(", ")}`);

            await shot(page, "r2b-icon-set");
            fs.unlinkSync(tmp);
            await ctx.close();
        }
    } catch (e) {
        trouble = e;
    }

    await browser.close();

    console.log("\nWritten:");
    for (const f of written) console.log(`  ${f}`);
    if (trouble) {
        console.error(`\nFAILED: ${trouble.message}`);
        process.exitCode = 1;
    }
}

run().catch((e) => { console.error(e); process.exitCode = 1; });
