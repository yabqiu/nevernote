use crate::vault::Result;
use semver::Version;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Command};

const API: &str = "https://api.github.com/repos/yabqiu/nevernote/releases/latest";
const RELEASES: &str = "https://github.com/yabqiu/nevernote/releases/download";

fn platform() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "macos-arm64",
        ("windows", "x86_64") => "windows-x64-portable",
        _ => "",
    }
}

fn fetch(url: &str, limit: usize) -> Result<Vec<u8>> {
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("/usr/bin/curl");
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let root = std::env::var_os("SystemRoot").ok_or("Windows system directory unavailable.")?;
        let mut c = Command::new(Path::new(&root).join("System32/curl.exe"));
        c.creation_flags(0x08000000);
        c
    };
    let out = cmd
        .args([
            "-q",
            "-fsSL",
            "--proto",
            "=https",
            "--connect-timeout",
            "10",
            "--max-time",
            "120",
            "--max-filesize",
        ])
        .arg(limit.to_string())
        .arg(url)
        .output()?;
    if !out.status.success() || out.stdout.len() > limit {
        return Err(
            "Could not retrieve the release from GitHub. Check your connection and try again."
                .into(),
        );
    }
    Ok(out.stdout)
}

fn inspect(release: &Value, current: &str, platform: &str) -> Result<Value> {
    let tag = release["tag_name"]
        .as_str()
        .ok_or("Missing GitHub release tag.")?;
    let latest = Version::parse(tag.strip_prefix('v').unwrap_or(tag))?;
    if !latest.pre.is_empty() || release["draft"] != false || release["prerelease"] != false {
        return Err("No stable release found.".into());
    }
    let newer = latest.cmp_precedence(&Version::parse(current)?).is_gt();
    let name = format!("Nevernote-{latest}-{platform}.zip");
    let asset = release["assets"].as_array().and_then(|items| {
        items
            .iter()
            .find(|a| !platform.is_empty() && a["name"] == name && a["state"] == "uploaded")
    });
    let digest = asset
        .and_then(|a| a["digest"].as_str())
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|d| d.len() == 64 && d.bytes().all(|c| c.is_ascii_hexdigit()));
    Ok(json!({"latest":latest.to_string(),"tag":tag,"newer":newer,"name":name,"digest":digest}))
}

fn download(info: &Value, dir: &Path) -> Result<()> {
    use std::io::Write;
    let name = info["name"].as_str().ok_or("Missing package name.")?;
    let tag = info["tag"].as_str().ok_or("Missing version.")?;
    let digest = info["digest"].as_str().ok_or("Checksum unavailable.")?;
    let bytes = fetch(&format!("{RELEASES}/{tag}/{name}"), 128 * 1024 * 1024)?;
    if !bytes.starts_with(b"PK\x03\x04") || format!("{:x}", Sha256::digest(&bytes)) != digest {
        return Err("Package verification failed. Nothing was installed.".into());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(&bytes)?;
    let dest = dir.join(name);
    tmp.persist_noclobber(&dest).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "File already exists. Choose another folder.".to_string()
        } else {
            e.error.to_string()
        }
    })?;
    Ok(())
}

pub fn check() -> Result<Value> {
    let release: Value = serde_json::from_slice(&fetch(API, 2 * 1024 * 1024)?)?;
    inspect(&release, env!("CARGO_PKG_VERSION"), platform())
}

pub struct Installer {
    child: std::process::Child,
    stage: tempfile::TempDir,
}

impl Installer {
    pub fn start(mut self) -> Result<()> {
        use std::io::Write;
        self.child
            .stdin
            .take()
            .ok_or("Installer unavailable.")?
            .write_all(b"install\n")?;
        // The helper owns cleanup after the app exits.
        let _ = self.stage.keep();
        Ok(())
    }
}

fn application(exe: &Path) -> Result<&Path> {
    #[cfg(target_os = "macos")]
    if exe.ends_with("Contents/MacOS/nevernote") {
        if let Some(app) = exe
            .ancestors()
            .nth(3)
            .filter(|p| p.extension().is_some_and(|e| e == "app"))
        {
            return Ok(app);
        }
    }
    #[cfg(windows)]
    if exe
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
    {
        return Ok(exe);
    }
    Err("Open the packaged Nevernote application to install updates.".into())
}

#[cfg(target_os = "macos")]
fn helper(stage: &Path, zip: &Path, version: &str) -> Result<Command> {
    let app = stage.join("Nevernote.app");
    if !Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(zip)
        .arg(stage)
        .status()?
        .success()
        || !app.join("Contents/MacOS/nevernote").is_file()
        || app.is_symlink()
        || !Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict", "--deep"])
            .arg(&app)
            .status()?
            .success()
    {
        return Err("Invalid Nevernote application package.".into());
    }
    for (field, expected) in [
        ("CFBundleIdentifier", "local.nevernote.desktop"),
        ("CFBundleShortVersionString", version),
        ("CFBundleExecutable", "nevernote"),
    ] {
        let result = Command::new("/usr/bin/plutil")
            .args(["-extract", field, "raw"])
            .arg(app.join("Contents/Info.plist"))
            .output()?;
        if !result.status.success() || String::from_utf8(result.stdout)?.trim() != expected {
            return Err("Unexpected application identity or version.".into());
        }
    }
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", include_str!("update-macos.sh")]);
    Ok(cmd)
}

#[cfg(windows)]
fn helper(_: &Path, zip: &Path, _: &str) -> Result<Command> {
    use std::os::windows::process::CommandExt;
    let root = std::env::var_os("SystemRoot").ok_or("Missing Windows system directory.")?;
    let mut cmd =
        Command::new(Path::new(&root).join("System32/WindowsPowerShell/v1.0/powershell.exe"));
    cmd.creation_flags(0x08000000).env("NN_ZIP", zip).args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        include_str!("update-windows.ps1"),
    ]);
    Ok(cmd)
}

fn validate(info: &Value, expected: &Value) -> Result<()> {
    if info["newer"] != true
        || !info["digest"].is_string()
        || info["tag"] != expected["tag"]
        || info["digest"] != expected["digest"]
    {
        return Err("Release changed. Check for updates again.".into());
    }
    Ok(())
}

pub fn prepare(expected: &Value) -> Result<Installer> {
    let info = check()?;
    validate(&info, expected)?;
    let exe = std::env::current_exe()?;
    let app = application(&exe)?;
    let stage = tempfile::Builder::new()
        .prefix(".nevernote-update-")
        .tempdir_in(app.parent().ok_or("Missing application folder.")?)
        .map_err(|_| "Cannot update here. Move Nevernote to a writable folder and reopen it.")?;
    download(&info, stage.path())?;
    let zip = stage.path().join(info["name"].as_str().unwrap());
    let cmd = helper(stage.path(), &zip, info["latest"].as_str().unwrap())?;
    launch(cmd, stage, app)
}

fn launch(mut cmd: Command, stage: tempfile::TempDir, app: &Path) -> Result<Installer> {
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;
    let mut child = cmd
        .env("NN_APP", app)
        .env("NN_STAGE", stage.path())
        .env("NN_PID", std::process::id().to_string())
        .current_dir(app.parent().ok_or("Missing application folder.")?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line)?;
    if line.trim() != "ready" {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Could not prepare the update. The current app is unchanged.".into());
    }
    Ok(Installer { child, stage })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "downloads the public GitHub release"]
    fn live_download() {
        let info = check().unwrap();
        let dir = tempfile::tempdir().unwrap();
        download(&info, dir.path()).unwrap();
        let zip = dir.path().join(info["name"].as_str().unwrap());
        assert!(zip.is_file());
        #[cfg(target_os = "macos")]
        {
            let version = info["latest"].as_str().unwrap();
            let cmd = helper(dir.path(), &zip, version).unwrap();
            let app = dir.path().join("Nevernote.app");
            let mut installer = launch(cmd, dir, &app).unwrap();
            drop(installer.child.stdin.take());
            assert!(!installer.child.wait().unwrap().success());
            assert!(app.is_dir());
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_swap_and_rollback() {
        use std::fs;
        for fail in [true, false] {
            let root = tempfile::tempdir().unwrap();
            let current = root.path().join("Old App.app");
            let stage = tempfile::tempdir_in(root.path()).unwrap();
            let new = stage.path().join("Nevernote.app");
            fs::create_dir(&current).unwrap();
            fs::create_dir(&new).unwrap();
            fs::write(current.join("version"), "old").unwrap();
            fs::write(new.join("version"), "new").unwrap();
            let opener = if fail {
                "/usr/bin/false"
            } else {
                "/usr/bin/true"
            };
            let script = include_str!("update-macos.sh")
                .replace("/usr/bin/open", opener)
                .replace("/usr/bin/osascript", "/usr/bin/true");
            let mut child = Command::new("/bin/sh")
                .args(["-c", &script])
                .env("NN_STAGE", stage.path())
                .env("NN_APP", &current)
                .env("NN_PID", "99999999")
                .stdin(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            use std::io::Write;
            child.stdin.take().unwrap().write_all(b"install\n").unwrap();
            assert!(child.wait().unwrap().success());
            assert_eq!(
                fs::read_to_string(current.join("version")).unwrap(),
                if fail { "old" } else { "new" }
            );
        }
    }

    #[test]
    fn stable_package() {
        let mut r = json!({"tag_name":"v0.0.10","draft":false,"prerelease":false,"assets":[
            {"name":"Nevernote-0.0.10-macos-arm64.zip","state":"uploaded","digest":format!("sha256:{}","a".repeat(64))}]});
        let info = inspect(&r, "0.0.9", "macos-arm64").unwrap();
        assert_eq!(info["newer"], true);
        validate(&info, &info).unwrap();
        assert!(validate(&info, &json!({"tag": "v0.0.10", "digest": "changed"})).is_err());
        let same = inspect(&r, "0.0.10", "macos-arm64").unwrap();
        assert!(validate(&same, &same).is_err());
        assert!(info["digest"].is_string());
        assert!(inspect(&r, "0.0.9", "windows-x64-portable").unwrap()["digest"].is_null());
        assert_eq!(
            inspect(&r, "0.0.10", "macos-arm64").unwrap()["newer"],
            false
        );
        r["tag_name"] = json!("0.1.0-beta.1");
        assert!(inspect(&r, "0.0.9", "macos-arm64").is_err());
    }
}
