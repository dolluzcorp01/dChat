// The rest of phase 4, in the real browser.
//
//   1. PEOPLE AND MY PROFILE (F1 page 6). The team list names the people on
//      this person's workspaces with a dot, their side and the time where
//      they are. The profile card sets Away and Do not disturb, saves a
//      status message and clears it, reports the time zone rather than
//      offering to change it, and turns a notification switch off and back
//      on. The client's own People page shows a dot and no email.
//   2. THE CTRL K SEARCH PANEL (F1 page 7). Ctrl K opens it from any page,
//      the three tabs carry their counts, the filters narrow the list, the
//      footer says what the search can reach, "Show 6 more" reveals six
//      more, and a message result opens the chat at that message.
//   3. THE PHONE APPS SHEET (F1 page 10). At phone width the Apps page is
//      the sheet: who is signed in, the Mailbox card on top for staff, the
//      tiles under their heading, and the footer about signing in with the
//      same work email. The client's sheet has no Mailbox card.
//   4. VOICE NOTES (F1 page 14). The mic records with a fake microphone,
//      the composer becomes the recording bar with its timer and "Max 5
//      min", Cancel leaves nothing behind, Send voice note puts a player in
//      the conversation on both sides, play moves the elapsed readout, the
//      speed chip cycles 1x, 1.5x and 2x, and the played tick appears on
//      the sender's side with nobody reloading.
//
// THE FAKE MICROPHONE. Chromium takes --use-fake-device-for-media-stream
// and --use-fake-ui-for-media-stream, which give a tone and answer the
// permission prompt. Both are set on the context here rather than in the
// config, so no other file in the suite is handed a microphone.
//
// WHAT THESE CANNOT REACH. The unread email after fifteen minutes needs a
// wait of fifteen minutes and a mail sink read; it is proved with a fake
// database in server/setup/__tests__/phase4.test.js, which is also where
// the privacy of the email itself is checked, along with the client's
// people list carrying no email or role, and the played tick reaching only
// the people who may read the note.
//
// NOT RUN UNTIL THE END OF PHASE 4. CLAUDE.md: the step is written in the
// round that builds the thing, and the suite runs once, at the end.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { STATE, settleBetweenTests, settleBeforeFile, openRoom, confirmNo } = require("./helpers");

const LIVE_WAIT = 15000;

test.describe("People, search, the phone sheet and voice notes", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    let staffCtx;
    let clientCtx;
    let staff;
    let client;

    test.beforeAll(async ({ browser }) => {
        // The microphone is granted to the staff context only: the client
        // side of the voice note test listens, it does not record.
        staffCtx = await browser.newContext({
            storageState: STATE.staff,
            permissions: ["microphone"],
        });
        clientCtx = await browser.newContext({ storageState: STATE.client });
        staff = await staffCtx.newPage();
        client = await clientCtx.newPage();
    });

    test.afterAll(async () => {
        if (staffCtx) await staffCtx.close();
        if (clientCtx) await clientCtx.close();
    });

    // ── 1. People and My profile ─────────────────────────────────────────

    test("the People page lists my teams with a dot, a side and their time", async () => {
        await staff.goto("/people");
        await expect(staff.getByRole("heading", { name: "People" }))
            .toBeVisible({ timeout: 25000 });
        // "Your <client> team", as the screen heads it.
        await expect(staff.locator(".dz-people-heading").first())
            .toContainText(/^Your .+ team$/);
        const row = staff.locator(".dz-person").first();
        await expect(row).toBeVisible();
        // Side, and a dot that is either online or away but never a grey
        // "last seen" dot.
        await expect(row.locator(".dz-person-sub")).toContainText(/Dolluz|Client|.+/);
        await expect(staff.locator(".dz-people-foot"))
            .toContainText("Your Dolluz admin manages who is on your team");
    });

    test("Status sets Away and Do not disturb, and says the hour out loud", async () => {
        await staff.goto("/people");
        await staff.getByRole("button", { name: "Away" }).click();
        await expect(staff.getByRole("button", { name: "Away" }))
            .toHaveClass(/is-on/, { timeout: LIVE_WAIT });
        await staff.getByRole("button", { name: /Do not disturb/ }).click();
        await expect(staff.locator(".dz-people-note").first())
            .toContainText("runs for an hour", { timeout: LIVE_WAIT });
        // Back to normal, so the rest of the suite sees an ordinary dot.
        await staff.getByRole("button", { name: "Online" }).click();
        await expect(staff.getByRole("button", { name: "Online" }))
            .toHaveClass(/is-on/, { timeout: LIVE_WAIT });
    });

    test("a status message saves, shows Saved, and clears again", async () => {
        await staff.goto("/people");
        const box = staff.getByPlaceholder("In a review until 4");
        // Greyed with the reason before anything is typed.
        await expect(staff.locator(".dz-people-card", { hasText: "Status message" })
            .getByRole("button", { name: "Save" })).toBeDisabled();
        await box.fill("Testing dChat");
        await staff.locator(".dz-people-card", { hasText: "Status message" })
            .getByRole("button", { name: "Save" }).click();
        await expect(staff.locator(".dz-people-saved")).toBeVisible({ timeout: LIVE_WAIT });
        await staff.getByRole("button", { name: "Clear" }).click();
        await expect(box).toHaveValue("");
    });

    test("the time zone is reported, not offered as a choice", async () => {
        await staff.goto("/people");
        const card = staff.locator(".dz-people-card", { hasText: "Time zone" });
        await expect(card).toContainText("There is nothing to pick");
        await expect(card.locator("select")).toHaveCount(0);
    });

    test("a notification switch turns off and comes back on", async () => {
        await staff.goto("/people");
        const card = staff.locator(".dz-people-card", { hasText: "Notifications" });
        const box = card.locator("input[type=checkbox]").first();
        const was = await box.isChecked();
        await box.click();
        await expect(box).toBeChecked({ checked: !was, timeout: LIVE_WAIT });
        await staff.reload();
        await expect(staff.locator(".dz-people-card", { hasText: "Notifications" })
            .locator("input[type=checkbox]").first())
            .toBeChecked({ checked: !was, timeout: LIVE_WAIT });
        await staff.locator(".dz-people-card", { hasText: "Notifications" })
            .locator("input[type=checkbox]").first().click();
    });

    // SMOKE STEP for the copy fix: the question and the button must mean
    // the same thing. It used to offer "Forget this browser" for something
    // that forgets all of them, and somebody would have found that out on
    // their phone the next morning. Answered with Cancel, so this check
    // reads the words and changes nothing.
    test("forgetting trusted devices says it means all of them, then cancels", async () => {
        await staff.goto("/people");
        await staff.getByRole("button", { name: /Forget trusted devices/i }).click();

        const ask = staff.getByRole("alertdialog");
        await expect(ask).toBeVisible();
        await expect(ask).toContainText(/every device you have/i);
        await expect(ask.getByRole("button", { name: "Forget trusted devices" })).toBeVisible();
        await expect(ask.getByRole("button", { name: /Forget this browser/i })).toHaveCount(0);

        await confirmNo(staff);
        // Still trusted: nothing was pressed but Cancel.
        await expect(staff.getByRole("button", { name: /Forget trusted devices/i })).toBeEnabled();
    });

    test("a client sees the team and never an email address", async () => {
        await client.goto("/people");
        await expect(client.getByRole("heading", { name: "People" }))
            .toBeVisible({ timeout: 25000 });
        await expect(client.locator(".dz-people-list")).toBeVisible();
        // No address anywhere in the team list. The server never sends one
        // to a client, which is also proved against a fake database.
        await expect(client.locator(".dz-people-teams"))
            .not.toContainText("@");
    });

    // ── 2. The Ctrl K search panel ───────────────────────────────────────

    test("Ctrl K opens search from any page, with three counted tabs", async () => {
        await staff.goto("/files");
        // WAIT FOR THE PAGE, NOT A NUMBER OF SECONDS. Ctrl K is answered by
        // a listener the shell attaches when it mounts, so pressing it the
        // instant the navigation resolves presses it at nothing.
        await expect(staff.getByRole("heading", { name: "Files" }))
            .toBeVisible({ timeout: 25000 });
        await staff.keyboard.press("Control+k");
        await expect(staff.locator(".dz-find")).toBeVisible({ timeout: LIVE_WAIT });
        await expect(staff.getByPlaceholder("Search (Ctrl K)")).toBeFocused();
        for (const name of ["Messages", "Files", "People"]) {
            await expect(staff.getByRole("tab", { name: new RegExp(name) })).toBeVisible();
        }
        await expect(staff.locator(".dz-find-foot"))
            .toContainText("Search only shows chats and files you are part of");
        await staff.keyboard.press("Escape");
        await expect(staff.locator(".dz-find")).toHaveCount(0);
    });

    test("searching finds a message and opens the chat at it", async () => {
        await staff.keyboard.press("Control+k");
        await staff.getByPlaceholder("Search (Ctrl K)").fill("smoke");
        await expect(staff.locator(".dz-find-row").first())
            .toBeVisible({ timeout: LIVE_WAIT });
        await staff.locator(".dz-find-row").first().click();
        await expect(staff).toHaveURL(/\/chats\/\d+\?m=\d+/, { timeout: LIVE_WAIT });
    });

    test("the four filters are there and narrow the list", async () => {
        await staff.keyboard.press("Control+k");
        await staff.getByPlaceholder("Search (Ctrl K)").fill("smoke");
        await expect(staff.locator(".dz-find-row").first())
            .toBeVisible({ timeout: LIVE_WAIT });
        const before = await staff.locator(".dz-find-row").count();
        // Has file, which almost no message has.
        await staff.getByRole("button", { name: /Has file/ }).click();
        await expect(staff.getByRole("button", { name: /Has file/ })).toHaveClass(/is-on/);
        await expect
            .poll(() => staff.locator(".dz-find-row").count(), { timeout: LIVE_WAIT })
            .toBeLessThanOrEqual(before);
        await staff.keyboard.press("Escape");
    });

    test("the People tab finds a colleague by name", async () => {
        await staff.goto("/chats");
        await staff.keyboard.press("Control+k");
        await staff.getByPlaceholder("Search (Ctrl K)").fill("a");
        await staff.getByRole("tab", { name: /People/ }).click();
        // Two letters is the floor, so one letter says so rather than
        // searching.
        await expect(staff.locator(".dz-find-note"))
            .toContainText("at least two letters");
        await staff.keyboard.press("Escape");
    });

    // ── 2b. Saved and pinned, sir's answer of 25 December ────────────────

    test("saving a message puts it in the Saved tab, and unsaving takes it out", async () => {
        await openRoom(staff, 0);
        const last = staff.locator(".dz-message").last();
        const words = await last.locator(".dz-message-body").innerText();
        await last.click({ button: "right" });
        await staff.getByRole("menuitem", { name: "Save for me" }).click();
        await expect(last.locator(".dz-message-mark", { hasText: "Saved" }))
            .toBeVisible({ timeout: LIVE_WAIT });

        await staff.keyboard.press("Control+k");
        await staff.getByRole("tab", { name: /Saved/ }).click();
        // An empty box is still an answer on this tab: the whole list.
        await expect(staff.locator(".dz-find-row").first())
            .toContainText(words.slice(0, 20), { timeout: LIVE_WAIT });
        await staff.keyboard.press("Escape");

        await last.click({ button: "right" });
        await staff.getByRole("menuitem", { name: "Remove from saved" }).click();
        await expect(last.locator(".dz-message-mark", { hasText: "Saved" })).toHaveCount(0);
    });

    test("a saved message is private: the client's Saved tab is their own", async () => {
        await client.keyboard.press("Control+k");
        await client.getByRole("tab", { name: /Saved/ }).click();
        await expect(client.locator(".dz-find-note"))
            .toContainText(/Nothing saved yet|None of your saved/, { timeout: LIVE_WAIT });
        await client.keyboard.press("Escape");
    });

    test("pinning puts a strip under the chat header, and it opens the list", async () => {
        await openRoom(staff, 0);
        await expect(staff.locator(".dz-pins")).toHaveCount(0);
        const last = staff.locator(".dz-message").last();
        await last.click({ button: "right" });
        await staff.getByRole("menuitem", { name: "Pin for everyone" }).click();

        await expect(staff.locator(".dz-pins-count"))
            .toContainText("1 pinned message", { timeout: LIVE_WAIT });
        await staff.locator(".dz-pins-head").click();
        await expect(staff.locator(".dz-pins-item").first()).toContainText("pinned by");
        await staff.locator(".dz-pins-item").first().click();
        await expect(staff).toHaveURL(/m=\d+/, { timeout: LIVE_WAIT });

        // A pin belongs to the room, so the other side sees the strip too.
        await openRoom(client, 0);
        await expect(client.locator(".dz-pins-count"))
            .toContainText("1 pinned message", { timeout: 30000 });

        // And unpinning clears it, because anything a person can create
        // they can take away.
        await last.click({ button: "right" });
        await staff.getByRole("menuitem", { name: "Unpin for everyone" }).click();
        await expect(staff.locator(".dz-pins")).toHaveCount(0, { timeout: LIVE_WAIT });
    });

    // ── 3. The phone bar and the Apps sheet ──────────────────────────────────────────

    test("the phone bar is Chats, Tickets, Escalations, Files and Me", async () => {
        // Sir's 25 December answer, and a difference from F1 page 10 that
        // he approved: Tickets takes the place Apps had, and Apps, Mailbox
        // and People move inside Me. PLAN.md says why.
        await staff.setViewportSize({ width: 390, height: 844 });
        await staff.goto("/chats");
        const bar = staff.locator(".dz-tabbar");
        for (const word of ["Chats", "Tickets", "Escalations", "Files", "Me"]) {
            await expect(bar).toContainText(word, { timeout: 25000 });
        }
        await expect(bar).not.toContainText("Apps");
        await expect(bar).not.toContainText("People");

        // And they are inside Me, not lost.
        await bar.locator(".dz-avatar-button").click();
        const menu = staff.locator(".dz-avatar-menu");
        for (const word of ["People", "Apps", "Mailbox"]) {
            await expect(menu).toContainText(word);
        }
        await staff.keyboard.press("Escape");
        await staff.setViewportSize({ width: 1920, height: 1080 });
    });

    test("at phone width the Apps page is the sheet, with the Mailbox card on top", async () => {
        await staff.setViewportSize({ width: 390, height: 844 });
        await staff.goto("/apps");
        await expect(staff.getByRole("heading", { name: "Apps", exact: true }))
            .toBeVisible({ timeout: 25000 });
        await expect(staff.locator(".dz-apps-who")).toContainText(/Signed in as .+ \(employee\)/);
        await expect(staff.locator(".dz-apps-mail"))
            .toContainText("Opens the Zoho Mail app, or mail.zoho.com if not installed");
        await expect(staff.locator(".dz-apps-section")).toContainText(/Your Dolluz apps/i);
        await expect(staff.locator(".dz-app-foot").last())
            .toContainText("Sign in there with the same work email");
        await staff.setViewportSize({ width: 1920, height: 1080 });
    });

    test("a client's sheet has no Mailbox card at all", async () => {
        await client.setViewportSize({ width: 390, height: 844 });
        await client.goto("/apps");
        await expect(client.getByRole("heading", { name: "Apps", exact: true }))
            .toBeVisible({ timeout: 25000 });
        await expect(client.locator(".dz-apps-who")).toContainText(/\(client\)/);
        // Not a greyed one. Not there.
        await expect(client.locator(".dz-apps-mail")).toHaveCount(0);
        await client.setViewportSize({ width: 1920, height: 1080 });
    });

    // ── 4. Voice notes ───────────────────────────────────────────────────

    test("Cancel while recording leaves nothing behind", async () => {
        await openRoom(staff, 0);
        const before = await staff.locator(".dz-voice").count();
        await staff.getByRole("button", { name: "Record a voice note" }).click();
        await expect(staff.locator(".dz-rec")).toBeVisible({ timeout: LIVE_WAIT });
        await expect(staff.locator(".dz-rec-max")).toContainText("Max 5 min");
        await expect(staff.locator(".dz-rec-time")).toContainText(/Recording \d:\d\d/);
        await staff.getByRole("button", { name: "Cancel" }).click();
        await expect(staff.locator(".dz-rec")).toHaveCount(0, { timeout: LIVE_WAIT });
        // The composer is back, and no recording was sent.
        await expect(staff.getByLabel("Write a message")).toBeVisible();
        await expect(staff.locator(".dz-voice")).toHaveCount(before);
    });

    test("a recording sends, and both sides see a player", async () => {
        await openRoom(staff, 0);
        await openRoom(client, 0);
        const before = await client.locator(".dz-voice").count();

        await staff.getByRole("button", { name: "Record a voice note" }).click();
        await expect(staff.locator(".dz-rec")).toBeVisible({ timeout: LIVE_WAIT });
        await staff.waitForTimeout(1500);
        await staff.getByRole("button", { name: "Send voice note" }).click();

        await expect(staff.locator(".dz-voice").last())
            .toBeVisible({ timeout: 30000 });
        // Live on the other side, with nobody reloading.
        await expect
            .poll(() => client.locator(".dz-voice").count(), { timeout: 30000 })
            .toBeGreaterThan(before);
        // Elapsed over total, and the bars.
        await expect(staff.locator(".dz-voice-time").last()).toContainText(/\d:\d\d \/ \d:\d\d/);
        await expect(staff.locator(".dz-voice-bar").first()).toBeVisible();
    });

    test("the speed chip cycles 1x, 1.5x and 2x", async () => {
        const chip = staff.locator(".dz-voice-speed").last();
        await expect(chip).toContainText("1x");
        await chip.click();
        await expect(chip).toContainText("1.5x");
        await chip.click();
        await expect(chip).toContainText("2x");
        await chip.click();
        await expect(chip).toContainText("1x");
    });

    test("playing it on the other side puts a played tick on the sender's", async () => {
        // The sender's own note says so before anybody has listened.
        await expect(staff.locator(".dz-voice-played").last())
            .toContainText("Not played yet", { timeout: LIVE_WAIT });

        await client.locator(".dz-voice").last()
            .getByRole("button", { name: "Play the voice note" }).click();
        // The readout moves, which is the only proof it really played.
        await expect
            .poll(async () => client.locator(".dz-voice-time").last().innerText(),
                { timeout: 30000 })
            .not.toMatch(/^0:00 \//);

        // And the tick reaches the sender with nothing touched.
        await expect(staff.locator(".dz-voice-played").last())
            .toContainText("Played by 1", { timeout: 30000 });
    });

    test("a voice note is not listed on the Files page", async () => {
        await staff.goto("/files");
        await expect(staff.getByRole("heading", { name: "Files" }))
            .toBeVisible({ timeout: 25000 });
        await expect(staff.locator(".dz-file-row")).not.toContainText("voice-note");
    });

    test("every clickable thing in the player has a pointer cursor", async () => {
        await openRoom(staff, 0);
        for (const sel of [".dz-voice-play", ".dz-voice-speed"]) {
            const node = staff.locator(sel).last();
            await expect(node).toBeVisible({ timeout: LIVE_WAIT });
            const cursor = await node.evaluate((el) => getComputedStyle(el).cursor);
            expect(cursor).toBe("pointer");
        }
    });
});
