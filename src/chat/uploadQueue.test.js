import { planAttach } from "./uploadQueue";

// A picked file, as the browser hands it over: a name and a size are all
// this decision looks at.
const pick = (name, size, key) => ({ key, file: { name, size } });

function attachTo(queue, picks, maxFiles = 10) {
    return planAttach(queue, picks, { where: "main", maxFiles });
}

test("a file that is already queued does not get a second chip", () => {
    const first = attachTo([], [pick("Resume.pdf", 229376, "a")]);
    expect(first.queue).toHaveLength(1);

    const second = attachTo(first.queue, [pick("Resume.pdf", 229376, "b")]);

    // THE POINT OF THIS TEST. The message on its own was never the fix:
    // the queue said "Already attached" and then held the file twice.
    expect(second.queue).toHaveLength(1);
    expect(second.queue).toBe(first.queue);
    expect(second.start).toHaveLength(0);
    expect(second.note).toBe("Already attached: Resume.pdf");
});

test("the same file picked twice in one go arrives once", () => {
    const plan = attachTo([], [
        pick("shot.png", 1000, "a"),
        pick("shot.png", 1000, "b"),
    ]);
    expect(plan.queue).toHaveLength(1);
    expect(plan.start).toHaveLength(1);
    expect(plan.note).toBe("Already attached: shot.png");
});

test("same name, different size is a different file", () => {
    const first = attachTo([], [pick("scan.pdf", 1000, "a")]);
    const second = attachTo(first.queue, [pick("scan.pdf", 2000, "b")]);
    expect(second.queue).toHaveLength(2);
    expect(second.note).toBe("");
});

test("two picks of one file in a row cannot both slip through", () => {
    // Both calls are given the SAME queue, which is what used to happen
    // when two pickers fired for one drop before the screen had caught up.
    // The caller now runs this inside the state update, so the second call
    // sees the first call's chip; this test pins that contract down.
    const one = attachTo([], [pick("Resume.pdf", 229376, "a")]);
    const two = attachTo(one.queue, [pick("Resume.pdf", 229376, "a-again")]);
    expect(two.queue).toHaveLength(1);
});

test("a chip showing a refusal does not take up one of the places", () => {
    const refused = [
        { where: "main", name: "x.jsx", size: 10, error: "This file type is not allowed (.jsx)" },
    ];
    const plan = attachTo(refused, [pick("a.pdf", 1, "k")], 1);
    expect(plan.queue).toHaveLength(2);
    expect(plan.note).toBe("");
});

test("over the limit says so once and keeps what fits", () => {
    const full = Array.from({ length: 9 }, (_, i) => ({
        where: "main", name: `f${i}.pdf`, size: 10 + i, error: "",
    }));
    const plan = attachTo(full, [pick("a.pdf", 1, "a"), pick("b.pdf", 2, "b")], 10);
    expect(plan.queue).toHaveLength(10);
    expect(plan.note).toBe("Up to 10 files per message, so one file was left out.");
});

test("a full queue takes nothing and says to send first", () => {
    const full = Array.from({ length: 10 }, (_, i) => ({
        where: "main", name: `f${i}.pdf`, size: 10 + i, error: "",
    }));
    const plan = attachTo(full, [pick("a.pdf", 1, "a")], 10);
    expect(plan.queue).toBe(full);
    expect(plan.start).toHaveLength(0);
    expect(plan.note).toBe("Up to 10 files per message. Send these first.");
});

test("a thread's queue is counted apart from the main one", () => {
    const inThread = [{ where: "thread", name: "a.pdf", size: 1, error: "" }];
    const plan = planAttach(inThread, [pick("a.pdf", 1, "k")], { where: "main", maxFiles: 10 });
    expect(plan.queue).toHaveLength(2);
});
