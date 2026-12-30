// The read marker used to send "pending-abc123" to the server, which
// answered 400 on every send. These are the cases that caused it.

import { newestStoredId } from "./newestStoredId";

const stored = (id) => ({ message_id: id });
const pending = (nonce) => ({ message_id: `pending-${nonce}`, pending: true });

describe("which message the read pointer may be moved to", () => {
    test("the newest one, when they are all stored", () => {
        expect(newestStoredId([stored(7001), stored(7002), stored(7003)])).toBe(7003);
    });

    test("not the optimistic copy of a message being sent right now", () => {
        // This is the bug: the pending copy was the newest row, its id went
        // to the server, and the server could read no number out of it.
        expect(newestStoredId([stored(7001), pending("abc123")])).toBe(7001);
    });

    test("not a message that failed to send, however long it sits there", () => {
        // A failed send keeps its pending id for good, which is how one bad
        // send turned into a 400 on every send after it.
        const failed = { message_id: "pending-zz", pending: true, failed: "Network" };
        expect(newestStoredId([stored(7001), failed, pending("new")])).toBe(7001);
    });

    test("nothing at all, rather than a guess, when none is stored yet", () => {
        expect(newestStoredId([pending("only")])).toBe(null);
        expect(newestStoredId([])).toBe(null);
    });

    test("an id that arrived as a string of digits still counts", () => {
        expect(newestStoredId([stored("7004")])).toBe(7004);
    });

    test("nothing is read out of rubbish", () => {
        expect(newestStoredId(null)).toBe(null);
        expect(newestStoredId([null, undefined])).toBe(null);
        expect(newestStoredId([stored(0), stored(-2), stored(1.5), stored("")])).toBe(null);
        expect(newestStoredId([{ }])).toBe(null);
    });
});
