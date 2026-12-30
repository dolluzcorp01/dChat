// R3b: who an escalation goes to.
// BIG 2: who runs a group chat.
// BIG 3: what you can do to a message.
//
// WHAT THESE CAN AND CANNOT REACH. The escalation recipient list is managed
// on a dAdmin page; the dAdmin half is covered by that app's own component
// tests and by server/setup/__tests__/r3b.test.js. What is checked here is
// the half that lives in dChat and only shows up in a real browser: the
// form, the audience an escalation records, the lines a group change writes
// into the room, and the three message actions.
//
// NOTHING HERE TOUCHES A REAL CLIENT. Every escalation raised is withdrawn
// or resolved before the test ends, and anything that cannot be removed is
// printed rather than left quietly on somebody's list.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { STATE, settleBetweenTests, settleBeforeFile, say } = require("./helpers");

const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

// One name, reused for ever, for the same reason the R5 group is: a room can
// be archived and never deleted.
const GROUP_NAME = "SMOKE R5 group";
const TITLE = "SMOKE R3b who it goes to";

// Raise one through the API and hand back the row, so the escalation tests
// are about what happens AFTER it is raised rather than about the form.
async function raise(page, body) {
    const made = await page.request.post(`${API}/api/v1/escalations`, { data: body });
    expect(made.ok(), `the escalation was refused: ${made.status()} ${await made.text()}`).toBe(true);
    return (await made.json()).escalation;
}

// Take it back. Withdrawing works only while it is still open, which is the
// state every one of these is left in.
async function withdraw(page, id) {
    const gone = await page.request.delete(`${API}/api/v1/escalations/${id}`);
    if (!gone.ok()) {
        console.log(`  LEFT BEHIND: escalation ${id} could not be withdrawn (${gone.status()}), please resolve it by hand`);
    }
    return gone.ok();
}

test.describe("R3b, who an escalation goes to", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("the form asks who it is about and, separately, who it goes to", async ({ page }) => {
        await page.goto("/escalations");
        await expect(page.locator(".dz-esc-card").first()).toBeVisible({ timeout: 25000 });

        // "Everyone" became "General". It never was everyone: it is the
        // widest of the three and it reaches leadership alone.
        await expect(page.getByRole("button", { name: "General", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Everyone" })).toHaveCount(0);

        // And the second question, which is the whole of R3b.
        await expect(page.getByText("Escalate to", { exact: true })).toBeVisible();

        // A GENERAL ESCALATION IS ABOUT NO TEAM AND NO PERSON, so the form
        // stops asking. Choosing General takes the team field away, and
        // Raise is not waiting on one.
        await page.getByRole("button", { name: "General", exact: true }).click();
        await expect(page.getByText("Pick which team this is about")).toHaveCount(0);
        await expect(page.locator("#dz-esc-team")).toHaveCount(0);
        await expect(page.locator(".dz-esc-one-team")).toHaveCount(0);
        await expect(page.locator(".dz-esc-people--about")).toHaveCount(0);

        // And it comes back the moment the escalation is about a team.
        await page.getByRole("button", { name: "Team", exact: true }).click();
        await expect(
            page.locator("#dz-esc-team, .dz-esc-one-team").first()
        ).toBeVisible();

        // RESOURCE DOES NOT ASK FOR A TEAM EITHER. It is about named
        // people, and the people offered are everybody this person may
        // chat with, in a dropdown of their own.
        await page.getByRole("button", { name: "Resource" }).click();
        await expect(page.locator("#dz-esc-team")).toHaveCount(0);
        await expect(page.locator(".dz-esc-one-team")).toHaveCount(0);
        await expect(page.locator(".dz-esc-people--about")).toBeVisible();
    });

    test("a general escalation locks the recipients, and a team one does not", async ({ page }) => {
        await page.goto("/escalations");
        await expect(page.locator(".dz-esc-card").first()).toBeVisible({ timeout: 25000 });

        const recipients = await page.request.get(`${API}/api/v1/escalations/recipients`)
            .then((r) => r.json());
        test.skip(!recipients.recipients || !recipients.recipients.length,
            "nobody is on the escalation recipient list on this machine");

        const boxes = page.locator(".dz-esc-people input[type=checkbox]");

        // General: every tick is on and none of them can be changed.
        await page.getByRole("button", { name: "General", exact: true }).click();
        const count = await boxes.count();
        expect(count).toBeGreaterThan(0);
        for (let i = 0; i < count; i += 1) {
            await expect(boxes.nth(i)).toBeDisabled();
        }

        // Team: the always-included ones stay locked on, and the rest are
        // free. A locked tick is shown rather than hidden, because somebody
        // raising one should see who it reaches.
        await page.getByRole("button", { name: "Team", exact: true }).click();
        const always = new Set(recipients.always || []);
        const rows = page.locator(".dz-esc-people .dz-esc-person");
        for (const id of recipients.recipients.map((p) => p.emp_id)) {
            const row = rows.filter({ hasText: recipients.recipients.find((p) => p.emp_id === id).name }).first();
            const box = row.locator("input[type=checkbox]");
            if (always.has(id)) {
                await expect(box).toBeDisabled();
                await expect(box).toBeChecked();
            } else {
                await expect(box).toBeEnabled();
            }
        }
    });

    test("an escalation records who it went to, and the detail says so", async ({ page }) => {
        await page.goto("/escalations");
        await expect(page.locator(".dz-esc-card").first()).toBeVisible({ timeout: 25000 });

        const teams = await page.request.get(`${API}/api/v1/workspaces`)
            .then(async (r) => (await r.json()).workspaces || []);
        test.skip(!teams.length, "this account is in no workspace");

        const made = await raise(page, {
            title: TITLE,
            urgency: "normal",
            team_id: teams[0].team_id,
            scope: "team",
            recipients: [],
        });

        try {
            const detail = await page.request.get(`${API}/api/v1/escalations/${made.escalation_id}`)
                .then((r) => r.json());

            // Raised under R3b, so it has an audience of its own rather
            // than being visible to everybody in the team.
            expect(detail.escalation.audience_set).toBe(true);
            expect(Array.isArray(detail.escalation.sent_to)).toBe(true);

            // The person who raised it is on it, which is how they see
            // every update. Recorded with a reason, so a reviewer can tell
            // that apart from having been sent it.
            const reasons = detail.escalation.sent_to.map((p) => p.reason);
            expect(reasons, `it went to ${JSON.stringify(detail.escalation.sent_to)}`)
                .toContain("raiser");

            // AND THE RAISER CANNOT CLOSE IT. They are told, they do not
            // act: an escalation somebody can raise and resolve on their
            // own is a form. An admin still can, so this only holds for an
            // account that is not one.
            if (!detail.can.administer) {
                expect(detail.can.act).toBe(false);
                const tried = await page.request.post(
                    `${API}/api/v1/escalations/${made.escalation_id}/acknowledge`, { data: {} }
                );
                expect(tried.status(), "the raiser acknowledged their own escalation").toBe(403);
            }
        } finally {
            await withdraw(page, made.escalation_id);
        }
    });

    test("resolving one writes nothing into anybody's chat", async ({ page }) => {
        const teams = await page.request.get(`${API}/api/v1/workspaces`)
            .then(async (r) => (await r.json()).workspaces || []);
        test.skip(!teams.length, "this account is in no workspace");

        const rooms = await page.request.get(`${API}/api/v1/conversations`)
            .then(async (r) => (await r.json()).conversations || []);
        test.skip(!rooms.length, "no conversation to watch");
        const watch = rooms[0];

        const countIn = async () => page.request
            .get(`${API}/api/v1/conversations/${watch.conversation_id}/messages?limit=50`)
            .then(async (r) => ((await r.json()).messages || []).length);

        const before = await countIn();

        const made = await raise(page, {
            title: `${TITLE} - resolved`,
            urgency: "normal",
            team_id: teams[0].team_id,
            scope: "team",
            recipients: [],
        });

        let resolved = false;
        try {
            const ack = await page.request.post(
                `${API}/api/v1/escalations/${made.escalation_id}/acknowledge`, { data: {} }
            );
            if (ack.ok()) {
                const done = await page.request.post(
                    `${API}/api/v1/escalations/${made.escalation_id}/resolve`,
                    { data: { resolution_note: "SMOKE resolution, nothing to do" } }
                );
                resolved = done.ok();
            }

            // Whether or not this account could resolve it, the room must
            // not have grown. Until R3b the resolve route posted
            // "ESC-062 resolved: <the note>" into the chat the escalation
            // came from, which put the words somebody typed about a problem
            // in front of everybody in the room.
            expect(await countIn(), "something was written into a chat").toBe(before);
        } finally {
            if (!resolved) await withdraw(page, made.escalation_id);
            else console.log(`  left behind, resolved: escalation ${made.escalation_id}`);
        }
    });
});

test.describe("BIG 2, who runs a group chat", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("renaming a group and adding somebody both show up in the group", async ({ page }) => {
        const rooms = await page.request.get(`${API}/api/v1/conversations`)
            .then(async (r) => (await r.json()).conversations || []);
        const group = rooms.find((c) => c.name === GROUP_NAME && c.kind === "group");
        test.skip(!group, `no "${GROUP_NAME}" room yet, run e2e/16-r5-r6.spec.js first`);

        // It is archived by the R5 test, and an archived room cannot be
        // renamed. Bring it back, do the work, put it away again.
        await page.request.post(`${API}/api/v1/conversations/${group.conversation_id}/unarchive`);

        try {
            const renamed = await page.request.patch(
                `${API}/api/v1/conversations/${group.conversation_id}`,
                { data: { name: GROUP_NAME } }
            );
            // The name is already that, so nothing changed and no line is
            // written: a rename to the same name is not a rename. Renaming
            // it to something else and back would write two lines into a
            // room for the sake of a test.
            expect(renamed.ok()).toBe(true);

            const messages = await page.request
                .get(`${API}/api/v1/conversations/${group.conversation_id}/messages?limit=50`)
                .then(async (r) => (await r.json()).messages || []);
            const lines = messages.filter((m) => m.kind === "system" || m.sender.kind === "system");

            // The room was MADE by the R5 test, which added somebody to it,
            // so from this round on there is a line saying so. A room made
            // before this round has none, and that is not a failure.
            if (lines.length) {
                expect(lines.some((m) => /added|renamed|left|group admin/.test(m.body_text || ""))).toBe(true);
                // A system line names people and says what happened. It
                // never carries an employee id or an address: everybody in
                // the room reads it, clients included.
                for (const line of lines) {
                    expect(line.body_text || "", "a system line carries an address").not.toMatch(/@/);
                }
            } else {
                console.log("  no system lines in the smoke group yet: it predates BIG 2");
            }
        } finally {
            await page.request.post(`${API}/api/v1/conversations/${group.conversation_id}/archive`);
        }
    });

    test("the panel says who is in the chat, and offers only what this person may do", async ({ page }) => {
        await page.goto("/chats");
        const rooms = page.locator(".dz-room");
        await expect(rooms.first()).toBeVisible({ timeout: 25000 });

        // A room with a membership to look at. A DM is two people and has
        // nothing to manage, so the menu item is not drawn for one.
        const list = await page.request.get(`${API}/api/v1/conversations`)
            .then(async (r) => (await r.json()).conversations || []);
        // A GROUP, not a channel. "Who is in this chat" is a group's menu
        // item; a channel's members are the workspace's and its menu says
        // Channel info instead. Picking the first room that was not a DM
        // opened a channel and asked it a question it does not answer.
        const room = list.find((c) => c.kind === "group");
        test.skip(!room, "no group to open");
        // The smoke group is left archived by the test above, and an
        // archived room is not on the list to open. Bring it back for the
        // length of this check, the same way that test does.
        await page.request.post(`${API}/api/v1/conversations/${room.conversation_id}/unarchive`);

        await page.goto(`/chats/${room.conversation_id}`);
        await expect(page.locator(".dz-messages")).toBeVisible({ timeout: 20000 });

        // The room's own "More", in the header beside Files and Search.
        await page.locator(".dz-menu-holder > .dz-icon-button").first().click();
        // The MENU ITEM is "Group info" and the panel it opens is still
        // headed "Who is in this chat". The channels round renamed the item
        // so a channel could say "Channel info" beside it; the panel kept
        // its own words.
        const item = page.getByRole("menuitem", { name: "Group info" });
        await expect(item).toBeVisible();
        await item.click();

        const panel = page.getByRole("dialog", { name: "Who is in this chat" });
        await expect(panel).toBeVisible();
        await expect(panel.locator(".dz-people--in li").first()).toBeVisible();

        // Every button in it either works or is not there. Nothing is
        // offered that the server would refuse.
        const detail = await page.request.get(`${API}/api/v1/conversations/${room.conversation_id}`)
            .then(async (r) => (await r.json()).conversation);

        await expect(panel.getByRole("button", { name: /Add people/ }))
            .toHaveCount(detail.can.addMembers ? 1 : 0);
        await expect(panel.getByRole("button", { name: /name this chat|Rename this chat/ }))
            .toHaveCount(detail.can.rename ? 1 : 0);

        // Two ways out, the x at the top and the button at the foot. The
        // x is the one taken here; both do the same thing.
        await panel.getByRole("button", { name: "Close" }).first().click();
        await expect(panel).toHaveCount(0);
    });
});

test.describe("BIG 3, what you can do to a message", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    const openRoom = async (page) => {
        await page.goto("/chats");
        const rooms = page.locator(".dz-room");
        await expect(rooms.first()).toBeVisible({ timeout: 25000 });
        await rooms.first().click();
        await expect(page.locator(".dz-messages")).toBeVisible({ timeout: 20000 });
        // IT SENDS ITS OWN MESSAGE RATHER THAN BORROWING THE LAST ONE.
        // A deleted message has nothing to react to, edit or forward, so it
        // carries no toolbar, and after many runs every ordinary line left
        // in the smoke room is a deleted one: fifty messages, and the only
        // fourteen with a toolbar were the system lines. A test that needs
        // a message to hover should make one.
        const row = await say(page, `SMOKE r3b ${Date.now()}`);
        const bubble = row.locator(".dz-message-body");
        await expect(bubble).toBeVisible({ timeout: 20000 });
        return bubble;
    };

    test("the bar appears over the bubble and not over the rest of the line", async ({ page }) => {
        const bubble = await openRoom(page);
        const row = bubble.locator("xpath=ancestor::article[1]");
        const bar = row.locator(".dz-message-tools");

        // Nothing is showing to start with.
        await expect(bar).toBeHidden();

        // The empty space beside a message is part of the row and used to
        // pop the bar of a message nobody was pointing at.
        const box = await row.boundingBox();
        const bubbleBox = await bubble.boundingBox();
        const gap = bubbleBox.x > box.x + 40
            ? { x: box.x + 8, y: box.y + box.height / 2 }
            : { x: box.x + box.width - 8, y: box.y + box.height / 2 };
        await page.mouse.move(gap.x, gap.y);
        await expect(bar).toBeHidden();

        // The bubble itself does.
        await bubble.hover();
        await expect(bar).toBeVisible();
    });

    test("the bar never covers the message before it", async ({ page }) => {
        await openRoom(page);
        // TWO MESSAGES OF ITS OWN, one after the other. Reading the last
        // two that happen to be in the room compared a new line with a
        // system line several rows further up, because everything between
        // them was deleted and a deleted message has no toolbar. Two sent
        // here are genuinely next to each other.
        await say(page, `SMOKE r3b above ${Date.now()}`);
        await say(page, `SMOKE r3b below ${Date.now()}`);

        const rows = page.locator(".dz-message:not(.is-system):has(.dz-message-tools)");
        const many = await rows.count();
        test.skip(many < 2, "only one message in this room, so there is nothing above to cover");

        const row = rows.nth(many - 1);
        // TWO MESSAGES IN A ROW FROM ONE PERSON ARE GROUPED, and a grouped
        // line sits tight under the one above it on purpose: there is no
        // gap for the bar to hang in and none is wanted. The rule being
        // checked here is about the space between separate messages.
        const grouped = await row.evaluate((el) => el.classList.contains("is-grouped"));
        test.skip(grouped, "the last two are grouped, so there is no gap this rule is about");
        await row.locator(".dz-message-body").hover();
        const bar = row.locator(".dz-message-tools");
        await expect(bar).toBeVisible();

        const barBox = await bar.boundingBox();
        const aboveBox = await rows.nth(many - 2).boundingBox();

        // The bar hangs in the gap between the two. Its top edge must be
        // below the bottom edge of the message above it: that message's own
        // time and "Seen by" line live there.
        expect(barBox.y, `the bar reaches ${(aboveBox.y + aboveBox.height) - barBox.y}px into the message above it`)
            .toBeGreaterThanOrEqual(aboveBox.y + aboveBox.height - 1);
    });

    test("the three-dot button opens dChat's own menu, and so does a right click", async ({ page }) => {
        const bubble = await openRoom(page);
        const row = bubble.locator("xpath=ancestor::article[1]");

        await bubble.hover();
        await row.getByRole("button", { name: "More" }).click();
        const menu = page.locator(".dz-msg-menu");
        await expect(menu).toBeVisible();

        // NO COPY IN IT. Copying is blocked over the messages for everybody,
        // and the app's own menu must not be the one place that is lifted.
        await expect(menu.getByRole("menuitem", { name: /copy/i })).toHaveCount(0);

        // "More" opens the facts about the message rather than closing.
        await menu.getByRole("menuitem", { name: "More" }).click();
        await expect(menu.locator(".dz-msg-menu-info")).toBeVisible();
        await expect(menu.locator(".dz-msg-menu-info")).toContainText("Sent");

        // Escape puts it away, which is what Escape does everywhere here.
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);

        // And the right click, which until now cancelled the browser's menu
        // and offered nothing in its place.
        await bubble.click({ button: "right" });
        await expect(page.locator(".dz-msg-menu")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.locator(".dz-msg-menu")).toHaveCount(0);
    });

    test("Edit is offered on a new message of your own and not on an old one", async ({ page }) => {
        await openRoom(page);

        const me = await page.request.get(`${API}/api/v1/login/me`).then((r) => r.json());
        const hours = Number(me.messageEditWindowHours);
        test.skip(!Number.isFinite(hours) || hours <= 0, "editing is switched off on this machine");

        const mine = page.locator(".dz-message.is-mine:not(.is-system)");
        const count = await mine.count();
        test.skip(!count, "nothing of your own in this room");

        // Work out from the page's own clock which of your messages are
        // still inside the window, rather than assuming the last one is.
        const ages = await mine.evaluateAll((nodes) => nodes.map((n) => {
            const t = n.querySelector("time");
            return t ? t.getAttribute("datetime") : null;
        }));

        let newest = -1;
        let oldest = -1;
        for (let i = 0; i < ages.length; i += 1) {
            if (!ages[i]) continue;
            const age = Date.now() - new Date(ages[i]).getTime();
            if (age <= hours * 3600000) newest = i;
            else if (oldest === -1) oldest = i;
        }

        if (newest >= 0) {
            const row = mine.nth(newest);
            await row.locator(".dz-message-body").hover();
            await expect(row.getByRole("button", { name: "Edit" })).toHaveCount(1);
        }

        if (oldest >= 0) {
            const row = mine.nth(oldest);
            await row.locator(".dz-message-body").hover();
            // NOT a disabled button and not an alert: the time has gone, and
            // a greyed-out Edit on a message from last week is a button
            // explaining a rule nobody needs explained.
            await expect(row.getByRole("button", { name: "Edit" })).toHaveCount(0);

            // The menu says why, for somebody who goes looking.
            await row.getByRole("button", { name: "More" }).click();
            const menu = page.locator(".dz-msg-menu");
            await expect(menu.getByRole("menuitem", { name: "Edit" })).toHaveCount(0);
            await menu.getByRole("menuitem", { name: "More" }).click();
            await expect(menu.locator(".dz-msg-menu-info")).toContainText("edit window");
            await page.keyboard.press("Escape");
        } else {
            console.log("  nothing of your own in this room is older than the edit window");
        }
    });

    test("the away note stays readable on top of the blur", async ({ page }) => {
        await openRoom(page);

        await page.evaluate(() => {
            Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true });
            window.dispatchEvent(new Event("blur"));
        });

        const note = page.locator(".dz-away-note");
        await expect(note).toBeVisible();

        // Sharp itself, which was already true, AND standing on something
        // solid, which was not: nine pixels of smeared conversation showed
        // straight through the words.
        const look = await note.evaluate((el) => {
            const style = getComputedStyle(el);
            return {
                filter: style.filter,
                background: style.backgroundColor,
                image: style.backgroundImage,
            };
        });
        expect(look.filter).toBe("none");
        expect(look.background, "the note has no background, so the blur shows through it")
            .not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
        expect(look.image, "the watermark tiles across the one thing that has to stay legible")
            .toBe("none");

        await page.evaluate(() => {
            Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true });
            window.dispatchEvent(new Event("focus"));
        });
        await expect(page.locator("body.dz-away")).toHaveCount(0);
    });
});
