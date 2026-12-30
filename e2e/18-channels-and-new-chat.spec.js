// The 25 December round, in the real browser.
//
//   1. New chat is sir's F1 page 3: two tabs and no Channel, a required
//      group name, a search box that names the workspace, chips with an x,
//      and a note line without the two sentences sir overruled.
//   2. A channel cannot be made from inside dChat at all, and cannot be
//      left, because it belongs to the workspace.
//   3. A one to one chat survives whatever happens to the workspace it
//      happens to be filed under, as long as the two people still share
//      one.
//
// WHAT THESE CANNOT REACH. Creating a channel, the Starter channels boxes,
// the workspace card's channel count and the "Who can create channels"
// setting all live on dAdmin pages, which this suite has no sign-in for.
// They are covered by dAdmin's own component tests and by the source tests
// in server/setup/__tests__/channels.test.js. What is checked here is the
// half that lives in dChat.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { STATE, settleBetweenTests, settleBeforeFile, openRoom } = require("./helpers");

const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

test.describe("New chat, the way sir drew it", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("the dialog has two tabs and no way to make a channel", async ({ page }) => {
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        await page.getByRole("button", { name: /New chat/i }).click();
        const dialog = page.getByRole("dialog", { name: "New chat" });
        await expect(dialog).toBeVisible();

        await expect(dialog.getByRole("tab", { name: "Direct message" })).toBeVisible();
        await expect(dialog.getByRole("tab", { name: "Group" })).toBeVisible();
        await expect(dialog.getByRole("tab")).toHaveCount(2);
        await expect(dialog.getByText("Channel", { exact: true })).toHaveCount(0);
    });

    test("a group will not be created until it has a name and a person", async ({ page }) => {
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        await page.getByRole("button", { name: /New chat/i }).click();
        const dialog = page.getByRole("dialog", { name: "New chat" });
        await dialog.getByRole("tab", { name: "Group" }).click();

        // A disabled button says what is missing, which is the house rule.
        const create = dialog.locator(".dz-modal-foot .dz-button").last();
        await expect(create).toBeDisabled();
        await expect(create).toHaveText("Give the group a name");

        await dialog.getByLabel("Group name").fill("SMOKE new chat group");
        await expect(create).toHaveText("Pick at least one person");

        // And the people list names the workspace in its search box.
        await expect(dialog.getByPlaceholder(/Search people working with /)).toBeVisible();
    });

    test("picking somebody makes a chip, and the x takes them off", async ({ page }) => {
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        await page.getByRole("button", { name: /New chat/i }).click();
        const dialog = page.getByRole("dialog", { name: "New chat" });
        await dialog.getByRole("tab", { name: "Group" }).click();

        const first = dialog.locator(".dz-person").first();
        await expect(first).toBeVisible();
        await first.click();

        const chip = dialog.locator(".dz-chip").first();
        await expect(chip).toBeVisible();
        await expect(chip).toHaveCSS("cursor", "pointer");

        await chip.click();
        await expect(dialog.locator(".dz-chip")).toHaveCount(0);
    });

    test("the note line drops the member limit and the automatic member", async ({ page }) => {
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        await page.getByRole("button", { name: /New chat/i }).click();
        const dialog = page.getByRole("dialog", { name: "New chat" });

        const note = await dialog.locator(".dz-hint--note").innerText();
        expect(note).toMatch(/You can only add people working with /);
        // Both sentences sir overruled in writing after the screen was drawn.
        expect(note).not.toMatch(/12 people/);
        expect(note).not.toMatch(/added to every group automatically/);
    });
});

test.describe("The team chat belongs to the team", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("dChat refuses to create a channel, and says where they come from", async ({ page }) => {
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        const teams = await page.request.get(`${API}/api/v1/workspaces`)
            .then(async (r) => (await r.json()).workspaces || []);
        test.skip(!teams.length, "this account is in no workspace");

        const tried = await page.request.post(`${API}/api/v1/conversations`, {
            data: { team_id: teams[0].team_id, kind: "channel", name: "smoke-should-not-exist" },
        });
        expect(tried.status()).toBe(403);
        const body = await tried.json();
        expect(body.message).toMatch(/dAdmin/);
        expect(body.message).toMatch(/group chat/);
    });

    test("the team chat says what it is, and has no Leave in its menu", async ({ page }) => {
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        const rooms = await page.request.get(`${API}/api/v1/conversations`)
            .then(async (r) => (await r.json()).conversations || []);
        const channel = rooms.find((c) => c.is_team_chat);
        test.skip(!channel, "this account is in no team chat");

        // The row says what it is: one room per team, and the only one in
        // the list nobody chose to be in.
        await expect(page.locator(".dz-room-tag--team").first()).toHaveText(/Team chat/);

        await openRoom(page, channel.name);
        await page.locator(".dz-menu-holder > .dz-icon-button").first().click();

        const menu = page.locator(".dz-menu");
        await expect(menu).toBeVisible();
        // You are in the team chat because you are in the team, so there
        // is nothing here to leave, add to, rename or archive.
        await expect(menu.getByRole("menuitem", { name: "Leave" })).toHaveCount(0);
        await expect(menu.getByRole("menuitem", { name: "Add member" })).toHaveCount(0);
        await expect(menu.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
        // Mute is still there: not wanting the noise is a different thing
        // from not being in the room.
        await expect(menu.getByRole("menuitem", { name: /Mute|Unmute/ })).toBeVisible();

        // And the server says the same, with somewhere to go.
        const refused = await page.request.post(
            `${API}/api/v1/conversations/${channel.conversation_id}/leave`
        );
        expect(refused.status()).toBe(403);
        expect((await refused.json()).message).toMatch(/cannot be left/);
    });
});

test.describe("The workspace decides who can talk", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("a one to one chat is on the list while a workspace is shared", async ({ page }) => {
        // The switch that takes somebody out of a workspace lives in
        // dAdmin, so what is checked here is the half that can be seen:
        // while the two people share a workspace, the chat is there and
        // opens, whatever workspace the row happens to be filed under.
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        const rooms = await page.request.get(`${API}/api/v1/conversations`)
            .then(async (r) => (await r.json()).conversations || []);
        const dm = rooms.find((c) => c.kind === "dm");
        test.skip(!dm, "this account has no one to one chat");

        const one = await page.request.get(`${API}/api/v1/conversations/${dm.conversation_id}`);
        expect(one.ok(), "a one to one chat on the list would not open").toBe(true);

        // And it cannot be left, which is what makes hiding it the only
        // way it ever goes away.
        const refused = await page.request.post(
            `${API}/api/v1/conversations/${dm.conversation_id}/leave`
        );
        expect(refused.status()).toBe(403);
        expect((await refused.json()).message).toMatch(/Mute it instead/);
    });
});
