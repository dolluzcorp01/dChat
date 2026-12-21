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

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FiX, FiPaperclip, FiFile, FiAlertCircle } from "react-icons/fi";
import { pastedText } from "./pasteToMarkdown";
import { sizeLabel } from "./Attachment";
import useBottomInset from "../utils/useBottomInset";

const MAX_BODY = 8000;

// How many file chips are drawn before the rest become "+N more". Chosen
// to fill about two rows at the width the composer actually is, which is
// the limit the frozen screens imply: the composer may not grow into the
// conversation.
const CHIPS_SHOWN = 6;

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
    onEscalate,
}) {
    const [text, setText] = useState("");
    const [pasteNote, setPasteNote] = useState("");
    const [dragging, setDragging] = useState(false);
    const [showAll, setShowAll] = useState(false);
    const [showAllowed, setShowAllowed] = useState(false);
    const boxRef = useRef(null);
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
    const tooLong = text.length > MAX_BODY;
    // A message of nothing but files is a message. A message with a file
    // still arriving is not ready: sending it would leave the file behind.
    const hasSomething = text.trim().length > 0 || readyFiles.length > 0;
    const ready = hasSomething && !tooLong && !sending && !stillGoing;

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
        setText(next.slice(0, MAX_BODY + 1));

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
                    That is {text.length} characters. The limit is {MAX_BODY}, so send it in two.
                </p>
            )}

            {pasteNote && !tooLong && (
                <p className="dz-composer-note">{pasteNote}</p>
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
                        const next = e.target.value.slice(0, MAX_BODY + 1);
                        setText(next);
                        sayTyping(next.trim().length > 0);
                    }}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    aria-label="Write a message"
                />

                <div className="dz-composer-actions">
                    {/* Escalate, where F1 draws it: beside Send.

                        NOT IN A THREAD, and F1 agrees: the thread box is
                        "Reply in thread" and nothing else. An escalation is
                        raised from the conversation, not from a corner of
                        it. Pressing a message's own Escalate carries that
                        message with it; this one carries the chat. */}
                    {!compact && onEscalate && (
                        <button
                            type="button"
                            className="dz-button dz-button--outline"
                            onClick={() => onEscalate(null)}
                            title="Raise this chat to Dolluz leadership"
                        >
                            Escalate
                        </button>
                    )}

                    <button
                        type="button"
                        className="dz-button dz-button--primary"
                        onClick={submit}
                        disabled={!ready}
                        title={
                            tooLong
                                ? `That is ${text.length} characters and the limit is ${MAX_BODY}`
                                : stillGoing
                                    ? "Wait for the files to finish uploading"
                                    : !hasSomething
                                        ? "Type something or attach a file first"
                                        : "Send"
                        }
                    >
                        {editing ? "Save" : "Send"}
                    </button>
                </div>
            </div>
        </div>
    );
}
