//! Maps and sets whose order nobody outside can foresee, as Rust's own are, by a number of this
//! run's own. Rust's take theirs from a library that Windows then loads for every start of this
//! program, a hook's too that keeps no map, and nearly a tenth of the time a hook takes went there
//! (`built.mjs` holds which libraries that may be).

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, DefaultHasher, Hasher};
use std::sync::OnceLock;

pub type Map<K, V> = HashMap<K, V, Seed>;
pub type Set<T> = HashSet<T, Seed>;

#[derive(Clone, Copy)]
pub struct Seed(u64);
impl Default for Seed {
    fn default() -> Seed {
        static SEED: OnceLock<Seed> = OnceLock::new();
        *SEED.get_or_init(|| {
            let mut chance = [0; 8];
            crate::sys::random(&mut chance);
            Seed(u64::from_le_bytes(chance))
        })
    }
}
impl BuildHasher for Seed {
    type Hasher = DefaultHasher;
    fn build_hasher(&self) -> DefaultHasher {
        let mut hasher = DefaultHasher::new();
        hasher.write_u64(self.0);
        hasher
    }
}
