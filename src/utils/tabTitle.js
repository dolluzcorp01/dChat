// ONE OWNER FOR THE BROWSER TAB TITLE.
//
// Two different things now want to put a number in front of "dChat": the
// open escalations and the chats holding something unread. Both used to
// write document.title directly, and the second one to run would wipe out
// the first, so whichever rendered last decided what the tab said.
//
// So nobody writes the title any more. Each counter reports its own number
// under its own name, and this module adds them up and writes the title
// once. A counter that goes away takes its number with it, and when the
// total reaches zero the title goes back to exactly what it was.

const BASE_TITLE = "dChat";

const counts = new Map();

function paint() {
    let total = 0;
    for (const n of counts.values()) total += n;
    if (typeof document === "undefined") return;
    document.title = total > 0 ? `(${total}) ${BASE_TITLE}` : BASE_TITLE;
}

// Report a count under a name. Call it with 0, or with null, to stop
// counting: an unmounted screen must not leave a "(2)" behind it.
export function setTabCount(name, value) {
    const n = Number(value) || 0;
    if (n > 0) counts.set(name, n);
    else counts.delete(name);
    paint();
}

// For tests, which must not inherit a number from the test before.
export function resetTabCounts() {
    counts.clear();
    paint();
}

export { BASE_TITLE };
