// A date or time box where clicking the BOX opens the picker.
//
// A bare <input type="date"> or <input type="time"> only opens its picker
// when the little icon at the right end is hit. Everybody clicks the middle
// of the box, nothing happens, and the field looks broken. showPicker() is
// the browser's own way to say "open it now", and it is what this adds.
//
// WHY A COMPONENT AND NOT A LINE IN EACH PLACE. There are four of these on
// the Command centre alone, two in Send later and four across the two
// ticket forms. One of them would get the handler and the next would not,
// and the difference would only show up when somebody clicked. CLAUDE.md
// now carries the rule, and this is the one place that keeps it.
//
// showPicker throws in two cases that are both normal: a browser that does
// not have it (Safari draws its own and needs no help), and a call the
// browser does not consider user driven. Neither is an error worth telling
// anybody about, so both fall back to the ordinary behaviour.

import React, { useRef } from "react";

// Today on THIS DEVICE'S clock, as a date box spells it. Not the Indian
// working day: a date box next to a time box makes a moment on the clock in
// front of the person, so the earliest day it may offer is their own today.
// The Command centre is the other way round and passes its own IST day in,
// because it is filtering report buckets rather than picking a moment.
export function deviceDay(at = new Date()) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

export default function DateField({
    id,
    label,
    value,
    onChange,
    min,
    max,
    step,
    type = "date",
    ariaLabel,
    className = "",
    // The two wrappers this app has: the Command centre's filter field and
    // the one the ticket forms and Send later use. Passed in rather than
    // guessed, so a field looks like the form it is standing in.
    fieldClassName = "dz-cc-field",
    labelClassName = "dz-label",
    inputClassName = "dz-input",
}) {
    const ref = useRef(null);

    const open = () => {
        const node = ref.current;
        if (!node || node.disabled || node.readOnly) return;
        if (typeof node.showPicker !== "function") return;
        try {
            node.showPicker();
        } catch (e) {
            // A browser that refused. The field still types and still
            // opens from its own icon.
        }
    };

    const wrap = [fieldClassName, className].filter(Boolean).join(" ");
    const box = [inputClassName, "dz-datefield"].filter(Boolean).join(" ");

    return (
        <label className={wrap} htmlFor={id}>
            {label && (labelClassName
                ? <span className={labelClassName}>{label}</span>
                : <span>{label}</span>)}
            <input
                ref={ref}
                id={id}
                type={type}
                className={box}
                value={value}
                min={min}
                max={max}
                step={step}
                aria-label={ariaLabel}
                onChange={(e) => onChange(e.target.value)}
                // Click covers the mouse. Focus covers tab and touch, where
                // there is no click before the keyboard appears.
                onClick={open}
                onFocus={open}
                // Enter or Space on a focused box should open it too, the
                // same as every other thing in this app that opens.
                onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        open();
                    }
                }}
            />
        </label>
    );
}
