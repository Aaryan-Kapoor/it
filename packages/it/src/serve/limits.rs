//! Limits on how often something may be asked, counted in memory.
//!
//! Each limit allows so many in a minute for each key it is asked about, the minute beginning
//! with the first one counted. Only so many keys are counted apart at once: past that, new ones
//! are counted together until the earlier ones have run out, which keeps what is remembered
//! small whatever is sent. A key names whose count it is, by an id, and is let go of with them
//! when everything of theirs is deleted.

use super::small::{now_ms, stops};
use crate::maps::Map;

const MINUTE_MS: i64 = 60_000;
const COUNTED_APART: usize = 5000;
const OTHERS: &str = "(others)";

/// Whether something is kept under a name that has this id as one of its parts: the parts of a name are set apart by colons and slashes.
pub fn names(key: &str, id: &str) -> bool {
    key.split([':', '/']).any(|p| p == id)
}

pub struct Limit {
    pub name: &'static str,
    most: u32,
    counts: Map<String, (i64, u32)>,
}
impl Limit {
    pub fn new(name: &'static str, most: u32) -> Self {
        Limit { name, most, counts: Map::default() }
    }
    /// Counts one against `key`, and answers whether that was one too many.
    pub fn over(&mut self, key: &str) -> bool {
        let now = now_ms();
        let fresh = |c: &(i64, u32)| now - c.0 < MINUTE_MS;
        let mut key = key;
        if stops!("what is counted stays small, whatever is sent", !self.counts.contains_key(key) && self.counts.len() >= COUNTED_APART) {
            self.counts.retain(|_, c| fresh(c));
            if self.counts.len() >= COUNTED_APART {
                key = OTHERS;
            }
        }
        let c = self.counts.entry(key.into()).or_insert((now, 0));
        if !fresh(c) {
            *c = (now, 0);
        }
        c.1 += 1;
        c.1 > self.most
    }
    pub fn forget(&mut self, id: &str) {
        self.counts.retain(|k, _| !names(k, id));
    }
    #[cfg(feature = "lab")]
    pub fn keys(&self) -> Vec<String> {
        self.counts.keys().cloned().collect()
    }
}

pub struct Limits {
    /// Requests for a page's bytes, by person, display and showing. A page of 500 files loads at once.
    pub reads: Limit,
    /// The same requests, by person alone, however many showings they have open.
    pub reads_person: Limit,
    /// Uploads, by the version being uploaded.
    pub uploads: Limit,
    /// Uploads, by person, however many versions they are uploading at once.
    pub uploads_person: Limit,
    /// Files sent with actions that the person's machines read, by person.
    pub downloads_person: Limit,
}
impl Limits {
    pub fn new() -> Self {
        Limits {
            reads: Limit::new("READS", 3000),
            reads_person: Limit::new("READS_PERSON", 30_000),
            uploads: Limit::new("UPLOADS", 1500),
            uploads_person: Limit::new("UPLOADS_PERSON", 6000),
            downloads_person: Limit::new("DOWNLOADS_PERSON", 600),
        }
    }
    pub fn all(&mut self) -> [&mut Limit; 5] {
        [&mut self.reads, &mut self.reads_person, &mut self.uploads, &mut self.uploads_person, &mut self.downloads_person]
    }
}

#[cfg(test)]
#[test]
fn only_so_many_are_counted_apart() {
    let mut limit = Limit::new("X", 2);
    for n in 0..COUNTED_APART + 10 {
        limit.over(&format!("u{n}"));
    }
    assert!(limit.counts.len() <= COUNTED_APART + 1, "{}", limit.counts.len());
    // Those past them are counted together, and one that was there before is still counted by itself
    assert_eq!((limit.over("one more"), limit.over("u1"), limit.over("u1")), (true, false, true));
}
