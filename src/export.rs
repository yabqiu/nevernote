use crate::vault::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{fs, io::Write, path::Path};

#[cfg(target_os = "macos")]
pub fn folder(prompt: &str) -> Option<std::path::PathBuf> {
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{MainThreadMarker, NSString};
    let panel = NSOpenPanel::openPanel(MainThreadMarker::new()?);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(false);
    panel.setCanCreateDirectories(true);
    panel.setMessage(Some(&NSString::from_str(prompt)));
    if panel.runModal() != NSModalResponseOK {
        return None;
    }
    Some(panel.URL()?.path()?.to_string().into())
}
#[cfg(windows)]
pub fn folder(prompt: &str) -> Option<std::path::PathBuf> {
    rfd::FileDialog::new().set_title(prompt).pick_folder()
}

fn name(v: &Value) -> Result<&str> {
    let n = v.as_str().ok_or("Missing filename")?;
    if n.len() > 250
        || n.is_empty()
        || n.contains(['/', '\\', ':', '\0'])
        || n.ends_with(['.', ' '])
    {
        return Err("Invalid export filename".into());
    }
    Ok(n)
}
pub fn write_note(dir: &Path, msg: &Value) -> Result<()> {
    let file = name(&msg["file"])?;
    let (stem, ext) = file.rsplit_once('.').ok_or("Missing extension")?;
    let content = match ext {
        "md" => msg["markdown"]
            .as_str()
            .ok_or("Missing Markdown")?
            .as_bytes()
            .to_vec(),
        "html" => msg["html"]
            .as_str()
            .ok_or("Missing HTML")?
            .as_bytes()
            .to_vec(),
        "pdf" => print_pdf(msg["html"].as_str().ok_or("Missing HTML")?)?,
        _ => return Err("Invalid export format".into()),
    };
    let assets = msg["assets"].as_array().ok_or("Missing assets")?;
    if !assets.is_empty() {
        let folder = dir.join(format!("{stem}.assets"));
        fs::create_dir(&folder)?;
        for asset in assets {
            let bytes = STANDARD.decode(asset["bytes"].as_str().ok_or("Invalid file data")?)?;
            fs::File::create_new(folder.join(name(&asset["name"])?))?.write_all(&bytes)?;
        }
    }
    fs::File::create_new(dir.join(file))?.write_all(&content)?;
    Ok(())
}

// Resolve names for the whole batch first so links can point to later notes.
fn plan(root: &Path, msg: &Value) -> Result<Vec<String>> {
    use std::collections::{HashMap, HashSet};
    let ext = msg["format"].as_str().ok_or("Missing format")?;
    if !matches!(ext, "md" | "html" | "pdf") {
        return Err("Invalid format".into());
    }
    let mut used = HashSet::new();
    let mut counters = HashMap::new();
    let mut names = Vec::new();
    for item in msg["titles"].as_array().ok_or("Missing titles")? {
        let raw = item.as_str().ok_or("Invalid title")?;
        let mut title = raw
            .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "-")
            .replace(char::is_control, "-")
            .trim()
            .trim_end_matches(['.', ' '])
            .to_owned();
        if title.is_empty() {
            title = "Untitled".into();
        }
        let device = title
            .split('.')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_uppercase();
        if matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ((device.starts_with("COM") || device.starts_with("LPT"))
                && device.len() == 4
                && device.as_bytes()[3].is_ascii_digit())
        {
            title.insert(0, '_');
        }
        while title.len() > 230 {
            title.pop();
        }
        let counter = counters.entry(title.to_lowercase()).or_insert(0usize);
        loop {
            *counter += 1;
            let stem = if *counter == 1 {
                title.clone()
            } else {
                format!("{title} ({counter})")
            };
            let file = format!("{stem}.{ext}");
            if used.insert(file.to_lowercase())
                && !root.join(&file).try_exists()?
                && !root.join(format!("{stem}.assets")).try_exists()?
            {
                names.push(file);
                break;
            }
        }
    }
    Ok(names)
}

pub fn handle(
    session: &mut Option<tempfile::TempDir>,
    root: Option<&Path>,
    msg: &Value,
) -> Result<Value> {
    if msg["op"] == "exportBegin" {
        let root = root.ok_or("Choose an export folder first.")?;
        let names = plan(root, msg)?;
        *session = Some(
            tempfile::Builder::new()
                .prefix(".nevernote-")
                .tempdir_in(root)?,
        );
        return Ok(json!({"files":names}));
    }
    let dir = session.as_ref().ok_or("No active export")?;
    write_note(dir.path(), msg)?;
    finish(session, msg["last"] == true)
}

fn publish(from: &Path, to: &Path) -> Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let path = entry.path();
        let dest = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            fs::create_dir(&dest)?;
            publish(&path, &dest)?;
        } else if entry.file_type()?.is_file() {
            // Never replace a file added by another application during export.
            tempfile::TempPath::try_from_path(path)?.persist_noclobber(dest)?;
        }
    }
    Ok(())
}

pub fn finish(session: &mut Option<tempfile::TempDir>, last: bool) -> Result<Value> {
    if last {
        let dir = session.take().ok_or("No active export")?;
        let path = dir.path().parent().ok_or("Missing destination")?;
        publish(dir.path(), path)?;
        return Ok(json!({"done":true,"path":path}));
    }
    Ok(json!({}))
}

#[test]
fn export_files() -> Result<()> {
    let root = tempfile::tempdir()?;
    fs::write(root.path().join("Title.md"), "keep")?;
    fs::create_dir(root.path().join("中文.assets"))?;
    let planned = plan(
        root.path(),
        &json!({"format":"md","titles":["Title","Title","中文","A/B","A:B","", "CON","Notes"]}),
    )?;
    assert_eq!(
        planned,
        [
            "Title (2).md",
            "Title (3).md",
            "中文 (2).md",
            "A-B.md",
            "A-B (2).md",
            "Untitled.md",
            "_CON.md",
            "Notes.md"
        ]
    );
    let mut session = Some(tempfile::tempdir_in(root.path())?);
    let msg = json!({"file":"中文 (2).md","last":true,"markdown":"# Test","assets":[{"name":"1-ABC.txt","bytes":"YWJj"}]});
    assert!(handle(&mut None, None, &json!({"op":"exportBegin"})).is_err());
    let result = handle(&mut session, None, &msg)?;
    let dir = Path::new(result["path"].as_str().unwrap());
    assert_eq!(dir, root.path());
    assert_eq!(fs::read_to_string(dir.join("Title.md"))?, "keep");
    assert_eq!(fs::read(dir.join("中文 (2).assets/1-ABC.txt"))?, b"abc");
    assert_eq!(fs::read_to_string(dir.join("中文 (2).md"))?, "# Test");
    assert!(write_note(dir, &msg).is_err());
    assert!(name(&json!("1/../../file")).is_err());
    let partial = tempfile::tempdir_in(root.path())?;
    let path = partial.path().to_owned();
    write_note(&path, &msg)?;
    drop(partial);
    assert!(!path.exists());
    write_note(
        dir,
        &json!({"file":"2-test.html","html":"<p>Hello</p>","assets":[]}),
    )?;
    assert_eq!(fs::read_to_string(dir.join("2-test.html"))?, "<p>Hello</p>");
    assert!(write_note(dir, &json!({"file":"3-test.exe","html":"","assets":[]})).is_err());
    Ok(())
}
fn browser() -> Result<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    let dirs = [
        Some(std::path::PathBuf::from("/Applications")),
        std::env::home_dir().map(|p| p.join("Applications")),
    ];
    #[cfg(target_os = "macos")]
    let paths = [
        "Google Chrome.app/Contents/MacOS/Google Chrome",
        "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "Chromium.app/Contents/MacOS/Chromium",
    ];
    #[cfg(windows)]
    let dirs = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .map(|v| std::env::var_os(v).map(std::path::PathBuf::from));
    #[cfg(windows)]
    let paths = [
        "Microsoft/Edge/Application/msedge.exe",
        "Google/Chrome/Application/chrome.exe",
    ];
    for dir in dirs.into_iter().flatten() {
        for path in paths {
            let exe = dir.join(path);
            if exe.is_file() {
                return Ok(exe);
            }
        }
    }
    Err("PDF export requires Google Chrome or Microsoft Edge installed locally.".into())
}

fn print_pdf(html: &str) -> Result<Vec<u8>> {
    use std::{
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let work = tempfile::tempdir()?;
    let pdf = work.path().join("note.pdf");
    let input = work.path().join("note.html");
    // Enforce offline rendering even for an invalid document from the webview.
    let mut page = fs::File::create_new(&input)?;
    page.write_all(br#"<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">"#)?;
    page.write_all(html.as_bytes())?;
    drop(page);
    let mut cmd = Command::new(browser()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .args([
            "--headless",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-extensions",
            "--disable-sync",
            "--no-pdf-header-footer",
        ])
        .arg(format!(
            "--user-data-dir={}",
            work.path().join("profile").display()
        ))
        .arg(format!("--print-to-pdf={}", pdf.display()))
        .arg(input)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                return Err("The browser could not create the PDF.".into());
            }
            break;
        }
        if start.elapsed() > Duration::from_secs(90) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("PDF export timed out.".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let bytes = fs::read(pdf)?;
    if !bytes.starts_with(b"%PDF-") {
        return Err("Invalid PDF output.".into());
    }
    Ok(bytes)
}

#[test]
#[ignore = "requires a local Chrome or Edge installation"]
fn offline_pdf() -> Result<()> {
    let dir = tempfile::tempdir()?;
    write_note(
        dir.path(),
        &json!({"file":"1-test.pdf","html":"<h1>Test 中文</h1><p>Hello</p>","assets":[]}),
    )?;
    let bytes = fs::read(dir.path().join("1-test.pdf"))?;
    assert!(bytes.starts_with(b"%PDF-") && bytes.len() > 1000);
    Ok(())
}
