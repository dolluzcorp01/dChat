// ============================================================================
//  THE SWEEPER. Files that were uploaded and never sent.
//
//  Somebody attaches a file, changes their mind and closes the tab. The
//  bytes are on the server's disk and the row says nobody has sent them.
//  Nothing will ever ask for that file again, and nothing else is going to
//  delete it, so this does.
//
//  SIX HOURS, not six minutes. The row is what lets a person come back to a
//  half-written message with its files still attached, which is the point
//  of uploading before sending. A short sweep would take files away from
//  somebody who went to a meeting.
//
//  THE BYTES GO FIRST, then the row is marked deleted. The other order
//  leaves a row saying "deleted" beside a file still on disk, which nothing
//  will ever look at again. This order can leave a row pointing at bytes
//  that are gone, which the download route already handles: it checks that
//  the file is there and answers not found when it is not.
//
//  THE ROW IS KEPT, MARKED DELETED, rather than removed. It is how a
//  question about disk use months later can be answered at all, and it
//  carries no message text. The file name goes, because a file name is
//  sensitive and there is no longer any reason to hold it.
// ============================================================================

const getDBConnection = require("../../config/db");
const storage = require("./storage");

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        getDBConnection(process.env.DB_NAME).query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const HOURS = 6;
const BATCH = 200;

async function sweep() {
    let rows;
    try {
        rows = await q(
            `SELECT attachment_id, storage_key
               FROM message_attachment
              WHERE message_id IS NULL
                AND claimed_time IS NULL
                AND deleted_time IS NULL
                AND created_time < (NOW(3) - INTERVAL ? HOUR)
              ORDER BY attachment_id ASC
              LIMIT ${BATCH}`,
            [HOURS]
        );
    } catch (e) {
        // A missing column means handover 015 has not been run. Said once,
        // plainly, rather than every six hours as a stack trace.
        console.error("upload sweep could not read:", e.code || e.message);
        return 0;
    }

    let gone = 0;
    for (const row of rows) {
        try {
            await storage.remove(row.storage_key);
            await q(
                `UPDATE message_attachment
                    SET deleted_time = NOW(3), original_name = ''
                  WHERE attachment_id = ?`,
                [row.attachment_id]
            );
            gone += 1;
        } catch (e) {
            // One stuck file must not stop the other hundred and ninety-nine.
            console.error("upload sweep could not remove one:", e.code || "error");
        }
    }
    return gone;
}

module.exports = { sweep, HOURS };
