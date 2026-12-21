// Two counters, one title. Before this, the escalation badge and the
// unread badge each wrote document.title, so whichever rendered last
// decided what the tab said and the other number disappeared.

import { setTabCount, resetTabCounts, BASE_TITLE } from "./tabTitle";

beforeEach(() => resetTabCounts());

test("no counts means the plain title", () => {
    expect(document.title).toBe(BASE_TITLE);
});

test("one counter puts its number in front", () => {
    setTabCount("chats", 2);
    expect(document.title).toBe("(2) dChat");
});

test("two counters add up instead of overwriting each other", () => {
    setTabCount("chats", 2);
    setTabCount("escalations", 3);
    expect(document.title).toBe("(5) dChat");
});

test("a counter that reports zero takes its number away", () => {
    setTabCount("chats", 2);
    setTabCount("escalations", 3);
    setTabCount("chats", 0);
    expect(document.title).toBe("(3) dChat");
    setTabCount("escalations", 0);
    expect(document.title).toBe(BASE_TITLE);
});
