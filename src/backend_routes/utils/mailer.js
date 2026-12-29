// ============================================================================
//  The one place dChat sends email from.
//
//  THE RULE, FROM CLAUDE.md, AND IT HAS NO EXCEPTIONS:
//  an email from dChat never contains message text, a file name, a person's
//  medical details or anything else about what is being discussed. SendGrid
//  is not covered for patient data. A notification says "you have a new
//  message, open dChat" and stops there. Every template in this file is
//  written to that rule and the next one must be too.
//
//  WHAT GOES IN THE OUTBOX AND WHAT DOES NOT.
//  Every send writes a row to dchat.mail_outbox, so there is a record that
//  an email was attempted, to whom, when, and whether it arrived. The row
//  records the template and the SAFE variables only, named by the template
//  itself. A sign-in code is not a safe variable: it is never written to the
//  outbox, never written to a log, and the only copy that outlives the
//  request is the bcrypt hash in login_otp. That is deliberate. A table of
//  plaintext sign-in codes would be worth more to an attacker than the
//  password column.
//
//  SENDING IS BEST EFFORT, RECORDING IS NOT.
//  The row is written first and marked afterwards. If SendGrid is down the
//  row stays queued with the error on it, and the outbox worker that ships
//  with the invite step retries it. A sign-in code is sent in the same
//  request rather than waiting for a worker tick, because a code that
//  arrives in thirty seconds is a code nobody waits for.
// ============================================================================

const fs = require("fs");
const path = require("path");

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const isProd = () => process.env.NODE_ENV === "production";
const apiKey = () => String(process.env.SENDGRID_API_KEY || "").trim();
// THE SENDER HAS TO BE ONE SENDGRID HAS VERIFIED. The default was
// noreply@dolluzcorp.com, which nothing else in the suite uses and nobody
// has confirmed is verified; connect@dolluzcorp.com is what dAdmin, dBug
// and dAssist all send from, so it is known to work. An unverified sender
// is refused with 403 and the email simply never arrives, which is a bad
// way for a default to fail. Set DCHAT_FROM_EMAIL to override it, and
// verify that address with SendGrid first.
const FROM_FALLBACK = "connect@dolluzcorp.com";
const fromEmail = () => String(process.env.DCHAT_FROM_EMAIL || "").trim() || FROM_FALLBACK;
const appUrl = () => String(process.env.DCHAT_APP_URL || "").trim() || "https://dchat.dolluzcorp.com";

// ── The mail safety lock ─────────────────────────────────────────────────
// A development machine holds real addresses: an employee row, a client
// stakeholder, whoever was typed into an invite box five minutes ago. Point
// a working SendGrid key at that and a test run emails real people. It has
// happened to every suite that did not have this lock, and the ones it
// reaches are clients.
//
// So OFF PRODUCTION, dChat sends a real email to one kind of address only:
// one written into MAIL_ALLOWLIST by hand. Everything else - invites,
// sign-in codes, escalation alerts, review notices, anything added later -
// is written to .mail-dev and never sent, with a log line saying so.
//
// An EMPTY list in development means nothing real is sent at all. That is
// the safe answer rather than the convenient one, and it is what a fresh
// clone gets, because .env.example ships the key empty.
//
// IN PRODUCTION THE LOCK IS NOT A FILTER, IT IS A BAN. Production refuses
// to start if MAIL_ALLOWLIST is set at all - see server.js. A half-forgotten
// allowlist on the live server would silently stop every client email, and
// a mail system that looks fine while delivering nothing is worse than one
// that is plainly down.
function mailGate(to, env = process.env) {
    if (env.NODE_ENV === "production") {
        return { send: true, why: "production" };
    }

    const list = String(env.MAIL_ALLOWLIST || "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

    if (!list.length) {
        return {
            send: false,
            why: "held: not on MAIL_ALLOWLIST (the list is empty, so nothing is sent for real)",
        };
    }

    const who = String(to || "").trim().toLowerCase();
    if (who && list.includes(who)) {
        return { send: true, why: "allowed by MAIL_ALLOWLIST" };
    }

    return { send: false, why: "held: not on MAIL_ALLOWLIST" };
}

// ── Templates ────────────────────────────────────────────────────────────
// Each one declares which of its variables may be recorded in the outbox.
// Anything not named in safeKeys is used to build the email and then
// forgotten. Read that list before adding a variable.

// ── THE LOGO IN THE HEADER, CARRIED RATHER THAN FETCHED ──────────────────
//
// The mark rides inside the message as an attachment and the header points
// at it with a cid: address. The obvious alternative, an <img src="https://
// dchat.dolluzcorp.com/...">, would mean the recipient's mail client asks
// our server for a picture the moment the email is opened, which is how
// open tracking works whether or not anybody meant it to. dChat is being
// built HIPAA-ready and its emails are deliberately empty of everything;
// quietly learning when a client read one would undo that for a logo.
//
// Read once, at start-up, because it never changes while the server runs.
// A missing file is not a crash: the header falls back to the words alone,
// which is what it was before this existed.
const LOGO_CID = "dolluz-mark";

const LOGO = (() => {
    try {
        const file = path.join(__dirname, "..", "..", "assets", "img", "dolluz-mark-email.png");
        return fs.readFileSync(file).toString("base64");
    } catch (e) {
        console.error("mail logo could not be read, sending without it:", e.message);
        return null;
    }
})();

// The attachment list for one message, or nothing at all when the file
// could not be read.
const logoAttachment = () => (LOGO
    ? [{
        content: LOGO,
        filename: "dolluz.png",
        type: "image/png",
        disposition: "inline",
        content_id: LOGO_CID,
        contentId: LOGO_CID,
    }]
    : []);

// 46px, not the 30 it was. The wordmark beside it is a 21px line over an
// 11px one with space between them, so the mark has about 46px of text to
// stand against and at 30 it sat there looking like an afterthought.
//
// WIDTH AND HEIGHT ARE ATTRIBUTES AS WELL AS CSS. Outlook ignores the
// style and reads the attributes; a few clients do the reverse. Both say
// the same number so no client can split the difference and stretch it.
const logoTag = LOGO
    ? `<img src="cid:${LOGO_CID}" width="46" height="46" alt=""`
        + ` style="display:block;width:46px;height:46px;border:0;outline:none;text-decoration:none">`
    : "";

const shell = (title, body) => `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#FBFAF7;font-family:Inter,Arial,sans-serif">
<div style="max-width:520px;margin:40px auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid #E3DED4">
  <div style="background:#0D1B2A;padding:26px 34px 20px">
    <!-- A table, not a flex row. Outlook ignores most of modern CSS and
         lays an email out with tables whatever the markup says, so the
         mark and the words are put in two cells where every client agrees
         they belong. -->
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      ${logoTag ? `<td style="padding-right:14px;vertical-align:middle">${logoTag}</td>` : ""}
      <td style="vertical-align:middle">
        <div style="font-weight:700;font-size:21px;color:#fff;letter-spacing:-0.4px">Dolluz Corp<span style="color:#E8520A">.</span></div>
        <div style="font-size:11px;color:#94A3B8;letter-spacing:2px;text-transform:uppercase;margin-top:4px">dChat</div>
      </td>
    </tr></table>
  </div>
  <div style="padding:30px 34px">
    <div style="font-size:15px;font-weight:700;color:#0D1B2A;margin-bottom:10px">${title}</div>
    ${body}
  </div>
  <div style="padding:16px 34px 24px;border-top:1px solid #F0ECE4;font-size:11px;color:#7A8795;line-height:1.6">
    dChat never puts message text, file names or personal details in an email.
    If you did not expect this, you can ignore it and tell your Dolluz contact.
  </div>
</div>
</body></html>`;

const TEMPLATES = Object.freeze({
    staff_signin_code: {
        // The code is NOT here, on purpose. Nothing identifying the person
        // beyond the address the email is going to anyway.
        safeKeys: ["minutes"],
        build: ({ firstName, code, minutes }) => ({
            subject: `${code} is your dChat sign-in code`,
            text:
                `Your dChat sign-in code is ${code}. It expires in ${minutes} minutes.\n` +
                `If you did not try to sign in, ignore this email and tell your Dolluz contact.`,
            html: shell(
                "Your sign-in code",
                `<div style="font-size:13px;color:#5E6B7A;line-height:1.7;margin-bottom:20px">
                   Hi <strong>${firstName}</strong>, someone entered the correct password for your
                   dChat account. Enter the code below to finish signing in.
                   It expires in <strong>${minutes} minutes</strong>.
                 </div>
                 <div style="font-size:30px;font-weight:700;letter-spacing:8px;color:#C4430A;
                             background:#FFF4EC;border-radius:10px;padding:16px;text-align:center">
                   ${code}
                 </div>
                 <div style="font-size:12px;color:#7A8795;line-height:1.7;margin-top:20px">
                   If that was not you, your password may be known to somebody else.
                   Change it from the Dolluz portal and tell your Dolluz contact.
                 </div>`
            ),
        }),
    },

    client_signin_code: {
        // The client twin of staff_signin_code. The code is NOT recorded,
        // the client's name is NOT recorded, and nothing here says which
        // workspace the account belongs to.
        safeKeys: ["minutes"],
        build: ({ firstName, code, minutes }) => ({
            subject: `${code} is your dChat sign-in code`,
            text:
                `Your dChat sign-in code is ${code}. It expires in ${minutes} minutes.\n` +
                `If you did not try to sign in, ignore this email and tell your Dolluz contact.`,
            html: shell(
                "Your sign-in code",
                `<div style="font-size:13px;color:#5E6B7A;line-height:1.7;margin-bottom:20px">
                   Hi <strong>${firstName}</strong>, enter the code below to sign in to dChat.
                   It expires in <strong>${minutes} minutes</strong>.
                 </div>
                 <div style="font-size:30px;font-weight:700;letter-spacing:8px;color:#C4430A;
                             background:#FFF4EC;border-radius:10px;padding:16px;text-align:center">
                   ${code}
                 </div>
                 <div style="font-size:12px;color:#7A8795;line-height:1.7;margin-top:20px">
                   If that was not you, somebody has your email address and is trying to reach
                   your workspace. Tell your Dolluz contact.
                 </div>`
            ),
        }),
    },

    escalation_raised: {
        // THE HARDEST TEMPLATE IN THE FILE TO GET RIGHT, because the thing
        // an escalation email most wants to say is the one thing it may not.
        //
        // NOT HERE, and none of it is ever passed in: the title, which a
        // person typed and may name a patient or a condition; the client;
        // the team; the message that was escalated; the name of whoever
        // raised it. The reference is an opaque counter and says nothing.
        //
        // What is left is "there is an escalation, open dChat", which is
        // exactly what CLAUDE.md allows and exactly what gets somebody to
        // the screen that can tell them the rest.
        safeKeys: ["reference", "urgent"],
        build: ({ firstName, reference, urgent, appUrl }) => ({
            subject: urgent
                ? `Urgent escalation ${reference} in dChat`
                : `New escalation ${reference} in dChat`,
            text:
                `${reference} has been raised in dChat`
                + `${urgent ? " and is marked urgent" : ""}.\n\n`
                + `Open dChat to read it: ${appUrl}/escalations\n\n`
                + `This email never carries what an escalation says.`,
            html: shell(
                urgent ? "An urgent escalation" : "A new escalation",
                `<div style="font-size:13px;color:#5E6B7A;line-height:1.7;margin-bottom:20px">
                   Hi <strong>${firstName}</strong>, <strong>${reference}</strong> has been
                   raised in dChat${urgent ? " and is marked <strong>urgent</strong>" : ""}.
                   Open dChat to read it and acknowledge it.
                 </div>
                 <div style="text-align:center;margin:24px 0">
                   <a href="${appUrl}/escalations"
                      style="display:inline-block;background:#E8520A;color:#fff;text-decoration:none;
                             font-weight:700;font-size:14px;padding:13px 30px;border-radius:9px">
                     Open dChat
                   </a>
                 </div>`
            ),
        }),
    },

    ticket_update: {
        // NOTHING SENDS THIS ONE ANY MORE. Pavithran, 29 December: task
        // mail is off until he asks for it back. It is kept, whole,
        // because that is a decision people revisit and the template is
        // the part that is easy to get wrong; turning it back on is one
        // block in utils/ticket_notify.js. Everything below describes how
        // it behaved, and how it must behave again if it returns.
        //
        // ONE TEMPLATE FOR EVERY THING THAT CAN HAPPEN TO A TASK, and the
        // reason is the rule rather than laziness. Separate templates would
        // invite a subject line like "Your task is overdue" or "X asked to
        // cancel your task", and each of those is a fact about somebody's
        // work leaking out of the building one word at a time.
        //
        // NOT HERE, and none of it is ever passed in: the title, which a
        // person typed and may name a patient or a condition; the
        // description; the comments; who assigned it; who it is for; the
        // client; the workspace; the ETA; and WHICH of the ten things
        // happened. The reference is an opaque counter and says nothing.
        //
        // What is left is "there is an update, open dChat", which is
        // exactly what CLAUDE.md allows and exactly what gets somebody to
        // the screen that can tell them the rest.
        //
        // AN OVERDUE TASK SENDS THE SAME WORDS AS A NEW ONE. Saying
        // "overdue" in a subject line would tell a mail server, a phone
        // lock screen and anybody over a shoulder that this person is late
        // with something. That is nobody's business but theirs and the two
        // people on the task.
        safeKeys: ["reference"],
        build: ({ firstName, reference, appUrl }) => ({
            subject: `Update on ${reference} in dChat`,
            text:
                `There is an update on ${reference} in dChat.\n\n`
                + `Open dChat to read it: ${appUrl}/tickets\n\n`
                + `This email never carries what a task says.`,
            html: shell(
                "An update on a task",
                `<div style="font-size:13px;color:#5E6B7A;line-height:1.7;margin-bottom:20px">
                   Hi <strong>${firstName}</strong>, there is an update on
                   <strong>${reference}</strong> in dChat. Open dChat to read it.
                 </div>
                 <div style="text-align:center;margin:24px 0">
                   <a href="${appUrl}/tickets"
                      style="display:inline-block;background:#E8520A;color:#fff;text-decoration:none;
                             font-weight:700;font-size:14px;padding:13px 30px;border-radius:9px">
                     Open dChat
                   </a>
                 </div>`
            ),
        }),
    },

    chat_unread: {
        // "Email me if a mention or DM is unread for 15 min", F1 page 6.
        //
        // THE SHORTEST TEMPLATE IN THE FILE, and it has to be. A message
        // somebody has not read is the single most private thing dChat
        // holds: not the sender, not the room, not a preview, not even how
        // many. "You have an update, open dChat" is the whole of it, which
        // is what CLAUDE.md allows and what gets somebody to the screen
        // that can tell them the rest.
        //
        // safeKeys is empty on purpose: there is nothing here worth
        // recording beside the row in the outbox.
        safeKeys: [],
        build: ({ firstName, appUrl }) => ({
            subject: "You have an update in dChat",
            text:
                `You have an update in dChat.\n\n`
                + `Open dChat to read it: ${appUrl}/chats\n\n`
                + `This email never carries a message or who it is from.`,
            html: shell(
                "You have an update in dChat",
                `<div style="font-size:13px;color:#5E6B7A;line-height:1.7;margin-bottom:20px">
                   Hi <strong>${firstName}</strong>, you have an update waiting in dChat.
                 </div>
                 <div style="text-align:center;margin:24px 0">
                   <a href="${appUrl}/chats"
                      style="display:inline-block;background:#E8520A;color:#fff;text-decoration:none;
                             font-weight:700;font-size:14px;padding:13px 30px;border-radius:9px">
                     Open dChat
                   </a>
                 </div>`
            ),
        }),
    },

    // ── The Dolluz side: an announcement, not a door ─────────────────────
    //
    //  AN EMPLOYEE NEEDS NO LINK AND GETS NONE. They already have a way in:
    //  their own work address, their dAdmin password and a code, exactly as
    //  in every other dApp. What decides whether that works is the dChat
    //  switch in Access Center, and this email cannot turn it on. So there
    //  is no token here, nothing to leak, and nothing that stops working
    //  after a few hours. It says the door is open and where it is.
    //
    //  No client name, no team name, no message text. An employee can be in
    //  several workspaces and naming one of them in a mail is a detail that
    //  does not need to travel.
    staff_invite: {
        safeKeys: [],
        build: ({ firstName, inviterName, appUrl }) => ({
            subject: "dChat is open for you",
            text:
                `Hi ${firstName}, ${inviterName} has turned dChat on for you.\n\n`
                + `dChat is the private chat Dolluz Corp uses with its clients. Sign in with `
                + `your work email and your usual dAdmin password, then the code we email you.\n\n`
                + `${appUrl}\n\n`
                + `If you cannot get in, ask dAdmin support to check your dChat access.`,
            html: shell(
                "dChat is open for you",
                `<div style="font-size:13px;color:#5E6B7A;line-height:1.7;margin-bottom:20px">
                   Hi <strong>${firstName}</strong>, <strong>${inviterName}</strong> has turned
                   dChat on for you. It is the private chat Dolluz Corp uses with its clients.
                 </div>
                 <div style="font-size:13px;color:#5E6B7A;line-height:1.7;margin-bottom:20px">
                   Sign in with your work email and your usual dAdmin password, then the code
                   we email you. There is no separate dChat password.
                 </div>
                 <div style="text-align:center;margin:24px 0">
                   <a href="${appUrl}"
                      style="display:inline-block;background:#E8520A;color:#fff;text-decoration:none;
                             font-weight:700;font-size:14px;padding:13px 30px;border-radius:9px">
                     Open dChat
                   </a>
                 </div>
                 <div style="font-size:12px;color:#7A8795;line-height:1.7">
                   If you cannot get in, ask dAdmin support to check your dChat access.
                 </div>`
            ),
        }),
    },

    client_invite: {
        // The inviter's name is here because the person receiving this needs
        // to know who asked for them, and because an invite from a stranger
        // is the one most likely to be ignored or reported. The team name is
        // NOT here: a team name can carry a client's project or a condition,
        // and no email of ours carries either.
        safeKeys: ["hours"],
        build: ({ inviterName, clientName, hours, link }) => ({
            subject: `${inviterName} invited you to dChat`,
            text:
                `${inviterName} has invited you to the ${clientName} workspace on dChat, `
                + `the private chat Dolluz Corp uses with its clients.\n\n`
                + `Open this link to join. It stops working in ${hours} hours:\n${link}\n\n`
                + `If you were not expecting this, ignore this email and tell your Dolluz contact.`,
            html: shell(
                "You have been invited to dChat",
                `<div style="font-size:13px;color:#5E6B7A;line-height:1.7;margin-bottom:20px">
                   <strong>${inviterName}</strong> has invited you to the
                   <strong>${clientName}</strong> workspace on dChat, the private chat
                   Dolluz Corp uses with its clients.
                 </div>
                 <div style="text-align:center;margin:24px 0">
                   <a href="${link}"
                      style="display:inline-block;background:#E8520A;color:#fff;text-decoration:none;
                             font-weight:700;font-size:14px;padding:13px 30px;border-radius:9px">
                     Join dChat
                   </a>
                 </div>
                 <div style="font-size:12px;color:#7A8795;line-height:1.7">
                   The link stops working in <strong>${hours} hours</strong>. Ask whoever invited
                   you for a new one if that happens. If you were not expecting this, ignore this
                   email and tell your Dolluz contact.
                 </div>`
            ),
        }),
    },
});

// ── The outbox row ───────────────────────────────────────────────────────

async function queue(to, templateKey, vars, replyTo) {
    const template = TEMPLATES[templateKey];
    const safe = {};
    for (const key of template.safeKeys) {
        if (vars[key] !== undefined) safe[key] = vars[key];
    }
    const r = await q(
        `INSERT INTO mail_outbox (to_email, reply_to_email, template_key, payload, status)
         VALUES (?, ?, ?, ?, 'sending')`,
        [to, replyTo || null, templateKey, JSON.stringify(safe)]
    );
    return r.insertId;
}

async function markSent(mailId) {
    await q(
        `UPDATE mail_outbox SET status = 'sent', sent_time = NOW(3), attempts = attempts + 1
          WHERE mail_id = ?`,
        [mailId]
    );
}

async function markFailed(mailId, message) {
    await q(
        `UPDATE mail_outbox
            SET status = 'queued', attempts = attempts + 1,
                last_error = ?, next_attempt_at = NOW(3) + INTERVAL 1 MINUTE
          WHERE mail_id = ?`,
        [String(message || "").slice(0, 500), mailId]
    );
}

// ── The two ways out ─────────────────────────────────────────────────────

// SENDGRID'S REASON IS IN THE BODY, NOT IN THE MESSAGE. A refused send
// throws an error whose message is the bare word "Forbidden"; the sentence
// that says WHY - an unverified sender, a bad key, a blocked address - sits
// in e.response.body.errors. Logging only the message turned a fixable
// mistake into a mystery, so the reason is pulled out and carried on the
// error. None of it is message text or a code: it is the provider talking
// about the envelope.
function sendGridReason(e) {
    const errors = e && e.response && e.response.body && e.response.body.errors;
    if (!Array.isArray(errors) || !errors.length) return "";
    return errors.map((one) => one.message).filter(Boolean).join("; ");
}

async function viaSendGrid(to, built, replyTo) {
    const sg = require("@sendgrid/mail");
    sg.setApiKey(apiKey());
    try {
        await sendOne(sg, to, built, replyTo);
    } catch (e) {
        const why = sendGridReason(e);
        if (!why) throw e;
        const better = new Error(`${e.message}: ${why} (from ${fromEmail()})`);
        better.code = e.code;
        throw better;
    }
}

async function sendOne(sg, to, built, replyTo) {
    await sg.send({
        to,
        from: { email: fromEmail(), name: "dChat" },
        ...(replyTo ? { replyTo } : {}),
        subject: built.subject,
        text: built.text,
        html: built.html,
        // Inline, so the header's cid: address resolves inside the
        // message and nothing is fetched from us when it is opened.
        ...(LOGO ? { attachments: logoAttachment() } : {}),
    });
}

// Local development only, when no SendGrid key is set. The email is written
// to a file instead of being sent, so sign-in can be tested without a mail
// provider and without the code ever reaching a log, which CLAUDE.md
// forbids outright.
//
// The folder is gitignored. The function refuses to exist in production:
// a server that quietly wrote sign-in codes to disk instead of sending them
// would look like it was working right up until somebody needed to sign in.
const DEV_MAIL_DIR = ".mail-dev";

async function viaFile(to, built, templateKey, why = "no SENDGRID_API_KEY") {
    if (isProd()) {
        throw new Error("No SENDGRID_API_KEY in production. Refusing to write mail to disk.");
    }
    const dir = path.join(__dirname, "..", "..", "..", DEV_MAIL_DIR);
    fs.mkdirSync(dir, { recursive: true });

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `${stamp}-${templateKey}.html`);
    // A cid: address only resolves inside a real message, so a file
    // opened in a browser would show a broken image where the logo is.
    // For the local copy, and only for the local copy, it becomes the
    // picture itself so the preview looks like the email will.
    const forBrowser = LOGO
        ? built.html.replace(`cid:${LOGO_CID}`, `data:image/png;base64,${LOGO}`)
        : built.html;

    fs.writeFileSync(
        file,
        `<!-- LOCAL DEVELOPMENT ONLY. Not sent. To: ${to} -->\n` +
        `<!-- Why: ${why} -->\n` +
        `<!-- Subject: ${built.subject} -->\n` +
        forBrowser,
        "utf8"
    );

    // The reason and the path, never the contents and never the address.
    // The subject line of a sign-in code email contains the code, so even
    // the file name is kept free of it.
    console.log(`📬 ${why} - written to ${DEV_MAIL_DIR}/${path.basename(file)}`);
}

// ── SHOW IT BEFORE YOU SEND IT ───────────────────────────────────────────
// The same build() the sender uses, with nothing queued, nothing recorded
// and nothing leaving the building. The only difference is the logo: a
// cid: address resolves inside a real message and shows as a broken image
// in a browser, so for the preview, and only for the preview, the picture
// is carried in the page itself.
//
// IT RENDERS, IT DOES NOT PROMISE. An invite link is a one-time credential
// and this function will not mint one to put in a picture of an email: the
// caller passes whatever placeholder it wants shown and tells the person
// looking that the real link is made when Send is pressed.
function renderTemplate({ template, vars = {} }) {
    const spec = TEMPLATES[template];
    if (!spec) throw new Error(`Unknown email template "${template}"`);
    const built = spec.build({ ...vars, appUrl: appUrl() });
    const html = LOGO
        ? built.html.replace(`cid:${LOGO_CID}`, `data:image/png;base64,${LOGO}`)
        : built.html;
    return { subject: built.subject, html, text: built.text };
}

// ── EVERY EMAIL SAYS SO IN THE TERMINAL ──────────────────────────────────
// Two lines per email: one when it goes out and one for what happened. The
// point of the first is the case where the second never comes - a request
// that hangs at the provider, or a code path that was never reached at all.
// If you ask for a sign-in code and NO line appears, the mail was never
// attempted and the fault is before this file.
//
// WHAT IS NEVER PRINTED, and this is not negotiable: the code, the subject
// line (a sign-in code email carries the code IN its subject), the body,
// the token in an invite link, or any template variable. Only the template
// name, who it is addressed to, which way out it took and what came back.
//
// THE ADDRESS IS PRINTED IN FULL OFF PRODUCTION AND MASKED ON IT. On a
// laptop the whole question is "did it go to the address I was expecting",
// which a masked address cannot answer. On the server a log line is a
// record that outlives the day, so it carries ma****@example.com instead.
function forLog(address) {
    const who = String(address || "").trim();
    if (!isProd()) return who || "(nobody)";
    const at = who.indexOf("@");
    if (at < 1) return "(hidden)";
    return `${who.slice(0, 2)}****${who.slice(at)}`;
}

// ── The one function everything else calls ───────────────────────────────
// Resolves either way. A sign-in that worked must not fail because the mail
// provider had a bad minute: the outbox row carries the error and the
// caller decides what to tell the person.
async function sendTemplate({ to, template, vars = {}, replyTo = null }) {
    const spec = TEMPLATES[template];
    if (!spec) throw new Error(`Unknown email template "${template}"`);

    const built = spec.build({ ...vars, appUrl: appUrl() });

    let mailId = null;
    try {
        mailId = await queue(to, template, vars, replyTo);
    } catch (e) {
        // The record failing must not stop the email. Logged by shape only.
        console.error("mail outbox write failed:", e.message);
    }

    // The lock, before anything leaves the building. In production the gate
    // always says send, so this changes nothing there.
    const gate = mailGate(to);

    const route = gate.send
        ? (apiKey() ? `SendGrid as ${fromEmail()}` : "no SENDGRID_API_KEY, writing to .mail-dev")
        : `${gate.why}, writing to .mail-dev`;
    console.log(`📧 ${template} -> ${forLog(to)} | ${route}`);

    try {
        if (gate.send && apiKey()) {
            await viaSendGrid(to, built, replyTo);
        } else {
            await viaFile(
                to,
                built,
                template,
                gate.send
                    ? "allowed by MAIL_ALLOWLIST, but SENDGRID_API_KEY is empty, so written here instead"
                    : gate.why
            );
        }
        if (mailId) await markSent(mailId);
        console.log(`📧 ${template} -> ${forLog(to)} | SENT`);
        return { ok: true };
    } catch (e) {
        console.error(`📧 ${template} -> ${forLog(to)} | NOT SENT: ${e.message}`);
        if (mailId) await markFailed(mailId, e.message).catch(() => {});
        return { ok: false, error: e.message };
    }
}

module.exports = { sendTemplate, renderTemplate, mailGate, forLog, TEMPLATES, DEV_MAIL_DIR };
