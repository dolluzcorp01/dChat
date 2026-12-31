// ============================================================================
//  THE BOX YOU TYPE IN.
//
//  A plain textarea, not a rich text editor, and that is the whole design.
//  The server accepts text and generates the HTML, so an editor that let
//  somebody build HTML in the browser would be building something the server
//  would then throw away. What people lose by that is pasting from Word, and
//  that is handled here: a paste is converted to the shortcuts on the way in,
//  so the formatting arrives as something visible and editable in the box
//  rather than as markup nobody can see.
//
//  WHAT IT TELLS YOU, BECAUSE A DISABLED BUTTON MUST SAY WHY (CLAUDE.md):
//  the Send button is disabled only when there is nothing to send, and the
//  reason anything else is unavailable is written beside the box instead of
//  being left to the button.
//
//  KEYS, as the F1 screens and v6 ask: Enter sends, Shift and Enter make a
//  new line, Escape leaves an edit, and Up arrow on an empty box starts
//  editing your own last message.
//
//  FILES GO UP WHILE YOU ARE STILL TYPING. Picking a file starts its
//  upload at once, with a bar and a cross, and Send then carries the ids of
//  files that have already arrived. So pressing Send is instant even for a
//  twenty-five megabyte file, and a file that was refused is said so while
//  there is still time to pick another one. The queue lives here; the
//  calls live in Chats, which owns everything that talks to the server.
//
//  TYPING IS TOLD, NOT STREAMED. The box says "somebody is typing" at most
//  once every three seconds while the keys are moving, and says it has
//  stopped when the box empties, when a message goes, or after a pause. The
//  server checks who may hear it, so this is a nudge and not a broadcast.
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    FiX, FiPaperclip, FiFile, FiAlertCircle, FiChevronUp, FiClock, FiSend,
    FiCheckSquare,
} from "react-icons/fi";
import { pastedText } from "./pasteToMarkdown";
import { sizeLabel } from "./Attachment";
import useBottomInset from "../utils/useBottomInset";
import { useSession } from "../session";
import useAutocorrect from "./autocorrect/useAutocorrect";
import SendLater from "./SendLater";
import VoiceRecorder from "./VoiceRecorder";

// THE LIMIT IS NOT WRITTEN HERE ANY MORE. It used to be 8000 in this file
// and 8000 again in the server's message helper, two copies that happened
// to agree. Nothing made them agree. It is now one setting, read on the
// server and sent down with the session, so the box refuses exactly what
// the route refuses. This is only the value used before /me has answered.
const LIMIT_BEFORE_WE_KNOW = 8000;

// How close to the limit the counter appears. The box says nothing at all
// until the end is nearly here: a counter from the first character turns a
// chat box into a form with a budget, and almost no message ever comes
// near the limit. The last tenth only, so it follows the setting rather
// than needing a number of its own.
const COUNTER_WITHIN = 0.1;

// How many file chips are drawn before the rest become "+N more". Chosen
// to fill about two rows at the width the composer actually is, which is
// the limit the frozen screens imply: the composer may not grow into the
// conversation.
const CHIPS_SHOWN = 6;

// How long a task title may be. The `ticket` table says 200 and the create
// route refuses more, so the menu item says so before anybody presses it
// rather than after.
const TASK_TITLE_MAX = 200;

export default function Composer({
    conversation,
    editing,
    onSend,
    onSaveEdit,
    onCancelEdit,
    onEditLast,
    onTyping,
    sending,
    placeholder,
    compact,
    uploads,
    onAttach,
    onDropUpload,
    allowedTypes,
    onAssignTask,
    // A recording that would not start or would not send. One sentence,
    // shown by the screen the composer sits in, the same way every other
    // notice here is.
    onVoiceNotice,
}) {
    const session = useSession();
    const maxChars = Number(session && session.messageMaxChars) || LIMIT_BEFORE_WE_KNOW;

    const [text, setText] = useState("");

    // ── AUTOCORRECT, AND THE NAMES IT MUST NEVER TOUCH ───────────────────
    // Everybody in this room, the team and the room's own name, broken
    // into words. A surname is not a misspelt word and a client's name is
    // not a typo, so the fixer is given them and leaves them alone. The
    // list is built from what this screen already holds, it stays in
    // memory for as long as the room is open, and it is never written
    // anywhere: see the note in autocorrect/myWords.js about why a name
    // in local storage is a problem.
    const viewerKey = (session && session.viewer && session.viewer.member_key) || "";
    const names = useMemo(() => {
        const set = new Set();
        const take = (value) => {
            for (const part of String(value || "").split(/[^A-Za-z'\u2019]+/)) {
                if (part.length >= 3) set.add(part.toLowerCase());
            }
        };
        for (const m of (conversation && conversation.members) || []) take(m && m.name);
        take(conversation && conversation.name);
        take(conversation && conversation.team_name);
        return set;
    }, [conversation]);
    const [pasteNote, setPasteNote] = useState("");
    const [dragging, setDragging] = useState(false);
    const [showAll, setShowAll] = useState(false);
    const [showAllowed, setShowAllowed] = useState(false);
    // THE SEND DROPDOWN. Direct messages only: sir's instruction is that a
    // group's Send has no dropdown, because Send later is a private
    // arrangement between two people and Assign as task needs one other
    // person, not nine.
    // While a recording is running the composer IS the recording bar: no
    // box, no paperclip, no Send. Sir's screen draws it that way, and a
    // text box beside a live microphone invites somebody to type instead of
    // speaking and then lose the recording.
    const [recordingNow, setRecordingNow] = useState(false);
    const [sendMenu, setSendMenu] = useState(false);
    const [picking, setPicking] = useState(false);
    const boxRef = useRef(null);

    // The fixer itself. It owns the chip and the undo; the composer only
    // tells it when a key has landed. Off unless the switch in My profile
    // is on, and never on a touch screen.
    const fixer = useAutocorrect({ who: viewerKey, names, boxRef, setText });
    const pickerRef = useRef(null);
    // The whole bar, measured so a toast can float clear of it. See
    // utils/useBottomInset.
    const shellRef = useRef(null);

    const queue = Array.isArray(uploads) ? uploads : [];
    const readyFiles = queue.filter((u) => u.attachment_id && !u.error);
    const stillGoing = queue.some((u) => !u.attachment_id && !u.error);
    // The two kinds of trouble read differently and get different help:
    // a type that is not allowed can be answered with the list of types
    // that are, and nothing else can.
    const refusedForType = queue.filter((u) => u.error && u.not_allowed);
    const otherTrouble = queue.filter((u) => u.error && !u.not_allowed);

    // Starting an edit loads the message into the box; finishing one empties
    // it. The draft somebody was part way through typing is kept: putting an
    // edit into the same box as a half-written message and throwing the
    // message away would be a small, unforgivable loss.
    const draftRef = useRef("");

    useBottomInset(shellRef);
    useEffect(() => {
        if (editing) {
            draftRef.current = boxRef.current && !editing.started ? text : draftRef.current;
            setText(editing.body_text || "");
        } else {
            setText(draftRef.current || "");
            draftRef.current = "";
        }
        if (boxRef.current) boxRef.current.focus();
        // Only when the identity of the edit changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editing && editing.message_id]);

    // Grow with the content, up to a point, then scroll. A box that grows
    // without limit pushes the conversation off the screen.
    useEffect(() => {
        const box = boxRef.current;
        if (!box) return;
        box.style.height = "auto";
        box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
    }, [text]);

    // ── Saying that somebody is typing ───────────────────────────────────
    // Throttled on the way out and stopped on the way down, so a long
    // message is a handful of events rather than one per key.
    const typingSentAt = useRef(0);
    const typingStopTimer = useRef(null);

    const sayTyping = useCallback((on) => {
        if (typeof onTyping !== "function") return;
        if (!on) {
            typingSentAt.current = 0;
            onTyping(false);
            return;
        }
        const now = Date.now();
        if (now - typingSentAt.current < 3000) return;
        typingSentAt.current = now;
        onTyping(true);
    }, [onTyping]);

    // Nobody is left typing forever because they stopped mid-sentence and
    // went to lunch.
    useEffect(() => {
        if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
        if (!text) return undefined;
        typingStopTimer.current = setTimeout(() => sayTyping(false), 4000);
        return () => clearTimeout(typingStopTimer.current);
    }, [text, sayTyping]);

    // And nobody is left typing because they closed the tab or walked to
    // another conversation.
    useEffect(() => () => sayTyping(false), [sayTyping]);

    const canPost = conversation && conversation.can && conversation.can.post;
    // SEND LATER AND ASSIGN AS TASK ARE DM-ONLY, which is sir's instruction.
    const isDm = Boolean(conversation && conversation.kind === "dm" && canPost);
    const tooLong = text.length > maxChars;
    // Shown as the end comes into view, and from then on. Over the limit
    // the red warning says it instead, so the two never both speak.
    const showCounter = !tooLong && text.length >= Math.round(maxChars * (1 - COUNTER_WITHIN));
    const leftToType = maxChars - text.length;
    // A message of nothing but files is a message. A message with a file
    // still arriving is not ready: sending it would leave the file behind.
    const hasSomething = text.trim().length > 0 || readyFiles.length > 0;
    const ready = hasSomething && !tooLong && !sending && !stillGoing;

    // THE LINE A TASK WOULD BE MADE OUT OF. A task is its title and the
    // title is what is in the box, so the box has to hold something and it
    // has to fit the title column. The same number as the server's.
    const taskLine = text.trim();
    const taskTooLong = taskLine.length > TASK_TITLE_MAX;

    function submit() {
        if (!ready) return;
        const body = text.trim();
        if (editing) {
            onSaveEdit(body);
        } else {
            onSend(body, readyFiles.map((u) => u.attachment_id));
            setText("");
            draftRef.current = "";
        }
        sayTyping(false);
        setPasteNote("");
    }

    function onKeyDown(e) {
        // Ctrl+Z undoes the last fix, and only while the box still holds
        // it. After that this stands aside and Ctrl+Z is the browser's.
        if (fixer.onKeyDown(e)) return;

        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
            return;
        }
        if (e.key === "Escape" && editing) {
            e.preventDefault();
            onCancelEdit();
            return;
        }
        // Up arrow on an empty box edits your last message, which is the one
        // keyboard shortcut people genuinely expect from a chat app.
        if (e.key === "ArrowUp" && !text && !editing && onEditLast) {
            const started = onEditLast();
            if (started) e.preventDefault();
        }
    }

    // The paste. This is the whole reason the composer is not a bare textarea.
    function onPaste(e) {
        const clip = e.clipboardData;
        if (!clip) return;

        const html = clip.getData("text/html");
        const plain = clip.getData("text/plain");
        if (!html) return;                       // nothing to convert, let the browser paste

        const converted = pastedText({ html, plain });
        if (!converted || converted === plain) return;

        e.preventDefault();

        // Inserted at the cursor, replacing the selection, so pasting into
        // the middle of a sentence behaves the way it does everywhere else.
        const box = boxRef.current;
        const start = box ? box.selectionStart : text.length;
        const end = box ? box.selectionEnd : text.length;
        const next = text.slice(0, start) + converted + text.slice(end);
        // KEPT WHOLE, NOT CUT. This used to slice to the limit plus one,
        // so a 30000 character paste became 8001 and the warning could
        // only ever say "8001, the limit is 8000", which tells somebody
        // nothing about how much they need to split. The server's rule
        // has always been that a paste over the limit is refused with the
        // length said out loud and never silently cut; this is the box
        // finally following it. Send stays disabled until it fits.
        setText(next);

        // Said out loud, because the text in the box is not what was on the
        // clipboard and somebody should know why.
        setPasteNote("Pasted formatting was turned into shortcuts you can edit.");

        // Put the cursor after what was pasted rather than at the end.
        requestAnimationFrame(() => {
            if (!box) return;
            const at = start + converted.length;
            box.setSelectionRange(at, at);
        });
    }

    if (!canPost) {
        return (
            <div className="dz-composer dz-composer--shut" ref={shellRef}>
                <p className="dz-composer-shut-note">
                    {conversation && conversation.archived
                        ? "This conversation is archived, so nobody can post in it."
                        : "You are reading this channel. Join it to post."}
                </p>
            </div>
        );
    }

    return (
        <div className={`dz-composer${editing ? " is-editing" : ""}`} ref={shellRef}>
            {/* HELD MESSAGES, AND THE PICKER, ABOVE THE BOX. Only the
                sender sees any of this: a held message is not in the
                conversation and the person it is for does not know it
                exists. See SendLater.js. */}
            {isDm && (
                <SendLater
                    conversation={conversation}
                    picking={picking}
                    onClosePicker={() => setPicking(false)}
                    getText={() => text}
                    onHeld={() => {
                        // The words leave the box exactly as they do when a
                        // message is sent. Leaving them behind is how the
                        // same thing gets sent twice, once now and once on
                        // Friday.
                        setText("");
                        draftRef.current = "";
                    }}
                />
            )}

            {editing && (
                <div className="dz-composer-editing">
                    <span>Editing your message</span>
                    <button type="button" className="dz-linkish" onClick={onCancelEdit}>
                        <FiX aria-hidden="true" /> Cancel
                    </button>
                </div>
            )}

            {tooLong && (
                <p className="dz-composer-warn" role="alert">
                    That is {text.length} characters. The limit
                    is {maxChars}, so take
                    out {(text.length - maxChars)} or send it in two.
                </p>
            )}

            {showCounter && (
                // Polite, not an alert: nothing is wrong yet. aria-live
                // off entirely would leave a screen reader with no warning
                // that the end is coming.
                <p className="dz-composer-count" role="status">
                    {leftToType} characters left
                    of {maxChars}
                </p>
            )}

            {pasteNote && !tooLong && (
                <p className="dz-composer-note">{pasteNote}</p>
            )}

            {/* WHAT WAS CHANGED, AND THE WAY BACK. A fix nobody is told
                about is a rewrite, so the chip says both words out loud
                and keeps Undo next to them. It fades after a few seconds
                rather than sitting above the box for ever. */}
            {fixer.chip && (
                <p className="dz-composer-fix" role="status">
                    <span className="dz-composer-fix-was">{fixer.chip.was}</span>
                    {" became "}
                    <span className="dz-composer-fix-now">{fixer.chip.now}</span>
                    <button
                        type="button"
                        className="dz-composer-fix-undo"
                        onClick={fixer.undo}
                        title="Put the word back as you typed it (Ctrl+Z)"
                    >
                        Undo
                    </button>
                    <button
                        type="button"
                        className="dz-composer-fix-close"
                        onClick={fixer.dismissChip}
                        title="Hide this"
                        aria-label="Hide this"
                    >
                        &times;
                    </button>
                </p>
            )}

            {queue.length > 0 && (
                <div className="dz-queue">
                    {/* CHIPS IN A WRAPPING ROW, NOT A CARD EACH. Ten full
                        width cards was a hundred and sixty pixels of
                        composer and the conversation pushed off the top of
                        the screen. Two rows, then a count, which is as
                        much room as a composer may take from the thing it
                        is for. */}
                    <ul className="dz-chips-files">
                        {(showAll ? queue : queue.slice(0, CHIPS_SHOWN)).map((item) => (
                            <li
                                key={item.key}
                                className={`dz-chipfile${item.error ? " is-bad" : ""}${item.attachment_id ? " is-done" : ""}`}
                                title={`${item.name} - ${item.error || sizeLabel(item.size)}`}
                            >
                                <span className="dz-chipfile-icon" aria-hidden="true">
                                    {item.error ? <FiAlertCircle /> : <FiFile />}
                                </span>
                                <span className="dz-chipfile-name">{item.name}</span>
                                <span className="dz-chipfile-size">
                                    {item.error ? "not sent" : sizeLabel(item.size)}
                                </span>
                                {!item.error && !item.attachment_id && (
                                    <span
                                        className="dz-chipfile-bar"
                                        aria-hidden="true"
                                        style={{ width: `${item.progress || 0}%` }}
                                    />
                                )}
                                <button
                                    type="button"
                                    className="dz-chipfile-x"
                                    onClick={() => onDropUpload(item.key)}
                                    title={item.attachment_id ? "Take this file off" : "Cancel this upload"}
                                    aria-label={item.attachment_id ? `Take ${item.name} off` : `Cancel ${item.name}`}
                                >
                                    <FiX aria-hidden="true" />
                                </button>
                            </li>
                        ))}

                        {queue.length > CHIPS_SHOWN && (
                            <li>
                                <button
                                    type="button"
                                    className="dz-chipfile dz-chipfile--more"
                                    onClick={() => setShowAll((was) => !was)}
                                >
                                    {showAll ? "Show fewer" : `+${queue.length - CHIPS_SHOWN} more`}
                                </button>
                            </li>
                        )}
                    </ul>

                    {/* The reasons, under the chips, where a line of text
                        can be a line of text. One link, not one per chip. */}
                    {refusedForType.length > 0 && (
                        <p className="dz-queue-note">
                            {refusedForType.length === 1
                                ? refusedForType[0].error
                                : `${refusedForType.length} files are not an allowed type`}
                            {allowedTypes && allowedTypes.length > 0 && (
                                <>
                                    {" "}
                                    <button
                                        type="button"
                                        className="dz-linkish"
                                        onClick={() => setShowAllowed((was) => !was)}
                                        title={allowedTypes.join(", ")}
                                        aria-expanded={showAllowed}
                                    >
                                        See allowed types
                                    </button>
                                </>
                            )}
                        </p>
                    )}

                    {showAllowed && allowedTypes && allowedTypes.length > 0 && (
                        <p className="dz-queue-allowed">{allowedTypes.join(", ")}</p>
                    )}

                    {otherTrouble.length > 0 && (
                        <p className="dz-queue-note">
                            {otherTrouble.length === 1
                                ? otherTrouble[0].error
                                : `${otherTrouble.length} files could not be sent`}
                        </p>
                    )}
                </div>
            )}

            <div
                className={`dz-composer-row${dragging ? " is-dropping" : ""}`}
                onDragOver={(e) => {
                    if (typeof onAttach !== "function") return;
                    e.preventDefault();
                    setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                    if (typeof onAttach !== "function") return;
                    e.preventDefault();
                    setDragging(false);
                    const dropped = Array.from(e.dataTransfer.files || []);
                    if (dropped.length) onAttach(dropped);
                }}
            >
                <input
                    ref={pickerRef}
                    type="file"
                    multiple
                    className="dz-visually-hidden"
                    onChange={(e) => {
                        const picked = Array.from(e.target.files || []);
                        if (picked.length) onAttach(picked);
                        // Cleared so picking the same file twice in a row
                        // still fires a change event.
                        e.target.value = "";
                    }}
                    tabIndex={-1}
                    aria-hidden="true"
                />

                {!recordingNow && (
                    <button
                        type="button"
                        className="dz-icon-button dz-composer-clip"
                        onClick={() => pickerRef.current && pickerRef.current.click()}
                        disabled={typeof onAttach !== "function"}
                        title="Attach a file"
                        aria-label="Attach a file"
                    >
                        <FiPaperclip aria-hidden="true" />
                    </button>
                )}

                {/* THE MIC, BESIDE THE PAPERCLIP. A voice note is a message
                    with a recording in it, so it sits with the other way of
                    putting something in a message rather than beside Send.
                    Not while editing: an edit changes words, and a
                    recording cannot be edited into one. */}
                {!editing && (
                    <VoiceRecorder
                        onRecording={setRecordingNow}
                        conversationId={conversation && conversation.conversation_id}
                        canPost={Boolean(canPost)}
                        onNotice={onVoiceNotice}
                        onSent={(attachment) => onSend("", [attachment.attachment_id])}
                    />
                )}

                {!recordingNow && (
                <textarea
                    ref={boxRef}
                    className="dz-composer-box"
                    rows={1}
                    value={text}
                    placeholder={placeholder || "Write a message"}
                    // THE SHORTCUTS ARE A TOOLTIP, NOT A LINE UNDER THE BOX.
                    // A permanent line of hints below the composer is read
                    // once and then becomes furniture, and it broke the one
                    // rounded pill the frozen screen draws.
                    title={"Enter sends. Shift and Enter make a new line. **bold**, *italic*, `code`."}
                    onChange={(e) => {
                        // Not clamped. See the paste handler: the real
                        // length is what makes the warning useful, and
                        // Send is disabled while it is over.
                        const next = e.target.value;
                        setText(next);
                        sayTyping(next.trim().length > 0);
                        // AFTER the letter is in, never before: the check
                        // waits on a dictionary and typing must not.
                        fixer.consider(next, e.target.selectionStart);
                    }}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    // THE ONE BOX IN dChat THAT IS CHECKED, and it is this
                    // box whether you are writing a message or editing one,
                    // because editing happens right here. Everything else
                    // inherits spellcheck="false" from the page: see the
                    // note in public/index.html.
                    //
                    // UNDERLINE ONLY, NEVER A CORRECTION. autoCorrect is off
                    // on purpose. A phone that quietly rewrites a word in a
                    // clinical message is worse than a typo, because nobody
                    // sees it happen. The red line says "look at this" and
                    // leaves the decision to the person writing.
                    //
                    // The dictionary is the browser's own, on this machine.
                    // No text is sent anywhere to be checked.
                    spellCheck={true}
                    autoCorrect="off"
                    aria-label="Write a message"
                />
                )}

                {!recordingNow && (
                <div className="dz-composer-actions">
                    {/* ESCALATE SAT HERE, beside Send, and R2 removed it.
                        An escalation is raised on the Escalations page and
                        nowhere else, so the composer is Send and the
                        attachment clip. The Send dropdown of R9 takes the
                        space it left. */}

                    {/* THE PALE STATE IS ON THE PILL, not on the two halves.
                        The class says "there is nothing to send", and the
                        whole control fades as one. Painting Send and the
                        caret separately is what made it read as two buttons
                        glued together. */}
                    <div className={`dz-send-wrap${ready ? "" : " is-off"}`}>
                        <button
                            type="button"
                            className={`dz-button dz-button--primary${isDm && !editing ? " dz-button--split" : ""}`}
                            onClick={submit}
                            disabled={!ready}
                            title={
                                tooLong
                                    ? `That is ${text.length} characters and the limit is ${maxChars}`
                                    : stillGoing
                                        ? "Wait for the files to finish uploading"
                                        : !hasSomething
                                            ? "Type something or attach a file first"
                                            : "Send"
                            }
                        >
                            {editing ? "Save" : "Send"}
                        </button>

                        {/* THE CARET, AND ONLY IN A DM. It is a button of its
                            own beside Send rather than a menu over it, so
                            Send stays one press: the dropdown is for the two
                            unusual things and Send now is the default by
                            being the button itself. */}
                        {isDm && !editing && (
                            <button
                                type="button"
                                className="dz-send-caret"
                                onClick={() => setSendMenu((was) => !was)}
                                aria-expanded={sendMenu}
                                aria-haspopup="menu"
                                aria-label="More ways to send"
                                title="Send later, or assign this as a task"
                            >
                                <FiChevronUp aria-hidden="true" />
                            </button>
                        )}

                        {sendMenu && (
                            <div className="dz-send-menu" role="menu">
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="dz-send-item"
                                    onClick={() => { setSendMenu(false); submit(); }}
                                    disabled={!ready}
                                    title={ready ? "Send it now" : "Type something or attach a file first"}
                                >
                                    <FiSend aria-hidden="true" /> Send now
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="dz-send-item"
                                    onClick={() => { setSendMenu(false); setPicking(true); }}
                                    disabled={!text.trim()}
                                    title={text.trim()
                                        ? "Pick a date and a time"
                                        : "Type the message first"}
                                >
                                    <FiClock aria-hidden="true" />
                                    {text.trim() ? " Send later" : " Send later - type the message first"}
                                </button>
                                {/* ASSIGN AS TASK, OUT OF THE LINE IN THE BOX.
                                    Pavithran, 29 December: the words you have
                                    just typed become the task, in this room,
                                    without a form and without leaving the
                                    chat. So it needs words, and it says so
                                    when there are none. */}
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="dz-send-item"
                                    onClick={async () => {
                                        setSendMenu(false);
                                        if (!onAssignTask) return;
                                        const made = await onAssignTask(text.trim());
                                        if (made) setText("");
                                    }}
                                    disabled={!taskLine || taskTooLong}
                                    title={!taskLine
                                        ? "Type what the task is first"
                                        : taskTooLong
                                            ? `A task title is up to ${TASK_TITLE_MAX} characters. That line is longer.`
                                            : "Make this line a task for this person"}
                                >
                                    <FiCheckSquare aria-hidden="true" />
                                    {!taskLine
                                        ? " Assign as task - type it first"
                                        : taskTooLong
                                            ? " Assign as task - that line is too long"
                                            : " Assign as task"}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
                )}
            </div>
        </div>
    );
}
