// ============================================================================
//  FILES: everything shared in the chats this person is in.
//
//  THE SAME WALL AS EVERYWHERE ELSE, and it is the server's. This screen
//  asks for a page of files and draws what comes back. It never filters a
//  list it was given: a file from a team the viewer is not in is not in the
//  answer at all, so there is nothing here to get wrong.
//
//  A ROW IS A FILE, WITH THE THREE THINGS SOMEBODY IS LOOKING FOR: what it
//  is, who sent it, and which chat it came from. All three are a question
//  people actually ask - "the scan Neeha sent", "that spreadsheet from the
//  Mercy chat" - and the third doubles as the way back: every row opens the
//  message it belongs to, so a file is never cut off from its context.
//
//  PICTURES DRAW THEMSELVES, AND ONLY WHEN SEEN. A thumbnail is fetched
//  when its row comes into view, like in a conversation, so a page of forty
//  files does not pull forty files down the wire.
//
//  THE FILTERS ARE IN THE ADDRESS. Which means a filtered view can be sent
//  to somebody, a reload keeps it, and back works. It is also how the chat
//  search hands over: "See all in Files" is a link to this page with the
//  words already in it.
//
//  NO DELETE HERE, DELIBERATELY. A file belongs to a message. Removing it
//  means deleting that message, which has its own rules about who may and
//  for how long, and a second door onto the same act would end up with
//  different rules. The row goes to the message instead.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import {
    FiDownload, FiMessageSquare, FiSearch, FiX, FiAlertCircle,
} from "react-icons/fi";

import { api, fetchAttachment } from "../api";
import { sizeLabel } from "../chat/Attachment";
import ImageViewer from "../chat/ImageViewer";
import Dropdown from "../chat/Dropdown";
import FileTile from "./FileTile";
import { typeLabel } from "./fileType";
import "./Files.css";
import { whenExact, clock, dayShort } from "../utils/when";
import { getSocket } from "../realtime";
import useRefetchOnFocus from "../utils/useRefetchOnFocus";

// Called "type" in the address, not "kind": a query parameter named kind
// is banned across this repository, because that is the word for what a
// PERSON is here and no screen may take that from the address bar.
const TYPES = [
    { value: "all", label: "All files" },
    { value: "images", label: "Pictures" },
    { value: "documents", label: "Documents" },
];

// "Today", "Yesterday", then the date. A file list is read by when, so the
// exact minute is in the tooltip and the glance gets the day.
function whenLabel(stamp) {
    const then = new Date(String(stamp).replace(" ", "T"));
    if (Number.isNaN(then.getTime())) return "";

    const today = new Date();
    const sameDay = (a, b) => a.toDateString() === b.toDateString();
    // The shared formatter. Left to the browser, this row said "4:10 pm"
    // in one and "4:10 PM" in another, against a tooltip that said
    // neither.
    if (sameDay(then, today)) return clock(then);
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (sameDay(then, yesterday)) return "Yesterday";

    const sameYear = then.getFullYear() === today.getFullYear();
    return sameYear ? dayShort(then) : `${dayShort(then)} ${then.getFullYear()}`;
}

const fullWhen = (stamp) => {
    const then = new Date(String(stamp).replace(" ", "T"));
    return Number.isNaN(then.getTime()) ? "" : whenExact(then);
};

export default function Files() {
    const { viewer } = useOutletContext();
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();

    const viewerKey = viewer.kind === "client"
        ? `c:${viewer.client_user_id}`
        : `e:${viewer.emp_id}`;

    const q = params.get("q") || "";
    const type = TYPES.some((t) => t.value === params.get("type")) ? params.get("type") : "all";
    const chat = params.get("chat") || "all";

    // What is typed, which is not what is searched for: the box updates on
    // every keystroke and the server is asked a third of a second after the
    // typing stops.
    const [typed, setTyped] = useState(q);
    const [rooms, setRooms] = useState([]);
    const [files, setFiles] = useState([]);
    const [more, setMore] = useState(false);
    const [cursor, setCursor] = useState(null);
    const [loading, setLoading] = useState(true);
    const [adding, setAdding] = useState(false);
    const [trouble, setTrouble] = useState("");
    const [viewing, setViewing] = useState(null);

    // The box and the address are two copies of one thing. The address wins
    // when it changes underneath, which is what makes back and a pasted
    // link work.
    useEffect(() => { setTyped(q); }, [q]);

    useEffect(() => {
        const text = typed.trim();
        if (text === q) return undefined;
        const timer = setTimeout(() => {
            setParams((was) => {
                const next = new URLSearchParams(was);
                if (text) next.set("q", text); else next.delete("q");
                return next;
            }, { replace: true });
        }, 300);
        return () => clearTimeout(timer);
    }, [typed, q, setParams]);

    function change(key, value) {
        setParams((was) => {
            const next = new URLSearchParams(was);
            if (value && value !== "all") next.set(key, value); else next.delete(key);
            return next;
        });
    }

    // The chat filter's list. The same endpoint the sidebar uses, so a
    // conversation that is not theirs is not in the dropdown to be picked.
    useEffect(() => {
        let alive = true;
        api.get("/api/v1/conversations")
            .then((answer) => { if (alive) setRooms(answer.conversations || []); })
            .catch(() => { /* the dropdown is a convenience, not the page */ });
        return () => { alive = false; };
    }, []);

    const roomLabel = useCallback((room) => {
        if (room.name) return room.name;
        const others = (room.members || []).filter((m) => m.member_key !== viewerKey);
        if (others.length) return others.map((m) => m.name).join(", ");
        return room.kind === "dm" ? "Direct message" : "Group chat";
    }, [viewerKey]);

    // Whether they have pressed Show more since the last fresh load. A ref
    // rather than state: nothing on the screen depends on it, and it is
    // read inside a socket handler that must not be rebuilt when it moves.
    const paged = useRef(false);

    const address = useMemo(() => {
        const search = new URLSearchParams();
        if (q.trim()) search.set("q", q.trim());
        if (type !== "all") search.set("type", type);
        if (chat !== "all") search.set("conversation_id", chat);
        return search;
    }, [q, type, chat]);

    // ── The page itself ──────────────────────────────────────────────────
    //
    //  QUIET IS NOT THE SAME AS SILENT. `quiet` leaves the spinner alone
    //  and leaves the list on the screen while the new one is fetched, for
    //  the reloads nobody asked for: a file somebody else has just sent,
    //  a message deleted out from under a row, coming back to the tab. A
    //  list that blinks every time a colleague sends a picture is a list
    //  people stop reading.
    const load = useCallback(async (quiet = false) => {
        if (!quiet) setLoading(true);
        setTrouble("");
        try {
            const answer = await api.get(`/api/v1/files?${address.toString()}`);
            setFiles(answer.files || []);
            setMore(Boolean(answer.has_more));
            setCursor(answer.next_before || null);
        } catch (e) {
            // A QUIET RELOAD THAT FAILED SAYS NOTHING AND KEEPS THE LIST.
            // Nobody asked for it, so nobody is waiting for an answer, and
            // emptying the screen because a background fetch lost its
            // connection would be the worst of both.
            if (quiet) return;
            setTrouble(e.message);
            setFiles([]);
            setMore(false);
        } finally {
            if (!quiet) setLoading(false);
        }
    }, [address]);

    useEffect(() => { paged.current = false; load(); }, [load]);

    // ── Live, while the page sits open ───────────────────────────────────
    //
    //  A file arrives here by being sent in a chat and leaves by its
    //  message being deleted, so there is no file event to listen for and
    //  none is invented: the message events this person is already allowed
    //  to receive are exactly the right signal. They are scoped on the
    //  server to the conversations they may read, so a file from a team
    //  they are not in cannot reach this screen even as a nudge to reload.
    //
    //  NOT WHILE THEY ARE DEEP IN THE LIST. Somebody who has pressed Show
    //  more three times is reading, and snapping them back to the first
    //  page because a colleague sent a picture would lose their place.
    //  They catch up on the next filter change or when the tab comes back.
    useEffect(() => {
        const socket = getSocket();
        if (!socket) return undefined;

        const catchUp = () => { if (!paged.current) load(true); };

        socket.on("message:new", catchUp);
        socket.on("message:updated", catchUp);
        socket.on("message:deleted", catchUp);
        return () => {
            socket.off("message:new", catchUp);
            socket.off("message:updated", catchUp);
            socket.off("message:deleted", catchUp);
        };
    }, [load]);

    // And the backup, for a tab that was asleep or a socket that dropped.
    useRefetchOnFocus(() => { if (!paged.current) load(true); });

    async function showMore() {
        if (!cursor || adding) return;
        paged.current = true;
        setAdding(true);
        try {
            const search = new URLSearchParams(address);
            search.set("before", String(cursor));
            const answer = await api.get(`/api/v1/files?${search.toString()}`);
            // By id, because the same file arriving twice would give two
            // rows with one key and React would be right to complain.
            setFiles((was) => {
                const have = new Set(was.map((f) => f.attachment_id));
                return [...was, ...(answer.files || []).filter((f) => !have.has(f.attachment_id))];
            });
            setMore(Boolean(answer.has_more));
            setCursor(answer.next_before || null);
        } catch (e) {
            setTrouble(e.message);
        } finally {
            setAdding(false);
        }
    }

    const filtered = q.trim() || type !== "all" || chat !== "all";

    return (
        <div className="dz-page dz-files">
            <header className="dz-page-head">
                <h1 className="dz-page-title">Files</h1>
                <p className="dz-page-summary">
                    Everything shared in the chats you are part of. A file opens only
                    for people in that chat, and a download link lasts minutes, not
                    for ever.
                </p>
            </header>

            <div className="dz-files-controls">
                <div className="dz-files-search">
                    <FiSearch aria-hidden="true" className="dz-files-search-icon" />
                    <input
                        type="text"
                        value={typed}
                        onChange={(e) => setTyped(e.target.value)}
                        placeholder="Search file names"
                        aria-label="Search file names"
                    />
                    {typed && (
                        <button
                            type="button"
                            className="dz-files-clear"
                            onClick={() => { setTyped(""); change("q", ""); }}
                            title="Clear the search"
                            aria-label="Clear the search"
                        >
                            <FiX aria-hidden="true" />
                        </button>
                    )}
                </div>

                <div className="dz-files-kinds" role="group" aria-label="Type of file">
                    {TYPES.map((t) => (
                        <button
                            key={t.value}
                            type="button"
                            className={`dz-chip${type === t.value ? " is-on" : ""}`}
                            aria-pressed={type === t.value}
                            onClick={() => change("type", t.value)}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>

                {rooms.length > 1 && (
                    <div className="dz-files-room">
                        <Dropdown
                            id="dz-files-room"
                            label="Chat"
                            value={chat}
                            onChange={(value) => change("chat", value)}
                            options={[
                                { value: "all", label: "Every chat" },
                                ...rooms.map((r) => ({
                                    value: String(r.conversation_id),
                                    label: roomLabel(r),
                                })),
                            ]}
                        />
                    </div>
                )}
            </div>

            {trouble && (
                <p className="dz-files-trouble" role="status">
                    <FiAlertCircle aria-hidden="true" /> {trouble}
                </p>
            )}

            {loading && <p className="dz-files-empty">Loading files.</p>}

            {!loading && files.length === 0 && (
                <p className="dz-files-empty">
                    {filtered
                        ? "No file matches that. Clear the search or the filters to see everything again."
                        : "No files yet. Anything shared in your chats appears here."}
                </p>
            )}

            {files.length > 0 && (
                <ul className="dz-files-list">
                    {files.map((file) => (
                        <FileRow
                            key={file.attachment_id}
                            file={file}
                            onOpenPicture={(src) => setViewing({ file, src })}
                            onOpenChat={() =>
                                navigate(`/chats/${file.conversation_id}?m=${file.message_id}`)}
                        />
                    ))}
                </ul>
            )}

            {more && (
                <div className="dz-files-more">
                    <button
                        type="button"
                        className="dz-button dz-button--quiet"
                        onClick={showMore}
                        disabled={adding}
                    >
                        {adding ? "Loading" : "Show more"}
                    </button>
                </div>
            )}

            {viewing && (
                <ImageViewer
                    attachment={viewing.file}
                    src={viewing.src}
                    onClose={() => setViewing(null)}
                />
            )}
        </div>
    );
}

// ── One row ──────────────────────────────────────────────────────────────
function FileRow({ file, onOpenPicture, onOpenChat }) {
    const [src, setSrc] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const holder = useRef(null);
    const urlRef = useRef(null);

    useEffect(() => () => {
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    }, []);

    const loadThumb = useCallback(async () => {
        if (urlRef.current) return;
        try {
            const got = await fetchAttachment(file.attachment_id, { inline: true });
            urlRef.current = URL.createObjectURL(got.blob);
            setSrc(urlRef.current);
        } catch {
            // A thumbnail that will not load is not worth a sentence on the
            // screen; the row still works and Download still says why.
        }
    }, [file.attachment_id]);

    useEffect(() => {
        if (!file.is_image || src) return undefined;
        const node = holder.current;
        if (!node) return undefined;

        if (typeof IntersectionObserver !== "function") {
            loadThumb();
            return undefined;
        }
        const watcher = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) {
                watcher.disconnect();
                loadThumb();
            }
        }, { rootMargin: "300px" });
        watcher.observe(node);
        return () => watcher.disconnect();
    }, [file.is_image, src, loadThumb]);

    async function download() {
        setBusy(true);
        setError("");
        try {
            const got = await fetchAttachment(file.attachment_id);
            const url = URL.createObjectURL(got.blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = file.name || "file";
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy(false);
        }
    }

    const where = file.conversation_name
        || (file.conversation_kind === "dm" ? "Direct message" : "Group chat");

    return (
        <li className="dz-filerow" ref={holder}>
            {file.is_image ? (
                <button
                    type="button"
                    className="dz-filerow-thumb"
                    onClick={() => onOpenPicture(src)}
                    title={`See ${file.name} full size`}
                >
                    <FileTile name={file.name} mime={file.mime_type} thumbnail={src} />
                </button>
            ) : (
                <FileTile name={file.name} mime={file.mime_type} />
            )}

            <span className="dz-filerow-what">
                <span className="dz-filerow-name" title={file.name}>{file.name}</span>
                <span className="dz-filerow-meta">
                    {typeLabel(file.name, file.mime_type)} - {sizeLabel(file.size_bytes)}
                    {" \u00b7 "}{file.sender.name}
                    {" \u00b7 "}
                    <span title={fullWhen(file.created_time)}>{whenLabel(file.created_time)}</span>
                </span>
                <span className="dz-filerow-where" title={`In ${where}`}>in {where}</span>
                {error && <span className="dz-filerow-error">{error}</span>}
            </span>

            <span className="dz-filerow-acts">
                <button
                    type="button"
                    className="dz-button dz-button--quiet dz-button--small"
                    onClick={onOpenChat}
                    title={`Open this file's message in ${where}`}
                >
                    <FiMessageSquare aria-hidden="true" /> Open in chat
                </button>
                <button
                    type="button"
                    className="dz-button dz-button--quiet dz-button--small"
                    onClick={download}
                    disabled={busy}
                    title={busy ? "Opening" : `Download ${file.name}`}
                >
                    <FiDownload aria-hidden="true" /> {busy ? "Opening" : "Download"}
                </button>
            </span>
        </li>
    );
}
