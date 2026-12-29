// ============================================================================
//  RECORDING A VOICE NOTE. F1 page 14.
//
//  A mic button in the composer. While it is recording, the composer becomes
//  a bar: a red dot, "Recording 0:09", a live waveform, "Max 5 min" in grey,
//  Cancel, and an orange "Send voice note".
//
//  CLICK ON THE WEB, HOLD ON A PHONE, SLIDE TO CANCEL, which is sir's own
//  line. A mouse clicks to start and clicks Send to finish; a finger holds
//  the button, and sliding away from it before letting go throws the
//  recording away. Both are the same recorder underneath.
//
//  FIVE MINUTES, AND IT STOPS ITSELF. A recording left running by somebody
//  who walked away is stopped at the limit rather than refused at the
//  server, because being told at the end that five minutes of talking was
//  wasted is the worst possible moment to say it.
//
//  THE WAVEFORM IS MEASURED HERE, from the microphone, while recording: one
//  digit 0 to 9 for each slice of the recording. The server cannot draw it
//  without decoding the audio, and the picture is decoration. It is also the
//  live picture in the bar, so the thing a person watches while speaking is
//  the thing that gets stored.
//
//  NOTHING IS KEPT ON CANCEL. The recorder is stopped, the microphone track
//  is stopped, the slices are dropped, and no upload happens: a cancelled
//  recording never reaches the server at all.
//
//  THE MICROPHONE IS RELEASED EVERY TIME. Not just on Send and Cancel - on
//  unmount, on an error, and on the five minute stop. A tab with a live
//  microphone track shows a recording dot in the browser's own tab strip,
//  and leaving one there after somebody pressed Cancel would be the app
//  listening when it said it had stopped.
// ============================================================================

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FiMic, FiX } from "react-icons/fi";

import { uploadVoice } from "../api";
import { clockOf } from "./VoiceNote";

const MAX_MS = 5 * 60 * 1000;

// What the browser in front of us can actually write. Chrome and Edge give
// webm with Opus, Firefox ogg, Safari mp4, and none of them offers the
// others. The first one this browser admits to is the one used.
const TRIES = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/ogg",
    "audio/mp4",
];

export function pickType() {
    const Rec = typeof window !== "undefined" ? window.MediaRecorder : null;
    if (!Rec || typeof Rec.isTypeSupported !== "function") return "";
    return TRIES.find((t) => Rec.isTypeSupported(t)) || "";
}

export function nameFor(type) {
    if (String(type).includes("ogg")) return "voice-note.ogg";
    if (String(type).includes("mp4")) return "voice-note.m4a";
    return "voice-note.webm";
}

export default function VoiceRecorder({
    conversationId, canPost, onSent, onNotice,
    // Said upward because the whole composer changes while recording: the
    // box, the paperclip and Send are not there, as sir's screen has it.
    // The recorder cannot hide its own neighbours.
    onRecording,
}) {
    const [recording, setRecording] = useState(false);
    const [elapsed, setElapsed] = useState(0);
    const [levels, setLevels] = useState([]);
    const [sending, setSending] = useState(false);

    // THE BARS, KEPT TWICE ON PURPOSE. The state draws them; this ref is
    // what the stop handler reads. Reading them out of a setLevels updater
    // instead, which is what this did, made the whole send happen inside a
    // state update: React calls an updater twice in development to catch
    // exactly that, so one recording was uploaded and posted TWICE and two
    // identical players appeared in the room. An updater returns a value
    // and does nothing else.
    const levelsRef = useRef([]);
    const recorder = useRef(null);
    const chunks = useRef([]);
    const stream = useRef(null);
    const ticker = useRef(null);
    const meter = useRef(null);
    const started = useRef(0);
    const keep = useRef(true);

    const letGo = useCallback(() => {
        if (ticker.current) { window.clearInterval(ticker.current); ticker.current = null; }
        if (meter.current) {
            try { meter.current.close(); } catch { /* already closed */ }
            meter.current = null;
        }
        if (stream.current) {
            stream.current.getTracks().forEach((t) => t.stop());
            stream.current = null;
        }
    }, []);

    // On the way out, whatever happened. See the note at the top.
    useEffect(() => () => letGo(), [letGo]);

    const send = useCallback(async (blob, type, ms, wave) => {
        setSending(true);
        try {
            const answer = await uploadVoice(
                `/api/v1/conversations/${conversationId}/attachments/voice`,
                blob,
                nameFor(type),
                { durationMs: ms, waveform: wave }
            );
            if (answer && answer.attachment && typeof onSent === "function") {
                await onSent(answer.attachment);
            }
        } catch (e) {
            if (typeof onNotice === "function") {
                onNotice(e.message || "That recording did not send.");
            }
        } finally {
            setSending(false);
        }
    }, [conversationId, onSent, onNotice]);

    const stop = useCallback((wanted) => {
        keep.current = wanted;
        if (recorder.current && recorder.current.state !== "inactive") {
            recorder.current.stop();
        } else {
            letGo();
            setRecording(false);
            if (typeof onRecording === "function") onRecording(false);
        }
    }, [letGo, onRecording]);

    const start = useCallback(async () => {
        if (recording || sending || !canPost) return;

        const type = pickType();
        if (!type) {
            if (typeof onNotice === "function") {
                onNotice("This browser cannot record a voice note. Type a message instead.");
            }
            return;
        }

        let got;
        try {
            got = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
            // ONE SENTENCE AND IT SAYS WHAT TO DO. A person who said no to
            // the microphone prompt, or has no microphone, gets the same
            // line either way: the browser does not tell us which, and
            // guessing would be worse than plain.
            if (typeof onNotice === "function") {
                onNotice("dChat could not reach your microphone. Allow it in your browser, then try again.");
            }
            return;
        }

        stream.current = got;
        chunks.current = [];
        keep.current = true;
        levelsRef.current = [];
        setLevels([]);
        setElapsed(0);

        // The live picture, and the stored one. Read from the microphone
        // rather than from the encoded audio, which cannot be read back
        // while it is still being written.
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            const ctx = new Ctx();
            const node = ctx.createAnalyser();
            node.fftSize = 512;
            ctx.createMediaStreamSource(got).connect(node);
            meter.current = ctx;
            const sample = new Uint8Array(node.frequencyBinCount);
            ticker.current = window.setInterval(() => {
                node.getByteTimeDomainData(sample);
                let loudest = 0;
                for (let i = 0; i < sample.length; i += 1) {
                    loudest = Math.max(loudest, Math.abs(sample[i] - 128));
                }
                const digit = Math.min(9, Math.round((loudest / 128) * 14));
                levelsRef.current = [...levelsRef.current, digit];
                setLevels(levelsRef.current);
                const ms = Date.now() - started.current;
                setElapsed(ms);
                if (ms >= MAX_MS) stop(true);
            }, 200);
        } catch {
            // No meter, no bars, and the recording carries on. A waveform is
            // decoration and a browser that will not open an AudioContext
            // can still record.
            ticker.current = window.setInterval(() => {
                const ms = Date.now() - started.current;
                setElapsed(ms);
                if (ms >= MAX_MS) stop(true);
            }, 200);
        }

        const rec = new window.MediaRecorder(got, { mimeType: type });
        recorder.current = rec;
        rec.ondataavailable = (e) => {
            if (e.data && e.data.size) chunks.current.push(e.data);
        };
        rec.onstop = () => {
            const ms = Date.now() - started.current;
            const parts = chunks.current;
            const wanted = keep.current;
            letGo();
            setRecording(false);
            if (typeof onRecording === "function") onRecording(false);
            chunks.current = [];
            if (!wanted || !parts.length || ms < 400) return;
            // The bars as they were at the moment of stopping, read from
            // the ref. ONE SEND, ONCE: see the note on levelsRef.
            send(new Blob(parts, { type }), type, ms, levelsRef.current.join(""));
        };

        started.current = Date.now();
        rec.start(250);
        setRecording(true);
        if (typeof onRecording === "function") onRecording(true);
    }, [recording, sending, canPost, onNotice, onRecording, letGo, send, stop]);

    // ── The bar, while recording ─────────────────────────────────────────
    if (recording) {
        const shown = levels.slice(-40);
        return (
            <div className="dz-rec">
                <span className="dz-rec-dot" aria-hidden="true" />
                <span className="dz-rec-time">Recording {clockOf(elapsed)}</span>
                <span className="dz-rec-wave" aria-hidden="true">
                    {shown.map((height, i) => (
                        <span
                            // eslint-disable-next-line react/no-array-index-key
                            key={i}
                            className="dz-rec-bar"
                            style={{ height: `${4 + height * 2}px` }}
                        />
                    ))}
                </span>
                <span className="dz-rec-max">Max 5 min</span>
                <button
                    type="button"
                    className="dz-button dz-button--quiet"
                    onClick={() => stop(false)}
                >
                    Cancel
                </button>
                <button
                    type="button"
                    className="dz-button dz-button--primary"
                    onClick={() => stop(true)}
                >
                    Send voice note
                </button>
            </div>
        );
    }

    // ── The mic button, the rest of the time ─────────────────────────────
    //
    // A DISABLED BUTTON SAYS WHAT IS MISSING, as the house rule requires:
    // it is sending, or this is a room this person cannot post in.
    const why = sending
        ? "Sending your recording"
        : (!canPost ? "You cannot post here" : "Record a voice note");

    return (
        <button
            type="button"
            className="dz-composer-icon"
            disabled={sending || !canPost}
            title={why}
            aria-label={why}
            onClick={start}
            // HOLD ON A PHONE. The same recorder: touching starts it,
            // lifting inside the button sends it, and lifting after sliding
            // off the button throws it away.
            onTouchStart={(e) => { e.preventDefault(); start(); }}
            onTouchEnd={(e) => {
                e.preventDefault();
                const touch = e.changedTouches && e.changedTouches[0];
                const over = touch
                    ? document.elementFromPoint(touch.clientX, touch.clientY)
                    : null;
                stop(Boolean(over && e.currentTarget.contains(over)));
            }}
        >
            {sending ? <FiX aria-hidden="true" /> : <FiMic aria-hidden="true" />}
        </button>
    );
}
