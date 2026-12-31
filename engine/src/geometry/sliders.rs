//! BMI2 slider attacks. Index each line separately so even a ten-square
//! line needs at most eight occupancy bits.
use super::{Bits, RAYS, Sq};
use std::arch::x86_64::_pext_u64;

impl Sq {
    #[inline(always)]
    pub(super) fn axis(self, axis: usize, occ: Bits) -> Bits {
        let line = &SLIDERS.lines[self.i()][axis];
        // SAFETY: this module is only built with BMI2 enabled. Concatenate
        // the two packed halves in increasing square order.
        let index = unsafe {
            _pext_u64(occ as u64, line.mask as u64)
                | _pext_u64((occ >> 64) as u64, (line.mask >> 64) as u64) << line.shift
        };
        SLIDERS.attacks[line.offset + index as usize]
    }
}

#[derive(Clone, Copy)]
struct Line {
    mask: Bits,
    shift: u32,
    offset: usize,
}

// Each pair of 32-byte line descriptors (rook or bishop) fits in
// one cache line when the table starts on a 64-byte boundary.
#[repr(align(64))]
struct Sliders {
    lines: [[Line; 4]; 100],
    attacks: [Bits; 38_912],
}

static SLIDERS: Sliders = {
    let empty = Line {
        mask: 0,
        shift: 0,
        offset: 0,
    };
    let mut table = Sliders {
        lines: [[empty; 4]; 100],
        attacks: [0; 38_912],
    };
    let mut offset = 0;
    let mut i = 0;
    while i < 100 {
        let square = Sq(i as u8);
        let mut axis = 0;
        while axis < 4 {
            let d = [0, 1, 4, 5][axis];
            let step = [10, 1, 11, 9][axis];
            let forward = RAYS[i][d];
            let back = RAYS[i][d + 2];
            // The square at the far end is attacked whether occupied or empty.
            let mask = (forward & (forward >> step)) | (back & (back << step));
            table.lines[i][axis] = Line {
                mask,
                shift: (mask as u64).count_ones(),
                offset,
            };
            // Enumerate subsets in the order produced by PEXT.
            let mut occ: Bits = 0;
            loop {
                table.attacks[offset] = square.ray(d, occ) | square.ray(d + 2, occ);
                offset += 1;
                occ = occ.wrapping_sub(mask) & mask;
                if occ == 0 {
                    break;
                }
            }
            axis += 1;
        }
        i += 1;
    }
    assert!(offset == table.attacks.len());
    table
};
