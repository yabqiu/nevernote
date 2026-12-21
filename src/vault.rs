// The password and offline recovery key independently wrap the same vault secret.
// Only the local keyring includes a wrapped SQLCipher key, unique to this database.
use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, OsRng, Payload, rand_core::RngCore},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub type Secret = Zeroizing<[u8; 32]>;
const MAGIC: &[u8; 8] = b"NNBAK01\n";
pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0; N];
    OsRng.fill_bytes(&mut b);
    b
}
pub fn recovery() -> String {
    B64.encode(random::<32>())
}
pub fn seal(key: &Aes256Gcm, aad: &str, plain: &[u8]) -> Result<Vec<u8>> {
    let iv = random::<12>();
    let mut buf = iv.to_vec();
    buf.extend(
        key.encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: plain,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "Encryption failed")?,
    );
    Ok(buf)
}
pub fn open(key: &Aes256Gcm, aad: &str, bytes: &[u8]) -> Result<Vec<u8>> {
    if bytes.len() < 28 {
        return Err("Incomplete encrypted data".into());
    }
    Ok(key
        .decrypt(
            Nonce::from_slice(&bytes[..12]),
            Payload {
                msg: &bytes[12..],
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "Wrong password, recovery key or damaged data")?)
}
fn secret(bytes: Vec<u8>) -> Result<Secret> {
    let buf = Zeroizing::new(bytes);
    Ok(Zeroizing::new(
        buf.as_slice()
            .try_into()
            .map_err(|_| "Invalid key length")?,
    ))
}
fn decode(s: &str) -> Result<Secret> {
    secret(B64.decode(s.trim()).map_err(|_| "Invalid recovery key")?)
}
fn aes(k: &Secret) -> Aes256Gcm {
    Aes256Gcm::new((&**k).into())
}
fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    Ok(v[k].as_str().ok_or("Invalid keyring")?)
}
fn password_slot(id: &str, password: &str, master: &Secret) -> Result<Value> {
    if password.chars().count() < 12 {
        return Err("Use at least 12 characters for the master password.".into());
    }
    let salt = random::<16>();
    let data = seal(
        &crate::cipher(password, &salt)?,
        &format!("nn1:{id}:password"),
        master.as_slice(),
    )?;
    Ok(json!({"salt":B64.encode(salt),"data":B64.encode(data)}))
}
pub fn ring_file(path: &Path) -> PathBuf {
    let mut p = path.as_os_str().to_owned();
    p.push(".nnkeys");
    p.into()
}
pub fn encrypted(path: &Path) -> Result<bool> {
    if !path.try_exists()? {
        return Ok(false);
    }
    let mut file = fs::File::open(path)?;
    if file.metadata()?.len() == 0 {
        return Ok(false);
    }
    let mut prefix = [0; 16];
    file.read_exact(&mut prefix)?;
    Ok(&prefix != b"SQLite format 3\0")
}
#[derive(Clone)]
pub struct Vault {
    pub ring: Value,
    master: Secret,
    pub db_key: Secret,
}
impl Vault {
    pub fn create(password: &str, recovery: &str) -> Result<Self> {
        let master = Zeroizing::new(random::<32>());
        let id = B64.encode(random::<16>());
        let wrapped = seal(
            &aes(&decode(recovery)?),
            &format!("nn1:{id}:recovery"),
            master.as_slice(),
        )?;
        let header = json!({"v":1,"id":id,"generation":1,"password":password_slot(&id,password,&master)?,"recovery":B64.encode(wrapped)});
        Self::from_master(json!({"header":header}), master)
    }
    fn from_master(mut ring: Value, master: Secret) -> Result<Self> {
        let id = field(&ring["header"], "id")?;
        let context = format!("nn1:{id}:database");
        let db_key = if ring["local"].is_null() {
            let key = Zeroizing::new(random::<32>());
            ring["local"] = json!(B64.encode(seal(&aes(&master), &context, key.as_slice())?));
            key
        } else {
            secret(open(
                &aes(&master),
                &context,
                &B64.decode(field(&ring, "local")?)?,
            )?)?
        };
        ring.as_object_mut()
            .ok_or("Invalid keyring")?
            .remove("remember");
        Ok(Self {
            ring,
            master,
            db_key,
        })
    }
    pub fn unlock(ring: Value, password: &str, recovery: &str) -> Result<Self> {
        let header = &ring["header"];
        if header["v"] != 1 {
            return Err("Unsupported keyring version".into());
        }
        let id = field(header, "id")?;
        if B64.decode(id)?.len() != 16 {
            return Err("Invalid vault ID".into());
        }
        let master = if !recovery.is_empty() {
            secret(open(
                &aes(&decode(recovery)?),
                &format!("nn1:{id}:recovery"),
                &B64.decode(field(header, "recovery")?)?,
            )?)?
        } else if !password.is_empty() {
            let slot = &header["password"];
            let salt = B64.decode(field(slot, "salt")?)?;
            if salt.len() != 16 {
                return Err("Invalid keyring salt".into());
            }
            secret(open(
                &crate::cipher(password, &salt)?,
                &format!("nn1:{id}:password"),
                &B64.decode(field(slot, "data")?)?,
            )?)?
        } else {
            return Err("Enter your master password.".into());
        };
        Self::from_master(ring, master)
    }
    pub fn read(path: &Path, password: &str, recovery: &str) -> Result<Self> {
        let ring: Value = serde_json::from_slice(
            &fs::read(ring_file(path))
                .map_err(|_| "Missing .nnkeys file. Restore the matching keyring or backup.")?,
        )?;
        if !ring["local"].is_string() {
            return Err("Missing local key".into());
        }
        Self::unlock(ring, password, recovery)
    }
    pub fn reset(&mut self, new_password: &str) -> Result<()> {
        let header = &mut self.ring["header"];
        header["password"] = password_slot(field(header, "id")?, new_password, &self.master)?;
        header["generation"] = json!(
            header["generation"]
                .as_u64()
                .and_then(|v| v.checked_add(1))
                .ok_or("Invalid key revision")?
        );
        Ok(())
    }
    pub fn persist(&self, path: &Path) -> Result<()> {
        crate::write(&ring_file(path), &serde_json::to_vec(&self.ring)?)?;
        Ok(())
    }
    pub fn crypto(&self) -> Aes256Gcm {
        aes(&self.master)
    }
}

pub fn pack(path: &Path, mut output: &fs::File, ring: &Value) -> Result<()> {
    let mut copy = ring.clone();
    copy.as_object_mut()
        .ok_or("Invalid keyring")?
        .remove("remember");
    let bytes = serde_json::to_vec(&copy)?;
    output.write_all(MAGIC)?;
    output.write_all(&u32::try_from(bytes.len())?.to_le_bytes())?;
    output.write_all(&bytes)?;
    std::io::copy(&mut fs::File::open(path)?, &mut output)?;
    Ok(())
}
// Restore into a fresh directory so the selected backup remains immutable.
pub fn unpack(path: &Path) -> Result<PathBuf> {
    let mut src = fs::File::open(path)?;
    let mut prefix = [0; 8];
    src.read_exact(&mut prefix)?;
    if &prefix != MAGIC {
        return Ok(path.to_owned());
    }
    let mut len = [0; 4];
    src.read_exact(&mut len)?;
    let len = u32::from_le_bytes(len) as usize;
    if len > 65536 {
        return Err("Invalid backup header".into());
    }
    let mut buf = vec![0; len];
    src.read_exact(&mut buf)?;
    let mut ring: Value = serde_json::from_slice(&buf)?;
    if ring["header"]["v"] != 1 || !ring["local"].is_string() {
        return Err("Invalid backup keyring".into());
    }
    ring.as_object_mut()
        .ok_or("Invalid keyring")?
        .remove("remember");
    let dir = tempfile::Builder::new()
        .prefix("Nevernote-Restored-")
        .tempdir_in(path.parent().ok_or("No backup folder")?)?;
    let file = dir.path().join("nevernote.db");
    crate::write(&ring_file(&file), &serde_json::to_vec(&ring)?)?;
    let mut out = fs::File::create_new(&file)?;
    std::io::copy(&mut src, &mut out)?;
    out.sync_all()?;
    if !encrypted(&file)? {
        return Err("Invalid encrypted backup".into());
    }
    let _ = dir.keep();
    Ok(file)
}
