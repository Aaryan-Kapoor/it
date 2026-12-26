//! HTTP/1.1 as It speaks it, read and written here and nowhere else: a request to the backend and
//! its answer once it is all there, and what the door reads and writes (`serve/wire.rs`). Whatever is
//! not written as it should be is refused, and nothing is made of it by guessing: a request that
//! two readers could take in two ways is how one of them is made to pass on what the other refused.

use crate::js::Text;
use crate::serve::small::stops;
use crate::sys::Stream;
use std::time::Instant;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Fault {
    /// The connection was lost before the answer was whole.
    Lost,
    /// What answered did not answer as It does.
    NotHttp,
    /// The answer is longer than is read.
    TooLong,
    Late,
    /// The system does not let this command connect.
    NotLet,
}
impl From<std::io::Error> for Fault {
    fn from(e: std::io::Error) -> Fault {
        match e.kind() {
            std::io::ErrorKind::TimedOut => Fault::Late,
            std::io::ErrorKind::PermissionDenied => Fault::NotLet,
            _ => Fault::Lost,
        }
    }
}

/// The headers of a request or an answer, each name in lower case, as they came.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Headers(Vec<(String, Vec<u8>)>);
impl Headers {
    /// A header's value, where several of one name are put together as `Headers` puts them in JavaScript.
    pub fn get(&self, name: &str) -> Option<Vec<u8>> {
        let all: Vec<&[u8]> = self.0.iter().filter(|(k, _)| k == name).map(|(_, v)| v.as_slice()).collect();
        (!all.is_empty()).then(|| all.join(&b", "[..]))
    }
    /// The same as text, in which each byte is the letter of that number.
    pub fn said(&self, name: &str) -> Option<String> {
        self.get(name).map(|v| v.iter().map(|b| *b as char).collect())
    }
    pub fn has(&self, name: &str) -> bool {
        self.0.iter().any(|(k, _)| k == name)
    }
    pub fn count(&self, name: &str) -> usize {
        self.0.iter().filter(|(k, _)| k == name).count()
    }
    /// Adds one more of a name.
    pub fn add(&mut self, name: &str, value: impl AsRef<[u8]>) {
        self.0.push((name.to_string(), value.as_ref().to_vec()));
    }
    /// The one of its name from now on.
    pub fn set(&mut self, name: &str, value: impl AsRef<[u8]>) {
        self.remove(name);
        self.add(name, value);
    }
    pub fn remove(&mut self, name: &str) {
        self.0.retain(|(k, _)| k != name);
    }
    pub fn retain(&mut self, keep: impl Fn(&str) -> bool) {
        self.0.retain(|(k, _)| keep(k));
    }
    pub fn iter(&self) -> impl Iterator<Item = (&str, &[u8])> {
        self.0.iter().map(|(k, v)| (k.as_str(), v.as_slice()))
    }
}

#[derive(Debug)]
pub struct Answer {
    pub status: u16,
    pub headers: Headers,
    pub body: Vec<u8>,
}
impl Answer {
    pub fn header(&self, name: &str) -> Option<Vec<u8>> {
        self.headers.get(name)
    }
    /// The body as `response.text()` gives it: a mark of byte order at its start is no part of it.
    pub fn text(self) -> Text {
        let text = crate::home::lossy(self.body);
        match text.strip_prefix("\u{feff}".as_bytes()) {
            Some(rest) => rest.to_vec(),
            None => text,
        }
    }
}

/// The most bytes an answer's first lines may be, those that only say to go on among them.
const HEAD_MOST: usize = 64 * 1024;
/// The most bytes of the line that says how long a piece of a body is.
const LINE_MOST: usize = 1024;
/// The most headers a request may have. A browser sends about twenty.
const HEADERS_MOST: usize = 200;
/// How long a file, or a part of one, of so many bytes is given to arrive: a minute, and longer for a large one on a slow line.
pub fn time_for(bytes: u64) -> std::time::Duration {
    use crate::carried::{UPLOAD_PACE, UPLOAD_SECONDS};
    std::time::Duration::from_secs(UPLOAD_SECONDS + bytes.div_ceil(UPLOAD_PACE))
}
/// How much is read at once.
const PIECE: usize = 64 * 1024;

/// The bytes of a request. The headers are written in the order of their names, as they are given.
pub fn request(method: &str, path: &str, headers: &[(&str, &str)], body: &[u8]) -> Vec<u8> {
    let mut out = head(&[method, " ", path, " HTTP/1.1"], headers.iter().map(|(name, value)| (*name, value.as_bytes())), body.len());
    out.extend_from_slice(body);
    out
}
/// The first lines of a request or an answer as they are written, with room for so much after them.
pub fn head<'a>(first: &[&str], headers: impl Iterator<Item = (&'a str, &'a [u8])>, room: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(room + 512);
    first.iter().for_each(|part| out.extend_from_slice(part.as_bytes()));
    out.extend_from_slice(b"\r\n");
    for (name, value) in headers {
        for part in [name.as_bytes(), b": ", value, b"\r\n"] {
            out.extend_from_slice(part);
        }
    }
    out.extend_from_slice(b"\r\n");
    out
}

/// Sends the request and reads the answer, of which at most `most` bytes of body are kept.
pub fn exchange(stream: Stream, request: &[u8], most: usize, until: Instant) -> Result<Answer, Fault> {
    read(stream, request, most, until, request.starts_with(b"HEAD "))
}

/// Reads the answer to a request that was sent.
pub fn answer(stream: Stream, most: usize, until: Instant) -> Result<Answer, Fault> {
    read(stream, b"", most, until, false)
}
/// Sends what there is left to send, and reads the answer, which may come before all of that has gone:
/// the door says at once that it will not take a file, and soon after that takes no more of it. So
/// each piece but the first is sent only where nothing is heard yet, and with an answer begun nothing more is sent. A connection that
/// takes no more is an answer still to be read, and what was wrong with it is said only where there is none.
/// One that was asked for its headers alone says how long its body would be, and has none.
fn read(mut stream: Stream, mut rest: &[u8], most: usize, until: Instant, bodiless: bool) -> Result<Answer, Fault> {
    let (mut got, mut broken, all): (Vec<u8>, Option<Fault>, usize) = (Vec::new(), None, rest.len());
    let more = |stream: &mut Stream, got: &mut Vec<u8>| more(stream, got, until);
    let (status, headers, length) = loop {
        if let Some(head) = answer_in(&mut got)? {
            break head;
        }
        if !rest.is_empty() && (rest.len() == all || !stream.answers_first(until)?) {
            match stream.write(&rest[..rest.len().min(PIECE)], until) {
                Ok(n) => rest = &rest[n..],
                Err(e) => (rest, broken) = (b"", Some(e.into())),
            }
            continue;
        }
        match more(&mut stream, &mut got) {
            Ok(n) if n > 0 => {}
            other => return Err(broken.unwrap_or(other.map_or_else(Fault::from, |_| Fault::Lost))),
        }
    };
    let length = if bodiless { Length::Bytes(0) } else { length };
    if matches!(length, Length::Bytes(n) if n > most as u64) {
        return Err(Fault::TooLong);
    }
    let (mut body, mut kept) = (Body::of(length), Vec::new());
    loop {
        match body.next(&mut got)? {
            Step::End => return Ok(Answer { status, headers, body: kept }),
            Step::Piece(piece) if kept.len() + piece.len() > most => return Err(Fault::TooLong),
            Step::Piece(piece) if kept.is_empty() => kept = piece,
            Step::Piece(piece) => kept.extend_from_slice(&piece),
            Step::More => {
                if more(&mut stream, &mut got)? == 0 {
                    body.ended()?;
                }
            }
        }
    }
}
/// Reads what comes next behind what has been read, and says how much that was: nothing once the other end has said its last.
pub fn more(stream: &mut Stream, got: &mut Vec<u8>, until: Instant) -> std::io::Result<usize> {
    let had = got.len();
    got.resize(had + PIECE, 0);
    let read = stream.read(&mut got[had..], until);
    got.truncate(had + *read.as_ref().unwrap_or(&0));
    read
}

/// How long a body is said to be.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Length {
    Bytes(u64),
    Pieces,
    /// As long as the connection lasts, which only an answer's may be.
    End,
}

pub fn name_char(c: u8) -> bool {
    c.is_ascii_alphanumeric() || b"!#$%&'*+.^_`|~-".contains(&c)
}
pub fn printable(value: &[u8]) -> bool {
    value.iter().all(|c| matches!(c, b'\t' | 0x20..=0x7e | 0x80..))
}
fn header_in(line: &[u8]) -> Result<(String, Vec<u8>), Fault> {
    let colon = line.iter().position(|c| *c == b':').ok_or(Fault::NotHttp)?;
    let (name, mut value) = (&line[..colon], &line[colon + 1..]);
    // Of how a body comes nothing is read that somebody else might read in another way, for a space behind it
    if name.eq_ignore_ascii_case(b"transfer-encoding") && value.ends_with(b" ") | value.ends_with(b"\t") {
        return Err(Fault::NotHttp);
    }
    while let [b' ' | b'\t', rest @ ..] | [rest @ .., b' ' | b'\t'] = value {
        value = rest;
    }
    if name.is_empty() || !name.iter().all(|c| name_char(*c)) || !printable(value) {
        return Err(Fault::NotHttp);
    }
    Ok((String::from_utf8_lossy(name).to_ascii_lowercase(), value.to_vec()))
}

/// The first lines in what has arrived so far, taken from it: the very first, and the headers. Nothing while they are not all there.
pub fn lines_in(got: &mut Vec<u8>, most: usize) -> Result<Option<(Vec<u8>, Headers)>, Fault> {
    // They are looked for only as far as they may go, so that what comes behind them costs nothing
    let near = &got[..got.len().min(most)];
    let end = near.windows(4).position(|w| w == b"\r\n\r\n");
    // A line ends with both of the bytes that end one. What has the second of them alone never ends, and is not waited for
    let text = &near[..end.unwrap_or(near.len())];
    if text.iter().enumerate().any(|(i, c)| *c == b'\n' && (i == 0 || text[i - 1] != b'\r')) {
        return Err(Fault::NotHttp);
    }
    let Some(end) = end else { return if stops!("headers come only to so much", got.len() >= most) { Err(Fault::TooLong) } else { Ok(None) } };
    let mut lines = got[..end + 2].split_inclusive(|c| *c == b'\n').map(|l| l.strip_suffix(b"\r\n").unwrap_or(l));
    let first = lines.next().unwrap_or_default().to_vec();
    let headers = Headers(lines.map(header_in).collect::<Result<_, _>>()?);
    got.drain(..end + 4);
    Ok(Some((first, headers)))
}
/// What headers say of how a body comes, or a refusal where they say it in two ways or in one that is not known: whoever reads it otherwise would find its end elsewhere.
fn length_in(headers: &Headers, old: bool) -> Result<Option<Length>, Fault> {
    match (headers.get("transfer-encoding"), headers.get("content-length")) {
        (None, None) => Ok(None),
        (None, Some(l)) if !l.is_empty() && l.len() <= 15 && l.iter().all(u8::is_ascii_digit) => {
            Ok(Some(Length::Bytes(l.iter().fold(0, |n, d| n * 10 + (d - b'0') as u64))))
        }
        (Some(s), None) if s.eq_ignore_ascii_case(b"chunked") && !old => Ok(Some(Length::Pieces)),
        (Some(_), _) if !stops!("a request that could be read in two ways is not read", true) => Ok(Some(Length::Pieces)),
        _ => Err(Fault::NotHttp),
    }
}

/// The first lines of an answer: its status, its headers and how its body comes.
pub fn answer_in(got: &mut Vec<u8>) -> Result<Option<(u16, Headers, Length)>, Fault> {
    loop {
        // What is no answer is known by how it begins, and is not waited for to its end
        if !b"HTTP/".starts_with(&got[..got.len().min(5)]) {
            return Err(Fault::NotHttp);
        }
        let read = lines_in(got, HEAD_MOST).map_err(|_| Fault::NotHttp)?;
        let Some((first, headers)) = read else { return Ok(None) };
        let (minor, digits, reason) = match &first[..] {
            [b'H', b'T', b'T', b'P', b'/', b'1', b'.', minor @ (b'0' | b'1'), b' ', a, b, c] => (*minor, [*a, *b, *c], &b""[..]),
            [b'H', b'T', b'T', b'P', b'/', b'1', b'.', minor @ (b'0' | b'1'), b' ', a, b, c, b' ', reason @ ..] => (*minor, [*a, *b, *c], reason),
            _ => return Err(Fault::NotHttp),
        };
        if !digits.iter().all(u8::is_ascii_digit) || !printable(reason) {
            return Err(Fault::NotHttp);
        }
        let status = digits.iter().fold(0u16, |n, d| n * 10 + (d - b'0') as u16);
        match status {
            0 => return Err(Fault::NotHttp),
            // An answer that only says to go on is passed over for the one that follows it
            1..=199 => continue,
            _ => {}
        }
        let length = length_in(&headers, minor == b'0')?;
        let length = if matches!(status, 204 | 304) { Length::Bytes(0) } else { length.unwrap_or(Length::End) };
        return Ok(Some((status, headers, length)));
    }
}

/// A request's first lines.
#[derive(Debug, PartialEq)]
pub struct Asked {
    pub method: String,
    /// What is asked for, as it was sent.
    pub target: String,
    pub headers: Headers,
    /// Written as before there were pieces, and a connection closed after each answer unless it says otherwise.
    pub old: bool,
    pub length: Length,
}
/// Whether this may be asked for: a path, or a whole address with its scheme, in plain letters.
fn is_target(asked: &[u8]) -> bool {
    let scheme = asked.iter().take_while(|c| c.is_ascii_alphabetic()).count();
    let place = asked[scheme..].strip_prefix(b"://").filter(|_| scheme > 0).map(|rest| rest.split(|c| matches!(c, b'/' | b'?')).next().unwrap_or_default());
    let whole = place.is_some_and(|p| !p.is_empty() && p.iter().all(|c| c.is_ascii_alphanumeric() || b"._-:[]@".contains(c)));
    (whole || matches!(asked.first(), Some(b'/' | b'*'))) && asked.iter().all(|c| matches!(c, 0x21..=0x7e))
}
/// The first lines of a request, which may come to so much. `TooLong` is one with more, and `NotHttp` what is no request, or one that could be read in two ways.
pub fn asked_in(got: &mut Vec<u8>, most: usize) -> Result<Option<Asked>, Fault> {
    // An empty line before a request means nothing, but is counted while there is nothing else
    let empty = 2 * got.as_chunks::<2>().0.iter().take_while(|two| *two == b"\r\n").count();
    if b"\r".starts_with(&got[empty..]) {
        return if got.len() >= most { Err(Fault::TooLong) } else { Ok(None) };
    }
    got.drain(..empty);
    // What does not begin as one is not waited for
    if got.first().is_some_and(|c| !name_char(*c)) {
        return Err(Fault::NotHttp);
    }
    let Some((first, headers)) = lines_in(got, most)? else { return Ok(None) };
    if stops!("a request has only so many headers", headers.0.len() > HEADERS_MOST) {
        return Err(Fault::TooLong);
    }
    let parts: Vec<&[u8]> = first.split(|c| *c == b' ').collect();
    let [method, target, version] = parts[..] else { return Err(Fault::NotHttp) };
    let old = match version {
        b"HTTP/1.1" => false,
        b"HTTP/1.0" => true,
        _ => return Err(Fault::NotHttp),
    };
    if method.is_empty() || !method.iter().all(|c| name_char(*c)) || !is_target(target) {
        return Err(Fault::NotHttp);
    }
    let length = length_in(&headers, old)?.unwrap_or(Length::Bytes(0));
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    Ok(Some(Asked { method: text(method), target: text(target), headers, old, length }))
}

/// What is read next of a body.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Next {
    /// So many bytes more, and then it is whole.
    Bytes(u64),
    /// Whatever comes until the connection ends.
    End,
    /// The line that says how long a piece is, so much more of the piece, the end of line after it, the lines after the last piece.
    Length,
    Piece(u64),
    AfterPiece,
    After(usize),
}
pub enum Step {
    Piece(Vec<u8>),
    /// What has arrived does not say any more.
    More,
    /// All of it has been read, and what is left of what has arrived comes after it.
    End,
}
/// A body as it is read, of a request or an answer: how much of it is still to come.
#[derive(Debug)]
pub struct Body {
    next: Next,
}
impl Body {
    pub fn of(length: Length) -> Body {
        Body {
            next: match length {
                Length::Bytes(n) => Next::Bytes(n),
                Length::Pieces => Next::Length,
                Length::End => Next::End,
            },
        }
    }
    /// Whether all of it has been read.
    pub fn whole(&self) -> bool {
        self.next == Next::Bytes(0)
    }
    /// The other end has said its last.
    pub fn ended(&mut self) -> Result<(), Fault> {
        match self.next {
            Next::End => {
                self.next = Next::Bytes(0);
                Ok(())
            }
            _ => Err(Fault::Lost),
        }
    }
    /// Takes the next of it from what has arrived.
    pub fn next(&mut self, got: &mut Vec<u8>) -> Result<Step, Fault> {
        match self.next {
            Next::Bytes(0) => return Ok(Step::End),
            _ if got.is_empty() => return Ok(Step::More),
            Next::End => return Ok(Step::Piece(std::mem::take(got))),
            Next::Bytes(left) => {
                let have = left.min(got.len() as u64);
                let after = got.split_off(have as usize);
                self.next = Next::Bytes(left - have);
                return Ok(Step::Piece(std::mem::replace(got, after)));
            }
            _ => {}
        }
        // All that has arrived of its pieces is taken together, however small they are: taken off one
        // by one, each would have all that is behind it moved
        let (mut at, mut all) = (0, Vec::new());
        let read = self.pieces(got, &mut at, &mut all);
        got.drain(..at);
        read?;
        Ok(match self.next {
            _ if !all.is_empty() => Step::Piece(all),
            Next::Bytes(0) => Step::End,
            _ => Step::More,
        })
    }
    /// Reads pieces as far as they have arrived, up to `at`.
    fn pieces(&mut self, got: &[u8], at: &mut usize, all: &mut Vec<u8>) -> Result<(), Fault> {
        loop {
            let rest = &got[*at..];
            match self.next {
                Next::Bytes(_) | Next::End => return Ok(()),
                _ if rest.is_empty() => return Ok(()),
                Next::Piece(left) => {
                    let have = left.min(rest.len() as u64);
                    all.extend_from_slice(&rest[..have as usize]);
                    *at += have as usize;
                    self.next = if left > have { Next::Piece(left - have) } else { Next::AfterPiece };
                }
                Next::AfterPiece => {
                    if !b"\r\n".starts_with(&rest[..rest.len().min(2)]) {
                        return Err(Fault::NotHttp);
                    }
                    if rest.len() < 2 {
                        return Ok(());
                    }
                    *at += 2;
                    self.next = Next::Length;
                }
                Next::Length | Next::After(_) => {
                    let longest = if self.next == Next::Length { LINE_MOST } else { HEAD_MOST };
                    let ends = rest.iter().take(longest + 1).position(|c| *c == b'\n');
                    if ends.is_none() && rest.len() > longest {
                        return Err(Fault::NotHttp);
                    }
                    let Some(ends) = ends else { return Ok(()) };
                    if ends == 0 || rest[ends - 1] != b'\r' {
                        return Err(Fault::NotHttp);
                    }
                    let line = &rest[..ends - 1];
                    *at += ends + 1;
                    self.next = match self.next {
                        // After the last piece come lines of the sender's own, if any, and then an empty one
                        Next::After(_) if line.is_empty() => Next::Bytes(0),
                        Next::After(so_far) => {
                            let so_far = so_far + line.len() + 2;
                            if so_far > HEAD_MOST {
                                return Err(Fault::NotHttp);
                            }
                            // They are dropped, and may not even look as if they said how long it was
                            if matches!(&*header_in(line)?.0, "transfer-encoding" | "content-length") {
                                return Err(Fault::NotHttp);
                            }
                            Next::After(so_far)
                        }
                        _ => match piece_length(line)? {
                            0 => Next::After(0),
                            n => Next::Piece(n),
                        },
                    };
                }
            }
        }
    }
}
/// A piece begins with its length in hexadecimal. What the sender may add behind semicolons means nothing here, and is passed over where it is written in the one plain way.
fn piece_length(line: &[u8]) -> Result<u64, Fault> {
    let (digits, added) = line.split_at(line.iter().take_while(|c| c.is_ascii_hexdigit()).count());
    let word = |w: &[u8]| !w.is_empty() && w.iter().all(|c| name_char(*c));
    let plain = |one: &[u8]| one.splitn(2, |c| *c == b'=').all(word);
    if digits.is_empty() || digits.len() > 12 || !(added.is_empty() || added[0] == b';' && added[1..].split(|c| *c == b';').all(plain)) {
        return Err(Fault::NotHttp);
    }
    Ok(digits.iter().fold(0, |n, d| n << 4 | (*d as char).to_digit(16).unwrap_or(0) as u64))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// The answer as it is read however it is cut: whole, and a byte at a time.
    fn read(answer: &[u8]) -> Result<(u16, Vec<u8>), Fault> {
        let run = |by: usize| -> Result<(u16, Vec<u8>), Fault> {
            let (mut got, mut kept) = (Vec::new(), Vec::new());
            let mut pieces = answer.chunks(by);
            let (status, _, length) = loop {
                if let Some(h) = answer_in(&mut got)? {
                    break h;
                }
                got.extend_from_slice(pieces.next().ok_or(Fault::Lost)?);
            };
            let mut body = Body::of(length);
            loop {
                match body.next(&mut got)? {
                    Step::End => return Ok((status, kept)),
                    Step::Piece(p) => kept.extend(p),
                    Step::More => match pieces.next() {
                        Some(p) => got.extend_from_slice(p),
                        None => body.ended()?,
                    },
                }
            }
        };
        let (whole, small) = (run(answer.len().max(1)), run(1));
        assert_eq!(whole, small);
        whole
    }
    #[test]
    fn answers_are_read_as_the_full_program_reads_them() {
        assert_eq!(read(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nhi"), Ok((200, b"hi".to_vec())));
        assert_eq!(
            read(b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 404\r\nTransfer-Encoding: Chunked\r\n\r\n1;x=y\r\na\r\n2\r\nbc\r\n0\r\nx: y\r\n\r\n"),
            Ok((404, b"abc".to_vec()))
        );
        assert_eq!(read(b"HTTP/1.0 200 \r\n\r\nto the end"), Ok((200, b"to the end".to_vec())));
        for (bad, why) in [
            (&b"HTTP/1.1 200 OK\ncontent-length: 0\n\n"[..], Fault::NotHttp),
            (b"SSH-2.0\r\n", Fault::NotHttp),
            (b"HTTP/2 200 OK\r\n\r\n", Fault::NotHttp),
            (b"HTTP/1.1 200 OK\r\ncontent-length: 1\r\ncontent-length: 1\r\n\r\na", Fault::NotHttp),
            (b"HTTP/1.1 200 OK\r\ncontent-length: 1\r\ntransfer-encoding: chunked\r\n\r\na", Fault::NotHttp),
            (b"HTTP/1.1 200 OK\r\ntransfer-encoding: gzip, chunked\r\n\r\n", Fault::NotHttp),
            (b"HTTP/1.1 200 OK\r\ncontent-length : 1\r\n\r\na", Fault::NotHttp),
            (b"HTTP/1.1 200 OK\r\ncontent-length: 3\r\n\r\na", Fault::Lost),
            (b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n1\r\nab\r\n", Fault::NotHttp),
            (b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n1\r\na\r\n", Fault::Lost),
        ] {
            assert_eq!(read(bad), Err(why), "{}", String::from_utf8_lossy(bad));
        }
    }
    /// Taken off one by one, each would have all that is behind it moved, and a stranger could keep a processor busy with little.
    #[test]
    fn however_small_its_pieces_what_has_arrived_of_a_body_is_taken_at_once() {
        let mut got = b"1\r\na\r\n".repeat(10_000);
        got.extend_from_slice(b"2\r\na");
        let mut body = Body::of(Length::Pieces);
        assert!(matches!(body.next(&mut got), Ok(Step::Piece(all)) if all == [b'a'; 10_001]));
        assert!(got.is_empty() && matches!(body.next(&mut got), Ok(Step::More)));
    }
    #[test]
    fn a_request_is_read_in_one_way_or_not_at_all() {
        let read = |text: &str| {
            let run = |by: usize| {
                let mut got = Vec::new();
                for piece in text.as_bytes().chunks(by) {
                    got.extend_from_slice(piece);
                    match asked_in(&mut got, 200) {
                        Ok(None) => {}
                        done => return done,
                    }
                }
                Ok(None)
            };
            let (whole, small) = (run(text.len()), run(1));
            assert_eq!(whole, small, "{text:?}");
            whole
        };
        let good = read("\r\nPUT /a?b HTTP/1.1\r\nHost: x\r\nContent-Length: 12\r\n\r\n").unwrap().unwrap();
        assert_eq!((good.method.as_str(), good.target.as_str(), good.length, good.old), ("PUT", "/a?b", Length::Bytes(12), false));
        assert_eq!(read("GET / HTTP/1.1\r\nhost: x\r\n"), Ok(None));
        assert_eq!(read(&format!("GET / HTTP/1.1\r\na: {}\r\n\r\n", "x".repeat(200))), Err(Fault::TooLong));
        let many = |n: usize| asked_in(&mut format!("GET / HTTP/1.1\r\n{}\r\n", "a:\r\n".repeat(n)).into_bytes(), 1 << 16).map(|a| a.is_some());
        assert_eq!((many(HEADERS_MOST), many(HEADERS_MOST + 1)), (Ok(true), Err(Fault::TooLong)));
        // Empty lines come to an end too
        assert_eq!((read(&"\r\n".repeat(50)), read(&"\r\n".repeat(150))), (Ok(None), Err(Fault::TooLong)));
        for bad in [
            "GET / HTTP/1.1\nhost: x\n\n",
            "GET / HTTP/1.1\r\nhost : x\r\n\r\n",
            "GET / HTTP/1.1\r\nhost: x\r\n y\r\n\r\n",
            "GET / HTTP/1.1\r\nhost: x\0\r\n\r\n",
            "GET  / HTTP/1.1\r\n\r\n",
            "GET / HTTP/2.0\r\n\r\n",
            "GET /\r\n\r\n",
            "POST / HTTP/1.1\r\ncontent-length: 1\r\ncontent-length: 1\r\n\r\n",
            "POST / HTTP/1.1\r\ncontent-length: +1\r\n\r\n",
            "POST / HTTP/1.1\r\ncontent-length: 1\r\ntransfer-encoding: chunked\r\n\r\n",
            "POST / HTTP/1.1\r\ntransfer-encoding: gzip, chunked\r\n\r\n",
            "POST / HTTP/1.1\r\ntransfer-encoding: chunked\r\ntransfer-encoding: chunked\r\n\r\n",
            "POST / HTTP/1.0\r\ntransfer-encoding: chunked\r\n\r\n",
        ] {
            assert_eq!(read(bad), Err(Fault::NotHttp), "{bad:?}");
        }
    }
    /// Somebody who listens on this computer, and what one request to them comes back as, with how many connections there were.
    fn asked_of(answers: fn(std::net::TcpStream), request: &[u8], within: u64) -> Result<Answer, Fault> {
        let door = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = door.local_addr().unwrap().port();
        let there = std::thread::spawn(move || answers(door.accept().unwrap().0));
        let until = Instant::now() + std::time::Duration::from_secs(within);
        let said = exchange(crate::sys::connect_port(port, until).unwrap(), request, 1 << 20, until);
        there.join().unwrap();
        said
    }
    #[test]
    fn an_answer_that_comes_before_all_was_sent_is_the_answer() {
        use std::io::{Read, Write};
        let whole = request("POST", "/upload", &[("content-length", &(20 << 20).to_string())], &vec![b'x'; 20 << 20]);
        let early = |mut one: std::net::TcpStream| {
            let mut piece = vec![0; 64 * 1024];
            one.read_exact(&mut piece).unwrap();
            one.write_all(b"HTTP/1.1 507 x\r\ncontent-length: 7\r\nconnection: close\r\n\r\nno room").unwrap();
            // As the door does: what still comes is taken for a moment, and then no more
            one.set_read_timeout(Some(std::time::Duration::from_millis(300))).unwrap();
            while one.read(&mut piece).is_ok_and(|n| n > 0) {}
        };
        let said = asked_of(early, &whole, 20).unwrap();
        assert_eq!((said.status, said.body), (507, b"no room".to_vec()));
        // The same where it takes nothing more at all
        let shut = |mut one: std::net::TcpStream| {
            one.read_exact(&mut [0; 1024]).unwrap();
            one.write_all(b"HTTP/1.1 401 x\r\ncontent-length: 0\r\n\r\n").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(300));
        };
        assert_eq!(asked_of(shut, &whole, 20).unwrap().status, 401);
        // And one that is cut off says that, and one that says nothing that it is late
        assert_eq!(asked_of(|mut one| one.read_exact(&mut [0; 1024]).unwrap(), &whole, 20).unwrap_err(), Fault::Lost);
        let silent = |one: std::net::TcpStream| {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            drop(one);
        };
        assert_eq!(asked_of(silent, &whole, 1).unwrap_err(), Fault::Late);
    }
}
