// R5: who is put into a workspace and who can get out again.
// R6: the three web deterrents.
//
// WHAT THESE CAN AND CANNOT REACH. The "Include Dolluz leadership" switch
// lives on a dAdmin page, which this suite has no sign-in for, so it is
// covered by dAdmin's own component tests and by the source tests in
// server/setup/__tests__/r5_r6.test.js. What is checked here is the half
// that lives in dChat: a group made in dChat adds nobody automatically,
// and the three deterrents on the message area.
//
// THE DETERRENTS ARE WORTH WHAT THEY ARE WORTH. A phone camera and the
// developer tools go straight through all three, and these tests prove
// the deterrent is present, not that anything is protected.

const { test, expect } = require("@playwright/test");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

// ONE NAME, NOT A NEW ONE EVERY RUN. A group can be archived and never
// deleted, so a fresh name per run means a fresh room per run, for ever.
// The suite reuses the one it made last time and makes one only when
// there is none, which keeps the litter at exactly one room.
const GROUP_NAME = "SMOKE R5 group";

test.describe("R5, who is in a room", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("a group made in dChat adds nobody automatically", async ({ page }) => {
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        const teams = await page.request.get(`${API}/api/v1/workspaces`)
            .then(async (r) => (await r.json()).workspaces || []);
        test.skip(!teams.length, "this account is in no workspace");
        const team = teams[0];

        // Somebody else in the same workspace, so the group has two people
        // in it the way a real one would.
        const members = await page.request.get(`${API}/api/v1/workspaces/${team.team_id}/members`)
            .then(async (r) => (await r.json()).members || []);
        const other = members.find((m) => !m.is_me);
        test.skip(!other, "nobody else in this workspace to make a group with");

        const already = await page.request.get(`${API}/api/v1/conversations`)
            .then(async (r) => ((await r.json()).conversations || [])
                .find((c) => c.name === GROUP_NAME));

        let room = already;
        if (!room) {
            const made = await page.request.post(`${API}/api/v1/conversations`, {
                data: {
                    team_id: team.team_id, kind: "group",
                    name: GROUP_NAME, members: [other.member_key],
                },
            });
            expect(made.ok(), `the group was refused: ${made.status()}`).toBe(true);
            room = (await made.json()).conversation;
        }

        const inRoom = await page.request.get(`${API}/api/v1/conversations/${room.conversation_id}`)
            .then((r) => r.json());
        const keys = (inRoom.members || []).map((m) => m.member_key).sort();

        // The people who chose each other, and nobody the software
        // decided to put in. A group is not a channel.
        expect(keys.length, `the group holds ${keys.join(", ")}`).toBe(2);
        const added = (inRoom.members || []).filter((m) => m.auto_added);
        expect(added.map((m) => m.member_key)).toEqual([]);

        // WHAT IT LEAVES BEHIND. A group can be archived, not deleted, so
        // the one room is archived and said out loud rather than left
        // quietly on somebody's list. The next run finds it by name and
        // makes nothing.
        const shut = await page.request.post(
            `${API}/api/v1/conversations/${room.conversation_id}/archive`
        );
        console.log(shut.ok()
            ? `  left behind, archived: group ${room.conversation_id} (${room.name || "no name"})`
            : `  LEFT BEHIND AND NOT ARCHIVED: group ${room.conversation_id}, please remove by hand`);
    });
});

test.describe("R6, the three web deterrents", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    const openRoom = async (page) => {
        await page.goto("/chats");
        const rooms = page.locator(".dz-room");
        await expect(rooms.first()).toBeVisible({ timeout: 25000 });
        await rooms.first().click();
        await expect(page.locator(".dz-messages")).toBeVisible({ timeout: 20000 });
    };

    test("the watermark carries the viewer's own id and nobody else's", async ({ page }) => {
        await openRoom(page);

        const me = await page.request.get(`${API}/api/v1/login/me`)
            .then(async (r) => (await r.json()).viewer);
        const mine = me.kind === "client" ? `C-${me.client_user_id}` : me.emp_id;

        const image = await page.$eval(".dz-messages",
            (el) => getComputedStyle(el).backgroundImage);
        expect(image, "there is no watermark on the message area").toContain("data:image/svg+xml");

        const drawn = decodeURIComponent(image);
        expect(drawn).toContain(mine);
        expect(drawn).toContain(me.name);

        // And nobody else. The other people in the room are named in the
        // page; none of them may be in the tile.
        const others = await page.$$eval(".dz-message .dz-message-who",
            (nodes) => nodes.map((n) => n.textContent.trim()).filter(Boolean));
        for (const who of new Set(others)) {
            if (who === me.name) continue;
            expect(drawn, `the watermark names ${who}`).not.toContain(who);
        }
    });

    test("a right click over a message opens no menu, and copy is refused", async ({ page }) => {
        await openRoom(page);

        const stopped = await page.$eval(".dz-messages", (el) => {
            const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
            const copy = new Event("copy", { bubbles: true, cancelable: true });
            el.dispatchEvent(menu);
            el.dispatchEvent(copy);
            return { menu: menu.defaultPrevented, copy: copy.defaultPrevented };
        });
        expect(stopped.menu, "the context menu was allowed").toBe(true);
        expect(stopped.copy, "copy was allowed").toBe(true);

        const select = await page.$eval(".dz-messages",
            (el) => getComputedStyle(el).userSelect || getComputedStyle(el).webkitUserSelect);
        expect(select).toBe("none");
    });

    test("the box you type in is still yours to copy", async ({ page }) => {
        await openRoom(page);

        // Copy is blocked for everybody over the MESSAGES. It costs
        // something real, so the draft somebody is writing is left alone
        // on purpose, and that is worth a test rather than a comment.
        const box = page.locator(".dz-composer textarea").first();
        await expect(box).toBeVisible();

        const allowed = await page.$eval(".dz-composer textarea", (el) => {
            const copy = new Event("copy", { bubbles: true, cancelable: true });
            el.dispatchEvent(copy);
            return {
                copy: !copy.defaultPrevented,
                select: getComputedStyle(el).userSelect,
            };
        });
        expect(allowed.copy, "copy was blocked in the composer too").toBe(true);
        expect(allowed.select).not.toBe("none");
    });

    test("losing the window hides the conversation, and getting it back shows it", async ({ page }) => {
        await openRoom(page);

        const blurOf = () => page.$eval(".dz-message, .dz-messages-empty",
            (el) => getComputedStyle(el).filter);

        expect(await blurOf()).toBe("none");

        // THE WINDOW IS STOOD IN FOR, and the event is real. A headless
        // Chrome driven by a test never actually loses focus, so
        // document.hasFocus stays true however many windows are opened
        // over it. What is being checked is the wiring: a blur event
        // arrives, the hook asks the document whether it is away, and
        // the page follows the answer. The answer is the part stood in
        // for; everything either side of it is the real thing.
        await page.evaluate(() => {
            Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true });
            window.dispatchEvent(new Event("blur"));
        });
        await expect(page.locator("body.dz-away")).toHaveCount(1);
        expect(await blurOf()).toMatch(/blur\(/);

        // And the note says why, rather than leaving a grey panel that
        // looks exactly like a screen that has stopped working.
        await expect(page.locator(".dz-away-note")).toBeVisible();
        await expect(page.locator(".dz-away-note")).toContainText("not the window you are using");

        await page.evaluate(() => {
            Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true });
            window.dispatchEvent(new Event("focus"));
        });
        await expect(page.locator("body.dz-away")).toHaveCount(0);
        expect(await blurOf()).toBe("none");
    });
});
