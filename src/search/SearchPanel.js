// ============================================================================
//  SEARCH (CTRL K). F1 page 7, drawn the way sir's screen draws it.
//
//  One panel over the whole app, reachable from any page with Ctrl K (Cmd K
//  on a Mac) and from the magnifier in the rail. Three tabs with their
//  counts - Messages, Files, People - four filters, a results list, a
//  "Show 6 more" row, and the line that says what the search can reach.
//
//  THE PANEL DECIDES NOTHING ABOUT WHO MAY SEE WHAT. Messages and files are
//  searched by the server inside the wall it builds from this person's
//  conversation list, and the people list arrives already scoped to their
//  workspaces. The filters only ever narrow that, never widen it: a filter
//  naming somebody outside the wall simply finds nothing.
//
//  SIX AT A TIME, per the screen's own "Show 6 more" row. The server is
//  asked for the whole page once and the panel reveals it six at a time,
//  rather than asking again per click: a search that fired a query every
//  time somebody wanted two more lines would be a loop with a person's
//  finger in it.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    FiBookmark, FiFile, FiPaperclip, FiSearch, FiUser, FiX,
} from "react-icons/fi";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import Avatar from "../chat/Avatar";
import { when } from "../utils/when";
import "./SearchPanel.css";

const PAGE = 6;
// A FOURTH TAB SIR ASKED FOR ON 25 DECEMBER. Pin and Save have been in the
// message menu since R3 with nowhere to read the result, so a person could
// save a message and then only find it by scrolling back to it. Saved is
// here, and pinned is a strip under the chat header, because a pin belongs
// to one conversation and a save belongs to one person.
const TABS = [
    { key: "messages", label: "Messages" },
    { key: "files", label: "Files" },
    { key: "people", label: "People" },
    { key: "saved", label: "Saved" },
];

// "Last 30 days" on the screen. Any is the way out of it, because a filter
// a person cannot switch off is not a filter.
const WINDOWS = [
    { key: "", label: "Any time" },
    { key: "7", label: "Last 7 days" },
    { key: "30", label: "Last 30 days" },
    { key: "90", label: "Last 90 days" },
];

function roomLabel(row) {
    if (row.conversation_kind === "channel") return `# ${row.conversation_name || ""}`.trim();
    return row.conversation_name || "Direct message";
}

export default function SearchPanel({ open, onClose }) {
    const navigate = useNavigate();
    const box = useRef(null);

    const [text, setText] = useState("");
    const [tab, setTab] = useState("messages");
    const [from, setFrom] = useState("");
    const [room, setRoom] = useState("");
    const [hasFile, setHasFile] = useState(false);
    const [days, setDays] = useState("");

    const [rooms, setRooms] = useState([]);
    const [people, setPeople] = useState([]);
    const [messages, setMessages] = useState([]);
    const [files, setFiles] = useState([]);
    // THE SAVED LIST IS NOT A SEARCH. It is read once when the panel opens
    // and narrowed in the browser as somebody types, because it is this
    // person's own short list and asking the server per keystroke would be
    // a query to filter fifty rows they already have.
    const [saved, setSaved] = useState([]);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState("");
    const [shown, setShown] = useState(PAGE);

    // The two lists the filters are built from. Asked for once, the first
    // time the panel is opened, and kept: they change far more slowly than
    // somebody types.
    useEffect(() => {
        if (!open || rooms.length || people.length) return;
        let alive = true;
        Promise.all([
            api.get("/api/v1/conversations").catch(() => ({ conversations: [] })),
            api.get("/api/v1/people").catch(() => ({ teams: [] })),
            api.get("/api/v1/messages/saved").catch(() => ({ saved: [] })),
        ]).then(([r, p, sv]) => {
            if (!alive) return;
            setRooms(r.conversations || []);
            setSaved(sv.saved || []);
            const flat = [];
            for (const team of p.teams || []) {
                for (const one of team.people || []) {
                    if (!flat.some((f) => f.member_key === one.member_key)) flat.push(one);
                }
            }
            setPeople(flat);
        });
        return () => { alive = false; };
    }, [open, rooms.length, people.length]);

    useEffect(() => {
        if (open && box.current) box.current.focus();
    }, [open]);

    // Escape closes it, from anywhere inside.
    useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => { if (e.key === "Escape") onClose(); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onClose]);

    const ask = useCallback(async () => {
        const words = text.trim();
        if (words.length < 2) {
            setMessages([]);
            setFiles([]);
            setProblem("");
            return;
        }
        setBusy(true);
        setProblem("");
        const address = new URLSearchParams({ q: words, limit: "50" });
        if (from) address.set("from", from);
        if (room) address.set("conversation_id", room);
        if (hasFile) address.set("has_file", "1");
        if (days) address.set("days", days);

        const fileAddress = new URLSearchParams({ q: words, limit: "50" });
        if (room) fileAddress.set("conversation_id", room);

        try {
            const [m, f] = await Promise.all([
                api.get(`/api/v1/search/messages?${address.toString()}`)
                    .catch(() => ({ results: [] })),
                api.get(`/api/v1/files?${fileAddress.toString()}`)
                    .catch(() => ({ files: [] })),
            ]);
            setMessages(m.results || []);
            setFiles(f.files || []);
        } catch (e) {
            setProblem(e.message || "Could not search just now.");
        } finally {
            setBusy(false);
        }
    }, [text, from, room, hasFile, days]);

    // Typed, not fired per keystroke. 250ms is long enough that a word is
    // one search and short enough that nobody waits for it.
    useEffect(() => {
        if (!open) return undefined;
        const timer = window.setTimeout(ask, 250);
        return () => window.clearTimeout(timer);
    }, [open, ask]);

    useEffect(() => { setShown(PAGE); }, [tab, text, from, room, hasFile, days]);

    const foundPeople = useMemo(() => {
        const words = text.trim().toLowerCase();
        if (words.length < 2) return [];
        return people.filter((p) => String(p.name || "").toLowerCase().includes(words));
    }, [people, text]);

    // Narrowed by the words if there are any, whole if there are not: the
    // Saved tab is the one place in this panel where an empty box is still
    // an answer.
    // A saved message carries its sender's KEY, not their name: the chat
    // screen resolves names from the people it already holds and this panel
    // does the same, rather than making the server send a name with every
    // row. Somebody no longer on a shared team reads as "Someone", which is
    // honest - their name is not ours to show any more.
    const senderName = useCallback((sender) => {
        if (!sender) return "Someone";
        if (sender.is_me) return "You";
        const found = people.find((p) => p.member_key === sender.key);
        return found ? found.name : "Someone";
    }, [people]);

    const foundSaved = useMemo(() => {
        const words = text.trim().toLowerCase();
        if (!words) return saved;
        return saved.filter((m) => String(m.body_text || "").toLowerCase().includes(words));
    }, [saved, text]);

    const counts = {
        messages: messages.length,
        files: files.length,
        people: foundPeople.length,
        saved: foundSaved.length,
    };

    const list = tab === "messages"
        ? messages
        : tab === "files"
            ? files
            : tab === "people"
                ? foundPeople
                : foundSaved;
    const page = list.slice(0, shown);
    const more = Math.min(PAGE, list.length - page.length);

    const openMessage = (hit) => {
        onClose();
        navigate(`/chats/${hit.conversation_id}?m=${hit.message_id}`);
    };

    if (!open) return null;

    return createPortal(
        <div className="dz-find-back" role="presentation" onMouseDown={onClose}>
            <div
                className="dz-find"
                role="dialog"
                aria-label="Search"
                onMouseDown={(e) => e.stopPropagation()}
            >
                <div className="dz-find-top">
                    <FiSearch aria-hidden="true" />
                    <input
                        ref={box}
                        className="dz-find-box"
                        type="text"
                        value={text}
                        placeholder="Search (Ctrl K)"
                        aria-label="Search messages, files and people"
                        onChange={(e) => setText(e.target.value)}
                    />
                    <button
                        type="button"
                        className="dz-find-close"
                        aria-label="Close search"
                        onClick={onClose}
                    >
                        <FiX aria-hidden="true" />
                    </button>
                </div>

                <div className="dz-find-tabs" role="tablist">
                    {TABS.map((t) => (
                        <button
                            type="button"
                            key={t.key}
                            role="tab"
                            aria-selected={tab === t.key}
                            className={`dz-find-tab${tab === t.key ? " is-on" : ""}`}
                            onClick={() => setTab(t.key)}
                        >
                            {t.label} <span className="dz-find-count">{counts[t.key]}</span>
                        </button>
                    ))}
                </div>

                <div className="dz-find-filters">
                    <label className="dz-find-filter">
                        <span>From:</span>
                        <select value={from} onChange={(e) => setFrom(e.target.value)}>
                            <option value="">anyone</option>
                            {people.map((p) => (
                                <option key={p.member_key} value={p.member_key}>{p.name}</option>
                            ))}
                        </select>
                    </label>
                    <label className="dz-find-filter">
                        <span>In:</span>
                        <select value={room} onChange={(e) => setRoom(e.target.value)}>
                            <option value="">any chat</option>
                            {rooms.map((r) => (
                                <option key={r.conversation_id} value={r.conversation_id}>
                                    {roomLabel(r)}
                                </option>
                            ))}
                        </select>
                    </label>
                    <button
                        type="button"
                        className={`dz-find-chip${hasFile ? " is-on" : ""}`}
                        aria-pressed={hasFile}
                        onClick={() => setHasFile((was) => !was)}
                    >
                        <FiPaperclip aria-hidden="true" />
                        Has file
                    </button>
                    <label className="dz-find-filter">
                        <select value={days} onChange={(e) => setDays(e.target.value)}>
                            {WINDOWS.map((w) => (
                                <option key={w.key} value={w.key}>{w.label}</option>
                            ))}
                        </select>
                    </label>
                </div>

                <div className="dz-find-body">
                    {problem && <p className="dz-find-note">{problem}</p>}
                    {!problem && tab !== "saved" && text.trim().length < 2 && (
                        <p className="dz-find-note">Type at least two letters.</p>
                    )}
                    {!problem && tab === "saved" && !list.length && (
                        <p className="dz-find-note">
                            {saved.length
                                ? "None of your saved messages say that."
                                : "Nothing saved yet. Right click a message and choose Save for me."}
                        </p>
                    )}
                    {!problem && tab !== "saved" && text.trim().length >= 2 && !busy && !list.length && (
                        <p className="dz-find-note">Nothing matches that.</p>
                    )}

                    {tab === "messages" && page.map((hit) => (
                        <button
                            type="button"
                            key={hit.message_id}
                            className="dz-find-row"
                            onClick={() => openMessage(hit)}
                        >
                            <Avatar name={hit.sender.name} seed={hit.sender.member_key} size={30} />
                            <span className="dz-find-text">
                                <span className="dz-find-line">
                                    <strong>{hit.sender.is_me ? "You" : hit.sender.name}</strong>
                                    <span className="dz-find-where">in {roomLabel(hit)}</span>
                                    <span className="dz-find-when">{when(hit.created_time)}</span>
                                </span>
                                <span className="dz-find-snip">{hit.snippet}</span>
                            </span>
                        </button>
                    ))}

                    {tab === "files" && page.map((one) => (
                        <button
                            type="button"
                            key={one.attachment_id}
                            className="dz-find-row"
                            onClick={() => { onClose(); navigate(`/files?q=${encodeURIComponent(text.trim())}`); }}
                        >
                            <span className="dz-find-icon"><FiFile aria-hidden="true" /></span>
                            <span className="dz-find-text">
                                <span className="dz-find-line">
                                    <strong>{one.name}</strong>
                                    <span className="dz-find-where">in {roomLabel(one)}</span>
                                    <span className="dz-find-when">{when(one.created_time)}</span>
                                </span>
                                <span className="dz-find-snip">Shared by {one.sender.name}</span>
                            </span>
                        </button>
                    ))}

                    {tab === "people" && page.map((one) => (
                        <button
                            type="button"
                            key={one.member_key}
                            className="dz-find-row"
                            onClick={() => { onClose(); navigate("/people"); }}
                        >
                            <Avatar
                                name={one.name}
                                seed={one.member_key}
                                status={one.status}
                                size={30}
                            />
                            <span className="dz-find-text">
                                <span className="dz-find-line">
                                    <strong>{one.name}</strong>
                                    <span className="dz-find-where">{one.side}</span>
                                </span>
                                {one.status_message && (
                                    <span className="dz-find-snip">{one.status_message}</span>
                                )}
                            </span>
                            <FiUser aria-hidden="true" className="dz-find-go" />
                        </button>
                    ))}

                    {tab === "saved" && page.map((one) => (
                        <button
                            type="button"
                            key={one.message_id}
                            className="dz-find-row"
                            onClick={() => {
                                onClose();
                                navigate(`/chats/${one.conversation_id}?m=${one.message_id}`);
                            }}
                        >
                            <span className="dz-find-icon"><FiBookmark aria-hidden="true" /></span>
                            <span className="dz-find-text">
                                <span className="dz-find-line">
                                    <strong>{senderName(one.sender)}</strong>
                                    <span className="dz-find-where">in {roomLabel(one)}</span>
                                    <span className="dz-find-when">{when(one.created_time)}</span>
                                </span>
                                <span className="dz-find-snip">{one.body_text}</span>
                            </span>
                        </button>
                    ))}

                    {more > 0 && (
                        <button
                            type="button"
                            className="dz-find-more"
                            onClick={() => setShown((was) => was + PAGE)}
                        >
                            Show {more} more
                        </button>
                    )}
                </div>

                <p className="dz-find-foot">
                    Search only shows chats and files you are part of.
                </p>
            </div>
        </div>,
        document.body
    );
}
