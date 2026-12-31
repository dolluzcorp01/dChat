// ============================================================================
//  WHO IS IN THIS CHAT, AND WHO MAY CHANGE IT.
//
//  R3b, BIG 2. The group rules, in the shape everybody already knows from
//  WhatsApp:
//
//    whoever made the group is its admin
//    any member may add people, and only people they may chat with anyway
//    only the admin may remove somebody, or rename the group
//    anybody may leave, and when the admin leaves the oldest member takes over
//
//  THE RIGHTS COME FROM THE SERVER, NOT FROM A ROLE READ HERE. open.can is
//  what the server said this person may do to this room, and every button
//  below is drawn from it. A screen that works out its own permissions is a
//  screen that disagrees with the server the first time the rule changes.
//
//  WHO CAN BE ADDED COMES FROM THE SERVER TOO: the workspace member list,
//  which is the list of people this person may message at all. There is no
//  way to type a name that is not in it, and the route checks it again on
//  the way in. This is the part that stops somebody being able to ask.
//
//  A DISABLED BUTTON SAYS WHAT IS MISSING, as CLAUDE.md requires, rather
//  than sitting there grey.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { FiX, FiUserPlus, FiUserMinus, FiEdit2 } from "react-icons/fi";

import { api } from "../api";
import { dzConfirm } from "../ui/Confirm";
import useEscapeToClose from "../utils/useEscapeToClose";

export default function GroupPeople({ open, viewerKey, onClose, onChanged, startAdding = false }) {
    // Escape closes it. An "are you sure" box opened from in here answers
    // itself first and leaves this dialog where it is: see the hook.
    useEscapeToClose(onClose);

    const members = useMemo(() => open.members || [], [open.members]);

    const [adding, setAdding] = useState(Boolean(startAdding));
    const [people, setPeople] = useState([]);
    const [picked, setPicked] = useState([]);
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const [renaming, setRenaming] = useState(false);
    const [name, setName] = useState(open.name || "");

    // The team's own room is stored as a group, and it is the one group
    // nobody runs: its name and its member list are the team's, in dAdmin.
    const isTeamChat = Boolean(open.is_team_chat);
    const isGroup = open.kind === "group" && !isTeamChat;
    const canAdd = Boolean(open.can && open.can.addMembers);
    const canRemove = Boolean(open.can && open.can.manageMembers);
    const canRename = Boolean(open.can && open.can.rename);

    // Who is not in it yet. Asked for only when somebody opens the picker,
    // because most visits to this panel are somebody checking who is in the
    // room rather than changing it.
    useEffect(() => {
        if (!adding) return undefined;
        let cancelled = false;
        setLoading(true);
        setError("");
        api.get(`/api/v1/workspaces/${open.team_id}/members`)
            .then((data) => {
                if (cancelled) return;
                const already = new Set(members.map((m) => m.member_key));
                setPeople((data.members || []).filter((m) => !m.is_me && !already.has(m.member_key)));
            })
            .catch((e) => !cancelled && setError(e.message))
            .finally(() => !cancelled && setLoading(false));
        return () => { cancelled = true; };
    }, [adding, open.team_id, members]);

    const toggle = useCallback((key) => {
        setPicked((was) => (was.includes(key) ? was.filter((k) => k !== key) : [...was, key]));
    }, []);

    async function addThem() {
        if (!picked.length || busy) return;
        setBusy(true);
        setError("");
        try {
            await api.post(`/api/v1/conversations/${open.conversation_id}/members`, { members: picked });
            setPicked([]);
            setAdding(false);
            onChanged();
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }

    async function removeThem(member) {
        // Asked first, because it is not undoable by the person doing it:
        // putting them back is a second act and they will have seen the line
        // in the room saying they were taken out.
        const yes = await dzConfirm({
            title: `Take ${member.name} out of this chat?`,
            message: "Everybody in it will see that you did.",
            confirmLabel: "Take them out",
            danger: true,
        });
        if (!yes) return;
        setBusy(true);
        setError("");
        try {
            await api.del(
                `/api/v1/conversations/${open.conversation_id}/members/${encodeURIComponent(member.member_key)}`
            );
            onChanged();
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }

    async function saveName() {
        const wanted = name.trim();
        if (busy) return;
        setBusy(true);
        setError("");
        try {
            await api.patch(`/api/v1/conversations/${open.conversation_id}`, { name: wanted });
            setRenaming(false);
            onChanged();
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }

    const addMissing = !picked.length ? "Pick somebody to add" : "";

    return (
        <div className="dz-modal-back" role="presentation" onMouseDown={onClose}>
            <div
                className="dz-modal"
                role="dialog"
                aria-modal="true"
                aria-label="Who is in this chat"
                onMouseDown={(e) => e.stopPropagation()}
            >
                <div className="dz-modal-head">
                    <h2>Who is in this chat</h2>
                    <button type="button" className="dz-icon-button" onClick={onClose} title="Close">
                        <FiX aria-hidden="true" />
                        <span className="dz-visually-hidden">Close</span>
                    </button>
                </div>

                <div className="dz-modal-body">
                    {/* The name, and who runs the room. Said in words rather
                        than left for somebody to work out from a badge. */}
                    {isTeamChat && (
                        <p className="dz-hint dz-people-rule">
                            This is your team's own chat. Everybody in the team is in it and
                            nobody can leave it. Its name and who is in it are set in dAdmin,
                            under Teams and Mapping.
                        </p>
                    )}

                    {isGroup && (
                        <p className="dz-hint dz-people-rule">
                            {canRemove
                                ? "You started this group, so you can rename it and take people out. Anybody in it can add somebody from this workspace."
                                : "Anybody in this group can add somebody from this workspace. Renaming it and taking people out is for whoever started it."}
                        </p>
                    )}

                    {canRename && (
                        renaming ? (
                            <div className="dz-field">
                                <span className="dz-field-label">Name</span>
                                <div className="dz-people-rename">
                                    <input
                                        className="dz-input"
                                        value={name}
                                        maxLength={120}
                                        autoFocus
                                        placeholder="What this group is about"
                                        onChange={(e) => setName(e.target.value)}
                                    />
                                    <button
                                        type="button"
                                        className="dz-button"
                                        onClick={saveName}
                                        disabled={busy || name.trim() === (open.name || "").trim()}
                                        title={
                                            name.trim() === (open.name || "").trim()
                                                ? "Change the name first"
                                                : "Save the new name"
                                        }
                                    >
                                        {busy ? "Saving" : "Save"}
                                    </button>
                                    <button
                                        type="button"
                                        className="dz-button dz-button--quiet"
                                        onClick={() => { setRenaming(false); setName(open.name || ""); }}
                                    >
                                        Cancel
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <button
                                type="button"
                                className="dz-button dz-button--quiet dz-people-action"
                                onClick={() => setRenaming(true)}
                            >
                                <FiEdit2 aria-hidden="true" />
                                {open.name ? "Rename this chat" : "Give this chat a name"}
                            </button>
                        )
                    )}

                    <ul className="dz-people dz-people--in">
                        {members.map((member) => (
                            <li key={member.member_key}>
                                <span className="dz-person">
                                    <span className="dz-person-name">
                                        {member.member_key === viewerKey ? `${member.name} (you)` : member.name}
                                    </span>
                                    <span className={`dz-side-tag dz-side-tag--${member.side === "Client" ? "client" : "staff"}`}>
                                        {member.side}
                                    </span>
                                    {member.role === "owner" && (
                                        <span className="dz-side-tag dz-side-tag--staff">Admin</span>
                                    )}
                                </span>

                                {/* Nobody removes themselves here: that is
                                    leaving, and it lives in the chat menu
                                    where it has always been. */}
                                {canRemove && member.member_key !== viewerKey && (
                                    <button
                                        type="button"
                                        className="dz-icon-button dz-icon-button--danger"
                                        onClick={() => removeThem(member)}
                                        disabled={busy}
                                        title={`Take ${member.name} out`}
                                    >
                                        <FiUserMinus aria-hidden="true" />
                                        <span className="dz-visually-hidden">Take {member.name} out</span>
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>

                    {canAdd && !adding && (
                        <button
                            type="button"
                            className="dz-button dz-button--quiet dz-people-action"
                            onClick={() => setAdding(true)}
                        >
                            <FiUserPlus aria-hidden="true" />
                            Add people
                        </button>
                    )}

                    {adding && (
                        <div className="dz-field">
                            <span className="dz-field-label">Who to add</span>
                            {loading ? (
                                <p className="dz-hint">Loading the people in this workspace.</p>
                            ) : people.length === 0 ? (
                                <p className="dz-hint">
                                    Everybody in this workspace is already in this chat.
                                </p>
                            ) : (
                                <ul className="dz-people">
                                    {people.map((person) => (
                                        <li key={person.member_key}>
                                            <label className="dz-person">
                                                <input
                                                    type="checkbox"
                                                    checked={picked.includes(person.member_key)}
                                                    onChange={() => toggle(person.member_key)}
                                                />
                                                <span className="dz-person-name">{person.name}</span>
                                                <span className={`dz-side-tag dz-side-tag--${person.side === "Client" ? "client" : "staff"}`}>
                                                    {person.side}
                                                </span>
                                            </label>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}

                    {error && <p className="dz-error" role="alert">{error}</p>}
                </div>

                <div className="dz-modal-foot">
                    <button type="button" className="dz-button dz-button--quiet" onClick={onClose}>
                        Close
                    </button>
                    {adding && (
                        <button
                            type="button"
                            className="dz-button"
                            onClick={addThem}
                            disabled={Boolean(addMissing) || busy || !people.length}
                            title={addMissing || "Add them"}
                        >
                            {busy ? "Adding" : addMissing || `Add ${picked.length === 1 ? "1 person" : `${picked.length} people`}`}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
