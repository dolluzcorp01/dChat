// ============================================================================
//  A PICKER THAT LOOKS THE SAME ON EVERY MACHINE.
//
//  A native <select> is drawn by the operating system, so the same page is a
//  grey Windows box here, a rounded pill on a Mac and something else again
//  on a phone. Everything else on this screen is ours, and one control that
//  is not reads as a mistake.
//
//  SO IT IS A BUTTON AND A LIST, styled like the dAttendance year picker:
//  white, a hairline border, a six pixel corner, small text. The behaviour a
//  select gives for free is written out here instead, because a picker that
//  cannot be used from the keyboard is worse than an ugly one:
//
//    Enter, Space or Down opens it, Escape closes it and returns the focus,
//    Up and Down walk the options, Enter chooses, Tab or a click outside
//    closes it. It is a real listbox to a screen reader, not a div somebody
//    hoped would do.
// ============================================================================

import React, { useEffect, useRef, useState } from "react";
import { FiChevronDown, FiCheck } from "react-icons/fi";

// placeholder, disabled and hint were added on 19 December for a screen
// that picked from lists loading one after the other. That screen is gone;
// the three options stay, because they are good options. All three are
// optional and change nothing for a caller that leaves them out: without a
// placeholder the picker still falls back to the first option, which is
// what every earlier caller relies on.
export default function Dropdown({
    value, options, onChange, label, id, placeholder, disabled = false,
}) {
    const [open, setOpen] = useState(false);
    const [cursor, setCursor] = useState(0);
    const wrapRef = useRef(null);
    const buttonRef = useRef(null);

    const found = options.findIndex((o) => String(o.value) === String(value));
    const index = Math.max(0, found);
    const nothingPicked = found === -1 && Boolean(placeholder);
    const chosen = nothingPicked
        ? { label: placeholder }
        : (options[index] || options[0] || { label: placeholder || "" });

    // Clicking anywhere else closes it. Capture phase, so a click on another
    // control closes this and lands on that control in the same press.
    // A picker that is waiting for its list cannot be open.
    useEffect(() => {
        if (disabled) setOpen(false);
    }, [disabled]);

    useEffect(() => {
        if (!open) return undefined;
        const away = (e) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
        };
        document.addEventListener("pointerdown", away, true);
        return () => document.removeEventListener("pointerdown", away, true);
    }, [open]);

    useEffect(() => {
        if (open) setCursor(index);
    }, [open, index]);

    function choose(option) {
        setOpen(false);
        if (buttonRef.current) buttonRef.current.focus();
        if (String(option.value) !== String(value)) onChange(option.value);
    }

    function onKeyDown(e) {
        if (disabled) return;
        if (!open) {
            if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
                e.preventDefault();
                setOpen(true);
            }
            return;
        }
        if (e.key === "Escape") {
            e.preventDefault();
            setOpen(false);
            if (buttonRef.current) buttonRef.current.focus();
            return;
        }
        if (e.key === "ArrowDown") {
            e.preventDefault();
            setCursor((n) => Math.min(options.length - 1, n + 1));
            return;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            setCursor((n) => Math.max(0, n - 1));
            return;
        }
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            const option = options[cursor];
            if (option) choose(option);
        }
    }

    return (
        <div className="dz-drop" ref={wrapRef}>
            {label && <span className="dz-drop-label" id={`${id}-label`}>{label}</span>}
            <button
                type="button"
                ref={buttonRef}
                id={id}
                className={`dz-drop-button${open ? " is-open" : ""}`}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-labelledby={label ? `${id}-label ${id}` : undefined}
                disabled={disabled}
                onClick={() => setOpen((was) => !was)}
                onKeyDown={onKeyDown}
            >
                <span className={`dz-drop-value${nothingPicked ? " is-placeholder" : ""}`}>
                    {chosen.label}
                </span>
                <FiChevronDown aria-hidden="true" />
            </button>

            {open && (
                <ul className="dz-drop-list" role="listbox" tabIndex={-1}>
                    {options.map((option, i) => (
                        <li key={option.value}>
                            <button
                                type="button"
                                role="option"
                                aria-selected={String(option.value) === String(value)}
                                className={
                                    "dz-drop-option" +
                                    (i === cursor ? " is-cursor" : "") +
                                    (String(option.value) === String(value) ? " is-chosen" : "")
                                }
                                onClick={() => choose(option)}
                                onMouseEnter={() => setCursor(i)}
                            >
                                <span className="dz-drop-option-text">
                                    <span>{option.label}</span>
                                    {option.hint && (
                                        <span className="dz-drop-option-hint">{option.hint}</span>
                                    )}
                                </span>
                                {String(option.value) === String(value) && <FiCheck aria-hidden="true" />}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
