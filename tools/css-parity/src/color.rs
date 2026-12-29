//! Colour parsing (all named colours, hex, rgb, hsl, hwb, lab/lch, oklab/oklch).

#[derive(Debug, Clone, Copy)]
pub struct Rgba {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub a: f64,
}

#[rustfmt::skip]
const NAMED: &[(&str, u32)] = &[
    ("aliceblue",0xf0f8ff),("antiquewhite",0xfaebd7),("aqua",0x00ffff),("aquamarine",0x7fffd4),("azure",0xf0ffff),
    ("beige",0xf5f5dc),("bisque",0xffe4c4),("black",0x000000),("blanchedalmond",0xffebcd),("blue",0x0000ff),
    ("blueviolet",0x8a2be2),("brown",0xa52a2a),("burlywood",0xdeb887),("cadetblue",0x5f9ea0),("chartreuse",0x7fff00),
    ("chocolate",0xd2691e),("coral",0xff7f50),("cornflowerblue",0x6495ed),("cornsilk",0xfff8dc),("crimson",0xdc143c),
    ("cyan",0x00ffff),("darkblue",0x00008b),("darkcyan",0x008b8b),("darkgoldenrod",0xb8860b),("darkgray",0xa9a9a9),
    ("darkgreen",0x006400),("darkgrey",0xa9a9a9),("darkkhaki",0xbdb76b),("darkmagenta",0x8b008b),("darkolivegreen",0x556b2f),
    ("darkorange",0xff8c00),("darkorchid",0x9932cc),("darkred",0x8b0000),("darksalmon",0xe9967a),("darkseagreen",0x8fbc8f),
    ("darkslateblue",0x483d8b),("darkslategray",0x2f4f4f),("darkslategrey",0x2f4f4f),("darkturquoise",0x00ced1),("darkviolet",0x9400d3),
    ("deeppink",0xff1493),("deepskyblue",0x00bfff),("dimgray",0x696969),("dimgrey",0x696969),("dodgerblue",0x1e90ff),
    ("firebrick",0xb22222),("floralwhite",0xfffaf0),("forestgreen",0x228b22),("fuchsia",0xff00ff),("gainsboro",0xdcdcdc),
    ("ghostwhite",0xf8f8ff),("gold",0xffd700),("goldenrod",0xdaa520),("gray",0x808080),("green",0x008000),
    ("greenyellow",0xadff2f),("grey",0x808080),("honeydew",0xf0fff0),("hotpink",0xff69b4),("indianred",0xcd5c5c),
    ("indigo",0x4b0082),("ivory",0xfffff0),("khaki",0xf0e68c),("lavender",0xe6e6fa),("lavenderblush",0xfff0f5),
    ("lawngreen",0x7cfc00),("lemonchiffon",0xfffacd),("lightblue",0xadd8e6),("lightcoral",0xf08080),("lightcyan",0xe0ffff),
    ("lightgoldenrodyellow",0xfafad2),("lightgray",0xd3d3d3),("lightgreen",0x90ee90),("lightgrey",0xd3d3d3),("lightpink",0xffb6c1),
    ("lightsalmon",0xffa07a),("lightseagreen",0x20b2aa),("lightskyblue",0x87cefa),("lightslategray",0x778899),("lightslategrey",0x778899),
    ("lightsteelblue",0xb0c4de),("lightyellow",0xffffe0),("lime",0x00ff00),("limegreen",0x32cd32),("linen",0xfaf0e6),
    ("magenta",0xff00ff),("maroon",0x800000),("mediumaquamarine",0x66cdaa),("mediumblue",0x0000cd),("mediumorchid",0xba55d3),
    ("mediumpurple",0x9370db),("mediumseagreen",0x3cb371),("mediumslateblue",0x7b68ee),("mediumspringgreen",0x00fa9a),("mediumturquoise",0x48d1cc),
    ("mediumvioletred",0xc71585),("midnightblue",0x191970),("mintcream",0xf5fffa),("mistyrose",0xffe4e1),("moccasin",0xffe4b5),
    ("navajowhite",0xffdead),("navy",0x000080),("oldlace",0xfdf5e6),("olive",0x808000),("olivedrab",0x6b8e23),
    ("orange",0xffa500),("orangered",0xff4500),("orchid",0xda70d6),("palegoldenrod",0xeee8aa),("palegreen",0x98fb98),
    ("paleturquoise",0xafeeee),("palevioletred",0xdb7093),("papayawhip",0xffefd5),("peachpuff",0xffdab9),("peru",0xcd853f),
    ("pink",0xffc0cb),("plum",0xdda0dd),("powderblue",0xb0e0e6),("purple",0x800080),("rebeccapurple",0x663399),
    ("red",0xff0000),("rosybrown",0xbc8f8f),("royalblue",0x4169e1),("saddlebrown",0x8b4513),("salmon",0xfa8072),
    ("sandybrown",0xf4a460),("seagreen",0x2e8b57),("seashell",0xfff5ee),("sienna",0xa0522d),("silver",0xc0c0c0),
    ("skyblue",0x87ceeb),("slateblue",0x6a5acd),("slategray",0x708090),("slategrey",0x708090),("snow",0xfffafa),
    ("springgreen",0x00ff7f),("steelblue",0x4682b4),("tan",0xd2b48c),("teal",0x008080),("thistle",0xd8bfd8),
    ("tomato",0xff6347),("turquoise",0x40e0d0),("violet",0xee82ee),("wheat",0xf5deb3),("white",0xffffff),
    ("whitesmoke",0xf5f5f5),("yellow",0xffff00),("yellowgreen",0x9acd32),
];

pub const FUNCTIONS: &[&str] = &[
    "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color",
];

pub fn named(s: &str) -> Option<Rgba> {
    let l = s.to_ascii_lowercase();
    let i = NAMED.binary_search_by(|(n, _)| n.cmp(&l.as_str())).ok()?;
    let v = NAMED[i].1;
    Some(Rgba {
        r: f64::from(v >> 16 & 255),
        g: f64::from(v >> 8 & 255),
        b: f64::from(v & 255),
        a: 1.0,
    })
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - (((h / 60.0) % 2.0) - 1.0).abs());
    let m = l - c / 2.0;
    let (r, g, b) = match (h / 60.0) as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    (
        (r + m) * 255.0,
        (g + m) * 255.0,
        (b + m) * 255.0,
    )
}

fn gamma(v: f64) -> f64 {
    let c = v.clamp(0.0, 1.0);
    let s = if c <= 0.003_130_8 {
        12.92 * c
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    };
    (s * 255.0).round()
}

fn oklab_to_rgb(l: f64, a: f64, b: f64) -> (f64, f64, f64) {
    let l3 = (l + 0.396_337_777_4 * a + 0.215_803_757_3 * b).powi(3);
    let m3 = (l - 0.105_561_345_8 * a - 0.063_854_172_8 * b).powi(3);
    let s3 = (l - 0.089_484_177_5 * a - 1.291_485_548 * b).powi(3);
    (
        gamma(4.076_741_662_1 * l3 - 3.307_711_591_3 * m3 + 0.230_969_929_2 * s3),
        gamma(-1.268_438_004_6 * l3 + 2.609_757_401_1 * m3 - 0.341_319_396_5 * s3),
        gamma(-0.004_196_086_3 * l3 - 0.703_418_614_7 * m3 + 1.707_614_701 * s3),
    )
}

/// CIE Lab (D50) to sRGB, used only for nearest-token suggestions.
fn lab_to_rgb(l: f64, a: f64, b: f64) -> (f64, f64, f64) {
    let fy = (l + 16.0) / 116.0;
    let inv = |f: f64| {
        if f.powi(3) > 0.008_856 {
            f.powi(3)
        } else {
            (116.0 * f - 16.0) / 903.3
        }
    };
    let (x, y, z) = (0.964_22 * inv(fy + a / 500.0), inv(fy), 0.825_21 * inv(fy - b / 200.0));
    (
        gamma(3.133_856 * x - 1.616_867 * y - 0.490_615 * z),
        gamma(-0.978_768 * x + 1.916_141 * y + 0.033_454 * z),
        gamma(0.071_945 * x - 0.228_991 * y + 1.405_243 * z),
    )
}

/// A number or percentage; `full` is what 100% stands for. `none` is zero.
fn channel(p: &str, full: f64) -> Option<f64> {
    if p == "none" {
        return Some(0.0);
    }
    let v = match p.strip_suffix('%') {
        Some(pct) => pct.parse::<f64>().ok()? / 100.0 * full,
        None => p.parse::<f64>().ok()?,
    };
    v.is_finite().then_some(v)
}

fn hue(p: &str) -> Option<f64> {
    if p == "none" {
        return Some(0.0);
    }
    let units = [("deg", 1.0), ("grad", 0.9), ("rad", 180.0 / std::f64::consts::PI), ("turn", 360.0)];
    let (num, k) = units
        .iter()
        .find_map(|(u, k)| p.strip_suffix(u).map(|n| (n, *k)))
        .unwrap_or((p, 1.0));
    let h = num.parse::<f64>().ok()? * k;
    h.is_finite().then(|| h.rem_euclid(360.0))
}

pub fn parse(raw: &str) -> Option<Rgba> {
    let s = raw.trim().to_ascii_lowercase();
    if let Some(c) = named(&s) {
        return Some(c);
    }
    if let Some(hex) = s.strip_prefix('#') {
        if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let digits: Vec<u32> = hex.chars().filter_map(|c| c.to_digit(16)).collect();
        let v: Vec<f64> = match digits.len() {
            3 | 4 => digits.iter().map(|d| f64::from(d * 17)).collect(),
            6 | 8 => digits.chunks(2).map(|p| f64::from(p[0] * 16 + p[1])).collect(),
            _ => return None,
        };
        let a = v.get(3).map_or(1.0, |a| a / 255.0);
        return Some(Rgba { r: v[0], g: v[1], b: v[2], a });
    }

    let (name, rest) = s.split_once('(')?;
    let inner = rest.strip_suffix(')')?;
    let parts: Vec<&str> = inner
        .split(|c: char| c == ',' || c == '/' || c.is_ascii_whitespace())
        .filter(|p| !p.is_empty())
        .collect();
    if name == "color" {
        if !(4..=5).contains(&parts.len()) || parts[0] != "srgb" {
            return None;
        }
        let a = match parts.get(4) {
            Some(p) => channel(p, 1.0)?.clamp(0.0, 1.0),
            None => 1.0,
        };
        let c = |i: usize| channel(parts[i], 1.0).map(|v| (v.clamp(0.0, 1.0) * 255.0).round());
        return Some(Rgba { r: c(1)?, g: c(2)?, b: c(3)?, a });
    }
    if !(3..=4).contains(&parts.len()) {
        return None;
    }
    let a = match parts.get(3) {
        Some(p) => channel(p, 1.0)?.clamp(0.0, 1.0),
        None => 1.0,
    };
    let (r, g, b) = match name {
        "rgb" | "rgba" => (
            channel(parts[0], 255.0)?.clamp(0.0, 255.0),
            channel(parts[1], 255.0)?.clamp(0.0, 255.0),
            channel(parts[2], 255.0)?.clamp(0.0, 255.0),
        ),
        "hsl" | "hsla" => hsl_to_rgb(
            hue(parts[0])?,
            (channel(parts[1], 100.0)? / 100.0).clamp(0.0, 1.0),
            (channel(parts[2], 100.0)? / 100.0).clamp(0.0, 1.0),
        ),
        "hwb" => {
            let h = hue(parts[0])?;
            let w = (channel(parts[1], 100.0)? / 100.0).clamp(0.0, 1.0);
            let k = (channel(parts[2], 100.0)? / 100.0).clamp(0.0, 1.0);
            if w + k >= 1.0 {
                let gray = w / (w + k) * 255.0;
                (gray, gray, gray)
            } else {
                let (r, g, b) = hsl_to_rgb(h, 1.0, 0.5);
                let f = |v: f64| (v / 255.0 * (1.0 - w - k) + w) * 255.0;
                (f(r), f(g), f(b))
            }
        }
        "oklab" => oklab_to_rgb(channel(parts[0], 1.0)?, channel(parts[1], 0.4)?, channel(parts[2], 0.4)?),
        "oklch" => {
            let (c, h) = (channel(parts[1], 0.4)?, hue(parts[2])?.to_radians());
            oklab_to_rgb(channel(parts[0], 1.0)?, c * h.cos(), c * h.sin())
        }
        "lab" => lab_to_rgb(channel(parts[0], 100.0)?, channel(parts[1], 125.0)?, channel(parts[2], 125.0)?),
        "lch" => {
            let (c, h) = (channel(parts[1], 150.0)?, hue(parts[2])?.to_radians());
            lab_to_rgb(channel(parts[0], 100.0)?, c * h.cos(), c * h.sin())
        }
        _ => return None,
    };
    Some(Rgba { r, g, b, a })
}

/// Notations that all mean an exact sRGB colour can be swapped for each other.
/// Wide-gamut notations are only equal when written identically, because the
/// sRGB conversion clips colours outside the gamut.
pub fn family(raw: &str) -> String {
    let s = raw.trim().to_ascii_lowercase();
    let wide = ["lab(", "lch(", "oklab(", "oklch(", "color("];
    if wide.iter().any(|p| s.starts_with(p)) || s.contains("none") {
        s.split_whitespace().collect::<Vec<_>>().join(" ")
    } else {
        "srgb".to_string()
    }
}

pub fn distance(c1: Rgba, c2: Rgba) -> f64 {
    let r_mean = (c1.r + c2.r) * 0.5;
    let (dr, dg, db) = (c1.r - c2.r, c1.g - c2.g, c1.b - c2.b);
    let da = (c1.a - c2.a) * 255.0;
    ((2.0 + r_mean / 256.0) * dr * dr
        + 4.0 * dg * dg
        + (2.0 + (255.0 - r_mean) / 256.0) * db * db
        + da * da)
        .sqrt()
}
