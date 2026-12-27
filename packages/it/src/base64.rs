//! Base64, in the letters of a token (`URL`, which fills nothing up) and in those of everything else.

pub const PLAIN: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
pub const URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub fn encode(bytes: &[u8], letters: &[u8; 64]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for three in bytes.chunks(3) {
        let n = three.iter().chain(&[0, 0]).take(3).fold(0u32, |n, b| n << 8 | *b as u32);
        out.extend((0..=three.len()).map(|i| letters[(n >> (18 - 6 * i) & 63) as usize] as char));
        if letters == PLAIN {
            out.extend(std::iter::repeat_n('=', 3 - three.len()));
        }
    }
    out
}
/// The bytes it stands for, or nothing where a letter is none of them.
pub fn decode(said: &str, letters: &[u8; 64]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(said.len() / 4 * 3);
    let (mut n, mut bits) = (0u32, 0);
    for c in said.trim_end_matches('=').bytes() {
        n = n << 6 | letters.iter().position(|l| *l == c)? as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((n >> bits) as u8);
            n &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn there_and_back() {
        for (bytes, plain) in [(&b""[..], ""), (b"a", "YQ=="), (b"ab", "YWI="), (b"abc", "YWJj"), (b"abcd", "YWJjZA=="), (&[0xfb, 0xff], "+/8=")] {
            let url = plain.trim_end_matches('=').replace('+', "-").replace('/', "_");
            assert_eq!((encode(bytes, PLAIN), encode(bytes, URL)), (plain.into(), url.clone()));
            assert_eq!((decode(plain, PLAIN).as_deref(), decode(&url, URL).as_deref()), (Some(bytes), Some(bytes)));
        }
        assert_eq!((decode("a b", PLAIN), decode("-_8", PLAIN), decode("+/8", URL)), (None, None, None));
    }
}
