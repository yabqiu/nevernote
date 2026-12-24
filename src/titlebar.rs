use tao::window::{Theme, Window, WindowBuilder};

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Palette {
    rail: [u8; 3],
    text: [u8; 3],
    system: bool,
}

impl Palette {
    pub fn from_settings(settings: &serde_json::Value) -> Self {
        // Match --ui-rail and --ui-text before the WebView's first paint.
        let (rail, text) = match settings["theme"].as_str() {
            Some("dark") => (0x1d2028, 0xe5e9f2),
            Some("system" | "frost") => (0xeef1f6, 0x1d2735),
            Some("ocean") => (0xedf6fc, 0x19364b),
            Some("paper") => (0xf6f0e5, 0x3e342a),
            Some("rose") => (0xfbf2f6, 0x412b39),
            Some("graphite") => (0xf3f4f5, 0x24282e),
            _ => (0xf5f7fc, 0x242942),
        };
        let rgb = |hex: u32| [(hex >> 16) as u8, (hex >> 8) as u8, hex as u8];
        Self {
            rail: rgb(rail),
            text: rgb(text),
            system: settings["theme"] == "system",
        }
    }

    fn appearance(self) -> Option<Theme> {
        if self.system {
            None
        } else if self.rail[0] < 128 {
            Some(Theme::Dark)
        } else {
            Some(Theme::Light)
        }
    }

    pub fn configure(self, builder: WindowBuilder) -> WindowBuilder {
        let [r, g, b] = self.rail;
        let builder = builder
            .with_theme(self.appearance())
            .with_background_color((r, g, b, 255));
        #[cfg(target_os = "macos")]
        {
            use tao::platform::macos::WindowBuilderExtMacOS;
            return builder.with_titlebar_transparent(true);
        }
        #[cfg(not(target_os = "macos"))]
        builder
    }

    pub fn apply(mut self, window: &Window) {
        window.set_theme(self.appearance());
        if self.system && window.theme() == Theme::Dark {
            self = Self::from_settings(&serde_json::json!({"theme":"dark"}));
        }
        self.paint(window);
    }

    pub fn system_changed(self, window: &Window, theme: Theme) {
        if self.system {
            let name = if theme == Theme::Dark {
                "dark"
            } else {
                "frost"
            };
            Self::from_settings(&serde_json::json!({"theme":name})).paint(window);
        }
    }

    fn paint(self, window: &Window) {
        let [r, g, b] = self.rail;
        window.set_background_color(Some((r, g, b, 255)));
        #[cfg(windows)]
        {
            use tao::platform::windows::WindowExtWindows;
            use windows_sys::Win32::Graphics::Dwm::{
                DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DwmSetWindowAttribute,
            };
            for (attr, [r, g, b]) in [
                (DWMWA_CAPTION_COLOR, self.rail),
                (DWMWA_TEXT_COLOR, self.text),
            ] {
                let color = u32::from_le_bytes([r, g, b, 0]);
                // DWM copies the COLORREF during this call. Older systems keep
                // their native colors when the attribute isn't supported.
                unsafe {
                    DwmSetWindowAttribute(
                        window.hwnd() as _,
                        attr as u32,
                        std::ptr::from_ref(&color).cast(),
                        std::mem::size_of_val(&color) as u32,
                    );
                }
            }
        }
    }
}

#[test]
fn native_colors_match_web_themes() {
    let css = include_str!("index.html").replace(' ', "");
    for theme in [
        "indigo", "ocean", "paper", "rose", "graphite", "frost", "dark",
    ] {
        let palette = Palette::from_settings(&serde_json::json!({"theme":theme}));
        let selector = format!("[data-theme=\"{theme}\"]{{");
        let block = css
            .split_once(&selector)
            .unwrap()
            .1
            .split_once('}')
            .unwrap()
            .0;
        for (key, [r, g, b]) in [("rail", palette.rail), ("text", palette.text)] {
            assert!(
                block.contains(&format!("--ui-{key}:#{r:02x}{g:02x}{b:02x}")),
                "{theme} {key}"
            );
        }
    }
}
