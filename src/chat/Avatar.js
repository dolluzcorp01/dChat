// ============================================================================
//  A FACE, OR THE NEXT BEST THING.
//
//  Nobody has uploaded a picture to dChat, so a face here is initials on a
//  colour. The colour is worked out from the name rather than stored, so two
//  people keep different circles without anybody choosing them and without a
//  column to keep them in.
//
//  THE DOT IS PART OF THE FACE, as it is in the F1 screen: bottom right,
//  with a ring in the page colour so it reads as a dot on a circle rather
//  than a bite out of it.
//
//  THREE STATES AND THREE MEANINGS. Online is a live connection. Away is a
//  tab that has been hidden for a while, which the browser says and the
//  server records. Offline draws NO dot at all, deliberately: a grey dot
//  invites the reading "last seen a while ago", which dChat does not know
//  and must not imply. The F1 note is exact about this - clients see an
//  online or away dot, and nothing more.
// ============================================================================

import React from "react";

// Warm, legible on white text, and far enough apart to tell two people
// apart at sixteen pixels. Navy and the brand orange are left out: they are
// the page's own colours and a face wearing one reads as a selected row.
const COLOURS = [
    "#1F6F8B", "#8B5E3C", "#6A4C93", "#2E7D5B",
    "#9C4221", "#3B5BA5", "#7A5C1E", "#A14A6B",
];

export function initialsOf(name) {
    const words = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "?";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

function colourFor(seed) {
    const text = String(seed || "");
    let total = 0;
    for (let i = 0; i < text.length; i += 1) total = (total * 31 + text.charCodeAt(i)) % 100000;
    return COLOURS[total % COLOURS.length];
}

// DO NOT DISTURB IS A THIRD DOT, from the Status card on F1 page 6. It is
// not a shade of away: away is "they stepped out" and this is "they are
// here and have asked not to be interrupted", and a person reading the list
// needs to be able to tell the two apart.
const DOT_LABEL = { online: "Online", away: "Away", dnd: "Do not disturb" };

export default function Avatar({
    name,
    seed,
    status,          // "online" | "away" | "dnd" | "offline" | undefined
    symbol,          // a character to draw instead of initials, for a channel
    size = 40,
    title,
}) {
    const shown = symbol || initialsOf(name);
    const dot = DOT_LABEL[status] ? status : null;

    return (
        <span
            className={`dz-avatar${dot ? ` is-${dot}` : ""}`}
            style={{
                width: size,
                height: size,
                background: symbol ? "#E7E3DC" : colourFor(seed || name),
                color: symbol ? "#0D1B2A" : "#FFFFFF",
                fontSize: Math.round(size * 0.36),
            }}
            title={title || (dot ? `${name} - ${DOT_LABEL[dot]}` : name)}
        >
            <span aria-hidden="true">{shown}</span>
            {dot && <span className="dz-avatar-dot" />}
            <span className="dz-visually-hidden">
                {name}
                {dot ? `, ${DOT_LABEL[dot]}` : ""}
            </span>
        </span>
    );
}
