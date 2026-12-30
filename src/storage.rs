use crate::vault::{self, Vault};
use base64::{Engine, engine::general_purpose::STANDARD};
use regex::Regex;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::{fs, path::Path, sync::LazyLock};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
static DATA: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)data:[a-z0-9.+/_-]+(?:;charset=[a-z0-9_-]+)?;base64,([a-z0-9+/]+=*)").unwrap()
});

#[cfg(unix)]
fn single_link(path: &Path) -> std::io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    Ok(fs::metadata(path)?.nlink() == 1)
}
#[cfg(windows)]
fn single_link(path: &Path) -> std::io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };
    let file = fs::File::open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns the live handle and info is writable for the duration of the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(info.nNumberOfLinks == 1)
}

fn connect(path: &Path) -> Result<Connection> {
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    options.create(true).append(true).open(path)?;
    let mut db = Connection::open(path)?;
    db.execute_batch("PRAGMA foreign_keys=ON;")?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version == 1 {
        return Ok(db);
    }
    if version != 0 {
        return Err("Unsupported database version".into());
    }
    let tx = db.transaction()?;
    tx.execute_batch("
 CREATE TABLE notes(rowid INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, modified INTEGER NOT NULL);
 CREATE TABLE attachments(hash TEXT PRIMARY KEY, bytes BLOB NOT NULL);
 CREATE TABLE note_files(note TEXT REFERENCES notes(id) ON DELETE CASCADE, position INTEGER, hash TEXT REFERENCES attachments(hash),PRIMARY KEY(note,position));
 CREATE INDEX file_refs ON note_files(hash);
 CREATE VIRTUAL TABLE notes_fts USING fts5(title,body,tags,tokenize='trigram case_sensitive 1');
 PRAGMA user_version=1;")?;
    match fs::read(path.with_file_name("notes.json")) {
        Ok(bytes) => {
            let legacy: Value = serde_json::from_slice(&bytes)?;
            for (id, n) in legacy.as_object().ok_or("Invalid legacy notes file")? {
                put(&tx, id, n)?;
            }
            if load(&tx)? != legacy {
                return Err("Migration verification failed".into());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    tx.commit()?;
    Ok(db)
}

// Positions refer to UTF-8 bytes in the compact JSON. Never interpret user-supplied
// text as a blob identifier. Only references created during extraction are restored.
pub fn compact(
    n: &Value,
    mut on_file: impl FnMut(&str, &[u8]) -> Result<()>,
) -> Result<(String, Vec<(usize, String)>)> {
    let source = n.to_string();
    let mut payload = String::new();
    let mut refs = vec![];
    let mut last = 0;
    for caps in DATA.captures_iter(&source) {
        let part = caps.get(1).unwrap();
        let Ok(bytes) = STANDARD.decode(part.as_str()) else {
            continue;
        };
        let hash = format!("{:x}", Sha256::digest(&bytes));
        on_file(&hash, &bytes)?;
        payload.push_str(&source[last..part.start()]);
        refs.push((payload.len(), hash));
        last = part.end();
    }
    payload.push_str(&source[last..]);
    Ok((payload, refs))
}
fn put(db: &Connection, id: &str, n: &Value) -> Result<()> {
    let modified = n["time"].as_i64().ok_or("Invalid note timestamp")?;
    let deleted = n["deleted"] == true;
    let field = |name: &str| n[name].as_str().unwrap_or("").to_lowercase();
    let (payload, refs) = compact(n, |hash, bytes| {
        db.execute(
            "INSERT OR IGNORE INTO attachments VALUES(?,?)",
            params![hash, bytes],
        )?;
        Ok(())
    })?;
    let row:i64=db.query_row("INSERT INTO notes(id,payload,modified) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,modified=excluded.modified RETURNING rowid",params![id,payload,modified],|r|r.get(0))?;
    // Only files previously referenced by this note can become orphaned.
    let old_files = db
        .prepare_cached("DELETE FROM note_files WHERE note=? RETURNING hash")?
        .query_map([id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
    for (position, hash) in refs {
        db.execute(
            "INSERT INTO note_files VALUES(?,?,?)",
            params![id, position, hash],
        )?;
    }
    for hash in old_files {
        db.execute("DELETE FROM attachments WHERE hash=?1 AND NOT EXISTS(SELECT 1 FROM note_files WHERE hash=?1)", [&hash])?;
    }
    db.execute("DELETE FROM notes_fts WHERE rowid=?", [row])?;
    if !deleted {
        db.execute(
            "INSERT INTO notes_fts(rowid,title,body,tags) VALUES(?,?,?,?)",
            params![row, field("title"), field("text"), field("tags")],
        )?;
    }
    Ok(())
}
fn stored_digest(db: &Connection, id: &str) -> Result<Option<String>> {
    use rusqlite::OptionalExtension;
    let current = db
        .query_row("SELECT modified,payload FROM notes WHERE id=?", [id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })
        .optional()?;
    Ok(if let Some((time, payload)) = current {
        let mut refs = db.prepare(
            "SELECT position,hash FROM note_files WHERE note=? ORDER BY position DESC",
        )?;
        let parts = refs
            .query_map([id], |r| {
                Ok((r.get::<_, usize>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Some(crate::s3::record_digest(
            &json!({"time":time,"payload":payload,"refs":parts}),
        )?)
    } else {
        None
    })
}
fn load(db: &Connection) -> Result<Value> {
    load_notes(db, None)
}

fn note_index(db: &Connection) -> Result<Value> {
    let mut out = json!({});
    let mut stmt = db.prepare(
        "SELECT id, json_object('title', json_extract(payload,'$.title'),
            'tags', json_extract(payload,'$.tags'), 'time', modified)
         FROM notes WHERE NOT coalesce(json_extract(payload,'$.deleted'),0)",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        out[id] = serde_json::from_str(&row.get::<_, String>(1)?)?;
    }
    Ok(out)
}

fn load_notes(db: &Connection, key: Option<&str>) -> Result<Value> {
    let mut out = json!({});
    let mut stmt = db.prepare(if key.is_some() {
        "SELECT id,payload FROM notes WHERE id=?1"
    } else {
        "SELECT id,payload FROM notes"
    })?;
    let mut files=db.prepare("SELECT position,bytes FROM note_files JOIN attachments USING(hash) WHERE note=? ORDER BY position DESC")?;
    let mut rows = stmt.query(rusqlite::params_from_iter(key))?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let mut data: String = row.get(1)?;
        let mut parts = files.query([&id])?;
        while let Some(part) = parts.next()? {
            let pos: usize = part.get(0)?;
            if !data.is_char_boundary(pos) {
                return Err("Invalid attachment offset".into());
            }
            data.insert_str(pos, &STANDARD.encode(part.get::<_, Vec<u8>>(1)?));
        }
        out[id] = serde_json::from_str(&data)?;
    }
    Ok(out)
}
fn search(db: &Connection, request: &Value) -> Result<Value> {
    let query = request["query"].as_str().ok_or("Missing query")?;
    let fallback = [Value::String(query.to_owned())];
    let words = request["words"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&fallback);
    let titles = request["titles"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut phrases = Vec::new();
    let mut clauses = Vec::new();
    let mut params = Vec::new();
    for (terms, title_only) in [(words, false), (titles, true)] {
        for term in terms {
            let q = term.as_str().ok_or("Invalid search term")?.to_lowercase();
            if q.is_empty() {
                return Err("Empty search term".into());
            }
            if q.chars().count() >= 3 {
                let scope = if title_only { "title : " } else { "" };
                phrases.push(format!("{scope}\"{}\"", q.replace('"', "\"\"")));
            } else {
                // The trigram index cannot match one or two characters.
                params.push(q);
                let i = params.len();
                clauses.push(if title_only {
                    format!("instr(title,?{i})")
                } else {
                    format!("(instr(title,?{i}) OR instr(body,?{i}) OR instr(tags,?{i}))")
                });
            }
        }
    }
    if !phrases.is_empty() {
        params.push(phrases.join(" AND "));
        clauses.push(format!("notes_fts MATCH ?{}", params.len()));
    }
    if clauses.is_empty() {
        return Err("Missing search terms".into());
    }
    let mut stmt = db.prepare(&format!(
        "SELECT id FROM notes_fts JOIN notes ON notes.rowid=notes_fts.rowid WHERE {}",
        clauses.join(" AND ")
    ))?;
    let ids = stmt
        .query_map(rusqlite::params_from_iter(params), |r| {
            r.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"matches":ids,"query":query}))
}
#[derive(Default)]
pub struct Store(Option<Connection>, pub Option<Vault>);

impl Store {
    pub fn handle(&mut self, v: &Value, path: &Path) -> Result<Value> {
        if self.0.is_none() {
            if vault::encrypted(path)? || vault::ring_file(path).try_exists()? {
                return Err("Unlock the encrypted database first.".into());
            }
            self.0 = Some(connect(path)?);
        }
        let db = self.0.as_mut().unwrap();
        let tx = db.transaction()?;
        let result = match v["op"].as_str() {
            Some("load") => load(&tx)?,
            Some("loadOne") => load_notes(&tx, Some(v["id"].as_str().ok_or("Missing note ID")?))?,
            Some("noteIndex") => note_index(&tx)?,
            Some("search") => search(&tx, v)?,
            Some("save") => {
                for (id, n) in v["notes"].as_object().ok_or("Missing notes")? {
                    put(&tx, id, n)?;
                }
                Value::Null
            }
            Some("sync") => {
                let local = load(&tx)?;
                let merged = super::sync(v, local.clone())?;
                for (id, n) in merged.as_object().unwrap() {
                    if local[id] != *n {
                        put(&tx, id, n)?;
                    }
                }
                merged
            }
            _ => return Err("Unknown operation".into()),
        };
        tx.commit()?;
        Ok(result)
    }
}
#[cfg(test)]
pub fn handle(v: &Value, path: &Path) -> Result<Value> {
    Store::default().handle(v, path)
}
#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::{OsRng, rand_core::RngCore};

    #[test]
    fn migrate_and_search() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("nn-test-{}", OsRng.next_u64()));
        fs::create_dir(&dir)?;
        let legacy = dir.join("notes.json");
        let path = dir.join("nevernote.db");
        let html =
            "中文<img src=\"data:image/png;base64,YWJj\"><img src=\"data:image/png;base64,YWJj\">";
        let original = json!({"a":{"title":"Java Notes","time":1,"tags":"Tools, DEV","html":html,"text":"中文内容 C++"},"b":{"title":"B","time":2,"html":html,"text":"Other","tags":""}});
        fs::write(&legacy, original.to_string())?;
        assert_eq!(handle(&json!({"op":"load"}), &path)?, original);
        assert_eq!(fs::read_to_string(&legacy)?, original.to_string());
        let db = connect(&path)?;
        assert_eq!(load_notes(&db, Some("a"))?, json!({"a":original["a"]}));
        assert_eq!(load_notes(&db, Some("missing"))?, json!({}));
        assert_eq!(note_index(&db)?["a"], json!({"title":"Java Notes","tags":"Tools, DEV","time":1}));
        let search = |db: &Connection, query: &str| super::search(db, &json!({"query":query}));
        let matches = |words: &[&str], titles: &[&str]| {
            super::search(&db, &json!({"query":"test","words":words,"titles":titles})).unwrap()["matches"].clone()
        };
        assert_eq!(matches(&["中文", "Dev", "C++"], &["ava"]), json!(["a"]));
        assert_eq!(matches(&["Java", "other"], &[]), json!([]));
        assert_eq!(matches(&["中文内容"], &["ja"]), json!(["a"]));
        assert_eq!(matches(&[], &["C++"]), json!([]));
        assert_eq!(matches(&[], &["中文"]), json!([]));
        let count = || {
            db.query_row(
                "SELECT count(*) FROM attachments WHERE typeof(bytes)='blob'",
                [],
                |r| r.get::<_, i64>(0),
            )
        };
        assert_eq!(count()?, 1);
        for term in ["AVA", "文内", "中文内", "C++", "deV", "va no"] {
            assert_eq!(search(&db, term)?["matches"], json!(["a"]));
        }
        assert_eq!(search(&db, "\" OR *")?["matches"], json!([]));
        handle(
            &json!({"op":"save","notes":{"a":{"time":3,"deleted":true}}}),
            &path,
        )?;
        assert_eq!(count()?, 1);
        assert_eq!(search(&db, "Java")?["matches"], json!([]));
        assert_eq!(load(&db)?["b"], original["b"]);
        handle(
            &json!({"op":"save","notes":{"b":{"title":"Updated","time":4}}}),
            &path,
        )?;
        assert_eq!(count()?, 0);
        assert_eq!(search(&db, "updated")?["matches"], json!(["b"]));
        drop(db);
        fs::remove_dir_all(dir)?;
        Ok(())
    }
    #[test]
    fn failed_import_can_retry() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("nn-test-{}", OsRng.next_u64()));
        fs::create_dir(&dir)?;
        let legacy = dir.join("notes.json");
        let path = dir.join("nevernote.db");
        fs::write(&legacy, r#"{"a":{"time":1},"b":{}}"#)?;
        assert!(connect(&path).is_err());
        fs::write(&legacy, "{}")?;
        assert_eq!(load(&connect(&path)?)?, json!({}));
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}

impl Store {
    pub fn open_existing(path: &Path) -> Result<Self> {
        if vault::ring_file(path).try_exists()? {
            return Err(
                "Unexpected keyring beside a plaintext database. Check your backup.".into(),
            );
        }
        use rusqlite::OpenFlags;
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        Self::validate(db, None)
    }
    fn validate(db: Connection, vault: Option<Vault>) -> Result<Self> {
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;")?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version != 1
            || db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? != "ok"
        {
            return Err("Invalid or unsupported Nevernote database".into());
        }
        db.prepare("SELECT rowid,id,payload,modified FROM notes LIMIT 0")?;
        db.prepare("SELECT title,body,tags FROM notes_fts WHERE notes_fts MATCH ?1")?;
        if db.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err("Missing attachment references".into());
        }
        let notes = load(&db)?;
        if notes.as_object().unwrap().values().any(|n| {
            !n["time"].is_i64()
                || (!n["deleted"].as_bool().unwrap_or(false)
                    && ["title", "tags", "text", "html"]
                        .iter()
                        .any(|k| !n[*k].is_null() && !n[*k].is_string()))
        }) {
            return Err("Invalid note data".into());
        }
        Ok(Self(Some(db), vault))
    }

    // A separate connection lets scheduled snapshots run off the window event loop.
    pub fn backup_reader(path: &Path, vault: Option<Vault>) -> Result<Self> {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        if let Some(v) = &vault {
            Self::key_connection(&db, v)?;
            let mode: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
            if mode != "delete" {
                return Err("Unsafe journal mode for backup".into());
            }
        }
        db.execute_batch("PRAGMA trusted_schema=OFF;")?;
        db.prepare("SELECT id FROM notes LIMIT 0")?;
        Ok(Self(Some(db), vault))
    }

    pub fn backup(&self, destination: &Path) -> Result<()> {
        self.backup_as(destination, false)
    }

    pub fn backup_as(&self, destination: &Path, plaintext: bool) -> Result<()> {
        let db = self.0.as_ref().ok_or("Database is not ready")?;
        if destination.try_exists()? {
            return Err("Choose a new file name. Existing databases cannot be overwritten.".into());
        }
        let file = tempfile::NamedTempFile::new_in(destination.parent().ok_or("Missing folder")?)?;
        if plaintext && self.1.is_some() {
            let target = file.path().to_str().ok_or("Invalid path")?;
            db.execute("ATTACH DATABASE ?1 AS plain_backup KEY ''", [target])?;
            let result = db.execute_batch(
                "SELECT sqlcipher_export('plain_backup');
                PRAGMA plain_backup.user_version=1;
                DROP TABLE IF EXISTS plain_backup.s3_status;
                DROP TABLE IF EXISTS plain_backup.s3_history;
                DROP TABLE IF EXISTS plain_backup.s3_base;",
            );
            db.execute_batch("DETACH DATABASE plain_backup")?;
            result?;
            let check = Connection::open_with_flags(
                file.path(),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )?;
            if check.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? != "ok" {
                return Err("Backup verification failed".into());
            }
        } else if let Some(v) = &self.1 {
            let lock =
                rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)?;
            vault::pack(
                Path::new(db.path().ok_or("Database path missing")?),
                file.as_file(),
                &v.ring,
            )?;
            lock.commit()?;
        } else {
            db.execute(
                "VACUUM INTO ?1",
                [file.path().to_str().ok_or("Invalid path")?],
            )?;
        }
        file.as_file().sync_all()?;
        file.persist_noclobber(destination)?;
        Ok(())
    }
}

#[test]
fn backup_and_open_independent_database() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let original = dir.path().join("original.db");
    let copy = dir.path().join("copy.db");
    let mut store = Store::default();
    let save = json!({"op":"save","notes":{"a":{"time":1,"title":"sample","html":"data:image/png;base64,YWJj"}}});
    store.handle(&save, &original)?;
    store.backup(&copy)?;
    assert!(store.backup(&original).is_err());
    assert!(store.backup(&copy).is_err());
    let mut other = Store::open_existing(&copy)?;
    assert_eq!(other.handle(&json!({"op":"load"}), &copy)?, save["notes"]);
    assert_eq!(
        other.handle(&json!({"op":"search","query":"sample"}), &copy)?["matches"],
        json!(["a"])
    );
    other.handle(
        &json!({"op":"save","notes":{"a":{"time":2,"deleted":true}}}),
        &copy,
    )?;
    assert_eq!(
        store.handle(&json!({"op":"load"}), &original)?,
        save["notes"]
    );
    let invalid = dir.path().join("invalid.db");
    assert!(Store::open_existing(&invalid).is_err());
    assert!(!invalid.exists());
    fs::write(&invalid, b"unrelated")?;
    assert!(Store::open_existing(&invalid).is_err());
    assert_eq!(fs::read(&invalid)?, b"unrelated");
    Ok(())
}

impl Store {
    fn key_connection(db: &Connection, v: &Vault) -> Result<()> {
        // Pass binary key material via the SQLCipher API, never SQL strings or arguments.
        let rc = unsafe { rusqlite::ffi::sqlite3_key(db.handle(), v.db_key.as_ptr().cast(), 32) };
        if rc != 0 {
            return Err("Cannot key SQLCipher".into());
        }
        db.execute_batch("PRAGMA temp_store=MEMORY; PRAGMA cipher_memory_security=ON;")?;
        db.query_row("PRAGMA cipher_version", [], |r| r.get::<_, String>(0))?;
        Ok(())
    }
    pub fn unlocked(path: &Path, v: Vault) -> Result<Self> {
        let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        Self::key_connection(&db, &v)?;
        let mode = db.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get::<_, String>(0))?;
        if mode != "delete" {
            return Err("Cannot enable safe database backups".into());
        }
        Self::validate(db, Some(v))
    }
    pub fn encrypt(&mut self, path: &Path, v: Vault) -> Result<std::path::PathBuf> {
        if self.1.is_some()
            || vault::encrypted(path)?
            || vault::ring_file(path).try_exists()?
            || path.is_symlink()
            || !single_link(path)?
        {
            return Err(
                "Expected a standalone plaintext database without an existing .nnkeys file.".into(),
            );
        }
        let db = self
            .0
            .as_mut()
            .ok_or("Open the database before encrypting")?;
        let dir = path.parent().ok_or("Invalid path")?;
        let tmp = tempfile::NamedTempFile::new_in(dir)?;
        let temp_path = tmp.path().to_str().ok_or("Invalid path")?;
        db.execute_batch("PRAGMA temp_store=MEMORY; PRAGMA journal_mode=DELETE;")?;
        // Copy into a keyed database and build its FTS tables before replacing anything.
        db.execute(
            "ATTACH DATABASE ?1 AS secured KEY ?2",
            params![temp_path, v.db_key.as_slice()],
        )?;
        let export = (|| -> Result<()> {
            db.execute_batch("SELECT sqlcipher_export('secured'); PRAGMA secured.user_version=1;")?;
            Ok(())
        })();
        db.execute_batch("DETACH DATABASE secured")?;
        export?;
        if !vault::encrypted(tmp.path())? {
            return Err("Encryption verification failed".into());
        }
        let checked = Self::unlocked(tmp.path(), v.clone())?;
        let lock = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let dest = checked.0.as_ref().unwrap();
        if load(&lock)? != load(dest)? {
            return Err("The database changed during encryption. Try again.".into());
        }
        dest.execute_batch("INSERT INTO notes_fts(notes_fts) VALUES('integrity-check');")?;
        let backup = dir.join(format!(
            "Nevernote-encrypted-{}.nnbak",
            crate::vault::random::<8>()
                .map(|b| format!("{b:02x}"))
                .join("")
        ));
        checked.backup(&backup)?;
        drop(checked);
        tmp.as_file().sync_all()?;
        v.persist(path)?;
        // Windows cannot replace a file while SQLite holds an open handle.
        #[cfg(windows)]
        {
            drop(lock);
            self.0 = None;
        }
        if let Err(e) = tmp.persist(path) {
            fs::remove_file(vault::ring_file(path))?;
            #[cfg(windows)]
            {
                self.0 = Some(connect(path)?);
            }
            return Err(e.into());
        }
        #[cfg(unix)]
        drop(lock);
        self.0 = None;
        *self = Self::unlocked(path, v)?;
        Ok(backup)
    }
}
#[test]
fn encrypted_roundtrip() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("test.db");
    let mut store = Store::default();
    let original = json!({"a":{"time":1,"title":"private title","html":"<img src=\"data:image/png;base64,YWJj\">","text":"中文搜索","tags":"abc"}});
    store.handle(&json!({"op":"save","notes":original}), &path)?;
    let recovery = vault::recovery();
    let v = Vault::create("long test password", &recovery)?;
    let backup = store.encrypt(&path, v)?;
    assert!(Vault::read(&path, "wrong", "").is_err());
    assert_eq!(
        store.handle(&json!({"op":"search","query":"private"}), &path)?["matches"],
        json!(["a"])
    );
    store.handle(
        &json!({"op":"save","notes":{"a":{"title":"changed","time":2}}}),
        &path,
    )?;
    drop(store);
    // Legacy opt-in must never bypass the password prompt on a new session.
    let mut ring: Value = serde_json::from_slice(&fs::read(vault::ring_file(&path))?)?;
    ring["remember"] = json!(true);
    crate::write(&vault::ring_file(&path), &serde_json::to_vec(&ring)?)?;
    assert!(Vault::read(&path, "", "").is_err());
    let mut reopened = Store::default();
    assert!(reopened.check_unlocked(&path).is_err());
    assert!(reopened.handle(&json!({"op":"load"}), &path).is_err());
    reopened.secure(
        &path,
        &json!({"op":"vaultUnlock","password":"long test password"}),
    )?;
    reopened.check_unlocked(&path)?;
    assert_eq!(
        reopened.handle(&json!({"op":"load"}), &path)?["a"]["title"],
        "changed"
    );
    drop(reopened);
    assert!(Store::default().check_unlocked(&path).is_err());
    for f in [&path, &backup] {
        assert!(!String::from_utf8_lossy(&fs::read(f)?).contains("private title"));
    }
    let restored = vault::unpack(&backup)?;
    let mut recovered = Vault::read(&restored, "", &recovery)?;
    recovered.reset("updated passphrase")?;
    recovered.persist(&restored)?;
    assert!(Vault::read(&restored, "long test password", "").is_err());
    let mut other = Store::unlocked(&restored, Vault::read(&restored, "updated passphrase", "")?)?;
    assert_eq!(other.handle(&json!({"op":"load"}), &restored)?, original);
    Ok(())
}

impl Store {
    pub fn restore_separately(
        &self,
        default_path: &Path,
        mut cfg: Value,
        out: crate::s3::Outcome,
    ) -> Result<(std::path::PathBuf, Self)> {
        let root = default_path.with_file_name("workspaces");
        std::fs::create_dir_all(&root)?;
        let id = crate::vault::random::<32>()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let dir = root.join(id);
        std::fs::create_dir(&dir)?;
        let file = dir.join("nevernote.db");
        let mut next = Self::default();
        next.handle(&json!({"op":"load"}), &file)?;
        if cfg["auth"] == "vault"
            && self.1.as_ref().map(|v| &v.ring["header"]["id"])
                != Some(&out.vault.ring["header"]["id"])
        {
            cfg["auth"] = json!("keys");
        }
        next.finish_sync(&file, cfg, out)?;

        Ok((file, next))
    }

    pub fn requires_separate_restore(&self) -> Result<bool> {
        let db = self.0.as_ref().ok_or("Database locked")?;
        Ok(self.1.is_some()
            || db.query_row("SELECT EXISTS(SELECT 1 FROM notes)", [], |r| {
                r.get::<_, bool>(0)
            })?)
    }

    pub fn matches_sync_base(&self, id: &str) -> Result<bool> {
        use rusqlite::OptionalExtension;
        let db = self.0.as_ref().ok_or("Database locked")?;
        if !db.table_exists(None, "s3_base")? {
            return Ok(false);
        }
        let base: Option<String> = db
            .query_row("SELECT digest FROM s3_base WHERE id=?", [id], |r| r.get(0))
            .optional()?;
        Ok(base.is_some() && base == stored_digest(db, id)?)
    }

    pub fn sync_overview(&mut self) -> Result<(std::collections::HashSet<String>, Option<i64>)> {
        if self.1.is_none() {
            return Ok(Default::default());
        }
        let snap = self.snapshot_inner(false)?;
        let mut pending = std::collections::HashSet::new();
        for (id, record) in snap.notes {
            if snap.base.get(&id) != Some(&crate::s3::record_digest(&record)?) {
                pending.insert(id);
            }
        }
        let db = self.0.as_ref().ok_or("Database locked")?;
        let last = if db.table_exists(None, "s3_status")? {
            db.query_row("SELECT max(last) FROM s3_status", [], |r| r.get(0))?
        } else {
            None
        };
        Ok((pending, last))
    }

    pub fn snapshot(&mut self) -> Result<crate::s3::Snapshot> {
        self.snapshot_inner(true)
    }

    pub fn snapshot_for(&mut self, cfg: &Value) -> Result<crate::s3::Snapshot> {
        let mut snap = self.snapshot()?;
        let previous = &self.1.as_ref().ok_or("Database locked")?.ring["s3"];
        if crate::s3::same_location(previous, cfg) {
            snap.known_target = true;
        } else {
            let db = self.0.as_ref().ok_or("Database locked")?;
            let target = crate::s3::target_id(cfg);
            snap.base.clear();
            if db.table_exists(None, "s3_history")? {
                use rusqlite::OptionalExtension;
                let prior: Option<String> = db.query_row(
                    "SELECT baseline FROM s3_history WHERE target=?", [target], |r| r.get(0)
                ).optional()?;
                if let Some(data) = prior {
                    snap.base = serde_json::from_str(&data)?;
                    snap.known_target = true;
                }
            }
        }
        Ok(snap)
    }

    fn snapshot_inner(&mut self, with_files: bool) -> Result<crate::s3::Snapshot> {
        let tx = self.0.as_mut().ok_or("Database locked")?.transaction()?;
        let mut notes = std::collections::BTreeMap::new();
        let mut files = std::collections::BTreeMap::new();
        {
            let mut stmt = tx.prepare("SELECT id,modified,payload FROM notes")?;
            let mut refs = tx.prepare(
                "SELECT position,hash FROM note_files WHERE note=? ORDER BY position DESC",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let parts = refs
                    .query_map([&id], |r| {
                        Ok((r.get::<_, usize>(0)?, r.get::<_, String>(1)?))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                notes.insert(id,json!({"time":row.get::<_,i64>(1)?,"payload":row.get::<_,String>(2)?,"refs":parts}));
            }
        }
        if with_files {
            let mut stmt = tx.prepare("SELECT hash,bytes FROM attachments")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                files.insert(row.get(0)?, row.get(1)?);
            }
        }
        let mut base = std::collections::BTreeMap::new();
        if tx.table_exists(None, "s3_base")? {
            let mut stmt = tx.prepare("SELECT id,digest FROM s3_base")?;
            for row in stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))? {
                let (id, digest) = row?;
                base.insert(id, digest);
            }
        }
        tx.commit()?;
        Ok(crate::s3::Snapshot { notes, files, base, known_target: false })
    }
}

impl Store {
    pub fn status(&self) -> Value {
        match &self.1 {
            Some(v) => json!({"encrypted":true,"config":v.ring["s3"]}),
            None => json!({"encrypted":false}),
        }
    }
    pub fn check_unlocked(&self, path: &Path) -> Result<()> {
        if self.0.is_none() && vault::ring_file(path).try_exists()? && !vault::encrypted(path)? {
            return Err(
                "Database missing or migration incomplete. Open an encrypted backup from File."
                    .into(),
            );
        }
        if self.0.is_none() && vault::encrypted(path)? {
            return Err("Enter your master password.".into());
        }
        Ok(())
    }
    pub fn secure(&mut self, path: &Path, msg: &Value) -> Result<Value> {
        let get = |field: &str| msg[field].as_str().unwrap_or("");
        let pw = get("password");
        let recovery = get("recovery");
        match get("op") {
            "vaultPrepare" => return Ok(json!({"recovery":vault::recovery()})),
            "vaultEnable" => {
                let backup = self.encrypt(path, Vault::create(pw, recovery)?)?;
                return Ok(json!({"backup":backup.to_string_lossy()}));
            }
            "vaultUnlock" | "vaultPassword" => {
                if pw.is_empty() && recovery.is_empty() {
                    return Err("Enter a password or recovery key".into());
                }
                let v = Vault::read(path, pw, recovery)?;
                let change = get("op") == "vaultPassword";
                if change
                    && self
                        .1
                        .as_ref()
                        .is_none_or(|current| current.db_key != v.db_key)
                {
                    return Err("Database mismatch".into());
                }
                let mut next = Self::unlocked(path, v)?;
                if change || !recovery.is_empty() {
                    let v = next.1.as_mut().unwrap();
                    v.reset(get("newPassword"))?;
                    v.persist(path)?;
                }
                *self = next;
            }
            _ => return Err("Unknown security operation".into()),
        }
        Ok(Value::Null)
    }
    pub fn finish_sync(
        &mut self,
        path: &Path,
        cfg: Value,
        mut out: crate::s3::Outcome,
    ) -> Result<Value> {
        let previous = self.1.as_ref().map(|v| v.ring["s3"].clone());
        let switching = previous.as_ref().is_some_and(|p| !crate::s3::same_location(p, &cfg));
        let target = crate::s3::target_id(&cfg);
        out.vault.ring["s3"] = cfg;
        if let Some(current) = &self.1 {
            if current.db_key != out.vault.db_key {
                return Err("Database changed".into());
            }
            out.vault.persist(path)?;
            self.1 = Some(out.vault);
        } else {
            if !self.snapshot()?.notes.is_empty() {
                return Err("Restore requires an empty database".into());
            }
            self.encrypt(path, out.vault)?;
        }
        let mut updates = json!({});
        let tx = self.0.as_mut().unwrap().transaction()?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS s3_base(id TEXT PRIMARY KEY, digest TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS s3_status(id INTEGER PRIMARY KEY, last INTEGER NOT NULL);
            INSERT OR REPLACE INTO s3_status VALUES(1,CAST(strftime('%s','now') AS INTEGER)*1000);",
        )?;
        if let Some(old) = previous.filter(|_| switching) {
            if old["bucket"].is_string() {
                tx.execute_batch("CREATE TABLE IF NOT EXISTS s3_history(target TEXT PRIMARY KEY, baseline TEXT NOT NULL);")?;
                tx.execute("INSERT OR REPLACE INTO s3_history SELECT ?, json_group_object(id,digest) FROM s3_base",
                    [crate::s3::target_id(&old)])?;
            }
            tx.execute("DELETE FROM s3_base", [])?;
            if tx.table_exists(None, "s3_history")? {
                tx.execute("INSERT INTO s3_base SELECT key,value FROM s3_history,json_each(baseline) WHERE target=?", [&target])?;
                tx.execute("DELETE FROM s3_history WHERE target=?", [&target])?;
            }
        }
        for (id, n) in out.changes.as_object().ok_or("Missing updates")? {
            // A keystroke during network I/O invalidates this note's snapshot.
            // Keep its old baseline so the next sync can resolve the concurrent edit.
            let actual = stored_digest(&tx, id)?;
            if actual.as_ref() != out.expected.get(id) {
                out.base.remove(id);
                continue;
            }
            put(&tx, id, n)?;
            updates[id] = n.clone();
        }
        for (id, digest) in out.base {
            tx.execute("INSERT INTO s3_base VALUES(?,?) ON CONFLICT(id) DO UPDATE SET digest=excluded.digest WHERE digest<>excluded.digest",params![id,digest])?;
        }
        tx.execute("DELETE FROM attachments WHERE NOT EXISTS(SELECT 1 FROM note_files WHERE note_files.hash=attachments.hash)",[])?;
        tx.commit()?;
        Ok(updates)
    }
}
