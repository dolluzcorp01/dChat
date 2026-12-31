// The rule that stops a row vanishing when you act on it. Pavithran,
// 31 December, from the real case: Acknowledge on the Open chip and the
// escalation was gone, with no way to tell that from deleted.

import followTheRow from "./followTheRow";

const ESC = ["all", "open", "acknowledged", "resolved"];
const TKT = ["all", "open", "in_progress", "overdue", "done", "cancelled"];

describe("following a row to the tab it moved to", () => {
    test("THE BUG: acknowledged while standing on Open moves to Acknowledged", () => {
        expect(followTheRow({
            filter: "open", stillThere: false, nextStatus: "acknowledged", known: ESC,
        })).toEqual({ move: "acknowledged", gone: false });
    });

    test("and resolved from Open goes straight to Resolved", () => {
        expect(followTheRow({
            filter: "open", stillThere: false, nextStatus: "resolved", known: ESC,
        })).toEqual({ move: "resolved", gone: false });
    });

    test("a row still in the list is left exactly where it is", () => {
        // The commonest case of all: the All tab, where nothing ever
        // leaves, and the person can see the change for themselves.
        expect(followTheRow({
            filter: "all", stillThere: true, nextStatus: "acknowledged", known: ESC,
        })).toEqual({ move: null, gone: false });
        // And acknowledging from the Acknowledged tab, which changes
        // nothing about where it sits.
        expect(followTheRow({
            filter: "acknowledged", stillThere: true, nextStatus: "acknowledged", known: ESC,
        })).toEqual({ move: null, gone: false });
    });

    test("WITHDRAWN IS THE ONE CASE THAT IS TOLD IN WORDS", () => {
        // Nothing holds it, so there is nowhere to follow it to, and
        // silence here is what made the first bug feel like a deletion.
        expect(followTheRow({
            filter: "open", stillThere: false, nextStatus: null, known: ESC,
        })).toEqual({ move: null, gone: true });
        // Even from All, where a row only ever leaves by being withdrawn.
        expect(followTheRow({
            filter: "all", stillThere: false, nextStatus: null, known: ESC,
        })).toEqual({ move: null, gone: true });
    });

    test("a status with no chip of its own is told, not followed", () => {
        expect(followTheRow({
            filter: "open", stillThere: false, nextStatus: "archived", known: ESC,
        })).toEqual({ move: null, gone: true });
    });

    test("it never follows to All, which is not somewhere a row goes", () => {
        expect(followTheRow({
            filter: "open", stillThere: false, nextStatus: "all", known: ESC,
        })).toEqual({ move: null, gone: true });
    });

    test("a task marked done on the Open chip lands on Done", () => {
        expect(followTheRow({
            filter: "open", stillThere: false, nextStatus: "done", known: TKT,
        })).toEqual({ move: "done", gone: false });
    });

    test("and one that is overdue and still overdue is left alone", () => {
        // Overdue is a view, not a status: a task that is started is
        // still overdue, so the row is still there and nothing moves.
        expect(followTheRow({
            filter: "overdue", stillThere: true, nextStatus: "in_progress", known: TKT,
        })).toEqual({ move: null, gone: false });
    });

    test("but an overdue task that is finished follows itself to Done", () => {
        expect(followTheRow({
            filter: "overdue", stillThere: false, nextStatus: "done", known: TKT,
        })).toEqual({ move: "done", gone: false });
    });

    test("nothing passed in is nothing done", () => {
        expect(followTheRow()).toEqual({ move: null, gone: true });
        expect(followTheRow({ stillThere: true })).toEqual({ move: null, gone: false });
    });
});
