// ============================================================================
//  THE CHAT LIST BESIDE THE RAIL.
//
//  FLAT, NOT GROUPED BY WORKSPACE. An earlier version of this file grouped
//  the list under a heading per team, on the reasoning that two clients'
//  rooms next to each other is how somebody types into the wrong window.
//  The frozen F1 screen is flat and ordered by what happened last, and it is
//  right: grouping buries the one conversation that needs you under a
//  heading for a team that is quiet. The risk it was guarding against is
//  answered properly instead, by the team tag on every row and the team
//  filter above them, which say where a chat lives without hiding it.
//
//  WHAT A ROW SHOWS, in F1 order: face with an online dot, name, team tag,
//  time of the last message, the last line, and an unread count.
//
//  THE PREVIEW IS THE SERVER'S TO SEND. "Hide message previews" is a
//  per-person setting and when it is on the text never leaves the server.
//  This draws what it is given and has no switch of its own, which is what
//  makes the setting worth having.
//
//  THE CHIPS FILTER, THEY DO NOT FETCH. All, Unread, Groups, Tasks and
//  Mentions are applied here over the list already loaded, so they are
//  instant and cannot show anything the server did not already decide this
//  person may see. There was another, Escalated, and R2 removed it: an
//  escalation is no longer raised from a chat and no longer belongs to one,
//  so the set it filtered to stopped meaning anything. Tasks and Mentions
//  take its place, which is sir's answer 2.
//
//  TASKS AND MENTIONS ARE THE SERVER'S ANSWER, NOT THIS FILE'S. A row
//  arrives carrying has_task and mentions_me, each worked out by the list
//  query, because neither can be known from anything else on the row: a task
//  card is a message this list has never read, and being @mentioned is a row
//  in a table the browser never sees. The chips then filter on the flags,
//  which keeps them instant like the other three.
// ============================================================================

import React, { useEffect, useMemo, useState } from "react";
import { FiSearch, FiX, FiHash, FiLock, FiStar, FiBellOff, FiPaperclip, FiUsers } from "react-icons/fi";

import Avatar from "./Avatar";
import Dropdown from "./Dropdown";
import FileTile from "../files/FileTile";
import { clockShort, dayShort, weekdayShort } from "../utils/when";

// 11:02 today, Mon this week, 14 Dec before that. The F1 sidebar shows all
// three, and a full date on every row is noise. The short clock has no AM
// or PM on it, which is how F1 page 2 draws it: a row from today needs no
// telling which half of the day it is.
function whenLabel(value) {
    if (!value) return "";
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) return "";

    const now = new Date();
    const sameDay = at.toDateString() === now.toDateString();
    // The shared formatter, not the browser's idea of a clock: two
    // browsers were writing the same minute as "01:17 pm" and "01:17 PM".
    if (sameDay) return clockShort(at);

    const days = Math.floor((now - at) / 86400000);
    if (days < 7) return weekdayShort(at);
    return dayShort(at);
}

const isMuted = (room) =>
    Boolean(room.muted_until) && new Date(room.muted_until).getTime() > Date.now();

export default function ConversationList({
    workspaces,
    conversations,
    presence,
    openId,
    onOpen,
    onNew,
    loading,
    serverBusy,
    nameFor,
    viewerKey,
    previewsHidden,
    onSearchMessages,
    onOpenMessage,
    onSearchFiles,
    onOpenFile,
    onSeeAllFiles,
}) {
    const [query, setQuery] = useState("");
    const [hits, setHits] = useState(null);     // null means "not searching"
    const [searching, setSearching] = useState(false);
    const [searchNote, setSearchNote] = useState("");
    const [fileHits, setFileHits] = useState(null);
    const [chip, setChip] = useState("all");
    const [team, setTeam] = useState("all");

    // The client each team belongs to, for the tag on a row. Only shown when
    // somebody is in more than one: a tag that says the same word on every
    // row is furniture.
    const teamTags = useMemo(() => {
        const map = new Map();
        for (const w of workspaces) map.set(w.team_id, w.client_name || w.name);
        return map;
    }, [workspaces]);
    const manyTeams = workspaces.length > 1;

    // A DM is named after the other person, so it is also drawn with their
    // face and their dot. A group gets the first other member's colour and
    // a count; a channel gets its hash; the team's own chat gets a team
    // marker, because it is the one room in the list nobody chose to be in.
    function faceFor(room) {
        const others = (room.members || []).filter((m) => m.member_key !== viewerKey);
        if (room.is_team_chat) {
            return {
                symbol: null,
                icon: <FiUsers />,
                status: null,
                seed: `t${room.team_id}`,
            };
        }
        if (room.kind === "channel") {
            return {
                symbol: room.is_private ? "\u2022" : "#",
                icon: room.is_private ? <FiLock /> : <FiHash />,
                status: null,
                seed: `c${room.conversation_id}`,
            };
        }
        if (room.kind === "dm" && others.length === 1) {
            return {
                symbol: null,
                status: presence[others[0].member_key] || "offline",
                seed: others[0].member_key,
                name: others[0].name,
            };
        }
        return { symbol: null, status: null, seed: `g${room.conversation_id}` };
    }

    // ── Searching the messages ───────────────────────────────────────────
    // The rows above are filtered in the browser, instantly, from what is
    // already here. The messages are not: they are on the server, behind
    // the same wall as everything else, so this asks. Debounced, because
    // the alternative is a query per keystroke on a FULLTEXT index.
    useEffect(() => {
        const text = query.trim();
        if (text.length < 2 || typeof onSearchMessages !== "function") {
            setHits(null);
            setSearchNote("");
            setFileHits(null);
            return undefined;
        }

        let alive = true;
        setSearching(true);
        const timer = setTimeout(async () => {
            // Messages and files at once. One debounce for both, so typing
            // costs two requests rather than two timers' worth.
            const [said, sent] = await Promise.all([
                onSearchMessages(text),
                typeof onSearchFiles === "function" ? onSearchFiles(text) : { files: [] },
            ]);
            if (!alive) return;
            setHits(said.results || []);
            setSearchNote(said.note || "");
            setFileHits(sent.files || []);
            setSearching(false);
        }, 300);

        return () => { alive = false; clearTimeout(timer); };
    }, [query, onSearchMessages, onSearchFiles]);

    const unreadTotal = conversations.reduce((n, r) => n + (Number(r.unread) || 0), 0);
    // HOW MANY CHATS, NOT HOW MANY TASKS. Unread counts messages because a
    // person wants to know how much there is to read; these two count rooms,
    // because the chip narrows the list to rooms and a number that did not
    // match the number of rows it produces would be a number that lies.
    const taskCount = conversations.reduce((n, r) => n + (r.has_task ? 1 : 0), 0);
    const mentionCount = conversations.reduce((n, r) => n + (r.mentions_me ? 1 : 0), 0);

    const shown = useMemo(() => {
        const needle = query.trim().toLowerCase();
        return conversations.filter((room) => {
            if (team !== "all" && Number(room.team_id) !== Number(team)) return false;
            if (chip === "unread" && !(Number(room.unread) > 0)) return false;
            if (chip === "groups" && room.kind === "dm") return false;
            // A chat with a task card in it. Sir: "Tasks = chats with a task
            // card", which is narrower than "chats about a task" on purpose -
            // a task with no DM leaves no card and belongs to no chat.
            if (chip === "tasks" && !room.has_task) return false;
            // Where somebody said my name. @channel and @here count: being
            // named by a word that means everybody is still being named.
            if (chip === "mentions" && !room.mentions_me) return false;
            if (!needle) return true;

            const haystack = [
                nameFor(room),
                teamTags.get(room.team_id) || "",
                ...(room.members || []).map((m) => m.name),
            ].join(" ").toLowerCase();
            return haystack.includes(needle);
        });
    }, [conversations, query, chip, team, nameFor, teamTags]);

    return (
        <aside className="dz-list" aria-label="Chats">
            <div className="dz-list-head">
                <h1 className="dz-list-title">Chats</h1>
                <button
                    type="button"
                    className="dz-button dz-button--primary dz-new-chat"
                    onClick={onNew}
                    disabled={workspaces.length === 0}
                    title={
                        serverBusy
                            ? "The server is busy. This will come back on its own."
                            : workspaces.length === 0
                                ? "You are not in a team yet, so there is nobody to chat with"
                                : "Start a chat"
                    }
                >
                    New chat
                </button>
            </div>

            {/* NOT type="search". The browser's own clear cross comes with
                the browser's own cursor and no hover, and it cannot be
                styled. This is our cross: it clears the box, and clearing
                the box is what takes the results away. */}
            <div className="dz-search">
                <FiSearch aria-hidden="true" />
                <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search chats and messages"
                    aria-label="Search chats and messages"
                />
                {query !== "" && (
                    <button
                        type="button"
                        className="dz-search-clear"
                        onClick={() => {
                            setQuery("");
                            setHits(null);
                            setSearchNote("");
                        }}
                        aria-label="Clear the search"
                        title="Clear the search"
                    >
                        <FiX aria-hidden="true" />
                    </button>
                )}
            </div>

            <div className="dz-chips" role="group" aria-label="Filter the list">
                <button
                    type="button"
                    className={`dz-chip${chip === "all" ? " is-on" : ""}`}
                    onClick={() => setChip("all")}
                >
                    All
                </button>
                <button
                    type="button"
                    className={`dz-chip${chip === "unread" ? " is-on" : ""}`}
                    onClick={() => setChip("unread")}
                >
                    Unread{unreadTotal > 0 ? ` ${unreadTotal}` : ""}
                </button>
                <button
                    type="button"
                    className={`dz-chip${chip === "groups" ? " is-on" : ""}`}
                    onClick={() => setChip("groups")}
                >
                    Groups
                </button>
                {/* ESCALATED WAS A CHIP HERE and is gone. An escalation
                    is no longer raised from a chat and no longer belongs
                    to one, so "chats with an open escalation" is not a
                    set that means anything. These two take its place. */}
                <button
                    type="button"
                    className={`dz-chip${chip === "tasks" ? " is-on" : ""}`}
                    onClick={() => setChip("tasks")}
                    title="Chats with a task card in them"
                >
                    Tasks{taskCount > 0 ? ` ${taskCount}` : ""}
                </button>
                <button
                    type="button"
                    className={`dz-chip${chip === "mentions" ? " is-on" : ""}`}
                    onClick={() => setChip("mentions")}
                    title="Chats where somebody said your name"
                >
                    Mentions{mentionCount > 0 ? ` ${mentionCount}` : ""}
                </button>
            </div>

            {manyTeams && (
                <div className="dz-team-filter">
                    <Dropdown
                        id="dz-team-filter"
                        label="Team"
                        value={team}
                        onChange={setTeam}
                        options={[
                            { value: "all", label: "Every team" },
                            ...workspaces.map((w) => ({ value: String(w.team_id), label: w.label })),
                        ]}
                    />
                </div>
            )}

            {previewsHidden && (
                <p className="dz-list-note">
                    Message previews are hidden. You can turn them back on in the
                    conversation menu.
                </p>
            )}

            {loading && conversations.length === 0 && (
                <p className="dz-list-empty">Loading your chats.</p>
            )}

            {/* AN ERROR IS NOT AN EMPTY TEAM. The two look the same from
                here, an empty list, and only one of them is the server
                speaking. When the load failed, say so and keep trying,
                because the alternative told people with five teams that
                they had none. */}
            {!loading && serverBusy && conversations.length === 0 && (
                <p className="dz-list-empty" role="status">
                    The server is busy, trying again...
                </p>
            )}

            {!loading && !serverBusy && workspaces.length === 0 && (
                <p className="dz-list-empty">
                    You are not in a team yet. A Dolluz admin adds people to a team,
                    and your chats appear here once they have.
                </p>
            )}

            {!loading && !serverBusy && workspaces.length > 0 && conversations.length === 0 && (
                <p className="dz-list-empty">
                    No chats yet. Press New chat to start one.
                </p>
            )}

            {/* THIS IS ABOUT THE CHAT NAMES, NOT THE WHOLE SEARCH. Once a
                message has matched, "Nothing matches that" below the box
                and a list of hits under it would contradict each other,
                so the line narrows to what it is really saying. */}
            {conversations.length > 0 && shown.length === 0 && (
                <p className="dz-list-empty">
                    {hits && hits.length > 0
                        ? "No chat names match that. The messages below do."
                        : "Nothing matches that. Clear the search or the filters to see everything again."}
                </p>
            )}

            {query.trim().length >= 2 && (
                <div className="dz-results">
                    <h2 className="dz-results-title">
                        Messages
                        {searching && <span className="dz-results-busy"> searching</span>}
                    </h2>

                    {searchNote && <p className="dz-list-empty">{searchNote}</p>}

                    {!searchNote && hits && hits.length === 0 && !searching && (
                        <p className="dz-list-empty">
                            No message says that, in any chat you are in.
                        </p>
                    )}

                    {hits && hits.length > 0 && (
                        <ul className="dz-results-list">
                            {hits.map((hit) => (
                                <li key={hit.message_id}>
                                    <button
                                        type="button"
                                        className="dz-result"
                                        onClick={() => onOpenMessage(hit)}
                                    >
                                        <span className="dz-result-top">
                                            <span className="dz-result-who">
                                                {hit.sender.is_me ? "You" : hit.sender.name}
                                            </span>
                                            <span className="dz-result-where">
                                                {hit.conversation_name
                                                    || (hit.conversation_kind === "dm" ? "Direct message" : "Group chat")}
                                            </span>
                                            <span className="dz-result-when">
                                                {whenLabel(hit.created_time)}
                                            </span>
                                        </span>
                                        <span className="dz-result-text">{hit.snippet}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}

                    {fileHits && fileHits.length > 0 && (
                        <>
                            <h2 className="dz-results-title">Files</h2>
                            <ul className="dz-results-list">
                                {fileHits.map((file) => (
                                    <li key={file.attachment_id}>
                                        <button
                                            type="button"
                                            className="dz-result"
                                            onClick={() => onOpenFile && onOpenFile(file)}
                                            title={`Open this file's message in ${file.conversation_name || "that chat"}`}
                                        >
                                            <span className="dz-result-top">
                                                <span className="dz-result-who">
                                                    {file.sender.name}
                                                </span>
                                                <span className="dz-result-where">
                                                    {file.conversation_name
                                                        || (file.conversation_kind === "dm" ? "Direct message" : "Group chat")}
                                                </span>
                                                <span className="dz-result-when">
                                                    {whenLabel(file.created_time)}
                                                </span>
                                            </span>
                                            <span className="dz-result-text dz-result-file">
                                                <FiPaperclip aria-hidden="true" /> {file.name}
                                            </span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}

                    {/* THE WHOLE ANSWER IS NOT IN A SIDEBAR. Five file
                        names fit here; the rest are on the Files screen,
                        with the words already typed into it. */}
                    <p className="dz-results-foot">
                        {fileHits && fileHits.length > 0 ? (
                            <button
                                type="button"
                                className="dz-linkish"
                                onClick={() => onSeeAllFiles && onSeeAllFiles(query.trim())}
                            >
                                See all matching files
                            </button>
                        ) : fileHits && fileHits.length === 0 ? (
                            "No file name says that, in any chat you are in."
                        ) : null}
                    </p>
                </div>
            )}

            <ul className="dz-list-rooms">
                {shown.map((room) => {
                    const unread = Number(room.unread || 0);
                    const face = faceFor(room);
                    const name = nameFor(room);
                    const tag = manyTeams ? teamTags.get(room.team_id) : null;
                    const who = room.last_sender;

                    return (
                        <li key={room.conversation_id}>
                            <button
                                type="button"
                                className={
                                    "dz-room" +
                                    (room.conversation_id === openId ? " is-open" : "") +
                                    (unread ? " has-unread" : "") +
                                    (room.archived ? " is-archived" : "")
                                }
                                onClick={() => onOpen(room)}
                                aria-current={room.conversation_id === openId ? "true" : undefined}
                            >
                                <Avatar
                                    name={face.name || name}
                                    seed={face.seed}
                                    symbol={face.symbol}
                                    status={face.status}
                                    size={40}
                                />

                                <span className="dz-room-text">
                                    {/* THE NAME GETS THE WHOLE FIRST LINE, as
                                        sir's F1 page 2 draws it. The tags used
                                        to sit up here beside it and took so
                                        much of the row that the names were cut
                                        to "Team meeti..." and "Dolluz Cor...".
                                        A room nobody can read the name of is
                                        not a list. They are on the second line
                                        now, in front of the last message. */}
                                    <span className="dz-room-line">
                                        <span className="dz-room-name">{name}</span>
                                        {room.is_starred && (
                                            <span className="dz-room-flag" title="Starred"><FiStar aria-hidden="true" /></span>
                                        )}
                                        {isMuted(room) && (
                                            <span className="dz-room-flag" title="Muted"><FiBellOff aria-hidden="true" /></span>
                                        )}
                                        <span className={`dz-room-when${unread ? " is-loud" : ""}`}>
                                            {whenLabel(room.last_message_time)}
                                        </span>
                                    </span>

                                    <span className="dz-room-line dz-room-line--second">
                                        {room.is_team_chat && (
                                            <span className="dz-room-tag dz-room-tag--team">
                                                <FiUsers aria-hidden="true" />
                                                Team chat
                                            </span>
                                        )}
                                        {tag && <span className="dz-room-tag">{tag}</span>}
                                        {room.archived && <span className="dz-room-tag">Archived</span>}
                                        <span className="dz-room-preview">
                                            {room.preview
                                                ? <>
                                                    {who && !who.is_me && room.kind !== "dm" && (
                                                        <span className="dz-room-preview-who">{who.name}: </span>
                                                    )}
                                                    {who && who.is_me && (
                                                        <span className="dz-room-preview-who">You: </span>
                                                    )}
                                                    {room.preview.file
                                                        ? <span className="dz-room-preview-file">
                                                            <FileTile
                                                                name={room.preview.file.name}
                                                                mime={room.preview.file.mime_type}
                                                                size="xs"
                                                            />
                                                            <span className="dz-room-preview-filename">
                                                                {room.preview.file.name}
                                                            </span>
                                                        </span>
                                                        : room.preview.text}
                                                </>
                                                : room.last_message_time
                                                    ? <span className="dz-room-preview-quiet">Message hidden</span>
                                                    : <span className="dz-room-preview-quiet">No messages yet</span>}
                                        </span>
                                        {unread > 0 && (
                                            <span className="dz-room-count">
                                                {unread > 99 ? "99+" : unread}
                                                <span className="dz-visually-hidden"> unread</span>
                                            </span>
                                        )}
                                    </span>
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
        </aside>
    );
}
