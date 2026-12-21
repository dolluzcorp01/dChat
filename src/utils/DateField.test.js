// Clicking the box opens the calendar. The whole box, not the icon.

import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import DateField from "./DateField";

function setup(props = {}) {
    const onChange = jest.fn();
    render(<DateField id="d" label="From" value="2026-12-15" onChange={onChange} {...props} />);
    const box = document.getElementById("d");
    box.showPicker = jest.fn();
    return { box, onChange };
}

test("clicking anywhere in the box opens the picker", () => {
    const { box } = setup();
    fireEvent.click(box);
    expect(box.showPicker).toHaveBeenCalled();
});

test("tabbing into it opens it too, which is what touch does", () => {
    const { box } = setup();
    fireEvent.focus(box);
    expect(box.showPicker).toHaveBeenCalled();
});

test("Enter and Space open it, like everything else that opens", () => {
    const { box } = setup();
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.keyDown(box, { key: " " });
    expect(box.showPicker).toHaveBeenCalledTimes(2);
});

test("a browser that refuses does not break the field", () => {
    const { box, onChange } = setup();
    box.showPicker = () => { throw new Error("NotAllowedError"); };
    expect(() => fireEvent.click(box)).not.toThrow();
    fireEvent.change(box, { target: { value: "2026-12-21" } });
    expect(onChange).toHaveBeenCalledWith("2026-12-21");
});

test("a browser without showPicker is left alone", () => {
    const { box } = setup();
    delete box.showPicker;
    expect(() => fireEvent.click(box)).not.toThrow();
});

test("it is labelled, so it can be found by its words", () => {
    setup();
    expect(screen.getByText("From")).toBeInTheDocument();
});
