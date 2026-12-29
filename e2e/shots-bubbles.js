// A LOOK AT THE MESSAGE BUBBLES, WITH MESSAGES ACTUALLY IN THE ROOM.
//
//   node e2e/shots-bubbles.js
//
// Written on 28 December, after short messages were found broken into two
// lines in a bubble 83px wide with most of the window empty beside them.
// The earlier page sweep missed it because every room it opened was empty,
// so there was no bubble on screen to measure. This one opens a room that
// has messages in it and measures the bubbles themselves.
//
// WHAT IT CHECKS, at 1366 and 1920:
//
//   - a short message is ONE line, not broken at a word
//   - the bubble is as wide as its words, not as wide as its longest word
//   - a long message still stops at the cap and wraps
//   - my messages sit against the right edge of the row, theirs the left
//
// The pictures go in e2e/screens, which is gitignored: a screenshot of a
// development machine holds real names and real rooms.
//
// IT NEVER REACHES A DOLLUZ SERVER. Everything that is not localhost is
// refused at the door.

const fs = require("fs");
const path = require("path");
const { chromium } = require("@playwright/test");
const { STATE } = require("./helpers");

const OUT = path.join(__dirname, "screens");
const BASE = process.env.SMOKE_URL || "http://localhost:3000";
const ROOM = process.env.BUBBLE_ROOM || "/chats/10";

const SIZES = [
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1920x1080", width: 1920, height: 960 },
];

// Long enough that it must wrap at any sane cap.
const LONG = "A much longer message, written to see whether the bubble still "
    + "stops at the cap instead of running the whole way across the window, "
    + "because a bubble that never wraps is as wrong as one that always does, "
    + "and this sentence is long enough to prove which of the two it is.";

const notes = [];

async function run() {
    fs.mkdirSync(OUT, { recursive: true });
    for (const f of fs.readdirSync(OUT)) {
        if (f.startsWith("bubbles-") && f.endsWith(".png")) fs.unlinkSync(path.join(OUT, f));
    }

    const browser = await chromium.launch({ channel: "chrome" });

    for (const size of SIZES) {
        const ctx = await browser.newContext({
            storageState: STATE.staff,
            viewport: { width: size.width, height: size.height },
        });
        await ctx.route("**/*", (route) => {
            const url = route.request().url();
            if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) || url.startsWith("data:")) {
                return route.continue();
            }
            return route.abort();
        });

        const page = await ctx.newPage();
        await page.goto(`${BASE}${ROOM}`);
        try {
            await page.waitForSelector(".dz-message-body", { timeout: 20000 });
        } catch (e) {
            notes.push(`${size.tag}: no messages in ${ROOM}, so there was nothing to measure`);
            await ctx.close();
            continue;
        }
        await page.waitForTimeout(1200);
        await page.screenshot({ path: path.join(OUT, `bubbles-${size.tag}.png`) });

        const seen = await page.evaluate((long) => {
            const read = () => [...document.querySelectorAll(".dz-message")].map((row) => {
                const body = row.querySelector(".dz-message-body");
                const prose = row.querySelector(".dz-prose p");
                if (!body) return null;
                const box = body.getBoundingClientRect();
                const rowBox = row.getBoundingClientRect();
                const line = prose ? parseFloat(getComputedStyle(prose).lineHeight) : 0;
                return {
                    mine: row.classList.contains("is-mine"),
                    text: (prose ? prose.textContent : "").slice(0, 30),
                    words: prose ? prose.textContent.trim().split(/\s+/).length : 0,
                    w: Math.round(box.width),
                    lines: prose && line
                        ? Math.round(prose.getBoundingClientRect().height / line) : 0,
                    fromLeft: Math.round(box.left - rowBox.left),
                    fromRight: Math.round(rowBox.right - box.right),
                };
            }).filter(Boolean);

            const before = read();

            // The other person's side. A room may have nothing from them
            // today, so one of mine is borrowed and the class taken off.
            let theirs = null;
            const row = document.querySelector(".dz-message.is-mine");
            if (row) {
                row.classList.remove("is-mine");
                theirs = read()[0];
                row.classList.add("is-mine");
            }

            // And one stretched on purpose, to see the cap hold.
            let stretched = null;
            const victim = document.querySelector(".dz-message .dz-prose p");
            if (victim) {
                const was = victim.textContent;
                victim.textContent = long;
                stretched = read()[0];
                victim.textContent = was;
            }

            const rowWidth = document.querySelector(".dz-message")
                ? Math.round(document.querySelector(".dz-message").getBoundingClientRect().width)
                : 0;
            return { before, theirs, stretched, rowWidth };
        }, LONG);

        for (const one of seen.before) {
            // A SHORT MESSAGE IS ONE LINE. Anything under a dozen words had
            // no business wrapping in a window this wide.
            if (one.words > 0 && one.words <= 12 && one.lines > 1) {
                notes.push(`${size.tag}: "${one.text}" is ${one.words} words and takes`
                    + ` ${one.lines} lines in a bubble ${one.w} wide`);
            }
            if (one.mine && one.fromRight > 2) {
                notes.push(`${size.tag}: my bubble sits ${one.fromRight} short of the right edge`);
            }
        }

        if (seen.theirs && seen.theirs.fromLeft > 2) {
            notes.push(`${size.tag}: their bubble sits ${seen.theirs.fromLeft} in from the left edge`);
        }

        if (seen.stretched) {
            if (seen.stretched.lines < 2) {
                notes.push(`${size.tag}: a long message did not wrap at all`);
            }
            if (seen.stretched.w >= seen.rowWidth) {
                notes.push(`${size.tag}: a long message ran the whole width of the row`);
            }
        }

        await ctx.close();
    }

    await browser.close();

    console.log("");
    if (!notes.length) {
        console.log("Short messages on one line, long ones capped, each side on its own edge.");
    } else {
        for (const n of notes) console.log(`  ${n}`);
    }
    const shots = fs.readdirSync(OUT).filter((f) => f.startsWith("bubbles-"));
    console.log(`\n${shots.length} pictures in e2e/screens`);
    for (const f of shots) console.log(`  ${f}`);
}

run().catch((e) => {
    console.error(e.message);
    process.exit(1);
});
