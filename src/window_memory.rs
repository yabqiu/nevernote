use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    time::{Duration, Instant},
};
use tao::{
    dpi::{PhysicalPosition, PhysicalSize},
    event_loop::EventLoopWindowTarget,
    window::{Window, WindowBuilder},
};

type Frame = (i32, i32, u32, u32);
#[derive(Default, Serialize, Deserialize)]
struct Layout {
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    maximized: BTreeSet<String>,
    // Preserve old windows.json files keyed directly by note ID hash.
    #[serde(flatten)]
    frames: BTreeMap<String, Frame>,
}
pub struct WindowMemory {
    path: PathBuf,
    layout: Layout,
    pub deadline: Option<Instant>,
}
fn key(note: Option<&str>) -> String {
    note.map(|id| format!("{:x}", Sha256::digest(id.as_bytes())))
        .unwrap_or_else(|| "main".into())
}
// AppKit also saves on native termination, which can bypass Tao's final events.
#[cfg(target_os = "macos")]
pub fn restore_native(window: &Window, note: Option<&str>) -> bool {
    use tao::platform::macos::WindowExtMacOS;
    let name = objc2_foundation::NSString::from_str(&format!("Nevernote-{}", key(note)));
    // Called on the main thread while Tao owns the live NSWindow.
    let native = unsafe { &*window.ns_window().cast::<objc2_app_kit::NSWindow>() };
    let restored = native.setFrameUsingName(&name);
    native.setFrameAutosaveName(&name);
    restored
}

// Allow windows spanning displays as long as enough title bar is reachable.
fn reachable((x, y, w, h): Frame, (left, top, width, height): Frame) -> bool {
    let right = (x as i64 + w as i64).min(left as i64 + width as i64);
    w >= 240
        && h >= 180
        && y >= top
        && y as i64 + 48 <= top as i64 + height as i64
        && right - x.max(left) as i64 >= 160
}
impl WindowMemory {
    pub fn new(path: PathBuf) -> Self {
        let layout = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            path,
            layout,
            deadline: None,
        }
    }
    pub fn maximized(&self, note: Option<&str>) -> bool {
        self.layout.maximized.contains(&key(note))
    }
    pub fn restore<T>(
        &self,
        events: &EventLoopWindowTarget<T>,
        note: Option<&str>,
        builder: WindowBuilder,
    ) -> (WindowBuilder, Option<PhysicalPosition<i32>>) {
        let Some(&frame) = self.layout.frames.get(&key(note)) else {
            return (builder, None);
        };
        let (x, y, w, h) = frame;
        for monitor in events.available_monitors() {
            let p = monitor.position();
            let s = monitor.size();
            if reachable(frame, (p.x, p.y, s.width, s.height)) {
                let pos = PhysicalPosition::new(x, y);
                return (
                    builder
                        .with_position(pos)
                        .with_inner_size(PhysicalSize::new(w, h)),
                    Some(pos),
                );
            }
        }
        // Avoid opening offscreen after a display has been disconnected.
        if let Some(screen) = events.primary_monitor() {
            let size = screen.size();
            return (
                builder.with_inner_size(PhysicalSize::new(
                    w.clamp(320, size.width.max(320)),
                    h.clamp(240, size.height.saturating_sub(90).max(240)),
                )),
                None,
            );
        }
        (builder, None)
    }
    pub fn capture(&mut self, note: Option<&str>, window: &Window) {
        if window.is_minimized() || window.fullscreen().is_some() || !window.is_visible() {
            return;
        }
        let id = key(note);
        let changed = if window.is_maximized() {
            self.layout.maximized.insert(id)
        } else {
            let Ok(pos) = window.outer_position() else {
                return;
            };
            let s = window.inner_size();
            if s.width < 240 || s.height < 180 {
                return;
            }
            let frame = (pos.x, pos.y, s.width, s.height);
            let was_maximized = self.layout.maximized.remove(&id);
            self.layout.frames.insert(id, frame) != Some(frame) || was_maximized
        };
        if changed {
            self.deadline = Some(Instant::now() + Duration::from_millis(300));
        }
    }
    pub fn flush(&mut self) {
        if self.deadline.take().is_some() {
            if let Err(e) = crate::write(&self.path, &serde_json::to_vec(&self.layout).unwrap()) {
                eprintln!("Cannot save window positions: {e}");
            }
        }
    }
}
#[test]
fn distinct_window_frames() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("windows.json");
    std::fs::write(&file, br#"{"main":[10,40,800,500]}"#).unwrap();
    let mut memory = WindowMemory::new(file.clone());
    assert_eq!(memory.layout.frames["main"], (10, 40, 800, 500));
    let frame = (-1400, 100, 900, 600);
    assert!(reachable(frame, (-1920, 0, 1920, 1080)));
    assert!(!reachable(frame, (0, 0, 1440, 900)));
    assert!(reachable((-80, 40, 1100, 700), (0, 0, 1440, 900)));
    assert!(!reachable((1400, 40, 1100, 700), (0, 0, 1440, 900)));
    memory.layout.maximized.insert(key(None));
    memory.layout.frames.insert(key(None), (0, 80, 1000, 600));
    memory.layout.frames.insert(key(Some("note")), frame);
    memory.deadline = Some(Instant::now());
    memory.flush();
    let saved = WindowMemory::new(file);
    assert!(saved.maximized(None));
    assert!(!saved.maximized(Some("note")));
    assert_eq!(saved.layout.frames[&key(Some("note"))], frame);
    assert_eq!(saved.layout.frames[&key(None)].2, 1000);
}
