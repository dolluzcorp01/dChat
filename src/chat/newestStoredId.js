// WHICH MESSAGE HAS REALLY BEEN READ.
//
// The newest row on screen is not always a message the server has. The
// moment somebody presses Send, an optimistic copy is drawn so there is
// something to look at, and it carries an id of "pending-<nonce>" until the
// server answers with the real one. A message that failed to send keeps that
// pending id for good.
//
// The read marker sent whatever id was last in the list. For a pending copy
// the server could read no number out of it and answered 400, "Say which
// message you have read up to." Nothing showed on screen, because a failed
// read marker is deliberately swallowed, so it only ever appeared in the
// log: one 400 per send, and one per send for ever after a send that failed.
//
// So: the newest id the SERVER would recognise, or null when there is none
// yet. Null means send nothing and wait; the next message moves the pointer.
//
// It is a function of its own, away from the component, because this is the
// whole of the bug and it is worth being able to test it by itself.
export function newestStoredId(messages) {
    if (!Array.isArray(messages)) return null;

    for (let i = messages.length - 1; i >= 0; i -= 1) {
        const row = messages[i];
        if (!row) continue;
        // A bigint comes back from the server as a number, and an id read
        // out of an address as a string of digits. Both are fine. Anything
        // else - a pending id, a missing one, a decimal - is not.
        const raw = row.message_id;
        if (typeof raw !== "number" && typeof raw !== "string") continue;
        if (typeof raw === "string" && !/^\d+$/.test(raw.trim())) continue;

        const id = Number(raw);
        if (Number.isInteger(id) && id > 0) return id;
    }
    return null;
}

export default newestStoredId;
