use crate::vault::Result;
#[cfg(windows)]
use std::path::Path;
use std::process::Command;

pub fn fetch(url: &str, limit: usize) -> Result<Vec<u8>> {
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
            "-gfsSL",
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
            "Download failed. Check your connection and try again."
                .into(),
        );
    }
    Ok(out.stdout)
}
