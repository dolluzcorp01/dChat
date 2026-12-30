// ============================================================================
//  THE SUITE'S OWN `test`, WHICH IS PLAYWRIGHT'S WITH A FENCE AROUND IT.
//
//  Every spec takes `test` from here rather than from @playwright/test. The
//  only difference is a guard that nobody has to remember: whatever a check
//  does, if a page in it ends up inside a chat room that does not belong to
//  the smoke client, the check fails and says which client it reached.
//
//  WHY A GUARD AS WELL AS THE TWO FENCES. The chat list fence reads a tag
//  off a row and the one to one helper asks the server which team a chat is
//  in, and both of those only run when a check goes through them. The run on
//  29 December opened a real customer's direct message through a helper that
//  had no fence at all, and nothing noticed until somebody read a page
//  snapshot afterwards. A fence you have to call is a fence somebody forgets.
//
//  HOW IT WATCHES. Every context a worker opens is watched, including the
//  ones a spec makes itself with browser.newContext, because they all come
//  from the one browser this file wraps. Each page in them reports where it
//  navigates; an address that looks like a room is checked against the teams
//  the smoke client owns, through the server, and anything outside is kept
//  until the end of the check and then thrown.
//
//  WHAT IT CANNOT SEE, SAID PLAINLY. A client account cannot read the
//  workspace list, so on a client page the check stands aside. That is safe
//  for the reason the screen fence gives: a client is in one team and the
//  server will not show them another.
//
//  IT NEVER STOPS A CHECK MID-WAY. The checking is asynchronous and the
//  answers are gathered at the end of the test, so the guard cannot change
//  the timing of what it is watching. It reports; it does not interfere.
// ============================================================================

const base = require("@playwright/test");
const { team } = require("./accounts");
const { strayRoomIn } = require("./helpers");

// One list per worker, emptied at the start of every check. Tests inside a
// worker run one at a time, so this cannot mix two checks up.
let pending = [];
let watched = new WeakSet();

function watchPage(page) {
    if (watched.has(page)) return;
    watched.add(page);
    page.on("framenavigated", (frame) => {
        if (frame !== page.mainFrame()) return;
        const url = frame.url();
        pending.push(
            strayRoomIn(page, url)
                .then((whose) => (whose ? { url, whose } : null))
                // A page closed mid-answer, or a server that did not reply,
                // is not evidence of anything. Silence beats a false alarm.
                .catch(() => null)
        );
    });
}

function watchContext(context) {
    if (watched.has(context)) return;
    watched.add(context);
    for (const page of context.pages()) watchPage(page);
    context.on("page", watchPage);
}

const test = base.test.extend({
    // WORKER SCOPED. Wraps the browser once so that every context a spec
    // makes for itself is watched too, not only the one Playwright hands it.
    fencedBrowser: [
        async ({ browser }, use) => {
            const made = browser.newContext.bind(browser);
            browser.newContext = async (...args) => {
                const context = await made(...args);
                watchContext(context);
                return context;
            };
            try {
                await use(browser);
            } finally {
                browser.newContext = made;
            }
        },
        { scope: "worker", auto: true },
    ],

    // TEST SCOPED. Reads the verdicts once the check is over. It asks for
    // the browser rather than a context on purpose: asking for a context
    // would make Playwright open one for every check, including the many
    // that make their own and never touch it.
    roomFence: [
        async ({ browser }, use) => {
            pending = [];
            for (const open of browser.contexts()) watchContext(open);

            await use();

            if (!team) return;
            const found = (await Promise.all(pending)).filter(Boolean);
            pending = [];
            if (!found.length) return;

            const where = [...new Set(found.map((f) => `${f.url} (${f.whose})`))];
            throw new Error(
                `This check opened a chat outside "${team}": ${where.join(", ")}. `
                + "The smoke suite works in the smoke client and nowhere else. "
                + "Nothing it typed can be undone in somebody's real workspace, "
                + "so look at what this check wrote before running it again."
            );
        },
        { auto: true },
    ],
});

module.exports = { test, expect: base.expect };
