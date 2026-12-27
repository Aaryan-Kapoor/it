//! The bytes a gzip file was packed from. The site is packed so as It is built, and nearly every
//! caller takes it as it is: this is for the few that do not. What it reads is It's own.

const LENGTHS: [(u16, u8); 29] = [
    (3, 0),
    (4, 0),
    (5, 0),
    (6, 0),
    (7, 0),
    (8, 0),
    (9, 0),
    (10, 0),
    (11, 1),
    (13, 1),
    (15, 1),
    (17, 1),
    (19, 2),
    (23, 2),
    (27, 2),
    (31, 2),
    (35, 3),
    (43, 3),
    (51, 3),
    (59, 3),
    (67, 4),
    (83, 4),
    (99, 4),
    (115, 4),
    (131, 5),
    (163, 5),
    (195, 5),
    (227, 5),
    (258, 0),
];
const DISTANCES: [(u16, u8); 30] = [
    (1, 0),
    (2, 0),
    (3, 0),
    (4, 0),
    (5, 1),
    (7, 1),
    (9, 2),
    (13, 2),
    (17, 3),
    (25, 3),
    (33, 4),
    (49, 4),
    (65, 5),
    (97, 5),
    (129, 6),
    (193, 6),
    (257, 7),
    (385, 7),
    (513, 8),
    (769, 8),
    (1025, 9),
    (1537, 9),
    (2049, 10),
    (3073, 10),
    (4097, 11),
    (6145, 11),
    (8193, 12),
    (12289, 12),
    (16385, 13),
    (24577, 13),
];

struct Bits<'a> {
    from: &'a [u8],
    held: u32,
    count: u32,
}
impl Bits<'_> {
    fn take(&mut self, n: u32) -> Option<u32> {
        while self.count < n {
            let (first, rest) = self.from.split_first()?;
            self.held |= (*first as u32) << self.count;
            self.count += 8;
            self.from = rest;
        }
        let got = self.held & ((1 << n) - 1);
        self.held >>= n;
        self.count -= n;
        Some(got)
    }
}
/// A code by how many of each length there are, and what each stands for in order.
struct Code {
    counts: [u16; 16],
    stands: Vec<u16>,
}
impl Code {
    fn of(lengths: &[u8]) -> Code {
        let mut counts = [0; 16];
        lengths.iter().for_each(|l| counts[*l as usize] += 1);
        counts[0] = 0;
        let mut stands: Vec<u16> = (0..lengths.len() as u16).filter(|i| lengths[*i as usize] > 0).collect();
        stands.sort_by_key(|i| lengths[*i as usize]);
        Code { counts, stands }
    }
    fn read(&self, bits: &mut Bits) -> Option<u16> {
        let (mut code, mut first, mut index) = (0i32, 0i32, 0i32);
        for count in &self.counts[1..] {
            code |= bits.take(1)? as i32;
            let count = *count as i32;
            if code - count < first {
                return self.stands.get((index + code - first) as usize).copied();
            }
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        None
    }
}
/// Nothing where it is not such a file.
pub fn unzipped(b: &[u8]) -> Option<Vec<u8>> {
    // As it is packed here: a head of ten bytes with no name or note in it, and eight bytes behind
    if b.len() < 18 || b[..4] != [31, 139, 8, 0] {
        return None;
    }
    let long = u32::from_le_bytes(b[b.len() - 4..].try_into().ok()?) as usize;
    let mut bits = Bits { from: &b[10..b.len() - 8], held: 0, count: 0 };
    let mut out: Vec<u8> = Vec::with_capacity(long);
    loop {
        let last = bits.take(1)? == 1;
        let kind = bits.take(2)?;
        if kind == 0 {
            (bits.held, bits.count) = (0, 0);
            let n = u16::from_le_bytes([*bits.from.first()?, *bits.from.get(1)?]) as usize;
            out.extend_from_slice(bits.from.get(4..4 + n)?);
            bits.from = &bits.from[4 + n..];
        } else {
            let (words, places) = if kind == 1 {
                let fixed: Vec<u8> = (0..288)
                    .map(|i| match i {
                        0..144 => 8,
                        144..256 => 9,
                        256..280 => 7,
                        _ => 8,
                    })
                    .collect();
                (Code::of(&fixed), Code::of(&[5; 30]))
            } else {
                let (n, d, c) = (bits.take(5)? as usize + 257, bits.take(5)? as usize + 1, bits.take(4)? as usize + 4);
                let mut lengths = [0; 19];
                for at in [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].into_iter().take(c) {
                    lengths[at] = bits.take(3)? as u8;
                }
                let code = Code::of(&lengths);
                let mut lengths: Vec<u8> = vec![];
                while lengths.len() < n + d {
                    let (what, times) = match code.read(&mut bits)? {
                        16 => (*lengths.last()?, 3 + bits.take(2)?),
                        17 => (0, 3 + bits.take(3)?),
                        18 => (0, 11 + bits.take(7)?),
                        l => (l as u8, 1),
                    };
                    lengths.extend((0..times).map(|_| what));
                }
                (Code::of(&lengths[..n]), Code::of(&lengths[n..n + d]))
            };
            loop {
                match words.read(&mut bits)? {
                    c @ 0..256 => out.push(c as u8),
                    256 => break,
                    l => {
                        let (base, more) = *LENGTHS.get(l as usize - 257)?;
                        let long = base as usize + bits.take(more as u32)? as usize;
                        let (base, more) = *DISTANCES.get(places.read(&mut bits)? as usize)?;
                        let from = out.len().checked_sub(base as usize + bits.take(more as u32)? as usize)?;
                        for i in from..from + long {
                            out.push(out[i]);
                        }
                    }
                }
            }
        }
        if last {
            return (out.len() == long).then_some(out);
        }
    }
}
