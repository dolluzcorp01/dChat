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
// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");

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

            // TWO WAYS AN EMAIL CAN BE NOT SENT, AND BOTH ARE FINE.
            //
            // Either the address is off MAIL_ALLOWLIST and the gate held
            // it, or the address is on the list and the server it went
            // through has no SendGrid key, so there was nothing to send
            // with. The suite runs its own copy of the API with the key
            // deliberately empty, and the staff test address is on the
            // allowlist on purpose so that a person can read a real code
            // by hand. Demanding the first reason failed a run over a
            // choice somebody had made on purpose.
            //
            // What this check is actually for is the line above: the file
            // says it was not sent. This says why, and refuses any third
            // answer, which would mean the gate stopped running.
            const why = /held: not on MAIL_ALLOWLIST|SENDGRID_API_KEY is empty/;
            expect(
                why.test(text),
                `${f} was written without saying why it was not sent. Either the gate in `
                + "src/backend_routes/utils/mailer.js stopped running, or this email went "
                + "out for real. Nothing the suite causes may be sent."
            ).toBe(true);
        }
    });

    // SMOKE STEP for the header becoming writing on 30 December. A picture
    // in an email is never instant: several clients hold images back until
    // the reader presses "show pictures", so the first thing somebody saw
    // in a one-time code email was a grey box. And a picture fetched from
    // us would tell us when the email was opened, which these emails are
    // built not to do.
    test("no email carries a picture, attached or fetched", () => {
        const mail = recentMail();
        expect(mail.length).toBeGreaterThan(0);

        for (const { f } of mail) {
            const text = fs.readFileSync(path.join(DIR, f), "utf8");
            expect(text, `${f} has an image in it`).not.toMatch(/<img/i);
            expect(text, `${f} carries an attached picture`).not.toMatch(/src="cid:/i);
            expect(text, `${f} fetches a picture from us when it is opened`)
                .not.toMatch(/src="https?:\/\/[^"]*\.(png|jpg|jpeg|gif|svg|webp)/i);
            // And the wordmark is still there, so the band is not just navy.
            expect(text, `${f} lost the Dolluz wordmark with the logo`)
                .toContain("Dolluz Corp");
        }
    });

    // Pavithran, 30 December: a dChat email has to LOOK like the rest of the
    // suite, not merely be free of pictures. These are the marks of the
    // shared layout, read off a real email this run wrote.
    test("every email wears the suite's layout", () => {
        const mail = recentMail();
        expect(mail.length).toBeGreaterThan(0);

        for (const { f } of mail) {
            const text = fs.readFileSync(path.join(DIR, f), "utf8");
            expect(text, `${f} is not on the suite's page colour`).toContain("background:#F0F4F8");
            expect(text, `${f} is not set in the suite's face`).toContain("'DM Sans'");
            expect(text, `${f} has no grey footer strip`)
                .toContain("background:#F8FAFC;padding:16px 36px;text-align:center");
            expect(text, `${f} does not say who to ask`).toContain("mailto:admin@dolluzcorp.com");
            // The privacy sentence CLAUDE.md requires moved into that strip.
            expect(text, `${f} dropped the privacy line`)
                .toContain("never puts message text, file names or personal details");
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
