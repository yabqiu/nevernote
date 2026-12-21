use base64::{Engine, engine::general_purpose::STANDARD};
use regex::Regex;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, os::unix::fs::OpenOptionsExt, path::Path, sync::LazyLock};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
static DATA: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)data:[a-z0-9.+/_-]+(?:;charset=[a-z0-9_-]+)?;base64,([a-z0-9+/]+=*)").unwrap()
});

fn connect(path: &Path) -> Result<Connection> {
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(path)?;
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
fn put(db: &Connection, id: &str, n: &Value) -> Result<()> {
    let modified = n["time"].as_i64().ok_or("Invalid note timestamp")?;
    let deleted = n["deleted"] == true;
    let field = |name: &str| n[name].as_str().unwrap_or("").to_lowercase();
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
        db.execute(
            "INSERT OR IGNORE INTO attachments VALUES(?,?)",
            params![hash, bytes],
        )?;
        payload.push_str(&source[last..part.start()]);
        refs.push((payload.len(), hash));
        last = part.end();
    }
    payload.push_str(&source[last..]);
    let row:i64=db.query_row("INSERT INTO notes(id,payload,modified) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,modified=excluded.modified RETURNING rowid",params![id,payload,modified],|r|r.get(0))?;
    db.execute("DELETE FROM note_files WHERE note=?", [id])?;
    for (position, hash) in refs {
        db.execute(
            "INSERT INTO note_files VALUES(?,?,?)",
            params![id, position, hash],
        )?;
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
fn load(db: &Connection) -> Result<Value> {
    let mut out = json!({});
    let mut stmt = db.prepare("SELECT id,payload FROM notes")?;
    let mut files=db.prepare("SELECT position,bytes FROM note_files JOIN attachments USING(hash) WHERE note=? ORDER BY position DESC")?;
    let mut rows = stmt.query([])?;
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
pub struct Store(Option<Connection>);

impl Store {
    pub fn handle(&mut self, v: &Value, path: &Path) -> Result<Value> {
        if self.0.is_none() {
            self.0 = Some(connect(path)?);
        }
        let db = self.0.as_mut().unwrap();
        let tx = db.transaction()?;
        let result = match v["op"].as_str() {
            Some("load") => load(&tx)?,
            Some("search") => search(&tx, v)?,
            Some("save") => {
                for (id, n) in v["notes"].as_object().ok_or("Missing notes")? {
                    put(&tx, id, n)?;
                }
                Value::Null
            }
            Some("pull") => {
                let mut local = load(&tx)?;
                for (id, n) in v["notes"].as_object().ok_or("Missing changes")? {
                    if n["time"].as_u64() > local[id]["time"].as_u64() {
                        put(&tx, id, n)?;
                        local[id] = n.clone();
                    }
                }
                local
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
        if matches!(v["op"].as_str(), Some("save" | "sync" | "pull")) {
            tx.execute("DELETE FROM attachments WHERE NOT EXISTS(SELECT 1 FROM note_files WHERE note_files.hash=attachments.hash)",[])?;
        }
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
        use rusqlite::OpenFlags;
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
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
        Ok(Self(Some(db)))
    }

    pub fn backup(&self, destination: &Path) -> Result<()> {
        let db = self.0.as_ref().ok_or("Database is not ready")?;
        if destination.try_exists()? {
            return Err("Choose a new file name. Existing databases cannot be overwritten.".into());
        }
        let file = tempfile::NamedTempFile::new_in(destination.parent().ok_or("Missing folder")?)?;
        db.execute(
            "VACUUM INTO ?1",
            [file.path().to_str().ok_or("Invalid path")?],
        )?;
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
