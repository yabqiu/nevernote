#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]
use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, OsRng, rand_core::RngCore},
};
use serde_json::Value;
#[cfg(test)]
use serde_json::json;
use std::{fs, io::Write, path::Path};
mod backup;
mod desktop;
mod export;
mod window_memory;
mod formatter;
mod https;
mod import_images;
mod s3;
mod storage;
mod titlebar;
mod updates;
mod vault;
mod workspaces;
type Result<T> = std::result::Result<T, String>;
fn cipher(pass: &str, salt: &[u8]) -> Result<Aes256Gcm> {
    let mut key = zeroize::Zeroizing::new([0; 32]);
    argon2::Argon2::new(
        argon2::Algorithm::Argon2id,
        argon2::Version::V0x13,
        argon2::Params::new(65536, 3, 4, None).unwrap(),
    )
    .hash_password_into(pass.as_bytes(), salt, &mut *key)
    .map_err(|e| e.to_string())?;
    Ok(Aes256Gcm::new((&*key).into()))
}
fn seal(pass: &str, data: &[u8]) -> Result<Vec<u8>> {
    let mut buf = vec![0; 28];
    OsRng.fill_bytes(&mut buf);
    let body = cipher(pass, &buf[..16])?
        .encrypt(Nonce::from_slice(&buf[16..]), data)
        .map_err(|_| "Encryption failed")?;
    buf.extend(body);
    Ok(buf)
}
fn open(pass: &str, data: &[u8]) -> Result<Vec<u8>> {
    if data.len() < 44 {
        return Err("Invalid vault".into());
    }
    cipher(pass, &data[..16])?
        .decrypt(Nonce::from_slice(&data[16..28]), &data[28..])
        .map_err(|_| "Wrong password or damaged vault".into())
}
fn write(path: &Path, data: &[u8]) -> std::io::Result<()> {
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    let tmp = path.with_extension(format!("{}.tmp", OsRng.next_u64()));
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.write(true).create_new(true).open(&tmp)?;
    file.write_all(data)?;
    file.sync_all()?;
    fs::rename(tmp, path)
}
fn merge(local: &mut Value, remote: Value) -> Result<()> {
    for (id, n) in remote.as_object().ok_or("Invalid vault")? {
        if n["time"].as_u64().ok_or("Invalid date")?
            > local[id]["time"].as_u64().unwrap_or_default()
        {
            local[id] = n.clone()
        }
    }
    Ok(())
}
fn sync(v: &Value, mut notes: Value) -> Result<Value> {
    let dir = Path::new(v["folder"].as_str().unwrap_or(""));
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("Enter an existing absolute folder path".into());
    }
    let vault = dir.join("nevernote.v1");
    let pass = v["pass"].as_str().unwrap_or("");
    if pass.chars().count() < 12 {
        return Err("Use at least 12 characters".into());
    }
    match fs::read(&vault) {
        Ok(b) => merge(
            &mut notes,
            serde_json::from_slice(&open(pass, &b)?).map_err(|_| "Invalid vault")?,
        )?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.to_string()),
    }
    write(&vault, &seal(pass, notes.to_string().as_bytes())?).map_err(|e| e.to_string())?;
    Ok(notes)
}
fn main() {
    let dir = std::env::home_dir()
        .expect("Missing user home")
        .join(".nevernote");
    fs::create_dir_all(&dir).unwrap();
    desktop::run(dir.join("nevernote.db"));
}
#[test]
fn roundtrip() {
    let mut b = seal("password", b"private").unwrap();
    assert_eq!(open("password", &b).unwrap(), b"private");
    assert!(open("other", &b).is_err());
    b[30] ^= 1;
    assert!(open("password", &b).is_err())
}
#[test]
fn sync_two_devices() {
    let dir = std::env::temp_dir().join(format!("nevernote-{}", OsRng.next_u64()));
    fs::create_dir(&dir).unwrap();
    let sync = |name: &str, notes: Value| {
        let db = dir.join(name);
        storage::handle(&json!({"op":"save","notes":notes}), &db).unwrap();
        storage::handle(
            &json!({"op":"sync","folder":dir,"pass":"example passphrase"}),
            &db,
        )
        .unwrap()
    };
    let attachment = "data:application/pdf;base64,JVBERi0xLjQ=";
    sync(
        "a",
        json!({"x":{"time":1,"title":"Secret title","file":attachment}}),
    );
    assert!(
        !String::from_utf8_lossy(&fs::read(dir.join("nevernote.v1")).unwrap())
            .contains("Secret title")
    );
    let b = sync("b", json!({"y":{"time":2}}));
    assert_eq!(b["x"]["title"], "Secret title");
    assert_eq!(b["x"]["file"], attachment);
    assert_eq!(
        storage::handle(&json!({"op":"load"}), &dir.join("b")).unwrap(),
        b
    );
    let a = sync("a", json!({"x":{"time":3,"deleted":true}}));
    assert_eq!(a["y"]["time"], 2);
    assert_eq!(sync("b", b)["x"]["deleted"], true);
    fs::remove_dir_all(dir).unwrap()
}
