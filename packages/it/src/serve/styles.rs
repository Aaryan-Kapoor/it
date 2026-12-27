//! A document's file apart from the words of its `<style>` elements. What it refuses is shown afresh,
//! which is always right, so it errs that way wherever it is not certain.

const READ_AS_WORDS: [&str; 9] = ["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"];

fn space(c: Option<&u8>) -> bool {
    matches!(c, Some(b' ' | b'\n' | b'\t' | 12))
}
/// Where a word is from a place on, whatever case it is written in.
fn find(s: &[u8], word: &[u8], from: usize) -> Option<usize> {
    (from <= s.len()).then(|| s[from..].windows(word.len()).position(|w| w.eq_ignore_ascii_case(word)).map(|i| i + from))?
}
/// The same for a tag of exactly that name, up to where a name ends.
fn find_tag(s: &[u8], word: &str, from: usize) -> Option<usize> {
    let mut at = from;
    while let Some(i) = find(s, word.as_bytes(), at) {
        if matches!(s.get(i + word.len()), Some(b'\t' | b'\n' | 12 | b' ' | b'/' | b'>')) {
            return Some(i);
        }
        at = i + 1;
    }
    None
}
/// Where a tag ends, from just past its name: the place after its `>`. A `>` inside an attribute in quotes ends nothing.
fn tag_end(s: &[u8], from: usize) -> Option<usize> {
    let mut i = from;
    loop {
        while space(s.get(i)) {
            i += 1;
        }
        match s.get(i)? {
            b'>' => return Some(i + 1),
            b'/' => {
                i += 1;
                continue;
            }
            _ => i += 1,
        }
        while i < s.len() && !space(s.get(i)) && !matches!(s[i], b'/' | b'>' | b'=') {
            i += 1;
        }
        while space(s.get(i)) {
            i += 1;
        }
        if s.get(i) != Some(&b'=') {
            continue;
        }
        i += 1;
        while space(s.get(i)) {
            i += 1;
        }
        match *s.get(i)? {
            q @ (b'"' | b'\'') => i += 2 + s[i + 1..].iter().position(|c| *c == q)?,
            _ => {
                while i < s.len() && !space(s.get(i)) && s[i] != b'>' {
                    i += 1;
                }
            }
        }
    }
}

pub fn apart_from_styles(html: &str) -> Option<(String, Vec<String>)> {
    let text = html.replace("\r\n", "\n").replace('\r', "\n");
    let s = text.as_bytes();
    if ["<plaintext", "<![CDATA[", "<frameset"].iter().any(|w| find(s, w.as_bytes(), 0).is_some()) {
        return None;
    }
    let strict = ["<svg", "<math", "<select"].iter().any(|w| find_tag(s, w, 0).is_some());
    let (mut styles, mut rest, mut kept, mut i) = (vec![], String::new(), 0, 0);
    while let Some(lt) = s[i..].iter().position(|c| *c == b'<').map(|n| n + i) {
        let next = s.get(lt + 1).copied().unwrap_or(0);
        let after = s.get(lt + 2).copied();
        if s[lt..].starts_with(b"<!--") {
            // Ended by the first `-->`. One that a browser would end in another way is not gone into
            let end = text[lt + 4..].find("-->")? + lt + 4;
            let words = &text[lt + 4..end];
            if words.starts_with('>') || words.starts_with("->") || words.contains("--!>") || words.contains("<!--") {
                return None;
            }
            i = end + 3;
        } else if next == b'!' || next == b'?' || (next == b'/' && !after.is_some_and(|c| c.is_ascii_alphabetic() || c == b'>')) {
            // A doctype, or what a browser takes for a comment: up to the first `>`
            i = s[lt..].iter().position(|c| *c == b'>')? + lt + 1;
        } else if next == b'/' && after == Some(b'>') {
            i = lt + 3;
        } else if next.is_ascii_alphabetic() || next == b'/' {
            let ending = next == b'/';
            let from = lt + if ending { 2 } else { 1 };
            let mut at = from;
            while at < s.len() && !space(s.get(at)) && !matches!(s[at], b'/' | b'>') {
                at += 1;
            }
            let name = text[from..at].to_ascii_lowercase();
            let end = tag_end(s, at)?;
            i = end;
            // A shadow root written into the file, whose styles a page's script cannot always reach, to tell them from a copy made of them
            if name == "template" && !ending && find(&s[at..end], b"shadowroot", 0).is_some() {
                return None;
            }
            if ending || !READ_AS_WORDS.contains(&name.as_str()) {
                continue;
            }
            // Written as closing itself, it holds nothing where it stands in a drawing, and what follows it is the page's words
            if s[end - 2] == b'/' {
                return None;
            }
            let found = find_tag(s, &format!("</{name}"), end);
            let words = &text[end..found.unwrap_or(s.len())];
            let begins_a_script = if name == "script" { words.contains("<!--") } else { find(words.as_bytes(), b"<script", 0).is_some() };
            if begins_a_script || (strict && (words.contains('<') || (name == "style" && words.contains('&')))) {
                return None;
            }
            // Not ended, it holds the rest of the file, which a browser may read otherwise than this does
            let found = found?;
            if name == "style" && !words.contains('<') {
                styles.push(words.to_string());
                rest.push_str(&text[kept..end]);
                kept = found;
            }
            i = found;
        } else {
            i = lt + 1;
        }
    }
    rest.push_str(&text[kept..]);
    Some((rest, styles))
}
