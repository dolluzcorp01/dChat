// The sentence under every escalation row.
//
// "You raised it in Team meeting" was wrong twice over for one raised from
// a chat, and said nothing about whose team "Team meeting" was. These pin
// all six readings of that line, because the wording is the whole feature
// and a typo in it is not caught by anything else.

import { whereFrom } from "./Escalations";

const base = {
    raised_by: "Pavithran V V",
    raised_by_me: false,
    team_name: "Team meeting",
    client_name: "Al-Futtaim",
    conversation_id: null,
    conversation_kind: null,
    conversation_name: null,
    conversation_with: null,
    in_conversation: false,
};

describe("where an escalation was raised", () => {
    // THE TEAM IS NOT IN THIS LINE ANY MORE. The row carries it as a chip
    // one line below, and the same two words twice in two lines read as a
    // mistake. The chip won because it is also what you scan the list by.
    test("from the form, the line says who, and leaves the team to the chip", () => {
        expect(whereFrom({ ...base, raised_by_me: true })).toBe("You raised it");
    });

    test("from the form, by somebody else", () => {
        expect(whereFrom(base)).toBe("Pavithran V V raised it");
    });

    test("and it does not repeat the team the row already shows", () => {
        expect(whereFrom(base)).not.toMatch(/Team meeting|Al-Futtaim/);
    });

    test("from my own one to one chat, it was raised FROM the chat", () => {
        expect(whereFrom({
            ...base,
            raised_by_me: true,
            conversation_id: 7,
            conversation_kind: "dm",
            conversation_with: "Pavithran V V",
            in_conversation: true,
        })).toBe("You raised it from your chat with Pavithran V V");
    });

    test("the reader is not named back to themselves", () => {
        // The other half of the chat is reading it. There is nobody left to
        // name, so it does not try.
        expect(whereFrom({
            ...base,
            conversation_id: 7,
            conversation_kind: "dm",
            conversation_with: null,
            in_conversation: true,
        })).toBe("Pavithran V V raised it from your chat");
    });

    test("an admin outside the chat is told who it was between", () => {
        expect(whereFrom({
            ...base,
            conversation_id: 7,
            conversation_kind: "dm",
            conversation_with: "Shoban R",
            in_conversation: false,
        })).toBe("Pavithran V V raised it from a chat with Shoban R");
    });

    test("a group or channel is named, not described", () => {
        expect(whereFrom({
            ...base,
            raised_by_me: true,
            conversation_id: 9,
            conversation_kind: "channel",
            conversation_name: "alpha-general",
        })).toBe("You raised it from alpha-general");
    });

    test("the team never becomes the sentence when a chat is involved", () => {
        const line = whereFrom({
            ...base,
            conversation_id: 7,
            conversation_kind: "dm",
            conversation_with: "Shoban R",
        });
        expect(line).not.toContain("Team meeting");
        expect(line).not.toContain(" in ");
    });

    test("nothing in it is ever an em or en dash", () => {
        const all = [
            whereFrom({ ...base, raised_by_me: true }),
            whereFrom({ ...base, conversation_id: 7, conversation_kind: "dm", conversation_with: "X" }),
        ].join(" ");
        expect(all).not.toMatch(/[\u2013\u2014]/);
    });
});
