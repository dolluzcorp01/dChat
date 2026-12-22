// The mail safety lock, proved on a real email that this run itself caused.
//
// Signing the staff account in needs a one-time code, so by the time the
// suite reaches this file the server has already built a real email and
// made a real decision about it. This reads that decision off the file it
// left behind: the gate ran, and it HELD the mail rather than sending it.
//
// What this does NOT prove is that SendGrid was never called, which cannot
// be seen from outside. What it does prove is the half that goes wrong in
// practice: a development machine quietly deciding an address is fine to
// write to.

const fs = require("fs");
const path = require("path");
const { test, expect } = require("@playwright/test");

const DIR = path.join(__dirname, "..", ".mail-dev");

// Anything this run wrote. A generous window, because the suite signs in
// during its setup project and several minutes of checks follow.
const THIS_RUN_MS = 30 * 60 * 1000;

function recentMail() {
    if (!fs.existsSync(DIR)) return [];
    const cutoff = Date.now() - THIS_RUN_MS;
    return fs
        .readdirSync(DIR)
        .filter((f) => f.endsWith(".html"))
        .map((f) => ({ f, at: fs.statSync(path.join(DIR, f)).mtimeMs }))
        .filter((x) => x.at >= cutoff)
        .sort((a, b) => b.at - a.at);
}

test.describe("the mail safety lock", () => {
    test("every email this run caused was held, not sent", () => {
        const mail = recentMail();

        expect(
            mail.length,
            "No email was written to .mail-dev during this run, so there is nothing to check. "
            + "Signing the staff account in should have written a sign-in code. "
            + "Run the API with the backend on 4015 and try again."
        ).toBeGreaterThan(0);

        for (const { f } of mail) {
            const text = fs.readFileSync(path.join(DIR, f), "utf8");

            expect(text, `${f} is not marked as a development-only file`)
                .toContain("LOCAL DEVELOPMENT ONLY. Not sent.");

            expect(
                text,
                `${f} was not held by the allowlist. Either MAIL_ALLOWLIST now contains the `
                + "address this email went to, which means that account gets real email and the "
                + "suite can no longer read its sign-in codes, or the gate in "
                + "src/backend_routes/utils/mailer.js stopped running. Take the test accounts "
                + "off MAIL_ALLOWLIST."
            ).toContain("held: not on MAIL_ALLOWLIST");
        }
    });

    test("a held email still carries no message text", () => {
        // The lock changes where an email goes, never what is in it. The
        // standing rule is that no email carries what anybody typed, so
        // the file on disk must not either.
        const mail = recentMail();
        expect(mail.length).toBeGreaterThan(0);

        for (const { f } of mail) {
            const text = fs.readFileSync(path.join(DIR, f), "utf8");
            expect(text, `${f} should say it carries nothing`)
                .toContain("dChat never puts message text, file names or personal details in an email.");
        }
    });
});
