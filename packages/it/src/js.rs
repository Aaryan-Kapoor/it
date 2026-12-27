//! JSON as JavaScript reads and writes it, byte for byte.
//!
//! What the full program sends and prints has been through `JSON.parse` and `JSON.stringify`, so
//! this holds a value the way those two do, and `tests/json.mjs` compares the two on many thousands
//! of values against both Node and Bun. Where JavaScript changes what it was given, so does this:
//!
//! - a number is a double, written in the fewest digits that read back as the same double, with
//!   JavaScript's own rules for when an exponent is used; `-0` is written `0`, and one too large
//!   for a double `null`;
//! - keys that are array indexes (`0` to `4294967294`, written plainly) come first, in order of
//!   number, and the others after them as they were given;
//! - of a key given twice the last value is kept, in the place of the first;
//! - half of a surrogate pair is kept, and written as its escape.
//!
//! Text is therefore bytes and no `String`: it is UTF-8 in which half a surrogate pair may stand by
//! itself, as three bytes (WTF-8), which a `String` cannot hold.

/// Text as JavaScript holds it.
pub type Text = Vec<u8>;

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Text(Text),
    List(Vec<Value>),
    Object(Vec<(Text, Value)>),
}

/// Deeper than anything It holds: each step takes some of the stack, of which there is only so much, and least for the first thread of a program on Windows, which has one megabyte.
const DEEPEST: u32 = 2000;
/// Deeper than anything that is sent to the door or that It writes itself. A stranger's words are read by a thread with little stack, and where that runs out the whole program ends.
const SENT: u32 = 64;

/// Why text was not read: it is no JSON.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NotJson;

impl Value {
    /// `value[key]`, where the value is an object that has the key itself.
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Object(entries) => entries.iter().find(|(k, _)| k == key.as_bytes()).map(|(_, v)| v),
            _ => None,
        }
    }
    /// The key's value where it is there and is not null: what `value.key ?? other` looks at.
    pub fn given(&self, key: &str) -> Option<&Value> {
        self.get(key).filter(|v| **v != Value::Null)
    }
    pub fn text(&self) -> Option<&[u8]> {
        match self {
            Value::Text(t) => Some(t),
            _ => None,
        }
    }
    /// Text that is whole characters.
    pub fn str(&self) -> Option<&str> {
        self.text().and_then(|t| std::str::from_utf8(t).ok())
    }
    pub fn number(&self) -> Option<f64> {
        match self {
            Value::Number(n) => Some(*n),
            _ => None,
        }
    }
    pub fn list(&self) -> Option<&[Value]> {
        match self {
            Value::List(l) => Some(l),
            _ => None,
        }
    }
    /// Whether `if (value)` holds.
    pub fn truthy(&self) -> bool {
        match self {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Number(n) => *n != 0.0 && !n.is_nan(),
            Value::Text(t) => !t.is_empty(),
            _ => true,
        }
    }
    /// `JSON.stringify(value)`.
    pub fn json(&self) -> Text {
        let mut out = Vec::new();
        write(self, None, 0, &mut out);
        out
    }
    /// `JSON.stringify(value, null, 2)`.
    pub fn pretty(&self) -> Text {
        self.indented(2)
    }
    /// `JSON.stringify(value, null, by)`.
    pub fn indented(&self, by: usize) -> Text {
        let mut out = Vec::new();
        write(self, Some(by), 0, &mut out);
        out
    }
    /// The entries of an object, or none.
    pub fn entries(&self) -> &[(Text, Value)] {
        match self {
            Value::Object(entries) => entries,
            _ => &[],
        }
    }
}

pub fn text(s: impl AsRef<[u8]>) -> Value {
    Value::Text(s.as_ref().to_vec())
}
/// An object written out in the program, whose keys are in the order they are to have.
pub fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Object(entries.into_iter().map(|(k, v)| (k.as_bytes().to_vec(), v)).collect())
}

/// An object that is put together a key at a time.
#[derive(Default)]
pub struct Making(Vec<(Text, Value)>);
impl Making {
    pub fn new() -> Making {
        Making(Vec::new())
    }
    /// A key given again keeps its place, as it does in JavaScript.
    pub fn put(&mut self, key: &str, value: Value) {
        match self.0.iter_mut().find(|(k, _)| k == key.as_bytes()) {
            Some((_, v)) => *v = value,
            None => self.0.push((key.as_bytes().to_vec(), value)),
        }
    }
    /// Everything that is in another value: an object's keys, and what JavaScript spreads a list as.
    pub fn all(&mut self, value: &Value) {
        value.entries().iter().for_each(|(k, v)| match self.0.iter_mut().find(|(own, _)| own == k) {
            Some((_, own)) => *own = v.clone(),
            None => self.0.push((k.clone(), v.clone())),
        });
        value.list().unwrap_or_default().iter().enumerate().for_each(|(i, v)| self.put(&i.to_string(), v.clone()));
    }
    /// What is not there at all is left out, as `undefined` is.
    pub fn maybe(&mut self, key: &str, value: Option<&Value>) {
        if let Some(value) = value {
            self.put(key, value.clone());
        }
    }
    pub fn done(self) -> Value {
        Value::Object(ordered(self.0))
    }
}

// ---------- reading ----------

/// `JSON.parse(text)`.
pub fn parse(text: &[u8]) -> Result<Value, NotJson> {
    read(text, DEEPEST)
}
/// The same of what somebody unknown may have written.
pub fn sent(text: &[u8]) -> Result<Value, NotJson> {
    read(text, if crate::serve::small::stops!("what a stranger sends is read only so deep", true) { SENT } else { DEEPEST })
}
fn read(text: &[u8], deepest: u32) -> Result<Value, NotJson> {
    let mut r = Reader { text, at: 0, deepest };
    let value = r.value(0)?;
    r.space();
    if r.at == text.len() { Ok(value) } else { Err(NotJson) }
}

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
    deepest: u32,
}

impl Reader<'_> {
    fn peek(&self) -> Option<u8> {
        self.text.get(self.at).copied()
    }
    /// JSON knows four characters of space and no others.
    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }
    fn take(&mut self, c: u8) -> bool {
        let there = self.peek() == Some(c);
        if there {
            self.at += 1;
        }
        there
    }
    fn word(&mut self, word: &str, value: Value) -> Result<Value, NotJson> {
        if self.text[self.at..].starts_with(word.as_bytes()) {
            self.at += word.len();
            Ok(value)
        } else {
            Err(NotJson)
        }
    }
    fn value(&mut self, depth: u32) -> Result<Value, NotJson> {
        if depth > self.deepest {
            return Err(NotJson);
        }
        self.space();
        match self.peek().ok_or(NotJson)? {
            b'{' => self.object(depth),
            b'[' => {
                self.at += 1;
                let mut list = Vec::new();
                self.space();
                if self.take(b']') {
                    return Ok(Value::List(list));
                }
                loop {
                    list.push(self.value(depth + 1)?);
                    self.space();
                    if self.take(b']') {
                        return Ok(Value::List(list));
                    }
                    if !self.take(b',') {
                        return Err(NotJson);
                    }
                }
            }
            b'"' => Ok(Value::Text(self.text()?)),
            b't' => self.word("true", Value::Bool(true)),
            b'f' => self.word("false", Value::Bool(false)),
            b'n' => self.word("null", Value::Null),
            _ => self.number(),
        }
    }
    fn object(&mut self, depth: u32) -> Result<Value, NotJson> {
        self.at += 1;
        let mut entries: Vec<(Text, Value)> = Vec::new();
        self.space();
        if self.take(b'}') {
            return Ok(Value::Object(entries));
        }
        loop {
            self.space();
            if self.peek() != Some(b'"') {
                return Err(NotJson);
            }
            let key = self.text()?;
            self.space();
            if !self.take(b':') {
                return Err(NotJson);
            }
            entries.push((key, self.value(depth + 1)?));
            self.space();
            if self.take(b'}') {
                return Ok(Value::Object(ordered(entries)));
            }
            if !self.take(b',') {
                return Err(NotJson);
            }
        }
    }
    fn text(&mut self) -> Result<Text, NotJson> {
        self.at += 1;
        let mut out = Vec::new();
        loop {
            let from = self.at;
            while matches!(self.peek(), Some(c) if c != b'"' && c != b'\\' && c >= 0x20) {
                self.at += 1;
            }
            let mut run = &self.text[from..self.at];
            // Half a pair that stands as it is may complete one that was written as an escape
            if let [0xED, b @ 0xB0..=0xBF, c, rest @ ..] = run {
                push_unit(&mut out, 0xD000 | (*b as u16 & 0x3F) << 6 | *c as u16 & 0x3F);
                run = rest;
            }
            out.extend_from_slice(run);
            match self.peek().ok_or(NotJson)? {
                b'"' => {
                    self.at += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.at += 1;
                    let c = self.peek().ok_or(NotJson)?;
                    self.at += 1;
                    match c {
                        b'"' | b'\\' | b'/' => out.push(c),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'n' => out.push(10),
                        b'r' => out.push(13),
                        b't' => out.push(9),
                        b'u' => {
                            let unit = self.unit()?;
                            push_unit(&mut out, unit);
                        }
                        _ => return Err(NotJson),
                    }
                }
                // A character below the space has to be written as an escape
                _ => return Err(NotJson),
            }
        }
    }
    fn unit(&mut self) -> Result<u16, NotJson> {
        let digits = self.text.get(self.at..self.at + 4).ok_or(NotJson)?;
        let mut unit = 0;
        for d in digits {
            unit = unit << 4 | (*d as char).to_digit(16).ok_or(NotJson)? as u16;
        }
        self.at += 4;
        Ok(unit)
    }
    fn number(&mut self) -> Result<Value, NotJson> {
        let from = self.at;
        self.take(b'-');
        if !self.take(b'0') && self.digits() == 0 {
            return Err(NotJson);
        }
        if self.take(b'.') && self.digits() == 0 {
            return Err(NotJson);
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            if !self.take(b'+') {
                self.take(b'-');
            }
            if self.digits() == 0 {
                return Err(NotJson);
            }
        }
        // Only the characters of a number are in it, and both languages read it to the nearest double
        let said = std::str::from_utf8(&self.text[from..self.at]).map_err(|_| NotJson)?;
        said.parse().map(Value::Number).map_err(|_| NotJson)
    }
    fn digits(&mut self) -> usize {
        let from = self.at;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.at += 1;
        }
        self.at - from
    }
}

/// Adds one unit of UTF-16. The second half of a pair is put together with the first before it.
pub fn push_unit(out: &mut Text, unit: u16) {
    if (0xDC00..0xE000).contains(&unit)
        && out.len() >= 3
        && let [0xED, b @ 0xA0..=0xAF, c] = out[out.len() - 3..]
    {
        let high = (b as u32 & 0x0F) << 6 | (c as u32 & 0x3F);
        let whole = 0x10000 + (high << 10) + (unit as u32 - 0xDC00);
        out.truncate(out.len() - 3);
        let mut four = [0; 4];
        if let Some(c) = char::from_u32(whole) {
            out.extend_from_slice(c.encode_utf8(&mut four).as_bytes());
        }
        return;
    }
    match char::from_u32(unit as u32) {
        Some(c) => out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes()),
        None => out.extend_from_slice(&[0xED, 0x80 | (unit >> 6 & 0x3F) as u8, 0x80 | (unit & 0x3F) as u8]),
    }
}

/// The number a key is, where it is an array index as JavaScript writes one.
fn index(key: &[u8]) -> Option<u32> {
    if key.is_empty() || key.len() > 10 || (key[0] == b'0' && key.len() > 1) || !key.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let n = key.iter().fold(0u64, |n, d| n * 10 + (d - b'0') as u64);
    (n < u32::MAX as u64).then_some(n as u32)
}

/// The entries of an object as JavaScript keeps them.
pub fn ordered(mut entries: Vec<(Text, Value)>) -> Vec<(Text, Value)> {
    if entries.len() > 1 {
        // The places of the entries in order of their keys, where the same key twice stands side by side
        let mut places: Vec<usize> = (0..entries.len()).collect();
        places.sort_by(|a, b| entries[*a].0.cmp(&entries[*b].0).then(a.cmp(b)));
        let mut dropped = Vec::new();
        let mut from = 0;
        for i in 1..=places.len() {
            if i < places.len() && entries[places[i]].0 == entries[places[from]].0 {
                continue;
            }
            if i - from > 1 {
                entries.swap_values(places[from], places[i - 1]);
                dropped.extend_from_slice(&places[from + 1..i]);
            }
            from = i;
        }
        if !dropped.is_empty() {
            dropped.sort_unstable();
            for at in dropped.iter().rev() {
                entries.remove(*at);
            }
        }
    }
    if entries.iter().any(|(k, _)| index(k).is_some()) {
        // A stable sort: the other keys all count as one past the last index, and stay as they were
        entries.sort_by_key(|(k, _)| index(k).map_or(u64::MAX, |n| n as u64));
    }
    entries
}
trait Swap {
    fn swap_values(&mut self, a: usize, b: usize);
}
impl Swap for Vec<(Text, Value)> {
    fn swap_values(&mut self, a: usize, b: usize) {
        let taken = std::mem::replace(&mut self[b].1, Value::Null);
        self[a].1 = taken;
    }
}

// ---------- writing ----------

fn write(value: &Value, indent: Option<usize>, depth: usize, out: &mut Text) {
    let line = |depth: usize, out: &mut Text| {
        if let Some(n) = indent {
            out.push(b'\n');
            out.resize(out.len() + n * depth, b' ');
        }
    };
    match value {
        Value::Null => out.extend_from_slice(b"null"),
        Value::Bool(true) => out.extend_from_slice(b"true"),
        Value::Bool(false) => out.extend_from_slice(b"false"),
        Value::Number(n) => write_number(*n, out),
        Value::Text(t) => write_text(t, out),
        Value::List(list) => {
            out.push(b'[');
            for (i, v) in list.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                line(depth + 1, out);
                write(v, indent, depth + 1, out);
            }
            if !list.is_empty() {
                line(depth, out);
            }
            out.push(b']');
        }
        Value::Object(entries) => {
            out.push(b'{');
            for (i, (k, v)) in entries.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                line(depth + 1, out);
                write_text(k, out);
                out.push(b':');
                if indent.is_some() {
                    out.push(b' ');
                }
                write(v, indent, depth + 1, out);
            }
            if !entries.is_empty() {
                line(depth, out);
            }
            out.push(b'}');
        }
    }
}

/// What JavaScript takes for a space (`\\s`, `trim`): Unicode's, with the mark of byte order and without the next-line character.
pub fn space(c: char) -> bool {
    c == '\u{feff}' || c.is_whitespace() && c != '\u{85}'
}

const HEX: &[u8; 16] = b"0123456789abcdef";

pub fn write_text(text: &[u8], out: &mut Text) {
    out.push(b'"');
    let mut from = 0;
    let mut i = 0;
    while i < text.len() {
        let c = text[i];
        let escape: Option<&[u8]> = match c {
            b'"' => Some(b"\\\""),
            b'\\' => Some(b"\\\\"),
            8 => Some(b"\\b"),
            9 => Some(b"\\t"),
            10 => Some(b"\\n"),
            12 => Some(b"\\f"),
            13 => Some(b"\\r"),
            _ => None,
        };
        // Three bytes that begin so are half a surrogate pair, which is no character
        let half = c == 0xED && text.get(i + 1).is_some_and(|b| *b >= 0xA0);
        if escape.is_none() && c >= 0x20 && !half {
            i += 1;
            continue;
        }
        out.extend_from_slice(&text[from..i]);
        if let Some(e) = escape {
            out.extend_from_slice(e);
            i += 1;
        } else {
            let (unit, bytes) = if half { (0xD000 | (text[i + 1] as u16 & 0x3F) << 6 | text[i + 2] as u16 & 0x3F, 3) } else { (c as u16, 1) };
            out.extend_from_slice(b"\\u");
            for shift in [12, 8, 4, 0] {
                out.push(HEX[(unit >> shift & 15) as usize]);
            }
            i += bytes;
        }
        from = i;
    }
    out.extend_from_slice(&text[from..]);
    out.push(b'"');
}

/// The fewest digits that read back as the same number, and the exponent of ten of the first.
/// Where the number lies exactly between two such texts, as 1366707693646507.25 does, Rust takes
/// the larger one and JavaScript the one that ends in an even digit.
fn digits(n: f64) -> (Vec<u8>, i32) {
    let said = format!("{n:e}");
    let (digits, exponent) = said.split_once('e').unwrap_or((&said, "0"));
    let mut digits: Vec<u8> = digits.bytes().filter(|c| *c != b'.').collect();
    if let [.., last] = digits.as_mut_slice() {
        // An odd digit that was rounded up to: the even one below it is as near only where the rest
        // of the number, written out in full, is a five and nothing after it
        if *last & 1 == 1 && digits.len() > 14 {
            let k = digits.len();
            let all: Vec<u8> = format!("{n:.*e}", 780).bytes().take_while(|c| *c != b'e').filter(|c| *c != b'.').collect();
            if all[k] == b'5' && all[k + 1..].iter().all(|d| *d == b'0') && all[..k - 1] == digits[..k - 1] && all[k - 1] + 1 == digits[k - 1] {
                digits[k - 1] -= 1;
            }
        }
    }
    (digits, exponent.parse().unwrap_or(0))
}

/// `String(number)`, as `JSON.stringify` writes one. Where the point stands, and when there is an
/// exponent, is JavaScript's own (ECMAScript, `Number::toString`).
fn write_number(n: f64, out: &mut Text) {
    if !n.is_finite() {
        return out.extend_from_slice(b"null");
    }
    // Whole numbers a double holds exactly are the most of what there is; -0 is written 0
    if n.trunc() == n && n.abs() < 9_007_199_254_740_992.0 {
        return out.extend_from_slice((n as i64).to_string().as_bytes());
    }
    if n < 0.0 {
        out.push(b'-');
    }
    let (digits, exponent) = digits(n.abs());
    let k = digits.len() as i32;
    // The number is 0.digits times ten to the n
    let n = exponent + 1;
    if k <= n && n <= 21 {
        out.extend_from_slice(&digits);
        out.resize(out.len() + (n - k) as usize, b'0');
    } else if 0 < n && n <= 21 {
        out.extend_from_slice(&digits[..n as usize]);
        out.push(b'.');
        out.extend_from_slice(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.extend_from_slice(b"0.");
        out.resize(out.len() + (-n) as usize, b'0');
        out.extend_from_slice(&digits);
    } else {
        out.push(digits[0]);
        if k > 1 {
            out.push(b'.');
            out.extend_from_slice(&digits[1..]);
        }
        out.push(b'e');
        out.push(if n > 0 { b'+' } else { b'-' });
        out.extend_from_slice((n - 1).abs().to_string().as_bytes());
    }
}

/// `encodeURIComponent(text)`, or nothing where JavaScript throws, which it does for half a pair.
pub fn encode_component(text: &[u8]) -> Option<String> {
    std::str::from_utf8(text).ok()?;
    let mut out = String::with_capacity(text.len());
    for &c in text {
        if c.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&c) {
            out.push(c as char);
        } else {
            out.push('%');
            out.push(HEX[(c >> 4) as usize].to_ascii_uppercase() as char);
            out.push(HEX[(c & 15) as usize].to_ascii_uppercase() as char);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn through(s: &str) -> String {
        String::from_utf8(parse(s.as_bytes()).unwrap().json()).unwrap()
    }
    #[test]
    fn what_is_as_deep_as_may_be_fits_on_the_smallest_stack_and_what_is_deeper_is_refused() {
        // As it is given out it takes less than half of a megabyte. Built for a test it takes several times that
        let small = std::thread::Builder::new().stack_size(if cfg!(debug_assertions) { 4 << 20 } else { 1 << 20 });
        let reads = small.spawn(|| {
            for (open, close) in [("[", "]"), ("{\"a\":", "}")] {
                let deep = |n: usize| format!("{}1{}", open.repeat(n), close.repeat(n));
                let text = deep(DEEPEST as usize);
                let read = parse(text.as_bytes()).unwrap();
                assert_eq!(read.clone().json(), text.into_bytes());
                assert!(!read.indented(1).is_empty());
                for n in [DEEPEST as usize + 1, 1_000_000] {
                    assert!(parse(deep(n).as_bytes()).is_err());
                }
                // One that is never closed
                assert!(parse(open.repeat(1_000_000).as_bytes()).is_err());
            }
        });
        reads.unwrap().join().unwrap();
    }
    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        for (given, said) in [
            ("-0", "0"),
            ("1.0", "1"),
            ("0.1", "0.1"),
            ("1e21", "1e+21"),
            ("123456789012345680000", "123456789012345680000"),
            ("1e-6", "0.000001"),
            ("1e-7", "1e-7"),
            ("-1.5e-9", "-1.5e-9"),
            ("5e-324", "5e-324"),
            ("1366707693646507.2", "1366707693646507.2"),
            ("-1366707693646507.75", "-1366707693646507.8"),
            ("9007199254740993", "9007199254740992"),
            ("1e400", "null"),
            ("1.7976931348623157e308", "1.7976931348623157e+308"),
        ] {
            assert_eq!(through(given), said);
        }
    }
    #[test]
    fn keys_are_ordered_as_javascript_orders_them() {
        assert_eq!(
            through(r#"{"b":1,"10":2,"2":3,"a":4,"b":5,"02":6,"4294967295":7,"4294967294":8}"#),
            r#"{"2":3,"10":2,"4294967294":8,"b":5,"a":4,"02":6,"4294967295":7}"#
        );
        assert_eq!(through(r#"{"a":1,"a":2,"a":3,"b":[],"c":{}}"#), r#"{"a":3,"b":[],"c":{}}"#);
    }
    #[test]
    fn text_is_written_as_javascript_writes_it() {
        assert_eq!(through(r#""\ud83d\ude00\ud83d \u0001\u001f\u007f\u2028\/""#), "\"😀\\ud83d \\u0001\\u001f\u{7f}\u{2028}/\"");
        assert_eq!(through(r#""\ude00\ud83d""#), r#""\ude00\ud83d""#);
    }
    #[test]
    fn what_is_no_json_is_refused() {
        for s in [
            "",
            " ",
            "{",
            "[1,]",
            "{\"a\":1,}",
            "01",
            "1.",
            ".5",
            "+1",
            "1e",
            "nul",
            "'a'",
            "\"\n\"",
            "\"\\x\"",
            "1 2",
            "\u{feff}1",
            "{a:1}",
            "NaN",
            "-",
            "\"\\u12g4\"",
            "\u{a0}1",
        ] {
            assert_eq!(parse(s.as_bytes()), Err(NotJson), "{s}");
        }
    }
    #[test]
    fn a_page_is_printed_with_two_spaces() {
        assert_eq!(parse(br#"{"a":[1,{"b":[]}],"c":{}}"#).unwrap().pretty(), b"{\n  \"a\": [\n    1,\n    {\n      \"b\": []\n    }\n  ],\n  \"c\": {}\n}");
    }
    #[test]
    fn an_address_is_encoded_as_javascript_does() {
        assert_eq!(encode_component("a b/é'(".as_bytes()).unwrap(), "a%20b%2F%C3%A9'(");
        assert_eq!(encode_component(&[0xED, 0xA0, 0x80]), None);
    }
}
