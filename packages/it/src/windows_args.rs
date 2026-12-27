//! A Windows command line: how it is split into words, and JSON read back from it where a shell
//! spoilt that (`windows-args.ts`).
//!
//! Windows PowerShell 5.1, and PowerShell 7 before 7.3, puts an argument on a program's line as it is,
//! without writing its double quotes so that the program keeps them. `it patch board '{"note":"two
//! words"}'` reaches the line whole and is read from it as `{note:two words}`. So a word that begins as
//! JSON does and is none is taken from the line itself, where what stands there can only be the
//! one argument the shell spoilt.

use crate::args::quotes_taken_out;
use crate::carried::{SWITCHES, VALUED};
use crate::js;

const QUOTE: u16 = b'"' as u16;
const BACKSLASH: u16 = b'\\' as u16;
fn space(c: u16) -> bool {
    c == b' ' as u16 || c == b'\t' as u16
}

/// Where the program's own name ends on the line: after its closing quote where it begins with
/// one, else at the next space. Spaces before the name are passed over.
pub fn name_end(line: &[u16]) -> usize {
    let start = line.iter().position(|c| !space(*c)).unwrap_or(line.len());
    match line.get(start) {
        None => line.len(),
        Some(&QUOTE) => line[start + 1..].iter().position(|c| *c == QUOTE).map_or(line.len(), |n| start + n + 2),
        Some(_) => line[start..].iter().position(|c| space(*c)).map_or(line.len(), |n| start + n),
    }
}

/// One word, and where it is on the line: from its first character, a quote included, to just after its last.
struct Word {
    said: String,
    start: usize,
    end: usize,
}
/// The words after the program's name, by the rules of the C runtime, as the full program has them.
fn split(line: &[u16]) -> Vec<Word> {
    let mut words = Vec::new();
    let mut i = name_end(line);
    loop {
        while i < line.len() && space(line[i]) {
            i += 1;
        }
        if i >= line.len() {
            return words;
        }
        let (start, mut word, mut quoted) = (i, Vec::new(), false);
        while i < line.len() && (quoted || !space(line[i])) {
            let from = i;
            while line.get(i) == Some(&BACKSLASH) {
                i += 1;
            }
            let (slashes, at_quote) = (i - from, line.get(i) == Some(&QUOTE));
            word.resize(word.len() + if at_quote { slashes / 2 } else { slashes }, BACKSLASH);
            if at_quote {
                // Behind an odd backslash it is a quote of the word's own, and so is one of two inside quotes
                if slashes % 2 == 1 {
                    word.push(QUOTE);
                } else if quoted && line.get(i + 1) == Some(&QUOTE) {
                    word.push(QUOTE);
                    i += 1;
                } else {
                    quoted = !quoted;
                }
                i += 1;
            } else if slashes == 0 {
                word.push(line[i]);
                i += 1;
            }
        }
        words.push(Word { said: String::from_utf16_lossy(&word), start, end: i });
    }
}
/// The words after the program's name.
pub fn words(line: &[u16]) -> Vec<String> {
    split(line).into_iter().map(|w| w.said).collect()
}

/// Whether a word may be JSON a shell spoilt: it begins as an object or a list does, and is not JSON as it is.
fn spoilt(word: &str) -> bool {
    word.starts_with(['{', '[']) && js::parse(word.as_bytes()).is_err()
}
/// Just after the bracket that closes the JSON at the start of some text, where one does. Inside a
/// string a backslash takes the next character with it and only a quote ends it.
fn json_end(line: &[u16]) -> Option<usize> {
    let (mut depth, mut inside, mut i) = (0, false, 0);
    while i < line.len() {
        match char::from_u32(line[i] as u32).unwrap_or(' ') {
            '\\' if inside => i += 1,
            '"' => inside = !inside,
            '{' | '[' if !inside => depth += 1,
            '}' | ']' if !inside => {
                depth -= 1;
                if depth == 0 {
                    return Some(i + 1);
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}
/// What PowerShell puts on the line for an argument: in quotes of its own where it has a space that
/// its count of double quotes puts outside them, and as it is otherwise. Windows PowerShell 5.1
/// counts `every` double quote; PowerShell 7 in its older way none just after a backslash.
fn rendered(arg: &[u16], every: bool) -> Vec<u16> {
    let (mut quotes, mut behind, mut spaced) = (0, false, arg.is_empty());
    for c in arg {
        if *c == QUOTE && (every || !behind) {
            quotes += 1;
        } else if char::from_u32(*c as u32).is_some_and(js::space) && quotes % 2 == 0 {
            spaced = true;
        }
        behind = *c == BACKSLASH;
    }
    if spaced { [&[QUOTE], arg, &[QUOTE]].concat() } else { arg.to_vec() }
}
/// Whether a stretch of the line could be what PowerShell put there for one argument.
fn one_argument(stretch: &[u16]) -> bool {
    let within = |every| matches!(stretch, [QUOTE, inner @ .., QUOTE] if rendered(inner, every) == stretch);
    [true, false].into_iter().any(|every| rendered(stretch, every) == stretch || within(every))
}

/// Where a command takes JSON, by the place of the word among those it was given, and the last word
/// it reads there: a patch, the value of `--state`, and that of `it set` where it would refuse the
/// value as given. Each only where nothing the command reads as a word of its own comes after it.
fn places(given: &[String]) -> Vec<(usize, usize)> {
    let (mut words, mut state, mut k) = (Vec::new(), None, 1);
    while k < given.len() {
        let word = &given[k];
        if word == "--" {
            words.extend(k + 1..given.len());
            break;
        }
        match word.strip_prefix("--") {
            None => words.push(k),
            Some(switch) => {
                let (name, value) = switch.split_once('=').map_or((switch, None), |(name, value)| (name, Some(value)));
                // One that is not known, or is left without its value, stops the command anyway
                if SWITCHES.contains(&name) || value.is_some() && VALUED.contains(&name) {
                    // Only the last --state is read
                    state = state.filter(|_| name != "state");
                } else if VALUED.contains(&name) && given.get(k + 1).is_some_and(|v| !v.starts_with("--") || v == "--") {
                    k += 1;
                    state = if name == "state" { Some(k) } else { state };
                } else {
                    return Vec::new();
                }
            }
        }
        k += 1;
    }
    let mut places: Vec<_> = state.map(|at| (at, at)).into_iter().collect();
    let spoilt_value = || quotes_taken_out(&words.iter().skip(2).map(|k| given[*k].as_str()).collect::<Vec<_>>().join(" "));
    let json = match given[0].as_str() {
        "patch" => words.get(1),
        "set" => words.get(2).filter(|_| spoilt_value()),
        _ => None,
    };
    places.extend(json.zip(words.last()).map(|(from, to)| (*from, *to)));
    places
}

/// The words of a line with each JSON value the shell spoilt taken whole from it, or nothing where
/// none is. A value is taken only where the line can be read in no other way than as that one
/// argument: it begins and ends where words do, or just inside the quotes PowerShell put round
/// it; it is exactly what PowerShell puts there for it; no longer stretch could be one argument; none
/// of the words it stands for reads as a switch; and it is JSON.
fn whole_json(line: &[u16]) -> Option<Vec<String>> {
    let all = split(line);
    let given: Vec<String> = all.iter().map(|w| w.said.clone()).collect();
    if !given.iter().any(|w| spoilt(w)) {
        return None;
    }
    let places = places(&given);
    let (mut out, mut taken, mut k) = (Vec::new(), false, 0);
    while k < all.len() {
        let at = all[k].start;
        let wrapped = (line[at] == QUOTE) as usize;
        let value = || {
            let (_, reach) = places.iter().find(|(from, _)| *from == k)?;
            let long = json_end(&line[at + wrapped..]).filter(|_| spoilt(&given[k]) && b"{[".iter().any(|b| *b as u16 == line[at + wrapped]))?;
            let (json, stop) = (&line[at + wrapped..][..long], at + long + 2 * wrapped);
            let last = all.iter().rposition(|w| w.start < stop)?;
            let fits = all[last].end == stop
                && last >= *reach
                && [true, false].into_iter().any(|every| rendered(json, every) == line[at..stop])
                && given[k + 1..=last].iter().all(|w| !w.starts_with('-'))
                && all[last + 1..].iter().all(|w| !one_argument(&line[at..w.end]));
            let json = String::from_utf16(json).ok().filter(|_| fits)?;
            js::parse(json.as_bytes()).is_ok().then_some((json, last))
        };
        if let Some((json, last)) = value() {
            out.push(json);
            (taken, k) = (true, last + 1);
        } else {
            out.push(given[k].clone());
            k += 1;
        }
    }
    taken.then_some(out)
}
/// The words this command was given, with what a shell spoilt of them made whole.
pub fn recovered(line: Option<&[u16]>) -> Option<Vec<String>> {
    whole_json(line?)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn wide(line: &str) -> Vec<u16> {
        line.encode_utf16().collect()
    }
    #[test]
    fn a_line_is_split_as_a_program_in_c_splits_it() {
        for (line, said) in [
            (r#""C:\a b\it.exe" patch board "{\"a\":\"b c\"}""#, &["patch", "board", r#"{"a":"b c"}"#][..]),
            (r#"it say b "" x\\y "a\\" "#, &["say", "b", "", r"x\\y", r"a\"]),
            (r#"it say "a "" b" c \\\"d\"#, &["say", r#"a " b"#, "c", r#"\"d\"#]),
            ("\"it\"say x", &["say", "x"]),
            ("it", &[]),
        ] {
            assert_eq!(words(&wide(line)), said, "{line}");
        }
    }
    #[test]
    fn the_name_ends_where_the_words_begin() {
        let end = |s: &str| name_end(&wide(s));
        assert_eq!(end("\"C:\\a b\\it.exe\"  x"), 15);
        assert_eq!(end("it.exe\tx"), 6);
        assert_eq!(end("\"it"), 3);
    }
    #[test]
    fn json_a_shell_spoilt_is_read_from_the_line() {
        let whole = |line: &str| whole_json(&wide(line));
        for (line, said) in [
            (r#"it patch b {"note":"two words"}"#, &["patch", "b", r#"{"note":"two words"}"#][..]),
            (r#"it patch b "{"a": 1, "b": "x"}" --replace"#, &["patch", "b", r#"{"a": 1, "b": "x"}"#, "--replace"]),
            (r#"it set b k ["a","b c"]"#, &["set", "b", "k", r#"["a","b c"]"#]),
            (r#"it create T --state {"a":"b"} --file x"#, &["create", "T", "--state", r#"{"a":"b"}"#, "--file", "x"]),
        ] {
            assert_eq!(whole(line).unwrap(), said, "{line}");
        }
        // Two arguments that read on the line as the one they are taken for
        assert_eq!(whole(r#"it patch b "{"x":"a b"}""#), None);
        // Whole as it was given, no JSON on the line either, a place that takes none, or more words after it
        for line in [
            r#"it patch b "{\"a\":1}""#,
            "it patch b {a:1}",
            r#"it say b {"a":"b"}"#,
            r#"it patch b {"a":"b"} c"#,
            r#"it patch b --file ["1"]"#,
            r#"it set b ["a"] 42"#,
            r#"it patch b {"x":"\\"} --replace"#,
            r#"it patch b "{"x":" --replace "}""#,
        ] {
            assert_eq!(whole(line), None, "{line}");
        }
    }
}
