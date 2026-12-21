// An export happens when somebody presses Export. These are the ways it
// could happen otherwise, each one tried and each one failing to produce
// a download.

import { renderHook, act, waitFor } from "@testing-library/react";
import useExport from "./useExport";

jest.mock("../api", () => ({ downloadFile: jest.fn() }));
const { downloadFile } = require("../api");

beforeEach(() => downloadFile.mockReset());

test("the hook downloads nothing by existing", async () => {
    downloadFile.mockResolvedValue(true);
    const { rerender } = renderHook(() => useExport());
    rerender();
    rerender();
    await waitFor(() => expect(downloadFile).not.toHaveBeenCalled());
});

test("one press is one file, even when it is pressed twice", async () => {
    let release;
    downloadFile.mockImplementation(() => new Promise((r) => { release = r; }));

    const { result } = renderHook(() => useExport());
    act(() => { result.current.run("/x.xlsx"); result.current.run("/x.xlsx"); });
    await waitFor(() => expect(result.current.busy).toBe(true));
    expect(downloadFile).toHaveBeenCalledTimes(1);

    await act(async () => { release(true); });
    await waitFor(() => expect(result.current.busy).toBe(false));
});

test("it can be pressed again once the first file has arrived", async () => {
    downloadFile.mockResolvedValue(true);
    const { result } = renderHook(() => useExport());
    await act(async () => { await result.current.run("/x.xlsx"); });
    await act(async () => { await result.current.run("/x.xlsx"); });
    expect(downloadFile).toHaveBeenCalledTimes(2);
});

test("a failure is said out loud and does not jam the button", async () => {
    downloadFile.mockRejectedValue(new Error("Nothing to export."));
    const { result } = renderHook(() => useExport());
    await act(async () => { await result.current.run("/x.xlsx"); });
    expect(result.current.trouble).toMatch(/Nothing to export/);
    expect(result.current.busy).toBe(false);

    downloadFile.mockResolvedValue(true);
    await act(async () => { await result.current.run("/x.xlsx"); });
    expect(downloadFile).toHaveBeenCalledTimes(2);
});
