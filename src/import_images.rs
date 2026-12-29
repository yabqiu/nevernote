use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

#[cfg(windows)]
pub fn choose() -> Option<Vec<PathBuf>> {
    rfd::FileDialog::new()
        .add_filter("Markdown", &["md", "markdown", "mdown"])
        .pick_files()
}

#[cfg(target_os = "macos")]
#[allow(deprecated)]
pub fn choose() -> Option<Vec<PathBuf>> {
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{MainThreadMarker, NSArray, NSString};
    let panel = NSOpenPanel::openPanel(MainThreadMarker::new()?);
    panel.setCanChooseDirectories(false);
    panel.setAllowsMultipleSelection(true);
    let types = ["md", "markdown", "mdown"].map(NSString::from_str);
    panel.setAllowedFileTypes(Some(&NSArray::from_retained_slice(&types)));
    if panel.runModal() != NSModalResponseOK {
        return None;
    }
    let urls = panel.URLs();
    let paths: Vec<_> = urls
        .iter()
        .filter_map(|url| url.path().map(|s| PathBuf::from(s.to_string())))
        .collect();
    (!paths.is_empty()).then_some(paths)
}

fn resource(markdown: &Path, reference: &str) -> Option<String> {
    let path = Path::new(reference);
    if path.is_absolute() || reference.contains(':') {
        return None;
    }
    let root = markdown.parent()?.canonicalize().ok()?;
    let mut candidates = vec![root.join(path)];
    // Obsidian may prefix a vault-relative path with the note folder name.
    if let Some(folder) = root.file_name() {
        if let Ok(local) = path.strip_prefix(folder) {
            candidates.push(root.join(local));
        }
    }
    if path.components().count() == 1 {
        // Evernote exports can use bare Obsidian links to a note-specific resource folder.
        let stem = markdown.file_stem()?.to_str()?;
        let normalized = stem.replace(char::is_whitespace, "_");
        for name in [normalized.as_str(), stem] {
            candidates.push(
                root.join("_resources")
                    .join(format!("{name}.resources"))
                    .join(path),
            );
        }
        for sub in ["attachments", "assets", "images", "_resources"] {
            candidates.push(root.join(sub).join(path));
        }
    }
    let file = candidates
        .into_iter()
        .filter_map(|p| p.canonicalize().ok())
        .find(|p| p.starts_with(&root) && p.is_file())?;
    if file.metadata().ok()?.len() > 32 * 1024 * 1024 {
        return None;
    }
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let b = std::fs::read(file).ok()?;
    if include_str!("attachment-types.txt")
        .split_whitespace()
        .any(|item| item == ext)
    {
        return Some(format!(
            "data:application/octet-stream;base64,{}",
            STANDARD.encode(b)
        ));
    }
    image_data(&b)
}

pub fn download(url: &str) -> Result<String, &'static str> {
    if !url.starts_with("https://") || url.chars().any(char::is_control) {
        return Err("Enter an HTTPS image URL.");
    }
    let bytes = crate::https::fetch(url, 20 * 1024 * 1024)
        .map_err(|_| "Download failed. Check the link and the 20 MB size limit.")?;
    image_data(&bytes).ok_or("Use a direct link to a PNG, JPEG, GIF or WebP image.")
}

pub(crate) fn image_data(b: &[u8]) -> Option<String> {
    let ty = if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if b.starts_with(&[255, 216, 255]) {
        "jpeg"
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        "gif"
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        "webp"
    } else {
        return None;
    };
    Some(format!("data:image/{ty};base64,{}", STANDARD.encode(b)))
}

pub fn resolve(markdown: &Path, refs: &Value) -> Value {
    let mut result = json!({});
    if let Some(paths) = refs.as_array() {
        for name in paths.iter().filter_map(Value::as_str) {
            if let Some(url) = resource(markdown, name) {
                result[name] = Value::String(url);
            }
        }
    }
    result
}

#[test]
fn relative_images() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("Evernote");
    std::fs::create_dir_all(dir.join("_resources")).unwrap();
    std::fs::write(dir.join("_resources/a.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    std::fs::write(tmp.path().join("private.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    let note = dir.join("Quick Tricks.md");
    let folder = dir.join("_resources/Quick_Tricks.resources");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("photo.jpg"), [255, 216, 255]).unwrap();
    assert!(resource(&note, "photo.jpg").is_some());
    assert!(resource(&dir.join("Other.md"), "photo.jpg").is_none());
    assert!(resource(&note, "Evernote/_resources/a.png").is_some());
    assert!(resource(&note, "_resources/a.png").is_some());
    assert!(resource(&note, "../private.png").is_none());
}

pub fn read_markdown(files: &[PathBuf]) -> Value {
    Value::Array(
        files
            .iter()
            .map(|file| {
                let name = file.file_name().unwrap_or_default().to_string_lossy();
                if file.is_file() {
                    if let Ok(text) = std::fs::read_to_string(file) {
                        return json!({"name":name,"text":text});
                    }
                }
                json!({"name":name,"error":true})
            })
            .collect(),
    )
}

pub fn resolve_batch(files: &[PathBuf], paths: &Value) -> Value {
    Value::Array(
        files
            .iter()
            .enumerate()
            .map(|(i, file)| resolve(file, &paths[i]))
            .collect(),
    )
}

#[test]
fn batch_keeps_each_files_images_separate() {
    let tmp = tempfile::tempdir().unwrap();
    let files = ["one", "two"].map(|folder| {
        let dir = tmp.path().join(folder);
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("same.jpg"), [255, 216, 255, folder.as_bytes()[0]]).unwrap();
        let md = dir.join("note.md");
        std::fs::write(&md, " ![[same.jpg]]").unwrap();
        md
    });
    let images = resolve_batch(&files, &json!([["same.jpg"], ["same.jpg"]]));
    assert!(images[0]["same.jpg"].is_string() && images[1]["same.jpg"].is_string());
    assert_ne!(images[0]["same.jpg"], images[1]["same.jpg"]);
}

#[test]
fn import_note_attachments() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Evernote");
    let folder = root.join("_resources/Mockito_@InjectMocks_中文.resources");
    std::fs::create_dir_all(&folder).unwrap();
    let note = root.join("Mockito @InjectMocks 中文.md");
    std::fs::write(folder.join("Archive.zip"), b"abc").unwrap();
    std::fs::write(folder.join("mockito-extensions.zip"), b"def").unwrap();
    std::fs::write(tmp.path().join("private.zip"), b"secret").unwrap();
    for (path, bytes) in [
        (
            "Evernote/_resources/Mockito_@InjectMocks_中文.resources/Archive.zip",
            "YWJj",
        ),
        ("mockito-extensions.zip", "ZGVm"),
    ] {
        assert_eq!(
            resource(&note, path).unwrap(),
            format!("data:application/octet-stream;base64,{bytes}")
        );
    }
    assert!(resource(&note, "../private.zip").is_none());
    assert!(resource(&note, "missing.zip").is_none());
}

#[test]
fn launch_attachment_with_dotted_stem() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = tmp
        .path()
        .join("_resources/One_Step_Debug.launch.resources");
    std::fs::create_dir_all(&folder).unwrap();
    let name = "One Step Debug.launch";
    let bytes = b"<launchConfiguration/>";
    std::fs::write(folder.join(name), bytes).unwrap();
    let note = tmp.path().join("One Step Debug.launch.md");
    assert_eq!(
        resource(&note, name).unwrap(),
        format!(
            "data:application/octet-stream;base64,{}",
            STANDARD.encode(bytes)
        )
    );
}
