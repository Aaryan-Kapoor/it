//! Putting It first in a page, before any of the page's own scripts.
//!
//! It goes inside the page's <head> when the page begins with one; before the page's first element
//! when it begins with anything else; and at the end of a page that has no element in it at all.
//! The page's own <html> is passed over as a doctype is. The page is read a piece at a time and
//! passed on as it is read: only a tag is held back until it is known where it ends, and only so
//! much of one. A page that begins with the mark of UTF-16 is turned into UTF-8 first, since that
//! is how a browser reads it whatever it is told.

#[derive(Clone, Copy, PartialEq)]
enum State {
    Text,
    /// "<" has been read, and what it begins is not yet known
    Opened,
    Declaration,
    DeclarationDash,
    Comment,
    /// A doctype, or anything else that runs to the next ">"
    UntilClose,
    Closing,
    /// A tag's name, which runs to the next space, "/" or ">" whatever it holds
    Name,
    Tag,
    Attribute,
    AfterAttribute,
    BeforeValue,
    DoubleQuoted,
    SingleQuoted,
    Unquoted,
}
use State::*;

/// How much of one tag is held back while it is not known where the tag ends. Past this, It goes before the tag.
const HELD_MOST: usize = 64 * 1024;
fn is_space(c: u8) -> bool {
    matches!(c, 9 | 10 | 12 | 13 | 32)
}

/// What a page is turned from, where it begins with the mark of UTF-16.
struct Utf16 {
    big: bool,
    /// A byte left over from the piece before, and the first half of a letter written as two.
    byte: Option<u8>,
    half: Option<u16>,
}
impl Utf16 {
    fn turn(&mut self, piece: &[u8], last: bool, out: &mut Vec<u8>) {
        let mut put = |c: char| out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
        for b in piece {
            let Some(first) = self.byte.take() else {
                self.byte = Some(*b);
                continue;
            };
            let unit = if self.big { u16::from_be_bytes([first, *b]) } else { u16::from_le_bytes([first, *b]) };
            if let Some(high) = self.half.take() {
                if (0xdc00..0xe000).contains(&unit) {
                    put(char::from_u32(0x10000 + ((high as u32 - 0xd800) << 10) + (unit as u32 - 0xdc00)).unwrap());
                    continue;
                }
                put('\u{fffd}');
            }
            match unit {
                0xd800..=0xdbff => self.half = Some(unit),
                0xdc00..=0xdfff => put('\u{fffd}'),
                _ => put(char::from_u32(unit as u32).unwrap()),
            }
        }
        // Half a letter at the very end is no letter
        if last && (self.half.take().is_some() | self.byte.take().is_some()) {
            put('\u{fffd}');
        }
    }
}

pub struct WithTags {
    tags: Vec<u8>,
    state: State,
    placed: bool,
    /// What the page began with, until there is enough of it to tell.
    began: Option<Vec<u8>>,
    utf16: Option<Utf16>,
    /// Held back: from the "<" that may open a tag.
    held: Option<Vec<u8>>,
    /// Whether the tag being read is a closing one; and the name so far of the element it opens.
    closing: bool,
    name: Vec<u8>,
    html: bool,
    inside: bool,
    /// In a comment: how many dashes have just been read, whether they are still the ones that opened it, and whether "--!" has been.
    dashes: usize,
    opening: bool,
    bang: bool,
}
impl WithTags {
    pub fn new(tags: Vec<u8>) -> Self {
        WithTags {
            tags,
            state: Text,
            placed: false,
            began: Some(vec![]),
            utf16: None,
            held: None,
            closing: false,
            name: vec![],
            html: false,
            inside: false,
            dashes: 0,
            opening: false,
            bang: false,
        }
    }
    /// The next piece of the page, and what is to be passed on of it.
    pub fn piece(&mut self, piece: &[u8], out: &mut Vec<u8>) {
        if let Some(mut began) = self.began.take() {
            began.extend_from_slice(piece);
            if began.len() < 2 {
                self.began = Some(began);
                return;
            }
            self.tell(&began, false, out);
        } else {
            self.turned(piece, false, out);
        }
    }
    fn tell(&mut self, began: &[u8], last: bool, out: &mut Vec<u8>) {
        let mut rest = began;
        if began.starts_with(&[0xff, 0xfe]) || began.starts_with(&[0xfe, 0xff]) {
            self.utf16 = Some(Utf16 { big: began[0] == 0xfe, byte: None, half: None });
            rest = &began[2..];
        }
        self.turned(rest, last, out);
    }
    fn turned(&mut self, piece: &[u8], last: bool, out: &mut Vec<u8>) {
        match &mut self.utf16 {
            None => self.read(piece, out),
            Some(u) => {
                let mut text = Vec::with_capacity(piece.len());
                u.turn(piece, last, &mut text);
                self.read(&text, out);
            }
        }
    }
    /// What is passed on when the page ends.
    pub fn end(&mut self, out: &mut Vec<u8>) {
        match self.began.take() {
            Some(began) => self.tell(&began, true, out),
            None => self.turned(&[], true, out),
        }
        if self.placed {
            return;
        }
        self.placed = true;
        if let Some(held) = self.held.take() {
            // The page ended inside a tag, which a browser throws away: It goes before it
            out.extend_from_slice(&self.tags);
            out.extend_from_slice(&held);
            return;
        }
        // What the page left unfinished is finished, as a browser takes it to be, so that It is not read as part of it
        out.extend_from_slice(match self.state {
            Comment if self.bang || self.dashes >= 2 => b">",
            Comment if self.dashes == 1 => b"->",
            Comment => b"-->",
            UntilClose | Declaration | DeclarationDash => b">",
            _ => b"",
        });
        out.extend_from_slice(&self.tags);
    }

    fn read(&mut self, piece: &[u8], out: &mut Vec<u8>) {
        if self.placed {
            return out.extend_from_slice(piece);
        }
        // Where in this piece what has not been passed on begins
        let mut from = 0;
        macro_rules! release {
            ($to:expr) => {{
                if let Some(h) = self.held.take() {
                    out.extend_from_slice(&h);
                }
                out.extend_from_slice(&piece[from..$to]);
                from = $to;
            }};
        }
        // The end of a tag. A closing tag is passed on: it is no element. So is the page's <html>,
        // which is not where the page begins. With the first element's tag, It is placed: after the
        // tag when it opens the page's <head>, and before it when it opens anything else.
        macro_rules! end_tag {
            ($i:expr) => {{
                self.state = Text;
                if self.closing || self.html {
                    release!($i + 1);
                    continue;
                }
                if self.inside {
                    release!($i + 1);
                }
                out.extend_from_slice(&self.tags);
                release!($i + 1);
                self.placed = true;
                out.extend_from_slice(&piece[from..]);
                return;
            }};
        }
        for (i, &c) in piece.iter().enumerate() {
            match self.state {
                Text => {
                    if c == b'<' {
                        // What came before is certainly before It. From here on is held until it is known what this begins
                        release!(i);
                        self.held = Some(vec![]);
                        self.state = Opened;
                    }
                }
                Opened => {
                    if c.is_ascii_alphabetic() {
                        self.state = Name;
                        self.closing = false;
                        self.name = vec![c.to_ascii_lowercase()];
                    } else if c == b'/' {
                        self.state = Closing;
                    } else {
                        // Not a tag, so nothing to hold back
                        release!(i);
                        self.state = match c {
                            b'!' => Declaration,
                            b'?' => UntilClose,
                            b'<' => {
                                self.held = Some(vec![]);
                                Opened
                            }
                            _ => Text,
                        };
                    }
                }
                Closing => {
                    if c.is_ascii_alphabetic() {
                        self.state = Name;
                        self.closing = true;
                    } else {
                        // "</>" is nothing at all, and "</" before anything else begins what runs to the next ">"
                        release!(i);
                        self.state = if c == b'>' { Text } else { UntilClose };
                    }
                }
                Declaration => {
                    self.state = if c == b'-' {
                        DeclarationDash
                    } else if c == b'>' {
                        Text
                    } else {
                        UntilClose
                    }
                }
                DeclarationDash => {
                    if c == b'-' {
                        self.state = Comment;
                        (self.dashes, self.opening, self.bang) = (2, true, false);
                    } else {
                        self.state = if c == b'>' { Text } else { UntilClose };
                    }
                }
                Comment => {
                    if self.bang {
                        self.bang = false;
                        if c == b'>' {
                            self.state = Text;
                        } else {
                            self.dashes = (c == b'-') as usize;
                        }
                    } else if c == b'-' {
                        self.dashes += 1;
                    } else if c == b'>' && self.dashes >= 2 {
                        self.state = Text;
                    } else if c == b'!' && self.dashes >= if self.opening { 4 } else { 2 } {
                        (self.bang, self.dashes) = (true, 0);
                    } else {
                        (self.dashes, self.opening) = (0, false);
                    }
                }
                UntilClose => {
                    if c == b'>' {
                        self.state = Text;
                    }
                }
                Name => {
                    // A name is whatever comes before the next space, "/" or ">": a quote in it is a letter of it
                    if !is_space(c) && c != b'/' && c != b'>' {
                        // Only as much of a name as it takes to know it is neither of the two
                        if !self.closing && self.name.len() <= 4 {
                            self.name.push(c.to_ascii_lowercase());
                        }
                        continue;
                    }
                    self.html = !self.closing && self.name == b"html";
                    self.inside = !self.closing && self.name == b"head";
                    if c == b'>' {
                        end_tag!(i);
                    }
                    self.state = Tag;
                }
                Tag => {
                    if c == b'>' {
                        end_tag!(i);
                    } else if !is_space(c) && c != b'/' {
                        self.state = Attribute;
                    }
                }
                Attribute => match c {
                    b'>' => end_tag!(i),
                    b'/' => self.state = Tag,
                    b'=' => self.state = BeforeValue,
                    _ if is_space(c) => self.state = AfterAttribute,
                    _ => {}
                },
                AfterAttribute => match c {
                    b'>' => end_tag!(i),
                    b'=' => self.state = BeforeValue,
                    b'/' => self.state = Tag,
                    _ if is_space(c) => {}
                    _ => self.state = Attribute,
                },
                BeforeValue => match c {
                    b'>' => end_tag!(i),
                    b'"' => self.state = DoubleQuoted,
                    b'\'' => self.state = SingleQuoted,
                    _ if is_space(c) => {}
                    _ => self.state = Unquoted,
                },
                DoubleQuoted => {
                    if c == b'"' {
                        self.state = Tag;
                    }
                }
                SingleQuoted => {
                    if c == b'\'' {
                        self.state = Tag;
                    }
                }
                Unquoted => {
                    if c == b'>' {
                        end_tag!(i);
                    } else if is_space(c) {
                        self.state = Tag;
                    }
                }
            }
        }
        // What is left of this piece is passed on, unless it is being held back
        match &mut self.held {
            None => out.extend_from_slice(&piece[from..]),
            Some(held) => {
                held.extend_from_slice(&piece[from..]);
                // A tag longer than a tag has any reason to be is not waited for: It goes before it
                if held.len() > HELD_MOST {
                    out.extend_from_slice(&self.tags);
                    self.placed = true;
                    out.append(held);
                    self.held = None;
                }
            }
        }
    }
}
