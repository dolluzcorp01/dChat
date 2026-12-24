// ============================================================================
//  STARTING A CONVERSATION.
//
//  Three kinds in one dialog, because the choice between them is the first
//  thing somebody makes and splitting it across three buttons in three places
//  would hide two of them.
//
//  THE PEOPLE LIST COMES FROM THE SERVER, PER WORKSPACE. There is no way to
//  type a name that is not in it, and no way to reach somebody in another
//  team, because the list for a team is the list of people you are allowed to
//  message at all. The server checks it again on the way in; this is the part
//  that stops somebody being able to ask in the first place.
//
//  WHAT IS DISABLED SAYS WHY, as CLAUDE.md requires: the Create button names
//  the one thing still missing rather than sitting there grey.
// ============================================================================

import React, { useEffect, useMemo, useState } from "react";
import { FiX, FiHash, FiUsers, FiUser } from "react-icons/fi";
import { api } from "../api";

const KINDS = [
    { key: "channel", label: "Channel", icon: FiHash, blurb: "A named room for a topic. Dolluz staff only can create one." },
    { key: "group", label: "Group chat", icon: FiUsers, blurb: "A few people, no name needed." },
    { key: "dm", label: "Direct message", icon: FiUser, blurb: "One to one, private between the two of you." },
];

export default function NewConversation({ workspaces, viewer, onClose, onCreated }) {
    const [teamId, setTeamId] = useState(workspaces[0] ? workspaces[0].team_id : null);
    const [kind, setKind] = useState(viewer.kind === "client" ? "dm" : "channel");
    const [name, setName] = useState("");
    const [picked, setPicked] = useState([]);
    const [people, setPeople] = useState([]);
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const isStaff = viewer.kind !== "client";
    const kinds = useMemo(() => (isStaff ? KINDS : KINDS.filter((k) => k.key !== "channel")), [isStaff]);

    useEffect(() => {
        if (!teamId) return undefined;
        let cancelled = false;
        setLoading(true);
        setPicked([]);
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

    const missing =
        !teamId ? "Pick a workspace"
            : kind === "channel" && !name.trim() ? "Give the channel a name"
                : kind === "dm" && picked.length !== 1 ? "Pick one person"
                    : kind === "group" && picked.length < 1 ? "Pick at least one person"
                        : "";

    async function create() {
        if (missing || busy) return;
        setBusy(true);
        setError("");
        try {
            const body = { team_id: teamId, kind, members: picked };
            if (kind === "channel") {
                body.name = name.trim();
                body.is_private = false;
            }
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
                className="dz-modal"
                role="dialog"
                aria-modal="true"
                aria-label="Start a conversation"
                onMouseDown={(e) => e.stopPropagation()}
            >
                <div className="dz-modal-head">
                    <h2>Start a conversation</h2>
                    <button type="button" className="dz-icon-button" onClick={onClose} title="Close">
                        <FiX aria-hidden="true" />
                        <span className="dz-visually-hidden">Close</span>
                    </button>
                </div>

                <div className="dz-modal-body">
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

                    <div className="dz-kinds" role="radiogroup" aria-label="Kind of conversation">
                        {kinds.map((k) => (
                            <button
                                type="button"
                                key={k.key}
                                role="radio"
                                aria-checked={kind === k.key}
                                className={`dz-kind${kind === k.key ? " is-on" : ""}`}
                                onClick={() => { setKind(k.key); setPicked([]); }}
                            >
                                <k.icon aria-hidden="true" />
                                <span className="dz-kind-label">{k.label}</span>
                                <span className="dz-kind-blurb">{k.blurb}</span>
                            </button>
                        ))}
                    </div>

                    {kind === "channel" && (
                        <label className="dz-field">
                            <span className="dz-field-label">Channel name</span>
                            <input
                                className="dz-input"
                                value={name}
                                maxLength={120}
                                placeholder="billing-questions"
                                onChange={(e) => setName(e.target.value)}
                            />
                        </label>
                    )}

                    <div className="dz-field">
                        <span className="dz-field-label">
                            {kind === "dm" ? "Who" : "Who to add"}
                            {/* R3b: it no longer says "admins are added for
                                you", because they are not. Nothing made
                                inside dChat adds anybody: only a dAdmin-made
                                team includes leadership, behind a switch
                                that says so. */}
                            {kind === "channel" && " (optional, and you can add more later)"}
                        </span>

                        {loading ? (
                            <p className="dz-hint">Loading the people in this workspace.</p>
                        ) : people.length === 0 ? (
                            <p className="dz-hint">
                                There is nobody else in this workspace yet.
                            </p>
                        ) : (
                            <ul className="dz-people">
                                {people.map((person) => (
                                    <li key={person.member_key}>
                                        <label className="dz-person">
                                            <input
                                                type={kind === "dm" ? "radio" : "checkbox"}
                                                name={kind === "dm" ? "dm-person" : undefined}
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
                        title={missing || "Create"}
                    >
                        {busy ? "Creating" : missing || "Create"}
                    </button>
                </div>
            </div>
        </div>
    );
}
