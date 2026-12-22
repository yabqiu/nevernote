use crate::{storage::Store, vault::Result};
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Clone, Serialize, Deserialize)]
pub struct Policy {
    pub enabled: bool,
    #[serde(default)]
    pub plaintext: bool,
    frequency: String,
    recent: usize,
    weekly: usize,
    monthly: usize,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: false,
            plaintext: false,
            frequency: "daily".into(),
            recent: 7,
            weekly: 4,
            monthly: 6,
        }
    }
}
impl Policy {
    fn validate(&self) -> Result<()> {
        if !matches!(
            self.frequency.as_str(),
            "hourly" | "daily" | "weekly" | "monthly"
        ) || !(1..=365).contains(&self.recent)
            || self.weekly > 52
            || self.monthly > 120
        {
            return Err("Invalid backup frequency or retention count.".into());
        }
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    folder: PathBuf,
    file: String,
    time: i64,
    bytes: u64,
    modified: u64,
}
impl Entry {
    fn unchanged(&self, prefix: &str) -> bool {
        let path = self.folder.join(&self.file);
        self.file.starts_with(prefix)
            && !self.file.contains(['/', '\\', ':'])
            && (self.file.ends_with(".db") || self.file.ends_with(".nnbak"))
            && fs::symlink_metadata(path).is_ok_and(|m| {
                m.is_file() && m.len() == self.bytes && stamp(&m) == Some(self.modified)
            })
    }
}
fn stamp(m: &fs::Metadata) -> Option<u64> {
    Some(
        m.modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_nanos() as u64,
    )
}
#[derive(Default, Clone, Serialize, Deserialize)]
struct State {
    policy: Policy,
    folder: Option<PathBuf>,
    entries: Vec<Entry>,
}
pub struct Backups {
    config: PathBuf,
    default_folder: PathBuf,
    prefix: String,
    state: State,
}
fn bucket(time: i64, frequency: &str) -> String {
    let date = DateTime::from_timestamp_millis(time)
        .unwrap_or_default()
        .with_timezone(&Local);
    date.format(match frequency {
        "hourly" => "%Y-%m-%d-%H%z",
        "weekly" => "%G-%V",
        "monthly" => "%Y-%m",
        _ => "%Y-%m-%d",
    })
    .to_string()
}
impl Backups {
    pub fn load(base: &Path, path: &Path) -> Result<Self> {
        let key = format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes()));
        let config = base.with_file_name(format!("backup-{}.json", &key[..16]));
        let state: State = match fs::read(&config) {
            Ok(data) => {
                // Older releases enabled scheduling implicitly on first launch.
                let mut saved: Value = serde_json::from_slice(&data)?;
                if saved["policy"]["plaintext"].is_null() {
                    saved["policy"]["enabled"] = json!(false);
                }
                serde_json::from_value(saved)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => State::default(),
            Err(e) => return Err(e.into()),
        };
        state.policy.validate()?;
        Ok(Self {
            config,
            default_folder: base.with_file_name("backups"),
            prefix: format!("Nevernote-{}-", &key[..12]),
            state,
        })
    }
    pub fn policy(&self) -> &Policy {
        &self.state.policy
    }
    fn save(&self) -> Result<()> {
        crate::write(&self.config, &serde_json::to_vec(&self.state)?)?;
        Ok(())
    }
    fn folder(&self) -> &Path {
        self.state.folder.as_deref().unwrap_or(&self.default_folder)
    }
    fn ensure_folder(&self) -> Result<()> {
        if self.state.folder.is_none() {
            fs::create_dir_all(self.folder())?;
        }
        if !self.folder().is_dir() {
            return Err(
                "Backup folder unavailable. Reconnect the drive or choose another folder.".into(),
            );
        }
        Ok(())
    }
    pub fn configure(&mut self, msg: &Value) -> Result<()> {
        match msg["op"].as_str() {
            Some("backupReset") => {
                self.state.policy = Policy::default();
                self.state.folder = None;
            }
            Some("backupSettings") => {
                let policy: Policy = serde_json::from_value(msg["policy"].clone())?;
                policy.validate()?;
                self.state.policy = policy;
            }
            Some("backupChoose") => {
                let Some(folder) =
                    crate::export::folder("Choose a folder for local database backups.")
                else {
                    return Ok(());
                };
                self.state.folder = Some(folder);
            }
            Some("backupDefault") => self.state.folder = None,
            Some("backupOpen") => {
                self.ensure_folder()?;
                #[cfg(windows)]
                let program = "explorer.exe";
                #[cfg(target_os = "macos")]
                let program = "/usr/bin/open";
                std::process::Command::new(program)
                    .arg(self.folder())
                    .spawn()?;
                return Ok(());
            }
            _ => return Ok(()),
        }
        self.save()
    }
    pub fn status(&self) -> Value {
        let mut entries = self
            .state
            .entries
            .iter()
            .filter(|e| e.folder == self.folder() && e.unchanged(&self.prefix));
        let last = entries.next();
        json!({"policy":self.policy(),"folder":self.folder().display().to_string(),"custom":self.state.folder.is_some(),
            "last":last.map(|e|e.time),"size":last.map(|e|e.bytes),"count":entries.count()+usize::from(last.is_some())})
    }
    pub fn due(&self, now: i64) -> bool {
        let p = self.policy();
        p.enabled
            && self
                .state
                .entries
                .iter()
                .find(|e| e.folder == self.folder())
                .is_none_or(|e| bucket(e.time, &p.frequency) != bucket(now, &p.frequency))
    }
    pub fn run(&mut self, store: &Store, now: i64) -> Result<()> {
        let plaintext = self.policy().plaintext;
        let ext = if store.1.is_some() && !plaintext {
            "nnbak"
        } else {
            "db"
        };
        self.ensure_folder()?;
        let folder = self.folder().to_owned();
        let prefix = &self.prefix;
        self.state
            .entries
            .retain(|e| e.folder != folder || e.unchanged(prefix));
        let date = DateTime::from_timestamp_millis(now)
            .ok_or("Invalid time")?
            .with_timezone(&Local);
        let file = format!(
            "{}{}-{:08x}.{ext}",
            self.prefix,
            date.format("%Y-%m-%d-%H%M%S"),
            u32::from_le_bytes(crate::vault::random())
        );
        let target = folder.join(&file);
        store.backup_as(&target, plaintext)?;
        let meta = fs::metadata(&target)?;
        let entry = Entry {
            folder,
            file,
            time: now,
            bytes: meta.len(),
            modified: stamp(&meta).ok_or("Missing backup timestamp")?,
        };
        self.state.entries.insert(0, entry);
        self.save()?;
        self.prune()?;
        Ok(())
    }
    fn prune(&mut self) -> Result<()> {
        let folder = self.folder().to_owned();
        let p = self.policy().clone();
        let (mut weeks, mut months) = (HashSet::new(), HashSet::new());
        let mut recent = 0;
        let mut remove = HashSet::new();
        for e in self.state.entries.iter().filter(|e| e.folder == folder) {
            recent += 1;
            let weekly = weeks.len() < p.weekly && weeks.insert(bucket(e.time, "weekly"));
            let monthly = months.len() < p.monthly && months.insert(bucket(e.time, "monthly"));
            if recent > p.recent && !weekly && !monthly && e.unchanged(&self.prefix) {
                fs::remove_file(folder.join(&e.file))?;
                remove.insert(e.file.clone());
            }
        }
        if !remove.is_empty() {
            self.state
                .entries
                .retain(|e| e.folder != folder || !remove.contains(&e.file));
            self.save()?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::{self, Vault};

    #[test]
    fn old_schedule_requires_opt_in() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("old.db");
        let old = Backups::load(&path, &path)?;
        let mut saved = serde_json::to_value(&old.state)?;
        saved["policy"].as_object_mut().unwrap().remove("plaintext");
        saved["policy"]["enabled"] = json!(true);
        saved["policy"]["before_import"] = json!(true);
        saved["policy"]["frequency"] = json!("weekly");
        fs::write(&old.config, serde_json::to_vec(&saved)?)?;
        let mut plan = Backups::load(&path, &path)?;
        assert!(!plan.due(1736164800000));
        assert!(!plan.policy().plaintext);
        assert_eq!(plan.policy().frequency, "weekly");
        plan.state.policy.enabled = true;
        plan.state.policy.plaintext = true;
        plan.save()?;
        let saved = Backups::load(&path, &path)?;
        assert!(saved.due(1736164800000) && saved.policy().plaintext);
        Ok(())
    }

    #[test]
    fn status_tracks_external_deletions() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("notes.db");
        let mut plan = Backups::load(&path, &path)?;
        let mut db = Store::default();
        db.handle(&json!({"op":"load"}), &path)?;
        plan.run(&db, 1000)?;
        let first = plan.status();
        plan.run(&db, 2000)?;
        assert_eq!(plan.status()["count"], 2);
        fs::remove_file(plan.folder().join(&plan.state.entries[0].file))?;
        assert_eq!(plan.status(), first);
        fs::remove_file(plan.folder().join(&plan.state.entries[1].file))?;
        let empty = Backups::load(&path, &path)?.status();
        assert_eq!(empty["count"], 0);
        assert!(empty["last"].is_null() && empty["size"].is_null());
        Ok(())
    }

    #[test]
    fn rotation_and_restore() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("notes.db");
        let mut plan = Backups::load(&path, &path)?;
        let mut db = Store::default();
        let now = 1736164800000;
        let day = 86400000;
        db.handle(&json!({"op":"load"}), &path)?;
        assert!(!plan.due(now));
        assert!(!plan.policy().plaintext);
        plan.state.policy.enabled = true;
        assert!(plan.due(now));
        plan.run(&db, now)?;
        let save = json!({"op":"save","notes":{"a":{"title":"first","time":1,"html":"data:image/png;base64,YWJj"},"b":{"deleted":true,"trashedAt":2,"time":2,"title":"trash"}}});
        db.handle(&save, &path)?;
        let reader = Store::backup_reader(&path, None)?;
        plan.run(&reader, now)?;
        assert!(!plan.due(now + 1));
        assert!(plan.due(now + day));
        plan.run(&reader, now + day)?;
        assert_eq!(plan.status()["count"],3);
        assert_ne!(plan.state.entries[0].file,plan.state.entries[1].file);
        let file = plan.folder().join(&plan.state.entries[0].file);
        let mut copy = Store::open_existing(&file)?;
        assert_eq!(copy.handle(&json!({"op":"load"}), &file)?, save["notes"]);
        drop(copy);
        let manual = plan.folder().join("manual.db");
        fs::write(&manual, b"keep")?;
        let mut settings = plan.policy().clone();
        settings.frequency = "hourly".into();
        settings.recent = 2;
        settings.weekly = 0;
        settings.monthly = 0;
        plan.configure(&json!({"op":"backupSettings","policy":settings}))?;
        let mut plan = Backups::load(&path, &path)?;
        assert!(plan.due(now + 3600000));
        let invalid = json!({"op":"backupSettings","policy":{"enabled":true,"frequency":"daily","recent":0,"weekly":0,"monthly":0,"skip":true,"before_import":true}});
        assert!(plan.configure(&invalid).is_err());
        assert_eq!(plan.policy().recent, 2);
        for i in 2..=4 {
            db.handle(
                &json!({"op":"save","notes":{"a":{"title":"changed","time":i}}}),
                &path,
            )?;
            plan.run(&reader, now + day * i)?;
        }
        assert_eq!(plan.status()["count"], 2);
        assert!(!file.exists());
        assert_eq!(fs::read(manual)?, b"keep");
        let modified = plan.folder().join(&plan.state.entries[1].file);
        fs::write(&modified, b"replaced")?;
        plan.run(&reader, now + day * 5)?;
        assert_eq!(fs::read(modified)?, b"replaced");
        plan.state.folder = Some(dir.path().join("offline"));
        assert!(plan.run(&reader, now + day * 6).is_err());
        assert!(!plan.folder().exists());
        Ok(())
    }

    #[test]
    fn monthly_weekly_and_custom_folder() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("db");
        let mut plan = Backups::load(&path, &path)?;
        plan.state.folder = Some(dir.path().to_owned());
        plan.state.policy.recent = 1;
        plan.state.policy.weekly = 2;
        plan.state.policy.monthly = 2;
        let mut db = Store::default();
        db.handle(&json!({"op":"load"}), &path)?;
        for day in [0, 42, 56, 63, 64] {
            plan.run(&db, 1736164800000 + day * 86400000)?;
        }
        assert_eq!(plan.status()["count"], 3);
        assert_eq!(Backups::load(&path, &path)?.folder(), dir.path());
        let preserved = dir.path().join(&plan.state.entries[0].file);
        plan.configure(&json!({"op":"backupReset"}))?;
        assert_eq!(plan.status()["count"], 0);
        assert!(preserved.is_file());
        assert_eq!(plan.policy().recent, 7);
        plan.state.policy.enabled = false;
        assert!(!plan.due(1800000000000));
        Ok(())
    }

    #[test]
    fn encrypted_backup_reader() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("notes.db");
        let mut db = Store::default();
        let save = json!({"op":"save","notes":{"a":{"title":"private data","time":1,"html":"data:image/png;base64,YWJj"},"b":{"deleted":true,"trashedAt":2,"time":2}}});
        db.handle(&save, &path)?;
        let key = vault::recovery();
        db.encrypt(&path, Vault::create("test password only", &key)?)?;
        let reader = Store::backup_reader(&path, db.1.clone())?;
        let mut plan = Backups::load(&path, &path)?;
        plan.run(&reader, 1736164800000)?;
        let file = plan.folder().join(&plan.state.entries[0].file);
        assert_eq!(file.extension().unwrap(), "nnbak");
        let restored = vault::unpack(&file)?;
        let mut copy = Store::unlocked(&restored, Vault::read(&restored, "", &key)?)?;
        assert_eq!(
            copy.handle(&json!({"op":"load"}), &restored)?,
            save["notes"]
        );
        plan.state.policy.plaintext = true;
        plan.run(&reader, 1736164800001)?;
        let plain = plan.folder().join(&plan.state.entries[0].file);
        assert_eq!(plain.extension().unwrap(), "db");
        assert!(!vault::encrypted(&plain)?);
        assert!(!vault::ring_file(&plain).exists());
        let mut copy = Store::open_existing(&plain)?;
        assert_eq!(copy.handle(&json!({"op":"load"}), &plain)?, save["notes"]);
        assert_eq!(
            copy.handle(&json!({"op":"search","query":"private"}), &plain)?["matches"],
            json!(["a"])
        );
        assert!(vault::encrypted(&path)?);
        assert_eq!(db.handle(&json!({"op":"load"}), &path)?, save["notes"]);
        plan.run(&reader, 1736164800002)?;
        assert_eq!(plan.status()["count"],3);
        Ok(())
    }
}
