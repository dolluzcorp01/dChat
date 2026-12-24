// ============================================================================
//  THE BRAND FILES, MADE FROM THE TWO ORIGINALS.
//
//      npm run brand
//
//  WHY THIS EXISTS RATHER THAN A FOLDER OF HAND MADE PNGS. There are eight
//  icons in a browser's set and they all have to be the same picture. Made
//  by hand once, they drift the first time the logo changes and nobody can
//  tell which of the eight was missed. Made by a script, the logo changes
//  in one place and every size is right again in one command.
//
//  THE ONE ORIGINAL is public/logo_eagle.png. It is dAdmin's own
//  logo_eagle.png, COPIED in byte for byte on 23 December 2026 and
//  deliberately copied rather than pointed at: two apps sharing one file
//  path is two apps that break together. It sits in public, under the
//  same name dAdmin gives it, because the browser tab loads it directly
//  rather than loading anything made from it. If the Dolluz logo is ever
//  redrawn, copy the new file over this one and run this again.
//
//  THE BROWSER TAB IS NOT MADE HERE. index.html points rel="icon" at
//  logo_eagle.png itself, which is exactly what dAdmin does, so the two
//  tabs show the same pixels from the same file and cannot drift.
//  Nothing in this script writes a tab icon, and nothing should: the
//  moment a tab icon is generated instead of served, dChat's tab stops
//  matching dAdmin's.
//
//  THE TWO TREATMENTS, and why they differ.
//
//    Inside the app, the rail mark and the email mark are the BARE EAGLE
//    on transparency, sitting on the app's own background.
//
//    The phone and desktop app icons are the eagle on the NAVY ROUNDED
//    SQUARE. Transparency is wrong there and in two different ways: iOS
//    composites an apple-touch-icon onto black, and an Android maskable
//    icon is cropped to whatever shape the launcher likes, so it has to
//    paint to its own edges. A navy tile also matches the theme colour the
//    browser chrome already uses. The navy tile is for a home screen
//    and an app list ONLY. It never goes in a tab.
//
//  THE EMAIL MARK is small on purpose. It rides along inside every message
//  as an attachment rather than being fetched from a server, so that
//  opening an email tells us nothing about when it was opened. A 137KB
//  original on every email would be rude; a few KB is not.
// ============================================================================

const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src", "assets", "img");
const PUB = path.join(ROOT, "public");

// The original lives in public because the tab serves it as it is.
const EAGLE = path.join(PUB, "logo_eagle.png");

// The app's own navy, the same value as --dz-navy and as the theme colour
// in index.html. Written out rather than imported because this runs before
// any of that is loaded.
const NAVY = { r: 0x0d, g: 0x1b, b: 0x2a, alpha: 1 };

// The eagle is wider than it is tall, so it is fitted inside the square
// with room around it rather than stretched to fill one.
const INSET = 0.78;

// A rounded square, as an SVG mask, so the tile has the same corner as the
// mark in the rail instead of a hard edge.
const roundedSquare = (size) => {
    const r = Math.round(size * 0.22);
    return Buffer.from(
        `<svg width="${size}" height="${size}">`
        + `<rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="#fff"/>`
        + `</svg>`
    );
};

async function bare(size, out) {
    const inner = Math.round(size * INSET);
    const eagle = await sharp(EAGLE)
        .resize(inner, inner, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .toBuffer();

    await sharp({
        create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
        .composite([{ input: eagle, gravity: "centre" }])
        .png()
        .toFile(out);
    return out;
}

async function onNavy(size, out, { rounded = true } = {}) {
    const inner = Math.round(size * INSET);
    const eagle = await sharp(EAGLE)
        .resize(inner, inner, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .toBuffer();

    let tile = sharp({
        create: { width: size, height: size, channels: 4, background: NAVY },
    }).composite([{ input: eagle, gravity: "centre" }]);

    if (rounded) {
        const flat = await tile.png().toBuffer();
        tile = sharp(flat).composite([
            { input: roundedSquare(size), blend: "dest-in" },
        ]);
    }

    await tile.png().toFile(out);
    return out;
}

async function run() {
    if (!fs.existsSync(EAGLE)) {
        throw new Error(`The original is missing: ${EAGLE}`);
    }

    const made = [];

    // ── The home screen and the app list: the navy tile ─────────────────
    // logo192 and logo512 are what a launcher installs, not what a tab
    // shows, so they are tiles like the Apple one rather than bare.
    made.push(await onNavy(192, path.join(PUB, "logo192.png")));
    made.push(await onNavy(512, path.join(PUB, "logo512.png")));
    made.push(await onNavy(180, path.join(PUB, "apple-touch-icon.png")));
    // A maskable icon is cropped by the launcher, so it fills its square
    // with no rounding of its own and keeps the eagle well inside the
    // safe circle.
    made.push(await onNavy(512, path.join(PUB, "maskable-512.png"), { rounded: false }));

    // ── Inside the app ──────────────────────────────────────────────────
    // 96px for a 44px slot, so it is still sharp on a 2x screen.
    made.push(await bare(96, path.join(SRC, "dolluz-mark-96.png")));
    // And for an email, where it sits at about 28px.
    made.push(await bare(64, path.join(SRC, "dolluz-mark-email.png")));

    // ── favicon.ico ─────────────────────────────────────────────────────
    // NOT linked from index.html, on purpose: the tab uses logo_eagle.png
    // so that it matches dAdmin. This is only for whatever asks for
    // /favicon.ico by hand whatever the page says, such as a bookmark
    // tool or a crawler. It holds the bare eagle, so those agree with the
    // tab rather than contradicting it.
    // 16, 32 and 48 in one file. Written by hand because sharp does not
    // write .ico: the format is a small header, a directory entry per
    // size, and then each image as a PNG, which is allowed since Vista
    // and is what every modern tool does.
    const sizes = [16, 32, 48];
    const pngs = [];
    for (const s of sizes) {
        const tmp = path.join(PUB, `.ico-${s}.png`);
        await bare(s, tmp);
        pngs.push(fs.readFileSync(tmp));
        fs.unlinkSync(tmp);
    }

    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);            // reserved
    header.writeUInt16LE(1, 2);            // 1 = icon
    header.writeUInt16LE(sizes.length, 4);

    const entries = [];
    let offset = 6 + sizes.length * 16;
    sizes.forEach((s, i) => {
        const e = Buffer.alloc(16);
        e.writeUInt8(s === 256 ? 0 : s, 0); // width, 0 means 256
        e.writeUInt8(s === 256 ? 0 : s, 1); // height
        e.writeUInt8(0, 2);                 // colours in palette: none
        e.writeUInt8(0, 3);                 // reserved
        e.writeUInt16LE(1, 4);              // colour planes
        e.writeUInt16LE(32, 6);             // bits per pixel
        e.writeUInt32LE(pngs[i].length, 8);
        e.writeUInt32LE(offset, 12);
        offset += pngs[i].length;
        entries.push(e);
    });

    const ico = path.join(PUB, "favicon.ico");
    fs.writeFileSync(ico, Buffer.concat([header, ...entries, ...pngs]));
    made.push(ico);

    for (const f of made) {
        const rel = path.relative(ROOT, f).replace(/\\/g, "/");
        console.log(`  ${rel}  ${fs.statSync(f).size} bytes`);
    }
}

run().catch((e) => { console.error(e.message); process.exitCode = 1; });
