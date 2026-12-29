// ============================================================================
//  THE OVERDUE SWEEP. Tasks that have gone past their ETA.
//
//  WHY THERE IS A SWEEP AT ALL, when overdue is not a stored state.
//
//  Overdue is worked out when a row is drawn: in progress, with an ETA in
//  the past. The list goes red by itself and the detail agrees with it,
//  with nothing running anywhere. That is deliberate, and handover 027 says
//  why: storing it would mean rewriting every row in the table every minute
//  and a status that is wrong between the sweeps.
//
//  But NOBODY IS TOLD by a colour. Sir asked for a notification when a task
//  goes overdue, and nothing happens at 3pm unless something is watching the
//  clock. So this watches it, and does exactly one thing: tells the people
//  on a task, once, that it has gone past its ETA.
//
//  ONCE. That is the hard part, and it is why there is a column. Without
//  one, every sweep would find the same overdue task and tell the same two
//  people again, every five minutes, for as long as it stayed late -
//  which is how a notification becomes something people turn off.
//  `overdue_told_time` is the mark, and it is cleared whenever the ETA moves
//  or the task is reopened, because a task given a new date and then missed
//  again is a new thing to say.
//
//  IT NEVER CHANGES A STATUS. A task past its ETA is still in progress and
//  it is still somebody's to finish. The only column this file writes is the
//  mark that says the telling has been done.
//
//  FIVE MINUTES. An ETA is a date and a time to the minute, so the sweep has
//  to be finer than an hour to be worth anything, and a person does not need
//  to be told in the first sixty seconds that they are late. Five is small
//  enough to read as "when it happened" and large enough that a day of it is
//  under three hundred queries.
//
//  AND IT NEVER CARRIES A TITLE ANYWHERE. The log line is a count. The
//  email, through the one notification helper, is the reference and nothing
//  else - the same words a brand new task sends, deliberately, because
//  "overdue" in a subject line tells a mail server and a phone lock screen
//  that this person is late with something.
// ============================================================================

const getDBConnection = require("../../config/db");
const notify = require("../../src/backend_routes/utils/ticket_notify");

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        getDBConnection(process.env.DB_NAME).query(sql, params, (e, r) =>
            (e ? reject(e) : resolve(r)))
    );

// How many to tell about in one pass. A ceiling rather than a page: if a
// thousand tasks go overdue at once, something else has gone wrong and
// sending a thousand emails in one tick would make it worse. The rest are
// picked up five minutes later.
const BATCH = 50;

async function sweep() {
    const now = Date.now();

    // STILL GOING, PAST ITS ETA, AND NOT YET TOLD. Still going is open OR
    // in progress since handover 039: a task nobody has started is exactly
    // the kind that quietly goes late. The index on
    // (status, eta_ms) carries the first two; the third is a column test on
    // a small result.
    //
    // A cancelled or done task is not here, and a task whose people no
    // longer share a workspace is left alone by the join to team: the
    // workspace rule decides who may see a task, and telling somebody about
    // one they can no longer open would be the rule leaking the other way.
    const due = await q(
        `SELECT tk.*
           FROM ticket tk
           JOIN team t ON t.team_id = tk.team_id
            AND t.deleted_time IS NULL
            AND t.status = 'active'
          WHERE tk.deleted_time IS NULL
            AND tk.status IN ('open','in_progress')
            AND tk.eta_ms < ?
            AND tk.overdue_told_time IS NULL
          ORDER BY tk.eta_ms
          LIMIT ${BATCH}`,
        [now]
    );
    if (!due.length) return 0;

    let told = 0;
    for (const row of due) {
        // THE MARK GOES DOWN FIRST. The other order can tell somebody twice
        // if the process stops in between, and being told twice that you are
        // late is worse than not being told by a sweep that crashed - the
        // task is still red on the screen either way.
        //
        // The WHERE repeats the condition, so two servers running this at
        // once cannot both claim the same row. dChat runs as one pm2 fork,
        // but a rule that depends on that is a rule that breaks the day
        // somebody scales it.
        const claimed = await q(
            `UPDATE ticket SET overdue_told_time = NOW(3)
              WHERE ticket_id = ? AND overdue_told_time IS NULL`,
            [row.ticket_id]
        );
        if (!claimed.affectedRows) continue;

        try {
            // NOBODY DID THIS, so nobody is left out: both people hear.
            // Every other event excludes whoever caused it; an ETA passing
            // has no author.
            await notify.tell(row, "overdue", null);
            told += 1;
        } catch (e) {
            // The mark stays down. A task that failed to send once is not
            // worth telling about twice later, and the row is already red on
            // every screen that has it open.
            console.error(`overdue sweep: ${notify.referenceOf(row.ticket_id)} did not send:`, e.message);
        }
    }

    return told;
}

module.exports = { sweep, BATCH };
