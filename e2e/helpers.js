// The few things every smoke check needs: get signed in, find a room,
// say something, and find what was said.
//
// Written against what somebody SEES - a label, a button's words, a role -
// rather than against class names wherever there is a choice, so a change
// of styling does not fail the suite and a change of wording does, which
// is the right way round.

const { expect } = require("@playwright/test");
const { team } = require("./accounts");

const CODE_WAIT = 20000;

// ── Signing in ───────────────────────────────────────────────────────────
// Staff and clients use the same card. Staff get a code after the password
// because two-factor is on for dChat; a client who has set a password goes
// straight in. Both paths end on the app, so the caller does not care which
// one was taken.
async function signIn(page, person) {
    await page.goto("/");

    const button = page.getByRole("button", { name: "Sign in" });
    await expect(button).toBeVisible();

    await page.locator("#dz-email").fill(person.email);
    await page.locator("#dz-password").fill(person.password);
    await expect(button).toBeEnabled();
    await button.click();

    // Either the code step, or straight into the app.
    const codeBox = page.locator("#dz-code");
    const rail = page.getByRole("navigation", { name: "Main" });

    const refused = page.locator(".dz-signin-error");

    await Promise.race([
        codeBox.waitFor({ state: "visible", timeout: CODE_WAIT }).catch(() => null),
        rail.waitFor({ state: "visible", timeout: CODE_WAIT }).catch(() => null),
        refused.waitFor({ state: "visible", timeout: CODE_WAIT }).catch(() => null),
    ]);

    // Said plainly, because the two ordinary causes look identical from a
    // twenty second timeout and are not the same problem at all. dChat
    // allows twenty sign-ins from one machine in ten minutes, which the
    // suite can hit if it is run three times in a row.
    if (await refused.isVisible().catch(() => false)) {
        const said = (await refused.textContent()) || "";
        throw new Error(
            /too many/i.test(said)
                ? `dChat is rate limiting this machine: "${said.trim()}" `
                  + "Wait ten minutes and run it again. The suite signs in once per account, "
                  + "so this only happens after several runs close together."
                : `dChat refused the ${person.which} sign-in: "${said.trim()}" `
                  + "Check the login in e2e/accounts.json."
        );
    }

    if (await codeBox.isVisible().catch(() => false)) {
        const code = await codeFromMailSink(person.email);
        if (!code) {
            throw new Error(
                "dChat asked for a one-time code and none could be read. "
                + "Run the API with no SENDGRID_API_KEY so codes are written to .mail-dev, "
                + "or use an account that does not need a code."
            );
        }
        await codeBox.fill(code);
        await page.getByRole("button", { name: /Sign in|Continue/ }).click();
    }

    await expect(rail).toBeVisible({ timeout: CODE_WAIT });
}

// Signing out is two presses on purpose: it ends the session for the
// other Dolluz apps on this browser too, and the menu says so before it
// happens. Both of them are menu items, not buttons.
async function signOut(page) {
    await page.locator(".dz-rail .dz-avatar-button").click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.getByRole("menuitem", { name: /Sign out of everything/i }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
}

// ── The local mail sink ──────────────────────────────────────────────────
// With no SendGrid key the server writes each email into .mail-dev instead
// of sending it, which is the only way a test can complete a one-time code
// without a mailbox. It reads the NEWEST file for this address, so an old
// code from an earlier run cannot be used by mistake.
async function codeFromMailSink(email) {
    const fs = require("fs");
    const path = require("path");
    const dir = path.join(__dirname, "..", ".mail-dev");

    const deadline = Date.now() + CODE_WAIT;
    while (Date.now() < deadline) {
        try {
            const files = fs.readdirSync(dir)
                .map((f) => ({ f, at: fs.statSync(path.join(dir, f)).mtimeMs }))
                .sort((a, b) => b.at - a.at)
                .slice(0, 10);
            for (const { f } of files) {
                const text = fs.readFileSync(path.join(dir, f), "utf8");
                if (!text.toLowerCase().includes(String(email).toLowerCase())) continue;
                const hit = /\b(\d{6})\b/.exec(text);
                if (hit) return hit[1];
            }
        } catch (e) {
            // No sink yet. Keep waiting; it is written when the mail goes.
        }
        await new Promise((r) => setTimeout(r, 500));
    }
    return null;
}

// ── Rooms and messages ───────────────────────────────────────────────────
// The chat list and then the room, both of which are fetched. The waits
// are generous on purpose: this runs against a development server that is
// also compiling, and a flaky suite is one nobody believes.
const LOAD_WAIT = 25000;

// Said plainly wherever it can bite. dChat allows 300 requests a minute
// from one machine, and the screen's own answer to that is thin: the chat
// list says "You are not in a team yet", which is a different problem
// altogether. A test that repeated that would send somebody hunting.
async function refuseIfThrottled(page) {
    const slowDown = page.getByText("Too many requests").first();
    if (await slowDown.isVisible().catch(() => false)) {
        throw new Error(
            "dChat is rate limiting this machine: 300 requests a minute. "
            + "Give it a minute and run the suite again."
        );
    }
}

async function openRoom(page, name) {
    await page.goto("/chats");
    const rooms = page.locator("button.dz-room");

    const slowDown = page.getByText("Too many requests").first();
    await Promise.race([
        rooms.first().waitFor({ state: "visible", timeout: LOAD_WAIT }).catch(() => null),
        slowDown.waitFor({ state: "visible", timeout: LOAD_WAIT }).catch(() => null),
    ]);
    await refuseIfThrottled(page);
    await expect(rooms.first()).toBeVisible({ timeout: LOAD_WAIT });

    const wanted = name ? page.locator("button.dz-room", { hasText: name }).first() : rooms.first();

    // THE FENCE, CHECKED ON THE SCREEN. The suite leaves messages, files
    // and escalations that nobody can delete afterwards. A fixture
    // pointed at a real client would write all of that into somebody's
    // real workspace, so the room's own team tag is read before a single
    // word is typed. Staff see the tag because they are in several
    // teams; a client in one team has no tag to show, and their account
    // cannot reach another team anyway.
    if (team) {
        const tag = wanted.locator(".dz-room-tag").first();
        if (await tag.count()) {
            const says = (await tag.textContent() || "").trim();
            if (says !== team) {
                throw new Error(
                    `The smoke suite may only work in "${team}", and this room belongs to "${says}". `
                    + "Fix e2e/accounts.json before running it again. Nothing was typed."
                );
            }
        }
    }

    await wanted.click();

    const composer = page.getByLabel("Write a message");
    await Promise.race([
        composer.waitFor({ state: "visible", timeout: LOAD_WAIT }).catch(() => null),
        slowDown.waitFor({ state: "visible", timeout: LOAD_WAIT }).catch(() => null),
    ]);
    await refuseIfThrottled(page);
    await expect(composer).toBeVisible({ timeout: LOAD_WAIT });
}

// A breath between checks. The suite drives two browsers at once and the
// server allows 300 requests a minute from one machine, quite rightly; a
// run with no pause in it spends that budget in the first half and then
// fails checks that have nothing wrong with them.
// THESE TWO USED TO SLEEP, AND NOW THEY DO NOT.
//
// Five seconds after every test and twenty before every file. On a run of
// a hundred and ninety that is about twenty minutes of a laptop sitting
// still, which was most of the difference between a suite you run and a
// suite you avoid running.
//
// They were right when they were written. dChat counted its 300 requests a
// minute per machine, so two browsers driven by one suite spent one
// person's allowance between them and the only cure was to go slower. The
// limiter counts per signed-in person now - each account has its own - so
// the thing these were holding back cannot happen.
//
// They are kept as empty functions rather than deleted from the eighty-one
// places that call them. A spec that needs to wait should wait for the
// thing it needs, and every one of them now does.
function settleBetweenTests() {}

// The same, before a file. See the note above.
function settleBeforeFile() {}

async function say(page, words) {
    const box = page.getByLabel("Write a message");
    await box.fill(words);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(box).toHaveValue("");
    return page.locator("article.dz-message", { hasText: words }).last();
}

// A line nobody else will have written, so two runs never find each
// other's messages. No real words, nothing that looks like data.
function uniqueWords(what) {
    return `SMOKE ${what} ${Date.now().toString(36)}`;
}

// Deleting asks first, with the browser's own confirm box. Playwright
// dismisses a dialog nobody is listening for, so the listener goes on
// BEFORE the click or the message quietly survives.
async function remove(page, message) {
    const answer = (d) => d.accept();
    page.on("dialog", answer);
    try {
        // The bubble, not the row: see the note in 02-messages.
        await message.locator(".dz-message-main").hover();
        await message.getByRole("button", { name: "Delete", exact: true }).click();
        await expect(page.getByText("This message was deleted.").last()).toBeVisible();
    } finally {
        page.off("dialog", answer);
    }
}

// Where a signed-in session is kept between specs. Signing in once and
// reusing the cookie is not only faster: dChat allows twenty sign-ins
// from one machine in ten minutes, quite rightly, and a suite that signed
// in afresh for every check would lock itself out halfway through.
const path = require("path");
const STATE = {
    staff: path.join(__dirname, ".auth", "staff.json"),
    client: path.join(__dirname, ".auth", "client.json"),
};


// ── CLEARING UP THE TASKS A RUN MAKES ────────────────────────────────────
// Every task these specs create is named "SMOKE ...", and before this
// existed every one of them stayed. Twenty-nine were sitting In progress
// by the second full run, which is not only untidy: the Tickets page is a
// list, and a list that grows by a dozen a run stops being testable.
//
// It cancels them the way a person would, through the two step flow: the
// assigner asks, the owner accepts. No other route exists and none should.
// Both sides are the smoke accounts, so nobody else's task can be reached
// by this even in principle - the list it works from is the one the smoke
// account can see, and it touches nothing whose title it did not write.
//
// Never throws. Tidying up is not the test, and a cleanup that failed the
// run would hide the result the run was for. What it could not clear it
// says out loud, because a leftover nobody mentions is a leftover nobody
// fixes.
const SMOKE_TITLE = /^SMOKE /;

// ── THE NEW TASK FORM MUST BE POINTED AT THE SMOKE WORKSPACE ─────────────
// The form opens on the viewer's FIRST workspace, and for the smoke staff
// account that is a real client's, not ours. Left alone, every task these
// specs made was assigned to a real client's user: forty of them, none of
// which the smoke client could see, which is why the client side of every
// Tickets test failed while the staff side passed.
//
// It is also the rule: tests touch the Smoke Test Client and nothing else.
// So the workspace is chosen by name before anything is typed. The picker
// only appears when the viewer is in more than one workspace, which is why
// this is allowed to find nothing.
// ── THE ONE TO ONE CHAT WITH THE SMOKE CLIENT ───────────────────────────
// A task card lands in the DM between the two people on the task, and the
// Send dropdown is only drawn in a DM. Both were being looked for in
// "smoke-room", which matches the word SMOKE and is a channel: no card, no
// dropdown, and nothing on screen to say why.
//
// The room is found through the API rather than by its name on the list,
// because a DM is named after the other person and that name is theirs to
// change.
async function openClientDm(page) {
    const api = process.env.SMOKE_API || "http://localhost:4015";
    const rooms = await page.request
        .get(`${api}/api/v1/conversations`)
        .then(async (r) => (await r.json()).conversations || [])
        .catch(() => []);

    const dm = rooms.find(
        (c) => c.kind === "dm" && !c.archived
            && (c.members || []).some((m) => String(m.member_key || "").startsWith("c:"))
    );
    expect(dm, "no one to one chat with a client account to open").toBeTruthy();

    await page.goto(`/chats/${dm.conversation_id}`);
    await expect(page.getByLabel("Write a message")).toBeVisible({ timeout: LOAD_WAIT });
    return dm;
}

async function pickSmokeWorkspace(page) {
    const picker = page.getByLabel("Workspace");
    if (!(await picker.count())) return;
    const wanted = await picker
        .locator("option")
        .filter({ hasText: team })
        .first()
        .getAttribute("value")
        .catch(() => null);
    if (wanted) await picker.selectOption(wanted);
}

async function tidySmokeTasks(staffPage, clientPage) {
    const sides = [staffPage, clientPage].filter(Boolean);
    if (!sides.length) return;

    const mine = async (page) => {
        try {
            const res = await page.request.get("/api/v1/tickets?status=in_progress");
            if (!res.ok()) return [];
            const body = await res.json();
            return (body.tickets || []).filter((t) => SMOKE_TITLE.test(String(t.title || "")));
        } catch (e) {
            return [];
        }
    };

    const post = async (page, url, data) => {
        try {
            const res = await page.request.post(url, { data });
            return res.ok();
        } catch (e) {
            return false;
        }
    };

    const seen = new Map();
    for (const page of sides) for (const t of await mine(page)) seen.set(t.ticket_id, t);
    if (!seen.size) return;

    const left = [];
    for (const [id, t] of seen) {
        // Whoever may ask, asks; whoever may answer, answers. The server
        // decides which of the two is which, and refuses the other, so
        // trying both sides is how this stays true however the task was set
        // up rather than assuming the staff side raised it.
        let asked = false;
        for (const page of sides) {
            if (await post(page, `/api/v1/tickets/${id}/cancel`, { reason: "Smoke test cleanup" })) {
                asked = true;
                break;
            }
        }
        let gone = false;
        if (asked) {
            for (const page of sides) {
                if (await post(page, `/api/v1/tickets/${id}/cancel/answer`, { accept: true })) {
                    gone = true;
                    break;
                }
            }
        }
        if (!gone) left.push(`${id} ${t.title}`);
    }

    if (left.length) {
        console.log(`smoke cleanup: ${left.length} task(s) left behind: ${left.join(", ")}`);
    }
}

module.exports = {
    tidySmokeTasks,
    openClientDm,
    pickSmokeWorkspace,
    signIn, signOut, openRoom, say, remove, uniqueWords, codeFromMailSink, refuseIfThrottled,
    settleBetweenTests, settleBeforeFile, STATE,
};
