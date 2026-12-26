//! What `tests/json.mjs` compares with JavaScript: each line in is read and written again, in one
//! line and in several, as `JSON.stringify` would give them.
use it::js::{parse, text};
use std::io::{BufRead, Write};

fn main() {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().split(b'\n') {
        let line = line.unwrap();
        // The line is a JSON text that holds the JSON text to read, so that every character may be in it
        let given = parse(&line).unwrap();
        let said = match parse(given.text().unwrap()) {
            Ok(value) => [value.json(), text(value.pretty()).json(), text(value.json()).json()].join(&b'\t'),
            Err(_) => b"NOT JSON".to_vec(),
        };
        out.write_all(&said).unwrap();
        out.write_all(b"\n").unwrap();
    }
}
