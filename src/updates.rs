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

pub fn run(folder: Option<&Path>, expected: &Value) -> Result<Value> {
    let release: Value = serde_json::from_slice(&fetch(API, 2 * 1024 * 1024)?)?;
    let mut info = inspect(&release, env!("CARGO_PKG_VERSION"), platform())?;
    if let Some(dir) = folder {
        if info["newer"] != true
            || info["tag"] != expected["tag"]
            || info["digest"] != expected["digest"]
        {
            return Err("Release changed. Check for updates again.".into());
        }
        download(&info, dir)?;
        info["saved"] = json!(dir.display().to_string());
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "downloads the public GitHub release"]
    fn live_download() {
        let info = run(None, &Value::Null).unwrap();
        let dir = tempfile::tempdir().unwrap();
        download(&info, dir.path()).unwrap();
        assert!(dir.path().join(info["name"].as_str().unwrap()).is_file());
    }

    #[test]
    fn stable_package() {
        let mut r = json!({"tag_name":"v0.0.10","draft":false,"prerelease":false,"assets":[
            {"name":"Nevernote-0.0.10-macos-arm64.zip","state":"uploaded","digest":format!("sha256:{}","a".repeat(64))}]});
        let info = inspect(&r, "0.0.9", "macos-arm64").unwrap();
        assert_eq!(info["newer"], true);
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
