// ============================================================================
//  WHEN A TYPO MAY BE FIXED, AND WHEN IT MAY NOT.
//
//  Every rule in this file exists to stop a wrong fix rather than to catch
//  one more typo. A message in dChat can be about a patient, and a word
//  quietly rewritten in one of those is worse than a word left misspelt:
//  the red underline is visible and a silent rewrite is not.
//
//  So the bar is deliberately high. A word is only fixed when it is
//  unknown to BOTH dictionaries, when the suggestions come down to exactly
//  ONE candidate, and when that candidate is ONE small slip away from what
//  was typed. Anything less certain is left alone with the underline on
//  it, which is what the person asked for.
//
//  Nothing here touches the network, the DOM or React. It is all plain
//  functions on strings so that every rule can be tested on its own, and
//  the tests are the specification.
// ============================================================================

import { fromCommonTypos, isNeverOutput } from "./commonTypos";

// Four letters for the dictionary path. Below that a single slip reaches
// too many real words, and "fom" could as easily be "from", "for", "form"
// or "fob". A three letter word is only ever fixed when it is named in
// commonTypos.js, where there is one answer and no guessing: that is how
// "teh" and "adn" are reached without opening the door to the rest.
export const MIN_LENGTH = 4;
// Two letters, and ONLY for a word the list names. "ot", "fo" and "si"
// are typos with one answer each; the dictionary path would be guessing
// at that length and still needs four.
export const MIN_LENGTH_LISTED = 2;
// Three letters for a word the person added themselves. Pavithran,
// 31 December: "ayw" has to reach "aywo". It is safe at three where the
// dictionary path is not, because the only answers being considered are
// the handful of words this one person typed in by hand, and there is no
// crowd of real English words to pick wrongly from.
export const MIN_LENGTH_MY_WORDS = 3;

// The keys that finish a word. A fix happens on one of these and never
// while somebody is still in the middle of typing.
export const BOUNDARY = " \n\t,.;:!?";

export function isBoundary(ch) {
    return typeof ch === "string" && ch.length === 1 && BOUNDARY.includes(ch);
}

// A word is letters and the apostrophes inside them, so that "dont" can
// become "don't" and "O'Brien" is read as one word rather than two.
const WORD_CHAR = /[A-Za-z'\u2019]/;

// THE WORD THAT JUST ENDED. `end` is the position of the boundary key, so
// the word is whatever runs back from there. Returns null when there is no
// word, when the boundary follows another boundary, or when what runs back
// is only apostrophes.
export function wordEndingAt(text, end) {
    let start = end;
    while (start > 0 && WORD_CHAR.test(text[start - 1])) start -= 1;
    const word = text.slice(start, end);
    if (!word || !/[A-Za-z]/.test(word)) return null;
    return { word, start, end };
}

// DOES THIS WORD OPEN A SENTENCE? Used for the one capital we accept: a
// first letter that is capital because it begins the message or follows a
// full stop, a question mark or an exclamation mark. A capital anywhere
// else is somebody's name until proved otherwise.
export function startsSentence(text, start) {
    let i = start - 1;
    while (i >= 0 && " \t\n\r".includes(text[i])) i -= 1;
    if (i < 0) return true;
    return ".!?".includes(text[i]);
}

// Backticks come in pairs. An odd number before this point means the
// caret is inside a code span, where "recieve" may well be a variable
// somebody has to spell exactly as it is.
export function insideCode(text, start) {
    let count = 0;
    for (let i = 0; i < start; i += 1) if (text[i] === "`") count += 1;
    return count % 2 === 1;
}

// WHY THIS WORD IS BEING LEFT ALONE, in words, or null when it may be
// considered. The reason is returned rather than a bare false because the
// tests read better for it and because a future chip could show it.
export function skipWhy(word, text, start, { names, myWords } = {}) {
    if (!word) return "too short";
    // THE LIST BUYS A SHORTER WORD AND NOTHING ELSE. Every other rule
    // below still applies to it: a word in My words, a name dChat knows,
    // a capital in the middle of a sentence and code are all left alone
    // whether or not the list has heard of them.
    const listed = Boolean(fromCommonTypos(word));
    // THE SHORTEST FLOOR THAT APPLIES WINS. The list reaches two letters,
    // a word of the person's own reaches three, and everything else still
    // needs four.
    let floor = MIN_LENGTH;
    if (fromMyWords(word, myWords)) floor = MIN_LENGTH_MY_WORDS;
    if (listed) floor = MIN_LENGTH_LISTED;
    if (word.length < floor) return "too short";

    // Numbers, links, emails, file names, mentions and channels. One pass:
    // if it is not purely letters and inner apostrophes, it is not prose.
    if (/[0-9]/.test(word)) return "has a number in it";
    if (/[^A-Za-z'\u2019]/.test(word)) return "not a plain word";

    const before = text[start - 1];
    if (before === "@" || before === "#" || before === "/" || before === ".") {
        return "part of a mention, a link or an address";
    }

    if (insideCode(text, start)) return "inside code";

    const letters = word.replace(/['\u2019]/g, "");

    // ALL CAPS IS AN ACRONYM, always left alone: NHS, GP, ICU, DZIND.
    if (letters === letters.toUpperCase()) return "all capitals";

    // A capital anywhere but the first letter is somebody's name or a
    // brand: McBride, iPhone, dChat.
    if (/[A-Z]/.test(letters.slice(1))) return "a capital inside the word";

    // A CAPITAL FIRST LETTER IS A NAME, UNLESS IT OPENS A SENTENCE.
    // Pavithran, 30 December: "Teh" at the start of a message is a typo
    // like any other, and so is one after a full stop. Anywhere else a
    // capital is how people write names, and a name is not misspelt.
    if (/[A-Z]/.test(letters[0]) && !startsSentence(text, start)) {
        return "a capital in the middle of a sentence";
    }

    const plain = letters.toLowerCase();
    if (myWords && myWords.has(plain)) return "in my words";
    if (names && names.has(plain)) return "a name dChat knows";

    return null;
}

// ONE SLIP APART: a letter wrong, one missing, one extra, or two swapped.
// Case is ignored, because the fix is written back in the case of the
// word it replaces.
export function oneEditApart(a, b) {
    const x = String(a).toLowerCase();
    const y = String(b).toLowerCase();
    if (x === y) return false;
    if (Math.abs(x.length - y.length) > 1) return false;

    // Two letters swapped: the commonest typo of all, and one edit here
    // even though it is two under plain Levenshtein.
    if (x.length === y.length) {
        const diff = [];
        for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) diff.push(i);
        if (diff.length === 1) return true;
        if (diff.length === 2 && diff[1] === diff[0] + 1) {
            return x[diff[0]] === y[diff[1]] && x[diff[1]] === y[diff[0]];
        }
        return false;
    }

    // One longer than the other: the long one must be the short one with
    // a single letter put in.
    const short = x.length < y.length ? x : y;
    const long = x.length < y.length ? y : x;
    let i = 0;
    while (i < short.length && short[i] === long[i]) i += 1;
    return short.slice(i) === long.slice(i + 1);
}

// ONE OF MY WORDS, MISTYPED. Pavithran, 31 December: the words somebody
// adds are the words they type most and get wrong most, and up to now the
// list only ever stopped a fix. It is a target too.
//
// The same one-candidate bar as everywhere else: if the typed word is a
// single slip from exactly ONE of the words on the list, that word is the
// answer. Two of them a slip away is a guess, and a guess is what the red
// underline is for. A word that IS on the list is nought slips away and so
// is never a candidate for itself: skipWhy has already left it alone.
export function fromMyWords(word, myWords) {
    if (!word || !myWords || typeof myWords.forEach !== "function") return null;
    const near = [];
    myWords.forEach((mine) => {
        if (typeof mine !== "string" || !mine) return;
        if (near.length > 1) return;
        if (oneEditApart(word, mine)) near.push(mine);
    });
    if (near.length !== 1) return null;
    return near[0];
}

// THE ONE CANDIDATE RULE. Everything the dictionaries suggest is thrown
// away except the slips, and what is left must be a single word, counted
// without regard to case. Two candidates mean the typo is ambiguous and
// the underline is the honest answer.
// HOW FAR AHEAD ONE WORD HAS TO BE. Pavithran, 30 December: ten times
// more common, and not a hair less. Below that the two words are close
// enough that picking one is a guess, and a guess is what the red
// underline is for.
export const TIMES_AHEAD = 10;

export function pickFix(word, suggestions, rank) {
    // A LOWER CASE WORD DID NOT MEAN SOMEBODY'S NAME. This is the single
    // change that made the feature useful: "switc" was being left alone
    // because the dictionary offers "Switz" beside "switch", "emial"
    // because of "Emil", "clinet" because of "Cline" and "Clint". Nobody
    // typing in lower case meant a surname or a place, so those are not
    // candidates and the real word stands alone.
    const typedLower = word === word.toLowerCase();

    const near = [];
    const seen = new Set();
    for (const s of suggestions || []) {
        if (typeof s !== "string" || !s) continue;
        // A suggestion with a space or a full stop in it is the dictionary
        // splitting the word in two, which is a rewrite and not a fix.
        if (/[^A-Za-z'\u2019]/.test(s)) continue;
        if (typedLower && s[0] !== s[0].toLowerCase()) continue;
        if (!oneEditApart(word, s)) continue;
        // NEVER A SWEAR WORD, AND NEVER A STAND-IN FOR ONE EITHER. If a
        // blocked word is this close to what was typed, the person may
        // well have meant it, and putting a different word in its place
        // would change what they said rather than tidy it. So the whole
        // fix is abandoned: "stupd" keeps its underline instead of
        // quietly becoming "stud".
        if (isNeverOutput(s)) return null;
        const key = s.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        near.push(s);
    }
    if (near.length === 1) return matchCase(word, near[0]);
    if (near.length === 0 || typeof rank !== "function") return null;

    // TWO OR MORE ANSWERS, SO ASK WHICH ONE PEOPLE ACTUALLY WRITE.
    // "wiht" is one slip from with, wit, wilt, whit, wist and wight.
    // Five of those are words almost nobody types and one is the
    // thirteenth commonest word in English, so there is no real
    // ambiguity here, only a dictionary being even handed.
    //
    // The bar stays high: the winner must be TIMES_AHEAD clear of the
    // runner up. "foward" sits between "forward" and "toward", which are
    // neighbours in the list, so it keeps its underline.
    const byRank = [...near].sort((a, b) => rank(a) - rank(b));
    const best = rank(byRank[0]);
    const next = rank(byRank[1]);
    if (best <= 0 || next < best * TIMES_AHEAD) return null;
    return matchCase(word, byRank[0]);
}

// THE ONE WAY IN, used by the box itself. Three places are asked, in this
// order: the person's own words, then the list of typos we know by name,
// then the dictionary. Every answer passes the never-output guard on the
// way out.
export function fixFor(word, { known, suggest, rank, myWords } = {}) {
    // MY WORDS COME FIRST. Pavithran, 31 December. A word somebody took
    // the trouble to add beats anything we or a dictionary would have
    // guessed, so it is asked before the list and before the suggestions.
    const mine = fromMyWords(word, myWords);
    if (mine) {
        // WITH ONE GUARD, AND IT IS NOT OPTIONAL: we only rewrite a word
        // that is not a real word. Somebody who adds "fro" must not find
        // every "for" they type turned into it. Only the dictionary knows
        // which is which, so when it is not loaded yet we answer nothing
        // at all rather than hand the word on to the list. First means
        // first, and the next keystroke gets another go a moment later.
        if (!known) return null;
        if (known(word)) return null;
        if (word.length < MIN_LENGTH_MY_WORDS) return null;
        return isNeverOutput(mine) ? null : matchCase(word, mine);
    }

    const listed = fromCommonTypos(word);
    if (listed) return matchCase(word, listed);

    if (!known || !suggest) return null;
    if (word.length < MIN_LENGTH) return null;
    if (known(word)) return null;

    const fix = pickFix(word, suggest(word), rank);
    if (!fix || isNeverOutput(fix)) return null;
    return fix;
}

// The fix wears the case of the word it replaces, so a sentence that
// opened with "Teh" opens with "The" and not with "the".
export function matchCase(word, fix) {
    if (!word || !fix) return fix;
    if (/[A-Z]/.test(word[0])) return fix[0].toUpperCase() + fix.slice(1);
    return fix;
}
