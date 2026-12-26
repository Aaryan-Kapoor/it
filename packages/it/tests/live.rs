//! What `live.rs` hears, from a backend that does what each test has it do.

use it::home::Home;
use it::js::{self, Value, object, text};
use it::live::{self, Heard, Live};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The backend's end of one live connection.
struct Client(TcpStream);
impl Client {
    fn send(&mut self, message: &str) {
        self.frame(0x81, message.as_bytes());
    }
    fn frame(&mut self, first: u8, carried: &[u8]) {
        let mut out = vec![first];
        match carried.len() {
            n @ 0..126 => out.push(n as u8),
            n @ 126..0x1_0000 => out.extend([126].into_iter().chain((n as u16).to_be_bytes())),
            n => out.extend([127].into_iter().chain((n as u64).to_be_bytes())),
        }
        out.extend(carried);
        let _ = self.0.write_all(&out);
    }
    /// The next frame's first byte and what it carries, or nothing once the other end has gone.
    fn next(&mut self) -> Option<(u8, Vec<u8>)> {
        let mut two = [0; 2];
        self.0.read_exact(&mut two).ok()?;
        assert!(two[1] & 0x80 != 0, "a client masks what it sends");
        let mut long = vec![0; if two[1] == 0xFE { 2 } else { 0 }];
        self.0.read_exact(&mut long).ok()?;
        let long = if long.is_empty() { (two[1] & 127) as usize } else { u16::from_be_bytes([long[0], long[1]]) as usize };
        let mut mask = [0; 4];
        self.0.read_exact(&mut mask).ok()?;
        let mut carried = vec![0; long];
        self.0.read_exact(&mut carried).ok()?;
        carried.iter_mut().enumerate().for_each(|(i, b)| *b ^= mask[i % 4]);
        Some((two[0], carried))
    }
    /// The next message, whose kind has to be this one.
    fn asked(&mut self, kind: &str) -> Value {
        let said = js::parse(&self.next().expect("it has gone").1).unwrap();
        assert_eq!(said.get("type").unwrap().str(), Some(kind));
        said
    }
    /// What every connection begins with. Gives the token it shows.
    fn begins(&mut self) -> String {
        let connect = self.asked("Connect");
        assert!(
            ["connectionCount", "clientTs"].iter().all(|k| connect.get(k).unwrap().number().is_some())
                && connect.get("sessionId").unwrap().str().unwrap().len() == 36
        );
        let token = self.asked("Authenticate").get("value").unwrap().str().unwrap().to_owned();
        let watch = self.asked("ModifyQuerySet");
        assert_eq!(watch.get("modifications").unwrap().json(), br#"[{"type":"Add","queryId":0,"udfPath":"a:b","args":[{"slug":"p"}]}]"#);
        token
    }
    /// Says what the one query answers now, where `n` is how many times it said something before on this connection.
    fn answers(&mut self, n: usize, value: &str) {
        self.send(&change(n, &format!(r#"{{"type":"QueryUpdated","queryId":0,"value":{value},"logLines":["x"],"journal":null}}"#)));
    }
}
/// A change from the state the last one left to the next.
fn change(n: usize, modifications: &str) -> String {
    let state = |n: usize| if n == 0 { (0, "AAAAAAAAAAA=".into()) } else { (1, format!("{}AAAAAAAAAA=", (b'A' + n as u8) as char)) };
    let ((a, from), (b, to)) = (state(n), state(n + 1));
    format!(
        r#"{{"type":"Transition","startVersion":{{"querySet":{a},"identity":{a},"ts":"{from}"}},"endVersion":{{"querySet":{b},"identity":{b},"ts":"{to}"}},"modifications":[{modifications}]}}"#
    )
}

/// A key for a machine, made for this run alone, as It writes one down.
fn key() -> String {
    let mut own = [0; 32];
    assert!(it::sys::random(&mut own));
    let point = p256::ecdsa::SigningKey::from_slice(&own).unwrap().verifying_key().to_sec1_point(false);
    let half = |bytes: &[u8]| it::base64::encode(bytes, it::base64::URL);
    format!(r#"{{"kty":"EC","crv":"P-256","x":"{}","y":"{}","d":"{}"}}"#, half(point.x().unwrap()), half(point.y().unwrap()), half(&own))
}
type Answers = Arc<Mutex<Box<dyn FnMut(&str) -> (u16, String) + Send>>>;
/// An It on another computer, as the machine in this folder has joined it.
struct It {
    folder: PathBuf,
    home: Arc<Home>,
    /// Each live connection that is opened, once it is.
    lives: Receiver<Client>,
    /// How each thing beside that is answered, by its path: a status and a body.
    answers: Answers,
}
impl It {
    fn new(name: &str) -> It {
        let folder = std::env::temp_dir().join(format!("it-live-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let door = TcpListener::bind("127.0.0.1:0").unwrap();
        let key = key();
        std::fs::write(folder.join("machine.json"), format!(r#"{{"id":"m","key":{key},"at":"http://{}"}}"#, door.local_addr().unwrap())).unwrap();
        let mut given = 0;
        let answers: Answers = Arc::new(Mutex::new(Box::new(move |_| {
            given += 1;
            (200, format!(r#"{{"token":"t{given}","expires_in":300}}"#))
        })));
        let (opened, lives) = channel();
        let answer = answers.clone();
        std::thread::spawn(move || {
            for stream in door.incoming() {
                let (mut stream, opened, answer) = (stream.unwrap(), opened.clone(), answer.clone());
                std::thread::spawn(move || {
                    let mut asked = Vec::new();
                    while !asked.ends_with(b"\r\n\r\n") {
                        let mut one = [0];
                        if stream.read(&mut one).unwrap_or(0) == 0 {
                            return;
                        }
                        asked.push(one[0]);
                    }
                    let head = String::from_utf8(asked).unwrap();
                    let path = head.split(' ').nth(1).unwrap().to_owned();
                    if head.contains("websocket") {
                        assert!(path.starts_with("/api/1.") && path.ends_with("/sync"), "{path}");
                        stream.write_all(b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n").unwrap();
                        return drop(opened.send(Client(stream)));
                    }
                    let long = head.lines().find_map(|l| l.strip_prefix("content-length: ")).map_or(0, |n| n.parse().unwrap());
                    stream.read_exact(&mut vec![0; long]).unwrap();
                    let (status, body) = (answer.lock().unwrap())(&path);
                    let _ = write!(stream, "HTTP/1.1 {status} X\r\ncontent-length: {}\r\n\r\n{body}", body.len());
                });
            }
        });
        It { home: Arc::new(Home::at(&folder)), folder, lives, answers }
    }
    fn answering(self, how: impl FnMut(&str) -> (u16, String) + Send + 'static) -> It {
        *self.answers.lock().unwrap() = Box::new(how);
        self
    }
    fn listen(&self) -> (Live, Receiver<Heard>) {
        let (says, hears) = channel();
        let live = live::open(self.home.clone(), vec![("a:b", object([("slug", text("p"))]))], move |heard| drop(says.send(heard)));
        (live, hears)
    }
    fn live(&self) -> Client {
        self.lives.recv_timeout(Duration::from_secs(20)).expect("no connection was opened")
    }
}
impl Drop for It {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}
fn heard(hears: &Receiver<Heard>) -> String {
    match hears.recv_timeout(Duration::from_secs(20)).expect("nothing was heard") {
        Heard::Answer(0, value) => String::from_utf8(value.json()).unwrap(),
        Heard::Answer(n, _) => panic!("there is no query {n}"),
        Heard::Refused(p) => format!("{}: {}", p.code, String::from_utf8(p.message).unwrap()),
    }
}

#[test]
fn hears_what_is_there_and_each_change() {
    let it = It::new("change");
    let (_live, hears) = it.listen();
    let mut client = it.live();
    assert_eq!(client.begins(), "t1");
    client.send(r#"{"type":"Ping"}"#);
    client.answers(0, "[1]");
    assert_eq!(heard(&hears), "[1]");
    client.answers(1, r#"[1,{"a":{"$float":"AAAAAAAA+H8="}}]"#);
    assert_eq!(heard(&hears), r#"[1,{"a":null}]"#);
}

#[test]
fn hears_what_comes_in_parts_and_in_pieces() {
    let it = It::new("parts");
    let (_live, hears) = it.listen();
    let mut client = it.live();
    client.begins();
    // A list too large for one message: each part is the next piece of its text
    let large = format!("\"{}\"", "ü".repeat(100_000));
    let whole = change(0, &format!(r#"{{"type":"QueryUpdated","queryId":0,"value":{large},"logLines":[],"journal":null}}"#));
    let whole: Vec<char> = whole.chars().collect();
    for (i, part) in whole.chunks(whole.len().div_ceil(3)).enumerate() {
        let chunk = String::from_utf8(text(part.iter().collect::<String>()).json()).unwrap();
        client.send(&format!(r#"{{"type":"TransitionChunk","chunk":{chunk},"partNumber":{i},"totalParts":3,"transitionId":"x"}}"#));
        client.send(r#"{"type":"Ping"}"#);
    }
    assert_eq!(heard(&hears), large);
    // And a message in frames, with a question between them whether anybody is there
    let small = change(1, r#"{"type":"QueryUpdated","queryId":0,"value":2,"logLines":[],"journal":null}"#);
    let (one, two) = small.as_bytes().split_at(60);
    client.frame(0x01, one);
    client.frame(0x89, b"there?");
    client.frame(0x80, two);
    assert_eq!(client.next(), Some((0x8A, b"there?".to_vec())));
    assert_eq!(heard(&hears), "2");
}

#[test]
fn a_connection_that_ends_or_makes_no_sense_is_opened_again_and_asks_afresh() {
    let it = It::new("again");
    let (_live, hears) = it.listen();
    let ends: [fn(&mut Client); 7] = [
        |c| c.frame(0x88, &1000u16.to_be_bytes()),
        |c| c.send("{"),
        // One that does not begin where the last ended: something between never came
        |c| c.answers(3, "0"),
        |c| c.send(r#"{"type":"TransitionChunk","chunk":"x","partNumber":1,"totalParts":3,"transitionId":"x"}"#),
        |c| c.send(r#"{"type":"FatalError","error":"x"}"#),
        // No frame of a server's
        |c| c.frame(0xF1, b""),
        |_| {},
    ];
    for (n, end) in ends.into_iter().enumerate() {
        let mut client = it.live();
        client.begins();
        client.answers(0, &n.to_string());
        assert_eq!(heard(&hears), n.to_string());
        end(&mut client);
    }
}

#[test]
fn a_refusal_is_the_last_word() {
    let it = It::new("refusal");
    for (failed, said) in [
        (r#""errorMessage":"x","errorData":{"code":"not_found","message":"No such page."}"#, "not_found: No such page."),
        (r#""errorMessage":"[Request ID: 1] Server Error""#, "error: [CONVEX Q(a:b)] [Request ID: 1] Server Error"),
    ] {
        let (_live, hears) = it.listen();
        let mut client = it.live();
        client.begins();
        client.send(&change(0, &format!(r#"{{"type":"QueryFailed","queryId":0,{failed},"logLines":[],"journal":null}}"#)));
        assert_eq!(heard(&hears), said);
        assert!(hears.recv_timeout(Duration::from_secs(5)).is_err());
    }
}

#[test]
fn a_token_is_renewed_beside_the_listening_however_long_that_takes() {
    let mut given = 0;
    let it = It::new("token").answering(move |_| {
        given += 1;
        if given > 1 {
            std::thread::sleep(Duration::from_secs(3));
        }
        // One that runs out so soon is renewed halfway there
        (200, format!(r#"{{"token":"t{given}","expires_in":2}}"#))
    });
    let (_live, hears) = it.listen();
    let mut client = it.live();
    assert_eq!(client.begins(), "t1");
    client.answers(0, "1");
    assert_eq!(heard(&hears), "1");
    std::thread::sleep(Duration::from_millis(1500));
    let asked = Instant::now();
    client.answers(1, "2");
    assert_eq!(heard(&hears), "2");
    assert!(asked.elapsed() < Duration::from_millis(500), "it was deaf for {:?}", asked.elapsed());
    for n in 1..3 {
        let shown = client.asked("Authenticate");
        assert_eq!((shown.get("value").unwrap().str(), shown.get("baseVersion").unwrap().number()), (Some(&*format!("t{}", n + 1)), Some(f64::from(n))));
    }
}

#[test]
fn a_token_that_is_turned_away_is_replaced() {
    let it = It::new("away");
    let (_live, hears) = it.listen();
    let mut client = it.live();
    assert_eq!(client.begins(), "t1");
    client.send(r#"{"type":"AuthError","error":"x","baseVersion":0,"authUpdateAttempted":true}"#);
    let mut client = it.live();
    assert_eq!(client.begins(), "t2");
    client.answers(0, "1");
    assert_eq!(heard(&hears), "1");
}

#[test]
fn asks_by_itself_where_the_connection_brings_nothing() {
    let it = It::new("asks").answering(|path| match path {
        "/api/query" => (200, r#"{"status":"success","value":"asked"}"#.into()),
        _ => (200, r#"{"token":"t","expires_in":300}"#.into()),
    });
    let (_live, hears) = it.listen();
    // It takes the connection and speaks of nothing this knows
    let odd = std::thread::spawn(move || {
        for _ in 0..4 {
            it.live().send(r#"{"type":"Another"}"#);
        }
        it
    });
    assert_eq!(heard(&hears), "\"asked\"");
    drop(odd.join());
}

#[test]
fn the_connection_ends_with_whoever_listened() {
    let it = It::new("ends");
    let (live, hears) = it.listen();
    let mut client = it.live();
    client.begins();
    client.answers(0, "1");
    assert_eq!(heard(&hears), "1");
    drop(live);
    client.0.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    assert_eq!(client.0.read(&mut [0]).ok(), Some(0));
}
