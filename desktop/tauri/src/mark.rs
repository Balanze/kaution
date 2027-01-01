//! The brand's mark for the icon beside the clock, drawn from the shapes of the dashboard's web/logo.svg.

/// Calm is the "i" of Home's badge: the "!" turned upside down.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Look {
    NeedsYou,
    Calm,
    Faded,
}

const WIDE: f32 = 322.0;
const HIGH: f32 = 480.0;
const RED: [u8; 3] = [0xD3, 0x20, 0x2C];
const BANG: [&[(f32, f32)]; 2] = [&[(0., 0.), (104., 0.), (86., 360.), (18., 360.)], &[(8., 392.), (96., 392.), (96., 480.), (8., 480.)]];
const ANGLE: &[(f32, f32)] = &[(128., 178.), (322., 0.), (322., 124.), (195.6, 240.), (322., 356.), (322., 480.), (128., 302.)];

fn inside(shape: &[(f32, f32)], x: f32, y: f32) -> bool {
    let mut is_in = false;
    let mut before = shape[shape.len() - 1];
    for &point in shape {
        if (point.1 > y) != (before.1 > y) && x < (before.0 - point.0) * (y - point.1) / (before.1 - point.1) + point.0 {
            is_in = !is_in;
        }
        before = point;
    }
    is_in
}

/// A square picture, four bytes a pixel. `dark` is the taskbar's colour, so the rest of the mark shows on it.
pub fn draw(look: Look, dark: bool, size: u32) -> Vec<u8> {
    const FINE: u32 = 8; // looks at each pixel in 8 x 8 places, for smooth edges
    let plain = if dark { [255; 3] } else { [0x17, 0x18, 0x1a] };
    let scale = HIGH / size as f32;
    let left = (size as f32 * scale - WIDE) / 2.0;
    let mut picture = Vec::with_capacity((size * size * 4) as usize);
    for row in 0..size {
        for column in 0..size {
            let (mut bang, mut angle) = (0, 0);
            for step in 0..FINE * FINE {
                let x = (column as f32 + (step % FINE) as f32 / FINE as f32 + 0.5 / FINE as f32) * scale - left;
                let y = (row as f32 + (step / FINE) as f32 / FINE as f32 + 0.5 / FINE as f32) * scale;
                let (bx, by) = if look == Look::NeedsYou { (x, y) } else { (104.0 - x, HIGH - y) };
                if BANG.iter().any(|shape| inside(shape, bx, by)) {
                    bang += 1;
                } else if inside(ANGLE, x, y) {
                    angle += 1;
                }
            }
            let colour = if bang > angle && look == Look::NeedsYou { RED } else { plain };
            let cover = (bang + angle) * 255 / (FINE * FINE);
            picture.extend_from_slice(&colour);
            picture.push(if look == Look::Faded { cover * 45 / 100 } else { cover } as u8);
        }
    }
    picture
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reds(picture: &[u8]) -> usize {
        picture.chunks(4).filter(|p| p[..3] == RED && p[3] > 200).count()
    }

    #[test]
    fn red_only_when_something_needs_you() {
        assert!(reds(&draw(Look::NeedsYou, true, 32)) > 50);
        assert_eq!(reds(&draw(Look::Calm, true, 32)), 0);
        assert_eq!(reds(&draw(Look::Faded, false, 32)), 0);
    }

    #[test]
    fn the_shape_changes_too() {
        let alpha = |look| draw(look, true, 32).chunks(4).map(|p| p[3]).collect::<Vec<_>>();
        assert_ne!(alpha(Look::NeedsYou), alpha(Look::Calm));
        assert!(alpha(Look::Faded).iter().all(|a| *a < 120));
    }
}
