// ============================================================================
//  A VOICE NOTE, IN THE CONVERSATION. F1 page 14.
//
//  A play button, the waveform, elapsed over total, and a speed chip of 1x,
//  1.5x or 2x. Under it, who has played it: "Played by George, Shoban" on a
//  note somebody sent you, "Played by 2" on one of your own.
//
//  PLAYED IS NOT SEEN, which is sir's own line. Seen means the bubble was on
//  the screen; played means somebody listened. So the tick is sent the first
//  time this actually starts playing, once, and never on scrolling past.
//
//  THE BYTES COME THROUGH THE API, as a blob, exactly as a picture's do, and
//  for the same reason: a signed URL in an <audio src> would not carry the
//  session in development and would outlive the moment it was minted for.
//  They are fetched when play is pressed and not before - a conversation
//  scrolled back through a year must not download forty recordings.
//
//  PLAYBACK SURVIVES SCROLLING because the audio element belongs to this
//  component and this component stays mounted while the list is scrolled.
//  There is nothing clever here, and that is deliberate: a note that kept
//  playing through a global player would also keep playing after the
//  message it belongs to was deleted.
//
//  THE WAVEFORM IS DECORATION. It is the digits the browser measured while
//  recording, and a note that arrived without any still plays - the bars
//  simply come out flat.
// ============================================================================

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FiAlertCircle, FiMic, FiPause, FiPlay } from "react-icons/fi";

import { api, fetchAttachment } from "../api";

const SPEEDS = [1, 1.5, 2];
const BARS = 32;

// "0:09", and "1:02" rather than "62s". A recording is read as a length of
// time and nobody counts past sixty.
export function clockOf(ms) {
    const whole = Math.max(0, Math.floor(Number(ms) || 0) / 1000);
    const mins = Math.floor(whole / 60);
    const secs = Math.floor(whole % 60);
    return `${mins}:${String(secs).padStart(2, "0")}`;
}

// The digits the recorder measured, spread over the bars we draw. Fewer
// digits than bars repeats them rather than leaving a gap; none at all
// gives a flat line, which is honest about knowing nothing.
export function barsOf(waveform) {
    const digits = String(waveform || "").replace(/[^0-9]/g, "");
    if (!digits.length) return new Array(BARS).fill(2);
    const out = [];
    for (let i = 0; i < BARS; i += 1) {
        const at = Math.floor((i * digits.length) / BARS);
        out.push(Number(digits[at]) || 0);
    }
    return out;
}

export default function VoiceNote({ attachment, mine, played, onPlayed }) {
    const audio = useRef(null);
    const urlRef = useRef(null);
    const told = useRef(false);

    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [playing, setPlaying] = useState(false);
    const [at, setAt] = useState(0);
    const [speed, setSpeed] = useState(1);

    const total = Number(attachment.duration_ms) || 0;
    const bars = barsOf(attachment.waveform);

    useEffect(() => () => {
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    }, []);

    // SENT ONCE, from the browser as well as refused twice by the database.
    // A person who plays a note, pauses and plays it again has listened to
    // it once.
    const tellPlayed = useCallback(async () => {
        if (told.current || mine) return;
        told.current = true;
        try {
            const answer = await api.post(
                `/api/v1/attachments/${attachment.attachment_id}/played`
            );
            if (typeof onPlayed === "function") onPlayed(answer.played);
        } catch {
            // A tick that did not record is not worth a sentence on the
            // screen. The note played, which is what the person wanted.
            told.current = false;
        }
    }, [attachment.attachment_id, mine, onPlayed]);

    const toggle = useCallback(async () => {
        setError("");
        const node = audio.current;

        if (node && playing) {
            node.pause();
            return;
        }

        if (!urlRef.current) {
            setBusy(true);
            try {
                const got = await fetchAttachment(attachment.attachment_id, { inline: true });
                urlRef.current = URL.createObjectURL(got.blob);
                if (audio.current) audio.current.src = urlRef.current;
            } catch (e) {
                setError(e.message || "That recording would not open.");
                setBusy(false);
                return;
            }
            setBusy(false);
        }

        try {
            if (audio.current) {
                audio.current.playbackRate = speed;
                await audio.current.play();
                tellPlayed();
            }
        } catch {
            setError("That recording would not play here.");
        }
    }, [attachment.attachment_id, playing, speed, tellPlayed]);

    // Scrubbing. The bar is a real input so a keyboard reaches it too, which
    // a row of divs with a click handler would not.
    const scrub = useCallback((e) => {
        const want = Number(e.target.value);
        setAt(want);
        if (audio.current && urlRef.current) audio.current.currentTime = want / 1000;
    }, []);

    const changeSpeed = useCallback(() => {
        const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
        setSpeed(next);
        if (audio.current) audio.current.playbackRate = next;
    }, [speed]);

    // How much of the picture is behind the playhead, so the bars fill as it
    // plays. Taken from the stored length rather than the element's, which
    // is NaN in Chrome for a webm the browser recorded without a duration.
    const through = total ? Math.min(1, at / total) : 0;

    const whoPlayed = played || { names: [], count: 0 };
    const line = mine
        ? (whoPlayed.count
            ? `Played by ${whoPlayed.count}`
            : "Not played yet")
        : (whoPlayed.names.length
            ? `Played by ${whoPlayed.names.join(", ")}`
            : "");

    return (
        <div className={`dz-voice${mine ? " is-mine" : ""}`}>
            <div className="dz-voice-row">
                <button
                    type="button"
                    className="dz-voice-play"
                    onClick={toggle}
                    disabled={busy}
                    title={busy ? "Loading the recording" : (playing ? "Pause" : "Play")}
                    aria-label={playing ? "Pause the voice note" : "Play the voice note"}
                >
                    {playing ? <FiPause aria-hidden="true" /> : <FiPlay aria-hidden="true" />}
                </button>

                <span className="dz-voice-wave" aria-hidden="true">
                    {bars.map((height, i) => (
                        <span
                            // eslint-disable-next-line react/no-array-index-key
                            key={i}
                            className={`dz-voice-bar${(i / bars.length) < through ? " is-through" : ""}`}
                            style={{ height: `${4 + height * 2}px` }}
                        />
                    ))}
                </span>

                <input
                    className="dz-voice-scrub"
                    type="range"
                    min="0"
                    max={total || 1}
                    value={at}
                    onChange={scrub}
                    aria-label="Position in the voice note"
                />

                <span className="dz-voice-time">
                    {clockOf(at)} / {clockOf(total)}
                </span>

                <button
                    type="button"
                    className="dz-voice-speed"
                    onClick={changeSpeed}
                    title="Playback speed"
                >
                    {speed}x
                </button>

                <span className="dz-voice-badge" title="Voice note">
                    <FiMic aria-hidden="true" />
                </span>
            </div>

            {error && (
                <p className="dz-voice-problem">
                    <FiAlertCircle aria-hidden="true" />
                    {error}
                </p>
            )}

            {line && <p className="dz-voice-played">{line}</p>}

            {/* No controls of its own: the row above is the control. */}
            <audio
                ref={audio}
                preload="none"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => { setPlaying(false); setAt(0); }}
                onTimeUpdate={(e) => setAt(Math.round(e.target.currentTime * 1000))}
            >
                <track kind="captions" />
            </audio>
        </div>
    );
}
