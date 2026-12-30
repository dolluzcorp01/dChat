// Round B. The Mailbox is a link out of dChat, not a page.
//
// It sends Dolluz staff to the company mailbox in a new tab. dChat never
// reads, stores or connects to any mailbox: this is a link and nothing
// more, which is why there is no inbox to check here and never will be.
//
// THE TESTS ASSERT THE RULE, NOT ONE VALUE. Where the mailbox lives is the
// mailbox_url setting, which an admin can change or clear from dAdmin, and
// a smoke suite that hard-codes today's address would start failing the
// day somebody moves it. So each test reads what the server offered and
// then checks the rail agrees with it:
//
//   address set   -> an outward link, new tab, pointing exactly there
//   address blank -> no Mailbox item at all, because a dead link is worse
//                    than no link
//
// Both branches are real states of this app. The setting ships empty and
// handover 022 is what seeds it, so before that file is run the second
// branch is what a browser actually shows.
//
// A client never sees it in either branch, and is never sent the address.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

// The suite's own API when the fast runner started one, the developer's
// 4015 otherwise. Never hardcoded: the fast run has its own port.
const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

// What the server told this browser about the mailbox. Read through the
// page so it carries the session cookies, and so the test is asking the
// same question the rail asked.
async function sessionMailbox(page) {
    const res = await page.request.fetch(`${API}/api/v1/login/me`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    return { can: Boolean(body.can && body.can.mailbox), url: body.mailboxUrl || "" };
}

const mailboxLink = (page) =>
    page.getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: /^Mailbox\s*,\s*opens in a new tab$/ });

test.describe("the Mailbox is a way out, not a page", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    test.describe("staff", () => {
        test.use({ storageState: STATE.staff });

        test("the rail agrees with the server about whether there is a mailbox", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();

            const sent = await sessionMailbox(page);
            const link = mailboxLink(page).first();

            if (!sent.can) {
                // No address set. The item is not drawn, anywhere.
                expect(sent.url).toBe("");
                await expect(mailboxLink(page)).toHaveCount(0);
                await expect(page.getByRole("navigation", { name: "Main" })
                    .getByRole("link", { name: "Mailbox" })).toHaveCount(0);
                return;
            }

            // An address is set, so there is a link and it goes there.
            expect(sent.url).not.toBe("");
            await expect(link).toBeVisible();
            await expect(link).toHaveAttribute("href", sent.url);
            await expect(link).toHaveAttribute("target", "_blank");
            // The new tab cannot reach back through window.opener, and the
            // mailbox is not told which page sent somebody to it.
            await expect(link).toHaveAttribute("rel", "noreferrer");

            // CLAUDE.md: everything clickable has a pointer.
            await expect(link).toHaveCSS("cursor", "pointer");
        });

        test("/mailbox is no longer a page, and an old bookmark lands on the chats", async ({ page }) => {
            await page.goto("/mailbox");
            await expect(page).toHaveURL(/\/chats$/);
            // The placeholder's own words, gone with it.
            await expect(page.getByText("A shortcut out to the company mailbox")).toHaveCount(0);
        });
    });

    test.describe("client", () => {
        test.use({ storageState: STATE.client });

        test("a client never sees the Mailbox and is never sent the address", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();

            // The server's answer, first. This is the part that matters:
            // the item being absent from the rail is a drawing decision,
            // but the address being absent from the response is the fence.
            const sent = await sessionMailbox(page);
            expect(sent.can).toBe(false);
            expect(sent.url).toBe("");

            await expect(mailboxLink(page)).toHaveCount(0);
            await expect(page.getByRole("navigation", { name: "Main" })
                .getByRole("link", { name: "Mailbox" })).toHaveCount(0);
        });

        test("a client typing the old address lands on their chats, not on a page", async ({ page }) => {
            await page.goto("/mailbox");
            await expect(page).toHaveURL(/\/chats$/);
        });
    });
});
