// Only non-secret settings belong in the catalog. Paths are derived locally,
// never accepted from the WebView or a downloaded database.
use crate::vault::Result;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub struct Catalog {
    default: PathBuf,
    data: Value,
}
fn fields(v: &Value) -> Value {
    let mut settings = json!({});
    for k in ["provider", "accountId", "auth", "region", "profile", "s3Path", "interval"] {
        if let Some(value) = v[k].as_str() {
            settings[k] = json!(value)
        }
    }
    settings
}
impl Catalog {
    pub fn read(default: &Path) -> Result<Self> {
        let data = match fs::read(default.with_file_name("sync.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({"entries":{}}),
            Err(e) => return Err(e.into()),
        };
        if !data["entries"].is_object() {
            return Err("Invalid sync settings file.".into());
        }
        Ok(Self {
            default: default.to_owned(),
            data,
        })
    }
    fn commit(&mut self, next: Value) -> Result<()> {
        if self.data != next {
            crate::write(
                &self.default.with_file_name("sync.json"),
                &serde_json::to_vec_pretty(&next)?,
            )?;
            self.data = next;
        }
        Ok(())
    }
    fn managed(&self, id: &str) -> Option<PathBuf> {
        if id == "default" {
            return Some(self.default.clone());
        }
        if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        Some(
            self.default
                .with_file_name("workspaces")
                .join(id)
                .join("nevernote.db"),
        )
    }
    fn id(&self, path: &Path) -> String {
        if path == self.default {
            return "default".into();
        }
        if let Some(id) = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
        {
            if self.managed(id).as_deref() == Some(path) {
                return id.into();
            }
        }
        format!(
            "external-{:x}",
            Sha256::digest(path.as_os_str().as_encoded_bytes())
        )
    }
    pub fn last(&self) -> Option<PathBuf> {
        let id = self.data["active"].as_str()?;
        self.managed(id).filter(|p| p.is_file())
    }
    pub fn activate(&mut self, path: &Path) -> Result<()> {
        let id = self.id(path);
        let mut next = self.data.clone();
        next["active"] = json!(if self.managed(&id).is_some() {
            id
        } else {
            "default".into()
        });
        self.commit(next)
    }
    pub fn title(&self, path: &Path) -> String {
        let entry = &self.data["entries"][self.id(path)];
        if let Some(user) = entry["user"].as_str() {
            format!("Nevernote — {user}")
        } else if path == self.default {
            "Nevernote".into()
        } else {
            format!("Nevernote — {}", path.display())
        }
    }
    pub fn state(&self, path: &Path, previous: &Value) -> Value {
        let current = self.id(path);
        let entry = &self.data["entries"][&current];
        let saved = &entry["settings"];
        let previous = if saved["s3Path"].is_string() && (saved["provider"] == "r2") != (previous["provider"] == "r2") {
            &Value::Null
        } else { previous };
        let mut cfg = fields(previous);
        if let Some(out) = cfg.as_object_mut() {
            out.extend(fields(saved).as_object().unwrap().clone());
        }
        // Older catalogs stored the root separately and appended the user and database.
        // The last successful configuration already contains the complete prefix.
        if !cfg["s3Path"].is_string() {
            let bucket = saved["bucket"]
                .as_str()
                .or_else(|| previous["bucket"].as_str())
                .unwrap_or("");
            if !bucket.is_empty() {
                let mut parts = vec![];
                if saved["folder"].is_string() || previous["bucket"].is_null() {
                    for part in [
                        saved["folder"].as_str().unwrap_or("nevernote/v1/"),
                        entry["user"].as_str().unwrap_or(""),
                        entry["database"].as_str().unwrap_or(""),
                    ] {
                        let part = part.trim().trim_matches('/');
                        if !part.is_empty() {
                            parts.push(part)
                        }
                    }
                } else {
                    parts.push(
                        previous["folder"]
                            .as_str()
                            .unwrap_or("nevernote/v1/")
                            .trim_matches('/'),
                    );
                }
                let scheme = if cfg["provider"] == "r2" { "r2" } else { "s3" };
                cfg["s3Path"] = json!(format!("{scheme}://{bucket}/{}", parts.join("/")));
            }
        }
        let reenter = matches!(cfg["auth"].as_str(), Some("local" | "saved"));
        if reenter {
            cfg["auth"] = json!("keys")
        }
        json!({"config":cfg,"reenter":reenter,"providers":{
            "aws":fields(&entry["providers"]["aws"]),
            "r2":fields(&entry["providers"]["r2"])
        }})
    }
    pub fn draft(&mut self, path: &Path, msg: &Value) -> Result<()> {
        let mut next = self.data.clone();
        let entry = &mut next["entries"][self.id(path)];
        let provider = if msg["provider"] == "r2" { "r2" } else { "aws" };
        let old = &entry["settings"];
        let old_key = if old["provider"] == "r2" { "r2" } else { "aws" };
        if old_key != provider && old["s3Path"].is_string() {
            entry["providers"][old_key] = fields(old);
        }
        entry["settings"] = fields(msg);
        entry["providers"][provider] = fields(msg);
        self.commit(next)
    }
}

#[test]
fn migrate_sync_path() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("nevernote.db");
    let mut catalog = Catalog::read(&path)?;
    catalog.data["entries"]["default"] = json!({"user":"Alice","database":"Work","settings":{"folder":"root/","bucket":"example","auth":"local"}});
    let previous = json!({"bucket":"example","folder":"root/Alice/Work/","auth":"local"});
    let state = catalog.state(&path, &previous);
    assert_eq!(state["config"]["s3Path"], "s3://example/root/Alice/Work");
    assert_eq!(state["config"]["auth"], "keys");
    catalog.draft(
        &path,
        &json!({"s3Path":"s3://example/other","auth":"vault","secretKey":"PRIVATE"}),
    )?;
    let saved = Catalog::read(&path)?.state(&path, &previous);
    assert_eq!(saved["config"]["s3Path"], "s3://example/other");
    assert_eq!(saved["config"]["auth"], "vault");
    catalog.draft(&path, &json!({"provider":"r2","accountId":"abc","s3Path":"r2://example/other","auth":"keys","secretKey":"PRIVATE"}))?;
    let state = Catalog::read(&path)?.state(&path, &previous);
    assert_eq!(state["config"]["provider"],"r2");
    assert_eq!(state["providers"]["aws"]["s3Path"],"s3://example/other");
    assert_eq!(state["providers"]["r2"]["accountId"],"abc");
    assert!(!fs::read_to_string(temp.path().join("sync.json"))?.contains("PRIVATE"));
    Ok(())
}
