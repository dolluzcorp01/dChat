// ============================================================================
//  NEW CHAT - sir's F1 page 3, built to the screen.
//
//  TWO TABS, AND NO THIRD. Direct message and Group. There was a Channel tab
//  here and it is gone: no screen anywhere in F1 or F2 lets a person make a
//  channel, and from 28 December there are no channels at all. A team has
//  one room, its team chat, made with the team in dAdmin and named after
//  it, with everybody in the team already in it. See utils/team_chat.js.
//
//  WHAT THE SCREEN ASKS FOR, IN ORDER: the title "New chat" with a Close
//  button beside it, the two tabs, "Group name" as a required field, "Add
//  people" over a search box reading "Search people working with <client>",
//  the people picked so far as chips with an x, the list with a checkbox, a
//  face, a name and "Dolluz - online" under it, a note line under the list,
//  then Cancel and Create group.
//
//  TWO THINGS ON THAT SCREEN ARE DELIBERATELY NOT BUILT, both overruled by
//  sir in writing after it was drawn:
//
//    "Up to 12 people per group"  There is no limit. A group holds as many
//                                 people as the workspace does, like Teams.
//    "Shoban is added to every     He is not added to anything made in
//     group automatically"        dChat. Anybody in the group may add him
//                                 like anybody else. Only a dAdmin-made
//                                 workspace includes leadership, behind a
//                                 switch that says so.
//
//  AND ONE THING IS ON NO SCREEN: the workspace dropdown at the top. It is
//  drawn ONLY for somebody who is in more than one workspace, because they
//  would otherwise have no way to say which one a new chat belongs to, and
//  the person the screen was drawn for is in one. Somebody in one workspace
//  sees the screen exactly as sir drew it.
//
//  THE PEOPLE LIST COMES FROM THE SERVER, PER WORKSPACE. There is no way to
//  type a name that is not in it and no way to reach somebody in another
//  team: the list for a workspace is the list of people you may message at
//  all. The server checks it again on the way in; this is the part that
//  stops somebody being able to ask in the first place.
//
//  WHAT IS DISABLED SAYS WHY, as CLAUDE.md requires: the Create button names
//  the one thing still missing rather than sitting there grey.
// ============================================================================

import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import useEscapeToClose from "../utils/useEscapeToClose";
import Avatar from "./Avatar";

const TABS = [
    { key: "dm", label: "Direct message" },
    { key: "group", label: "Group" },
];

// "Dolluz - online", "Dolluz - away", "Client". What the screen writes under
// each name. A client is written as just "Client": sir's note on F1 page 6
// is that a client's hours are nobody's business, and a line reading
// "Client - away" is an hour of somebody's day leaking one word at a time.
function subtitleFor(person, status) {
    if (person.side !== "Dolluz") return "Client";
    if (status === "online" || status === "away") return `Dolluz - ${status}`;
    return "Dolluz";
}

export default function NewConversation({ workspaces, viewer, presence = {}, onClose, onCreated }) {
    // Escape closes it, as it does every other dialog in dChat.
    useEscapeToClose(onClose);

    const [teamId, setTeamId] = useState(workspaces[0] ? workspaces[0].team_id : null);
    const [kind, setKind] = useState("dm");
    const [name, setName] = useState("");
    const [search, setSearch] = useState("");
    const [picked, setPicked] = useState([]);
    const [people, setPeople] = useState([]);
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const workspace = useMemo(
        () => workspaces.find((w) => w.team_id === teamId) || workspaces[0] || null,
        [workspaces, teamId]
    );

    useEffect(() => {
        if (!teamId) return undefined;
        let cancelled = false;
        setLoading(true);
        setPicked([]);
        setSearch("");
        api.get(`/api/v1/workspaces/${teamId}/members`)
            .then((data) => {
                if (cancelled) return;
                setPeople((data.members || []).filter((m) => !m.is_me));
            })
            .catch((e) => !cancelled && setError(e.message))
            .finally(() => !cancelled && setLoading(false));
        return () => { cancelled = true; };
    }, [teamId]);

    function toggle(key) {
        setPicked((was) => {
            if (was.includes(key)) return was.filter((k) => k !== key);
            // A direct message is between two people, so picking a second
            // person replaces the first rather than being refused later.
            if (kind === "dm") return [key];
            return [...was, key];
        });
    }

    // CLICKING THE CHOSEN PERSON AGAIN UNCHOOSES THEM.
    //
    // A radio button does not fire onChange when it is already on, which is
    // correct for a radio and wrong here: in a direct message there is one
    // person and the obvious way to change your mind is to click them
    // again. Without this, the only way back was the x on the chip above,
    // which is two places to do one thing. Pavithran said so on 28
    // December and he is right.
    //
    // onClick, not onChange, because the click on an already-on radio is
    // the only event the browser sends.
    function clickPerson(key) {
        if (kind === "dm" && picked.includes(key)) setPicked([]);
    }

    // The search box narrows the list and never hides somebody already
    // picked: a chip with no row behind it reads as a bug, and unticking is
    // how a chip comes off.
    const shown = useMemo(() => {
        const needle = search.trim().toLowerCase();
        if (!needle) return people;
        return people.filter(
            (p) => picked.includes(p.member_key) || p.name.toLowerCase().includes(needle)
        );
    }, [people, search, picked]);

    const chips = useMemo(
        () => picked
            .map((key) => people.find((p) => p.member_key === key))
            .filter(Boolean),
        [picked, people]
    );

    const missing =
        !teamId ? "Pick a workspace"
            : kind === "group" && !name.trim() ? "Give the group a name"
                : kind === "dm" && picked.length !== 1 ? "Pick one person"
                    : kind === "group" && picked.length < 1 ? "Pick at least one person"
                        : "";

    const primary = kind === "group" ? "Create group" : "Start chat";

    async function create() {
        if (missing || busy) return;
        setBusy(true);
        setError("");
        try {
            const body = { team_id: teamId, kind, members: picked };
            if (kind === "group") body.name = name.trim();
            const data = await api.post("/api/v1/conversations", body);
            onCreated(data.conversation);
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="dz-modal-back" role="presentation" onMouseDown={onClose}>
            <div
                className="dz-modal dz-modal--newchat"
                role="dialog"
                aria-modal="true"
                aria-label="New chat"
                onMouseDown={(e) => e.stopPropagation()}
            >
                <div className="dz-modal-head">
                    <h2>New chat</h2>
                    {/* The screen draws a pill that says Close, not an x. */}
                    <button type="button" className="dz-button dz-button--quiet dz-button--small" onClick={onClose}>
                        Close
                    </button>
                </div>

                <div className="dz-modal-body">
                    {/* Not on sir's screen. Only for somebody in more than
                        one workspace, who would otherwise have no way to
                        say which one this chat belongs to. */}
                    {workspaces.length > 1 && (
                        <label className="dz-field">
                            <span className="dz-field-label">Workspace</span>
                            <select
                                className="dz-select"
                                value={teamId || ""}
                                onChange={(e) => setTeamId(Number(e.target.value))}
                            >
                                {workspaces.map((w) => (
                                    <option key={w.team_id} value={w.team_id}>{w.label}</option>
                                ))}
                            </select>
                        </label>
                    )}

                    <div className="dz-tabs" role="tablist" aria-label="Kind of chat">
                        {TABS.map((t) => (
                            <button
                                type="button"
                                key={t.key}
                                role="tab"
                                aria-selected={kind === t.key}
                                className={`dz-tab${kind === t.key ? " is-on" : ""}`}
                                onClick={() => { setKind(t.key); setPicked([]); }}
                            >
                                {t.label}
                            </button>
                        ))}
                    </div>

                    {kind === "group" && (
                        <label className="dz-field">
                            <span className="dz-field-label">Group name</span>
                            <input
                                className="dz-input"
                                value={name}
                                maxLength={120}
                                placeholder="Overpayment rework"
                                onChange={(e) => setName(e.target.value)}
                            />
                        </label>
                    )}

                    <div className="dz-field">
                        <span className="dz-field-label">Add people</span>
                        <input
                            className="dz-input"
                            type="search"
                            value={search}
                            aria-label="Search people"
                            placeholder={
                                workspace
                                    ? `Search people working with ${workspace.label}`
                                    : "Search people"
                            }
                            onChange={(e) => setSearch(e.target.value)}
                        />
                    </div>

                    {/* CHIPS ARE FOR A GROUP, not for a direct message. With
                        one person there is already a row highlighted saying
                        their name, so a chip above it repeats it and gives
                        the same job two places to be done. A group can have
                        more people picked than fit on the screen at once,
                        which is what the chips are actually for. */}
                    {kind === "group" && chips.length > 0 && (
                        <ul className="dz-chips">
                            {chips.map((p) => (
                                <li key={p.member_key}>
                                    <button
                                        type="button"
                                        className="dz-chip"
                                        onClick={() => toggle(p.member_key)}
                                        title={`Take ${p.name} off`}
                                    >
                                        {p.name}
                                        <span aria-hidden="true"> x</span>
                                        <span className="dz-visually-hidden">, take off</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}

                    {loading ? (
                        <p className="dz-hint">Loading the people in this workspace.</p>
                    ) : people.length === 0 ? (
                        <p className="dz-hint">There is nobody else in this workspace yet.</p>
                    ) : shown.length === 0 ? (
                        <p className="dz-hint">Nobody here matches &ldquo;{search.trim()}&rdquo;.</p>
                    ) : (
                        <ul className="dz-people">
                            {shown.map((person) => {
                                const on = picked.includes(person.member_key);
                                return (
                                    <li key={person.member_key}>
                                        <label className={`dz-person${on ? " is-on" : ""}`}>
                                            <input
                                                type={kind === "dm" ? "radio" : "checkbox"}
                                                name={kind === "dm" ? "dm-person" : undefined}
                                                checked={on}
                                                onChange={() => toggle(person.member_key)}
                                                onClick={() => clickPerson(person.member_key)}
                                            />
                                            <Avatar
                                                name={person.name}
                                                seed={person.member_key}
                                                status={presence[person.member_key]}
                                                size={36}
                                            />
                                            <span className="dz-person-text">
                                                <span className="dz-person-name">{person.name}</span>
                                                <span className="dz-person-sub">
                                                    {subtitleFor(person, presence[person.member_key])}
                                                </span>
                                            </span>
                                        </label>
                                    </li>
                                );
                            })}
                        </ul>
                    )}

                    {/* The note line under the list, as the screen has it,
                        minus the two sentences sir overruled. */}
                    <p className="dz-hint dz-hint--note">
                        {workspace
                            ? `You can only add people working with ${workspace.label}.`
                            : "You can only add people in your own workspace."}
                        {viewer.kind === "client" ? "" : " Nobody is added for you."}
                    </p>

                    {error && <p className="dz-error" role="alert">{error}</p>}
                </div>

                <div className="dz-modal-foot">
                    <button type="button" className="dz-button dz-button--quiet" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="dz-button"
                        onClick={create}
                        disabled={Boolean(missing) || busy}
                        title={missing || primary}
                    >
                        {busy ? "Creating" : missing || primary}
                    </button>
                </div>
            </div>
        </div>
    );
}
