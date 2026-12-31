// The rules are the specification. Every case here is a decision taken on
// 30 December about when a word may be rewritten, and the reason is in the
// test name rather than in a comment somewhere else.

import {
    MIN_LENGTH, MIN_LENGTH_MY_WORDS, TIMES_AHEAD, fixFor, fromMyWords, isBoundary, matchCase,
    oneEditApart, pickFix, skipWhy, startsSentence, wordEndingAt, insideCode,
} from "./rules";
import { isNeverOutput } from "./commonTypos";

const noLists = { names: new Set(), myWords: new Set() };

describe("where a word ends", () => {
    test("a space, a newline and the punctuation finish a word", () => {
        for (const ch of [" ", "\n", ",", ".", ";", ":", "!", "?"]) {
            expect(isBoundary(ch)).toBe(true);
        }
        for (const ch of ["a", "-", "'", "", "ab"]) expect(isBoundary(ch)).toBe(false);
    });

    test("the word is what runs back from the key just pressed", () => {
        const text = "please recieve ";
        expect(wordEndingAt(text, 14)).toEqual({ word: "recieve", start: 7, end: 14 });
    });

    test("an apostrophe is part of the word, so dont can become don't", () => {
        expect(wordEndingAt("i dont ", 6).word).toBe("dont");
        expect(wordEndingAt("it isn't ", 8).word).toBe("isn't");
    });

    test("two spaces in a row leave nothing to fix", () => {
        expect(wordEndingAt("hello  ", 6)).toBe(null);
    });
});

describe("what is left alone", () => {
    test("a short word, because one slip reaches too many real words", () => {
        expect(MIN_LENGTH).toBe(4);
        expect(skipWhy("fom", "fom ", 0, noLists)).toBe("too short");
    });

    test("unless the typo is one we know by name, and then three is enough", () => {
        // "teh" is three letters and would be refused by the length rule,
        // but commonTypos.js has exactly one answer for it, so there is
        // nothing to guess at.
        expect(skipWhy("teh", "teh ", 0, noLists)).toBe(null);
        expect(skipWhy("adn", "adn ", 0, noLists)).toBe(null);
        // And the list buys nothing else: a capital in the middle of a
        // sentence is somebody's name, listed typo or not.
        expect(skipWhy("Teh", "and Teh ", 4, noLists))
            .toBe("a capital in the middle of a sentence");
    });

    test("anything with a number, a link, an email or a file name", () => {
        expect(skipWhy("covid19", "covid19 ", 0, noLists)).toBe("has a number in it");
        expect(skipWhy("dolluz.com", "dolluz.com ", 0, noLists)).toBe("not a plain word");
        expect(skipWhy("someone@x.com", "someone@x.com ", 0, noLists)).toBe("not a plain word");
    });

    test("a mention and a link, caught by what sits in front of the word", () => {
        expect(skipWhy("pavithran", "@pavithran ", 1, noLists))
            .toBe("part of a mention, a link or an address");
        expect(skipWhy("escalations", "dchat.com/escalations ", 10, noLists))
            .toBe("part of a mention, a link or an address");
    });

    test("anything inside backticks, because that is code", () => {
        const text = "run `recieve ";
        expect(insideCode(text, 5)).toBe(true);
        expect(skipWhy("recieve", text, 5, noLists)).toBe("inside code");
        // And a closed pair puts us back in prose.
        expect(insideCode("run `x` recieve ", 8)).toBe(false);
    });

    test("ALL CAPS, which is an acronym and not a typo", () => {
        expect(skipWhy("NHSS", "NHSS ", 0, noLists)).toBe("all capitals");
    });

    test("a capital inside the word, which is a name or a brand", () => {
        expect(skipWhy("McBrde", "McBrde ", 0, noLists)).toBe("a capital inside the word");
        expect(skipWhy("dChat", "dChat ", 0, noLists)).toBe("a capital inside the word");
    });

    test("a word dChat knows as somebody's name", () => {
        const names = new Set(["pavithran", "futtaim"]);
        expect(skipWhy("pavithran", "pavithran ", 0, { names, myWords: new Set() }))
            .toBe("a name dChat knows");
    });

    test("a word the person added to My words", () => {
        const myWords = new Set(["metformin"]);
        expect(skipWhy("metformin", "metformin ", 0, { names: new Set(), myWords }))
            .toBe("in my words");
    });
});

describe("the one capital that is still fixed", () => {
    test("a capital first letter that opens the message", () => {
        expect(startsSentence("Taht ", 0)).toBe(true);
        expect(skipWhy("Taht", "Taht ", 0, noLists)).toBe(null);
    });

    test("and one that follows a full stop, a question or an exclamation", () => {
        for (const stop of [".", "!", "?"]) {
            const text = `ok${stop} Taht `;
            expect(skipWhy("Taht", text, 4, noLists)).toBe(null);
        }
    });

    test("but not one in the middle of a sentence", () => {
        expect(skipWhy("Taht", "and Taht ", 4, noLists))
            .toBe("a capital in the middle of a sentence");
    });

    test("and the fix keeps the capital it replaces", () => {
        expect(matchCase("Teh", "the")).toBe("The");
        expect(matchCase("teh", "the")).toBe("the");
    });
});

describe("one slip apart", () => {
    test("one letter wrong, missing, extra, or two swapped", () => {
        expect(oneEditApart("teh", "the")).toBe(true);        // swapped
        expect(oneEditApart("speling", "spelling")).toBe(true); // missing
        expect(oneEditApart("helllo", "hello")).toBe(true);     // extra
        expect(oneEditApart("latet", "later")).toBe(true);      // wrong
    });

    test("and nothing further away than that", () => {
        // Two letters missing, so this one keeps its underline.
        expect(oneEditApart("acomodate", "accommodate")).toBe(false);
        expect(oneEditApart("word", "word")).toBe(false);
        expect(oneEditApart("cat", "elephant")).toBe(false);
    });

    test("one letter wrong IS one slip, however long the word", () => {
        // definAtely and definItely differ by a single letter, so this is
        // a fix rather than a guess, and a common one worth making.
        expect(oneEditApart("definately", "definitely")).toBe(true);
    });

    test("case is ignored, because the fix is written back in the right case", () => {
        expect(oneEditApart("Teh", "the")).toBe(true);
    });
});

describe("the one candidate rule", () => {
    test("one near suggestion is taken", () => {
        // What the real dictionaries answer for "seperate".
        expect(pickFix("seperate", ["separate", "desperate"])).toBe("separate");
    });

    test("two near suggestions are refused, even for an obvious typo", () => {
        // "recieve" is one slip from receive AND from relieve, so the
        // commonest typo in English keeps its underline. A human knows
        // which was meant and this rule does not, which is the trade
        // Pavithran chose on 30 December: no guessing in a message that
        // might be about a patient.
        expect(pickFix("recieve", ["receive", "relieve"])).toBe(null);
    });

    test("two near suggestions are refused, and the underline stays", () => {
        // "latet" is one slip from both of these, so there is no answer.
        expect(pickFix("latet", ["later", "latest"])).toBe(null);
    });

    test("a distant suggestion is not a fix, however confident the list is", () => {
        expect(pickFix("acomodate", ["accommodate"])).toBe(null);
    });

    test("a suggestion that splits the word in two is a rewrite, not a fix", () => {
        expect(pickFix("alot", ["a lot"])).toBe(null);
    });

    test("nothing suggested means nothing happens", () => {
        expect(pickFix("zzzqq", [])).toBe(null);
        expect(pickFix("zzzqq", null)).toBe(null);
    });
});

// ── The list, option A, and the words that may never come out ───────────

describe("the typos we know by name", () => {
    test("are answered from the list, with no dictionary involved", () => {
        // fixFor is called with nothing to look words up in, which is how
        // the box calls it before the word lists have finished loading.
        expect(fixFor("teh")).toBe("the");
        expect(fixFor("recieve")).toBe("receive");
        expect(fixFor("mesage")).toBe("message");
        expect(fixFor("admn")).toBe("admin");
        expect(fixFor("switc")).toBe("switch");
    });

    test("and the answer wears the case of what was typed", () => {
        expect(fixFor("Teh")).toBe("The");
    });

    test("a word not on the list falls through to the dictionary", () => {
        const dict = {
            known: (w) => w === "separate",
            suggest: () => ["separate", "desperate"],
        };
        expect(fixFor("seperate", dict)).toBe("separate");
    });

    test("and with no dictionary to fall through to, nothing happens", () => {
        expect(fixFor("zzzqqp")).toBe(null);
    });
});

describe("a lower case word did not mean somebody's name", () => {
    test("capitalised suggestions are not candidates", () => {
        // This is what left "switc" alone before: the dictionary offers
        // Switz beside switch.
        expect(pickFix("switc", ["switch", "Switz"])).toBe("switch");
        expect(pickFix("emial", ["email", "Emil"])).toBe("email");
        expect(pickFix("clinet", ["client", "Cline", "Clint"])).toBe("client");
    });

    test("but a capitalised word still sees them", () => {
        // Somebody typing "Clinet" may well have meant the surname, so
        // there are two answers again and the underline stays.
        expect(pickFix("Clinet", ["client", "Cline", "Clint"])).toBe(null);
    });
});

describe("the words dChat will never write", () => {
    test("a swear word is never the answer", () => {
        expect(isNeverOutput("damn")).toBe(true);
        expect(isNeverOutput("Shit")).toBe(true);
        expect(isNeverOutput("hello")).toBe(false);
    });

    test("and neither is its plural or its past tense", () => {
        // The first draft blocked "damn" and happily offered "damns".
        expect(isNeverOutput("damns")).toBe(true);
        expect(isNeverOutput("damned")).toBe(true);
        expect(isNeverOutput("arsed")).toBe(true);
        expect(isNeverOutput("bitches")).toBe(true);
    });

    test("a near miss for one abandons the fix instead of swapping a word in", () => {
        // "stupd" is one slip from "stupid", which is blocked, and also
        // from "stud", which is not. Offering "stud" would change what
        // the person said, so nothing is offered at all.
        expect(pickFix("stupd", ["stupid", "stud"])).toBe(null);
        expect(pickFix("damnn", ["damns", "damn"])).toBe(null);
    });

    test("the tool we use every day is not on the list", () => {
        // An early version blocked "git" and "tart", which cost more than
        // it saved.
        expect(isNeverOutput("git")).toBe(false);
        expect(isNeverOutput("tart")).toBe(false);
    });
});

// ── The frequency tie-break ─────────────────────────────────────────────
//
// Two real words one slip from the same typo used to mean no fix at all,
// which left "wiht" and "persue" underlined. The tie is broken by how
// common the words are, and only when the winner is miles ahead.

describe("when two words are both one slip away", () => {
    // A stand-in for the real list: a smaller number means commoner.
    const rank = (w) => ({
        with: 13, wit: 9873, forward: 1403, toward: 2641,
        pursue: 7546, peruse: 1000000, address: 249, dress: 2868,
    }[w.toLowerCase()] || 1000000);

    test("the far commoner one wins", () => {
        expect(pickFix("wiht", ["with", "wit"], rank)).toBe("with");
        expect(pickFix("persue", ["pursue", "peruse"], rank)).toBe("pursue");
        expect(pickFix("adress", ["address", "dress"], rank)).toBe("address");
    });

    test("ten times is the bar, and it is not a hair less", () => {
        expect(TIMES_AHEAD).toBe(10);
        // forward and toward are neighbours in the list, so "foward"
        // keeps its underline rather than being guessed at.
        expect(pickFix("foward", ["forward", "toward"], rank)).toBe(null);
    });

    test("with no frequency list to hand, a tie is still a tie", () => {
        // This is the state before the list has finished loading.
        expect(pickFix("wiht", ["with", "wit"])).toBe(null);
    });

    test("and a rude word anywhere near still stops the whole thing", () => {
        expect(pickFix("stupd", ["stupid", "stud"], rank)).toBe(null);
    });
});

describe("contractions people type without the apostrophe", () => {
    test("are fixed from the list", () => {
        expect(fixFor("dont")).toBe("don't");
        expect(fixFor("didnt")).toBe("didn't");
        expect(fixFor("youre")).toBe("you're");
        expect(fixFor("theyre")).toBe("they're");
        expect(fixFor("im")).toBe("I'm");
        expect(fixFor("ive")).toBe("I've");
    });

    test("except the ones that are real words in their own right", () => {
        // "cant", "wont", "ill", "whats" and "lets" are all words. Turning
        // "ill" into "I'll" in a message about a patient is the worst
        // thing this feature could do, so none of them is on the list.
        for (const real of ["cant", "wont", "ill", "whats", "lets"]) {
            expect(fixFor(real)).toBe(null);
        }
    });

    test("and two letters is allowed only for a word on the list", () => {
        expect(fixFor("ot")).toBe("to");
        expect(fixFor("fo")).toBe("of");
        // The dictionary path still refuses anything under four.
        expect(skipWhy("zq", "zq ", 0, noLists)).toBe("too short");
    });
});

// ── MY WORDS AS SOMETHING TO CORRECT TOWARDS ────────────────────────────
//
//  Pavithran, 31 December. Until now the list only ever stopped a fix.
//  These cases are the other half: a word on the list is also the answer
//  when somebody mistypes it. The dictionary here is a stub that knows
//  ordinary English and has never heard of anybody's own words, which is
//  exactly the situation in a real browser.
describe("a word of my own, mistyped", () => {
    const REAL = new Set(["for", "from", "form", "the", "work", "word", "ward"]);
    const dict = {
        known: (w) => REAL.has(String(w).toLowerCase()),
        suggest: () => [],
        rank: () => 1,
    };
    const mine = (...words) => new Set(words);

    test("one slip from exactly one of them is that one", () => {
        expect(fixFor("aywp", { ...dict, myWords: mine("aywo") })).toBe("aywo");
        expect(fixFor("ayow", { ...dict, myWords: mine("aywo") })).toBe("aywo");
        expect(fixFor("aywoo", { ...dict, myWords: mine("aywo") })).toBe("aywo");
    });

    test("three letters is enough, which four never was", () => {
        expect(MIN_LENGTH_MY_WORDS).toBe(3);
        expect(MIN_LENGTH).toBe(4);
        expect(fixFor("ayw", { ...dict, myWords: mine("aywo") })).toBe("aywo");
        // And skipWhy lets a three letter word through to find out.
        expect(skipWhy("ayw", "ayw ", 0, { names: new Set(), myWords: mine("aywo") })).toBe(null);
        // Two is still too short, for them as much as for anybody.
        expect(skipWhy("aw", "aw ", 0, { names: new Set(), myWords: mine("aywo") })).toBe("too short");
    });

    test("but a word that is already one of them is left exactly alone", () => {
        expect(skipWhy("aywo", "aywo ", 0, { names: new Set(), myWords: mine("aywo") }))
            .toBe("in my words");
        expect(fromMyWords("aywo", mine("aywo"))).toBe(null);
    });

    test("two of them a slip away is a guess, so nothing happens", () => {
        expect(fromMyWords("aywp", mine("aywo", "aywa"))).toBe(null);
        expect(fixFor("aywp", { ...dict, myWords: mine("aywo", "aywa") })).toBe(null);
        // And the three letter floor goes back up when they are tied.
        expect(skipWhy("ayw", "ayw ", 0, { names: new Set(), myWords: mine("aywo", "aywa") }))
            .toBe("too short");
    });

    test("and nothing further away than one slip is reached at all", () => {
        expect(fixFor("aywxx", { ...dict, myWords: mine("aywo") })).toBe(null);
        expect(fixFor("dshiled", { ...dict, myWords: mine("dshield") })).toBe("dshield");
        // Two letters wrong is two slips, however close it looks.
        expect(fixFor("dshxxld", { ...dict, myWords: mine("dshield") })).toBe(null);
    });

    test("A REAL WORD IS NEVER REWRITTEN INTO ONE OF THEM", () => {
        // Somebody adds "fro". Every "for" they type must stay "for".
        expect(fixFor("for", { ...dict, myWords: mine("fro") })).toBe(null);
        expect(fixFor("from", { ...dict, myWords: mine("form") })).toBe(null);
        expect(fixFor("work", { ...dict, myWords: mine("worc") })).toBe(null);
    });

    test("and nothing is written in before the dictionary can say that", () => {
        // No `known` to hand means no answer at all, not an answer from
        // the typo list instead: my words are asked first and the next
        // word finished gets another go.
        expect(fixFor("aywp", { myWords: mine("aywo") })).toBe(null);
        expect(fixFor("teh", { myWords: mine("teg") })).toBe(null);
        // With the dictionary there, their word beats the list.
        expect(fixFor("teh", { ...dict, myWords: mine("teg") })).toBe("teg");
        // And a word nobody has claimed still goes to the list as before.
        expect(fixFor("teh", { myWords: mine("aywo") })).toBe("the");
    });

    test("a word dChat will never write is not written, whoever added it", () => {
        expect(fixFor("stupdd", { ...dict, myWords: mine("stupid") })).toBe(null);
        expect(fixFor("damnn", { ...dict, myWords: mine("damn") })).toBe(null);
    });

    test("the fix wears the case of what was typed", () => {
        expect(fixFor("Aywp", { ...dict, myWords: mine("aywo") })).toBe("Aywo");
    });

    test("an empty list changes nothing anywhere", () => {
        expect(fromMyWords("aywp", new Set())).toBe(null);
        expect(fromMyWords("aywp", undefined)).toBe(null);
        expect(fixFor("teh", { ...dict, myWords: new Set() })).toBe("the");
    });
});
