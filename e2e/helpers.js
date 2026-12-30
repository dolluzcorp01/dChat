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

// Where the suite's own copy of the API answers. The fast runner starts one
// on a spare port and points the built front end at it; with neither set,
// the ordinary development port.
const API = () => process.env.REACT_APP_API || process.env.SMOKE_API || "http://localhost:4015";

// ── THE FENCE, IN DATA RATHER THAN ON THE SCREEN ─────────────────────────
//
// The screen fence reads a tag off a row. That works on the chat list and
// nowhere else: a one to one chat has no tag, and the helper that opened one
// took the first it found with a client in it, which on this account is a
// real customer's. It opened one. Nothing was typed, because the test
// stopped on a disabled button first, but that was luck and not a fence.
//
// So the teams the suite may work in are looked up once per page, by the
// client's name, and a room is checked against that list by its team.
//
// A CLIENT ACCOUNT CANNOT ANSWER THIS. The workspace list is staff only. A
// client is in exactly one team and the server will not show them another,
// which is the same reason the screen fence skips a row with no tag, so when
// the list cannot be read the check stands aside rather than failing.
const fencedTeams = new WeakMap();

async function smokeTeamIds(page) {
    if (!team) return null;                       // no fence asked for
    if (!fencedTeams.has(page)) {
        fencedTeams.set(page, (async () => {
            try {
                const res = await page.request.get(`${API()}/api/v1/workspaces`);
                if (!res.ok()) return null;       // a client, or not signed in
                const body = await res.json();
                const mine = (body.workspaces || [])
                    .filter((w) => String(w.client_name || "").trim() === team)
                    .map((w) => Number(w.team_id));
                return mine.length ? new Set(mine) : null;
            } catch (e) {
                return null;
            }
        })());
    }
    return fencedTeams.get(page);
}

// One room, by id, as the server describes it. Used by the fence below and
// by the guard that watches every page.
async function roomById(page, id) {
    try {
        const res = await page.request.get(`${API()}/api/v1/conversations`);
        if (!res.ok()) return null;
        const body = await res.json();
        return (body.conversations || [])
            .find((c) => Number(c.conversation_id) === Number(id)) || null;
    } catch (e) {
        return null;
    }
}

// The name of the client a team belongs to, for the words of a refusal.
async function clientOfTeam(page, teamId) {
    try {
        const res = await page.request.get(`${API()}/api/v1/workspaces`);
        if (!res.ok()) return "another workspace";
        const body = await res.json();
        const hit = (body.workspaces || []).find((w) => Number(w.team_id) === Number(teamId));
        return (hit && hit.client_name) || "another workspace";
    } catch (e) {
        return "another workspace";
    }
}

// The one sentence every refusal says, so a stray room reads the same
// wherever it was caught.
function outsideTheFence(what, whose) {
    return `The smoke suite may only work in "${team}", and ${what} belongs to `
        + `"${whose}". Fix e2e/accounts.json, or the fixture, before running it `
        + "again. Nothing was typed.";
}

// ── IS THIS ROOM ONE WE MAY BE IN? ───────────────────────────────────────
//
// Answers with the client's name when the room is outside the fence, and
// with null when it is inside it, when there is no fence, when the address
// is not a room, or when the question cannot be answered at all. Silence
// means "nothing to report", never "it is fine": the only account that
// cannot answer is a client, and a client cannot reach another team.
async function strayRoomIn(page, url) {
    if (!team) return null;
    const hit = /\/chats\/(\d+)/.exec(String(url || ""));
    if (!hit) return null;

    const allowed = await smokeTeamIds(page);
    if (!allowed) return null;

    const room = await roomById(page, hit[1]);
    if (!room) return null;                      // gone, or not ours to see
    if (allowed.has(Number(room.team_id))) return null;

    return await clientOfTeam(page, room.team_id);
}

// The same question, asked of the page as it stands, and thrown rather
// than reported. openRoom calls this after the click, so a room that the
// screen fence could not judge is still judged before a word is typed.
async function refuseStrayRoom(page) {
    const whose = await strayRoomIn(page, page.url());
    if (whose) throw new Error(outsideTheFence("this room", whose));
}

// ── ANSWERING dCHAT'S OWN "ARE YOU SURE" ─────────────────────────────────
//
// Deleting a message, deleting a file and assigning a task all ask first,
// and since the confirm box became dChat's own window rather than the
// browser's, a listener for the browser's dialog event answers nothing. The
// box sat open while the suite waited for a result behind it, and eighteen
// checks failed on a question nobody had pressed.
//
// The confirm button is the last one in the dialog's foot, which is where
// src/ui/Confirm.js puts it, whatever its words are.
async function confirmYes(page, label) {
    const box = page.getByRole("alertdialog").first();
    await expect(box, "dChat did not ask before doing it").toBeVisible({ timeout: 10000 });
    const yes = label
        ? box.getByRole("button", { name: label }).first()
        : box.locator(".dz-modal-foot button").last();
    await yes.click();
    await expect(box).toBeHidden({ timeout: 10000 });
}

// And the other answer, for the checks that cancel.
async function confirmNo(page) {
    const box = page.getByRole("alertdialog").first();
    await expect(box).toBeVisible({ timeout: 10000 });
    await box.getByRole("button", { name: "Cancel" }).first().click();
    await expect(box).toBeHidden({ timeout: 10000 });
}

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
                + "The fast runner starts an API of its own with no SENDGRID_API_KEY, "
                + "which writes codes to .mail-dev; check that it came up on "
                + `${process.env.REACT_APP_API || "the smoke API port"}.`
            );
        }
        await codeBox.fill(code);

        // TRUST THIS BROWSER, so the next run is not another code.
        //
        // A trusted browser is one browser now, named by a cookie of its
        // own, so ticking this is the only way an automated sign-in can
        // ever skip the code step. The cookie is saved with the rest of
        // the session state and put back on the next run; see
        // rememberDevice below and e2e/auth.setup.js.
        const trust = page.locator('.dz-check--block input[type="checkbox"]');
        if (await trust.isVisible().catch(() => false)) {
            // SMOKE STEP: the label has to say which browser it means.
            // It used to promise "any browser you sign in from", which
            // stopped being true when trust became per browser, and a
            // sign-in screen that lies about what a tick box does is a
            // bug whether or not anything behaves wrongly.
            const says = (await page.locator(".dz-check--block span").first().textContent()) || "";
            expect(says, "the trust checkbox must say it is this browser only")
                .toMatch(/this browser only/i);
            await trust.check().catch(() => {});
        }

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
    //
    // THE CLIENT TAG, NOT THE FIRST TAG. A row can carry three: the team
    // chat marker that says "Team chat", the client's name, and "Archived".
    // Reading the first of them refused the suite its own team chat, which
    // is a marker and not a client. The marker has a class of its own, and
    // "Archived" is matched by its word, so what is left is the client.
    if (team) {
        const tags = wanted.locator(".dz-room-tag:not(.dz-room-tag--team)");
        const words = (await tags.allTextContents())
            .map((t) => (t || "").trim())
            .filter((t) => t && t !== "Archived");
        if (words.length && words[0] !== team) {
            throw new Error(outsideTheFence("this room", words[0]));
        }
    }

    await wanted.click();

    // AND THE SAME QUESTION ASKED OF THE SERVER. The tag is only drawn for
    // somebody in more than one workspace, so on a client's screen, or on a
    // staff account with one team, the check above sees nothing to read.
    await refuseStrayRoom(page);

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

// Deleting asks first, in dChat's own window since the confirm box stopped
// being the browser's. The listener for the browser's dialog event stays on
// anyway: it costs nothing, and it keeps the suite honest if a plain
// confirm() ever creeps back in somewhere.
async function remove(page, message) {
    const answer = (d) => d.accept();
    page.on("dialog", answer);
    try {
        // The bubble, not the row: see the note in 02-messages.
        await message.locator(".dz-message-main").hover();
        await message.getByRole("button", { name: "Delete", exact: true }).click();
        await confirmYes(page, "Delete");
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
    const rooms = await page.request
        .get(`${API()}/api/v1/conversations`)
        .then(async (r) => (await r.json()).conversations || [])
        .catch(() => []);

    // FENCED. "The first chat with a client in it" is whichever room spoke
    // most recently, and on the smoke staff account that is a real
    // customer's. Only a team belonging to the smoke client will do.
    const allowed = await smokeTeamIds(page);
    const mine = allowed
        ? rooms.filter((c) => allowed.has(Number(c.team_id)))
        : rooms;

    const dm = mine.find(
        (c) => c.kind === "dm" && !c.archived
            && (c.members || []).some((m) => String(m.member_key || "").startsWith("c:"))
    );
    expect(
        dm,
        allowed
            ? `no one to one chat with the ${team} client account to open. `
              + "The smoke client has to have a direct message with the smoke "
              + "staff account before these checks can run."
            : "no one to one chat with a client account to open"
    ).toBeTruthy();

    await page.goto(`/chats/${dm.conversation_id}`);
    await refuseStrayRoom(page);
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

// ── THE BROWSER THE SUITE SIGNS IN FROM ──────────────────────────────────
// One cookie, kept between runs, so dChat recognises this browser and the
// code step is a first-run cost rather than a per-run one. It is saved on
// its own rather than taken out of the session state, because the session
// expires and the trust does not.
//
// It holds nothing but a random value dChat issued. Losing the file costs
// one emailed code.
const DEVICE = path.join(__dirname, ".auth", "device.json");

const DEVICE_COOKIE = "dChat_device";

// Put last run's browser name back, before anybody signs in.
async function wearKnownDevice(context) {
    const fs = require("fs");
    try {
        const saved = JSON.parse(fs.readFileSync(DEVICE, "utf8"));
        if (!Array.isArray(saved) || !saved.length) return false;
        await context.addCookies(saved);
        return true;
    } catch (e) {
        return false;               // no file yet, which is the first run
    }
}

// And keep it for the next one.
async function rememberDevice(context) {
    const fs = require("fs");
    try {
        const all = await context.cookies();
        const mine = all.filter((c) => c.name === DEVICE_COOKIE);
        if (!mine.length) return false;
        fs.mkdirSync(path.dirname(DEVICE), { recursive: true });
        fs.writeFileSync(DEVICE, JSON.stringify(mine, null, 2));
        return true;
    } catch (e) {
        return false;
    }
}

module.exports = {
    tidySmokeTasks,
    confirmYes, confirmNo,
    smokeTeamIds, roomById, clientOfTeam, outsideTheFence,
    refuseStrayRoom, strayRoomIn, API,
    wearKnownDevice, rememberDevice, DEVICE,
    openClientDm,
    pickSmokeWorkspace,
    signIn, signOut, openRoom, say, remove, uniqueWords, codeFromMailSink, refuseIfThrottled,
    settleBetweenTests, settleBeforeFile, STATE,
};
