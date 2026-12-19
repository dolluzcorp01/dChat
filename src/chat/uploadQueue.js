// ============================================================================
//  WHAT HAPPENS WHEN FILES ARE PICKED, as one decision with no side effects.
//
//  Three rules live here, and they have to be applied together because each
//  one changes what the next one sees:
//
//    1. Only files that are actually going to be sent count towards the
//       per-message limit. A chip showing a refusal is on the screen to be
//       read, not because anything is queued behind it.
//    2. The same file is not attached twice. Name and size together are
//       enough to know it is the same pick, and knowing it here means no
//       bytes leave the browser at all.
//    3. What is left over the limit is said once, in one sentence.
//
//  It is a plain function rather than code inside the component because the
//  bug it fixes was about WHEN the queue is read. The caller runs this
//  inside the state update, so what it is handed is the queue as it stands
//  at that instant, not the queue as it was painted on the screen.
// ============================================================================

export function planAttach(queue, prepared, { where = "main", maxFiles = 10 } = {}) {
    const here = queue.filter((u) => u.where === where && !u.error);
    const roomLeft = Math.max(0, maxFiles - here.length);

    let note = "";
    let list = prepared;

    if (list.length > roomLeft) {
        const over = list.length - roomLeft;
        note = roomLeft === 0
            ? `Up to ${maxFiles} files per message. Send these first.`
            : `Up to ${maxFiles} files per message, so ${over === 1 ? "one file was" : `${over} files were`} left out.`;
        list = list.slice(0, roomLeft);
    }

    const already = [];
    const fresh = [];
    const start = [];
    const seen = here.map(mark);

    for (const { file, key } of list) {
        const sign = mark(file);
        if (seen.includes(sign)) { already.push(file.name); continue; }
        seen.push(sign);

        fresh.push({
            key, where, name: file.name, size: file.size,
            progress: 0, attachment_id: null, stored: null, error: "",
            cancel: null,
        });
        start.push({ key, file });
    }

    if (already.length) {
        note = already.length === 1
            ? `Already attached: ${already[0]}`
            : `Already attached: ${already.length} of those files`;
    }

    return {
        queue: fresh.length ? [...queue, ...fresh] : queue,
        start,
        note,
    };
}

// A NUL between the two parts, because a file called "a" of 12 bytes and a
// file called "a1" of 2 bytes must not read as the same thing.
function mark(file) {
    return `${file.name}\u0000${Number(file.size)}`;
}
