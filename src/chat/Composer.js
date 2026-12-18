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
// ============================================================================

import React, { useEffect, useRef, useState } from "react";
import { FiSend, FiX, FiPaperclip } from "react-icons/fi";
import { pastedText } from "./pasteToMarkdown";

const MAX_BODY = 8000;

export default function Composer({
    conversation,
    editing,
    onSend,
    onSaveEdit,
    onCancelEdit,
    onEditLast,
    sending,
}) {
    const [text, setText] = useState("");
    const [pasteNote, setPasteNote] = useState("");
    const boxRef = useRef(null);

    // Starting an edit loads the message into the box; finishing one empties
    // it. The draft somebody was part way through typing is kept: putting an
    // edit into the same box as a half-written message and throwing the
    // message away would be a small, unforgivable loss.
    const draftRef = useRef("");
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

    const canPost = conversation && conversation.can && conversation.can.post;
    const tooLong = text.length > MAX_BODY;
    const ready = text.trim().length > 0 && !tooLong && !sending;

    function submit() {
        if (!ready) return;
        const body = text.trim();
        if (editing) {
            onSaveEdit(body);
        } else {
            onSend(body);
            setText("");
            draftRef.current = "";
        }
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
            <div className="dz-composer dz-composer--shut">
                <p className="dz-composer-shut-note">
                    {conversation && conversation.archived
                        ? "This conversation is archived, so nobody can post in it."
                        : "You are reading this channel. Join it to post."}
                </p>
            </div>
        );
    }

    return (
        <div className={`dz-composer${editing ? " is-editing" : ""}`}>
            {editing && (
                <div className="dz-composer-editing">
                    <span>Editing your message</span>
                    <button type="button" className="dz-linkish" onClick={onCancelEdit}>
                        <FiX aria-hidden="true" /> Cancel
                    </button>
                </div>
            )}

            <div className="dz-composer-row">
                <textarea
                    ref={boxRef}
                    className="dz-composer-box"
                    rows={1}
                    value={text}
                    placeholder={
                        conversation.kind === "dm"
                            ? "Write a message"
                            : `Write to ${conversation.name || "the group"}`
                    }
                    onChange={(e) => setText(e.target.value.slice(0, MAX_BODY + 1))}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    aria-label="Write a message"
                />

                <div className="dz-composer-actions">
                    {/* Files are the next step. Shown and disabled, saying so,
                        rather than hidden: a chat with no visible way to
                        attach anything reads as a chat that cannot. */}
                    <button
                        type="button"
                        className="dz-icon-button"
                        disabled
                        title="Attaching files arrives in the next step"
                        aria-label="Attach a file. Not available yet"
                    >
                        <FiPaperclip aria-hidden="true" />
                    </button>

                    <button
                        type="button"
                        className="dz-send"
                        onClick={submit}
                        disabled={!ready}
                        title={
                            tooLong
                                ? `That is ${text.length} characters and the limit is ${MAX_BODY}`
                                : !text.trim()
                                    ? "Type something first"
                                    : "Send"
                        }
                    >
                        <FiSend aria-hidden="true" />
                        <span className="dz-visually-hidden">Send</span>
                    </button>
                </div>
            </div>

            <div className="dz-composer-foot">
                {tooLong ? (
                    <span className="dz-composer-warn">
                        That is {text.length} characters. The limit is {MAX_BODY}, so send it in two.
                    </span>
                ) : pasteNote ? (
                    <span className="dz-composer-note">{pasteNote}</span>
                ) : (
                    <span className="dz-composer-hint">
                        Enter sends. Shift and Enter make a new line. **bold**, *italic*, `code`.
                    </span>
                )}
            </div>
        </div>
    );
}
