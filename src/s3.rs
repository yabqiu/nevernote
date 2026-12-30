// Only encrypted bytes and the password/recovery envelopes cross this boundary.
use crate::vault::{self, Result, Vault};
use aes_gcm::Aes256Gcm;
use aws_sdk_s3::{
    Client,
    config::{Credentials, Region, timeout::TimeoutConfig},
    error::ProvideErrorMetadata,
    primitives::ByteStream,
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, time::Duration};
use tokio::runtime::Runtime;
use zeroize::Zeroizing;
const INDEX: &str = "manifest.json";
const PREFIX: &str = "nevernote/v1/";
#[derive(Default)]
pub struct Snapshot {
    pub known_target: bool,
    pub base: BTreeMap<String, String>,
    pub notes: BTreeMap<String, Value>,
    pub files: BTreeMap<String, Vec<u8>>,
}
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Deletions {
    pub sent: usize,
    pub received: usize,
}
pub struct Outcome {
    pub deletions: Deletions,
    pub vault: Vault,
    pub changes: Value,
    pub uploaded: usize,
    pub conflicts: usize,
    pub base: BTreeMap<String, String>,
    pub expected: BTreeMap<String, String>,
}
trait Objects {
    fn get(&self, name: &str) -> Result<Option<(Vec<u8>, String)>>;
    fn put(&self, name: &str, bytes: &[u8], previous: Option<&str>) -> Result<()>;
}
struct Aws {
    known_bucket: bool,
    client: Client,
    runtime: Runtime,
    config: Value,
}
pub fn config(v: &Value) -> Result<Value> {
    let auth = v["auth"].as_str().unwrap_or("profile");
    if !matches!(auth, "profile" | "keys" | "vault") {
        return Err("Select an authentication method.".into());
    }
    let r2 = match v["provider"].as_str() {
        None | Some("aws") => false,
        Some("r2") => true,
        _ => return Err("Unknown storage provider".into()),
    };
    if r2 && auth == "profile" {
        return Err("Cloudflare R2 requires access keys.".into());
    }
    let scheme = if r2 { "r2://" } else { "s3://" };
    let path = v["s3Path"]
        .as_str()
        .unwrap_or("")
        .trim()
        .strip_prefix(scheme)
        .ok_or_else(|| format!("Enter a path like {scheme}my-bucket/notes"))?;
    let (bucket, folder) = path.split_once('/').unwrap_or((path, ""));
    if (r2 && bucket.contains('.')) || bucket.trim() != bucket
        || bucket.ends_with('-')
        || bucket.starts_with('.')
        || bucket.ends_with('.')
        || bucket.parse::<std::net::Ipv4Addr>().is_ok()
        || folder.starts_with('/')
        || folder.contains("//")
    {
        return Err("Invalid bucket or folder path.".into());
    }
    let folder = folder.trim_end_matches('/');
    if folder.len() > 940
        || folder.contains(['\\', '\0'])
        || folder.chars().any(char::is_control)
        || (!folder.is_empty()
            && folder
                .split('/')
                .any(|s| s.is_empty() || s == "." || s == ".." || s.trim() != s))
    {
        return Err("Invalid folder. Use a path like work/notes.".into());
    }
    let prefix = if folder.is_empty() {
        String::new()
    } else {
        format!("{folder}/")
    };
    let mut out = json!({"auth":auth,"folder":prefix});
    for field in ["bucket", "profile"] {
        if field == "profile" && auth != "profile" {
            continue;
        }
        let s = if field == "bucket" {
            bucket
        } else {
            v[field].as_str().unwrap_or("").trim()
        };
        if s.is_empty()
            || s.starts_with('-')
            || s.len() > 128
            || !s
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        {
            return Err(format!("Invalid {field}").into());
        }
        if field == "bucket"
            && (!(3..=63).contains(&s.len())
                || s.contains("..")
                || s.contains('_')
                || s != s.to_ascii_lowercase())
        {
            return Err("Invalid bucket name".into());
        }
        out[field] = json!(s);
    }
    if r2 {
        let account = v["accountId"].as_str().unwrap_or("").trim();
        if account.len() != 32 || !account.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Enter a 32-digit hexadecimal Cloudflare account ID.".into());
        }
        out["provider"] = json!("r2");
        out["accountId"] = json!(account.to_ascii_lowercase());
        return Ok(out);
    }
    // Retain the legacy key-file namespace only. Never use it for routing.
    if let Some(region) = v["region"].as_str() {
        out["region"] = json!(region);
    }
    Ok(out)
}
struct Keys {
    id: Zeroizing<String>,
    secret: Zeroizing<String>,
}
impl Keys {
    fn parse(msg: &Value) -> Result<Self> {
        let get = |name: &str| msg[name].as_str().unwrap_or("").trim();
        let id = get("accessKey");
        let secret = get("secretKey");
        if id.is_empty()
            || secret.is_empty()
            || !id.bytes().all(|b| b.is_ascii_alphanumeric())
            || !secret
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"/+=".contains(&b))
        {
            return Err("Enter a valid access key ID and secret access key.".into());
        }
        Ok(Self {
            id: Zeroizing::new(id.to_owned()),
            secret: Zeroizing::new(secret.to_owned()),
        })
    }
}
fn credential_id(cfg: &Value, vault_id: &str) -> Result<String> {
    if cfg["provider"] == "r2" {
        return Ok(digest(&serde_json::to_vec(&("nn:credentials:r2:v1", vault_id,
            &cfg["accountId"], &cfg["bucket"]))?));
    }
    Ok(digest(
        serde_json::to_string(&(
            "nn:credentials:v2",
            vault_id,
            &cfg["bucket"],
            &cfg["region"],
        ))?
        .as_bytes(),
    ))
}
fn credential_context(cfg: &Value, vault: Option<&Vault>) -> Result<(String, Aes256Gcm)> {
    let v = vault.ok_or("Enable database encryption before saving credentials.")?;
    Ok((
        credential_id(
            cfg,
            v.ring["header"]["id"].as_str().ok_or("Missing vault ID")?,
        )?,
        v.crypto(),
    ))
}
fn credential_path(id: &str) -> Result<std::path::PathBuf> {
    let home = std::env::home_dir().ok_or("Home directory unavailable")?;
    Ok(home
        .join(".nevernote")
        .join("credentials")
        .join(format!("{id}.enc")))
}
fn save_file(path: &std::path::Path, key: &Aes256Gcm, id: &str, keys: &Keys) -> Result<()> {
    let pair = Zeroizing::new(format!("{} {}", keys.id.as_str(), keys.secret.as_str()));
    crate::write(path, &vault::seal(key, id, pair.as_bytes())?)?;
    Ok(())
}
fn read_file(path: &std::path::Path, key: &Aes256Gcm, id: &str) -> Result<Keys> {
    let bytes = std::fs::read(path).map_err(|_| "No saved keys for this database and bucket.")?;
    let data = Zeroizing::new(vault::open(key, id, &bytes)?);
    let (access, secret) = std::str::from_utf8(&data)?
        .split_once(' ')
        .ok_or("Invalid local credentials")?;
    Ok(Keys {
        id: Zeroizing::new(access.to_owned()),
        secret: Zeroizing::new(secret.to_owned()),
    })
}
pub fn target_id(cfg: &Value) -> String {
    digest(json!([cfg["provider"],cfg["accountId"],cfg["bucket"],
        cfg["folder"].as_str().unwrap_or(PREFIX)]).to_string().as_bytes())
}
pub fn same_location(old: &Value, new: &Value) -> bool {
    target_id(old) == target_id(new)
}
impl Aws {
    fn new(config: Value, msg: &Value, known_bucket: bool, vault: Option<&Vault>) -> Result<Self> {
        let keys = match config["auth"].as_str() {
            Some("keys") => Some(Keys::parse(msg)?),
            Some("vault") => {
                let (id, key) = credential_context(&config, vault)?;
                Some(read_file(&credential_path(&id)?, &key, &id)?)
            }
            _ => None,
        };
        // The desktop caller runs each operation on a worker. Reuse one connector and
        // runtime across every object in that operation.
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let client = {
            let _guard = runtime.enter();
            let region = Region::new("us-east-1");
            let builder = aws_sdk_s3::Config::builder()
                .behavior_version_latest()
                .region(region)
                .timeout_config(
                    TimeoutConfig::builder()
                        .connect_timeout(Duration::from_secs(10))
                        .operation_timeout(Duration::from_secs(180))
                        .build(),
                );
            let builder = if config["provider"] == "r2" {
                let account = config["accountId"].as_str().ok_or("Missing Cloudflare account ID")?;
                builder.region(Region::new("auto"))
                    .endpoint_url(format!("https://{account}.r2.cloudflarestorage.com"))
                    .force_path_style(true)
                    .request_checksum_calculation(aws_sdk_s3::config::RequestChecksumCalculation::WhenRequired)
            } else {
                builder
            };
            let builder = if let Some(keys) = keys {
                builder.credentials_provider(Credentials::new(
                    keys.id.as_str(),
                    keys.secret.as_str(),
                    None,
                    None,
                    "Nevernote",
                ))
            } else {
                // Resolve only the named profile. Do not fall back to another account.
                let provider = aws_config::profile::ProfileFileCredentialsProvider::builder()
                    .profile_name(config["profile"].as_str().unwrap())
                    .build();
                builder.credentials_provider(provider)
            };
            // Tests install their own HTTP responses. Never contact AWS by mistake.
            #[cfg(test)]
            let builder =
                builder.http_client(aws_smithy_http_client::test_util::infallible_client_fn(
                    |_| -> http::Response<String> { panic!("Unexpected S3 request") },
                ));
            Client::from_conf(builder.build())
        };
        Ok(Self {
            config,
            client,
            runtime,
            known_bucket,
        })
    }
    fn discover_region(mut self) -> Result<Self> {
        if self.config["provider"] == "r2" {
            return Ok(self);
        }
        // S3 also returns this header on redirects and access-denied responses.
        let response = self
            .runtime
            .block_on(self.client.head_bucket().bucket(self.bucket()).send());
        let region = match &response {
            Ok(output) => output.bucket_region(),
            Err(err) => err.raw_response().and_then(|r| r.headers().get("x-amz-bucket-region")),
        }.filter(|s| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
         .ok_or("Could not detect the S3 region. Check the bucket name, AWS credentials and network access to S3.")?;
        let _guard = self.runtime.enter();
        self.client = Client::from_conf(
            self.client
                .config()
                .to_builder()
                .region(Region::new(region.to_owned()))
                .build(),
        );
        drop(_guard);
        Ok(self)
    }
    fn bucket(&self) -> &str {
        self.config["bucket"].as_str().unwrap()
    }
    fn key(&self, name: &str) -> String {
        format!("{}{name}", self.config["folder"].as_str().unwrap())
    }
    fn list(&self) -> aws_sdk_s3::operation::list_objects_v2::builders::ListObjectsV2FluentBuilder {
        self.client
            .list_objects_v2()
            .bucket(self.bucket())
            .prefix(self.key(""))
    }
    async fn probe(&self) -> Result<Value> {
        let listed = self.list().max_keys(1).send().await.is_ok();
        let object = self.key(&format!(
            ".nevernote-test-{}",
            URL_SAFE_NO_PAD.encode(vault::random::<18>())
        ));
        let bytes = vault::random::<32>();
        let receipt = match self
            .client
            .put_object()
            .bucket(self.bucket())
            .key(&object)
            .if_none_match("*")
            .body(ByteStream::from(bytes.to_vec()))
            .send()
            .await
        {
            Ok(receipt) => receipt,
            Err(error) => {
                let hint = match error.as_service_error().and_then(|e| e.code()) {
                    Some("AccessDenied") => "Check PutObject permission.",
                    Some("NoSuchBucket") => "Bucket not found.",
                    Some("InvalidAccessKeyId" | "SignatureDoesNotMatch" | "ExpiredToken") => {
                        "Check access keys."
                    }
                    _ => "Check access keys, bucket, network and PutObject permission.",
                };
                return Ok(json!({"listed":listed,"written":false,"hint":hint}));
            }
        };
        let read = self
            .download(&object)
            .await
            .is_ok_and(|data| data.is_some_and(|(body, _)| body == bytes));
        let delete = self.client.delete_object().bucket(self.bucket()).key(&object);
        let cleanup = if self.config["provider"] == "r2" {
            // R2 has no documented conditional DeleteObject. Only delete the
            // random probe key after verifying its bytes, never a sync object.
            if read {
                Some(delete)
            } else {
                None
            }
        } else {
            receipt.e_tag().map(|tag| {
                delete.if_match(tag).set_version_id(receipt.version_id().map(str::to_owned))
            })
        };
        let error = match cleanup {
            Some(request) => request.send().await.err().map(|e| {
                let code = e.as_service_error().and_then(|err| err.code());
                match (code, e.raw_response()) {
                    (Some(code), _) => code.to_owned(),
                    (_, Some(response)) => format!("HTTP {}", response.status().as_u16()),
                    _ => "No response".to_owned(),
                }
            }),
            None => Some("Skipped because object ownership could not be verified".to_owned()),
        };
        Ok(json!({"listed":listed,"written":true,"read":read,"cleaned":error.is_none(),"cleanupError":error,"object":object}))
    }
    async fn download(&self, key: &str) -> Result<Option<(Vec<u8>, String)>> {
        let response = match self
            .client
            .get_object()
            .bucket(self.bucket())
            .key(key)
            .send()
            .await
        {
            Ok(data) => data,
            Err(e) if e.as_service_error().is_some_and(|err| err.is_no_such_key()) => {
                return Ok(None);
            }
            Err(_) => {
                return Err(
                    "Object read failed. Check credentials and GetObject/ListBucket permissions.".into(),
                );
            }
        };
        let tag = response.e_tag().ok_or("Missing S3 ETag")?.to_owned();
        let bytes = response
            .body
            .collect()
            .await
            .map_err(|_| "S3 download interrupted or checksum invalid.")?
            .into_bytes();
        Ok(Some((bytes.to_vec(), tag)))
    }
}
pub fn settings(msg: &Value, vault: Option<&Vault>) -> Result<Value> {
    let cfg = config(msg)?;
    match msg["op"].as_str() {
        Some("s3Test") => {
            let aws = Aws::new(cfg, msg, false, vault)?.discover_region()?;
            aws.runtime.block_on(aws.probe())
        }
        Some("s3SaveKeys") => {
            let keys = Keys::parse(msg)?;
            let (id, key) = credential_context(&cfg, vault)?;
            let path = credential_path(&id)?;
            std::fs::create_dir_all(path.parent().unwrap())?;
            save_file(&path, &key, &id, &keys)?;
            Ok(Value::Null)
        }
        Some("s3ForgetKeys") if cfg["auth"] == "vault" => {
            let (id, _) = credential_context(&cfg, vault)?;
            let path = credential_path(&id)?;
            if path.try_exists()? {
                std::fs::remove_file(path)?
            }
            Ok(Value::Null)
        }
        _ => Err("Unknown S3 operation".into()),
    }
}
#[derive(Debug)]
struct ManifestChanged;
impl std::fmt::Display for ManifestChanged {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Another device updated S3 again. Retry sync.")
    }
}
impl std::error::Error for ManifestChanged {}
impl Objects for Aws {
    fn get(&self, name: &str) -> Result<Option<(Vec<u8>, String)>> {
        let data = self.runtime.block_on(self.download(&self.key(name)))?;
        if data.is_none() && name == INDEX && self.known_bucket {
            return Err(
                "The existing vault manifest is missing. Restore it before syncing.".into(),
            );
        }
        Ok(data)
    }
    fn put(&self, name: &str, bytes: &[u8], previous: Option<&str>) -> Result<()> {
        let request = self
            .client
            .put_object()
            .bucket(self.bucket())
            .key(self.key(name))
            .body(ByteStream::from(bytes.to_vec()));
        let request = match previous {
            Some(tag) => request.if_match(tag),
            None => request.if_none_match("*"),
        };
        if let Err(e) = self.runtime.block_on(request.send()) {
            if name == INDEX
                && e.raw_response()
                    .is_some_and(|r| matches!(r.status().as_u16(), 409 | 412))
            {
                return Err(ManifestChanged.into());
            }
            return Err("S3 write failed. Check permissions and retry.".into());
        }
        Ok(())
    }
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn store_object(s: &dyn Objects, c: &Aes256Gcm, kind: &str, data: &[u8]) -> Result<String> {
    let name = format!(
        "{kind}/{}.enc",
        URL_SAFE_NO_PAD.encode(vault::random::<24>())
    );
    s.put(&name, &vault::seal(c, &format!("nn1:{name}"), data)?, None)?;
    Ok(name)
}
fn fetch(s: &dyn Objects, c: &Aes256Gcm, name: &Value) -> Result<Vec<u8>> {
    let key = name.as_str().ok_or("Invalid object key")?;
    let (data, _) = s.get(key)?.ok_or("Encrypted object missing")?;
    vault::open(c, &format!("nn1:{key}"), &data)
}
pub fn record_digest(note: &Value) -> Result<String> {
    Ok(digest(&serde_json::to_vec(note)?))
}
type SyncLog<'a> = dyn Fn(&str, &str, &str) + 'a;
type Progress<'a> = dyn Fn(&str, usize, usize, Deletions) + 'a;
pub fn run(
    config: Value,
    local: Snapshot,
    v: Option<Vault>,
    credentials: &Value,
    progress: &Progress<'_>,
    log: &SyncLog<'_>,
) -> Result<Outcome> {
    let known_bucket = local.known_target;
    let r2 = config["provider"] == "r2";
    let report = |stage: &str, done, total, deletions| {
        if r2 {
            progress(&stage.replace("S3", "R2"), done, total, deletions)
        } else {
            progress(stage, done, total, deletions)
        }
    };
    let progress: &Progress<'_> = &report;
    progress(if r2 { "Connecting to R2" } else { "Detecting S3 region" }, 0, 0, Deletions::default());
    let s = Aws::new(config, credentials, known_bucket, v.as_ref())?.discover_region()?;
    // Saved AWS credentials may belong to the open vault, but restore must
    // always unlock the remote vault independently, with no local notes.
    if credentials["op"] == "s3Restore" {
        return sync_with_progress(&s, Snapshot::default(), None, credentials, progress, log);
    }
    sync_with_progress(&s, local, v, credentials, progress, log)
}
#[cfg(test)]
fn sync(
    s: &dyn Objects,
    local: Snapshot,
    v: Option<Vault>,
    credentials: &Value,
) -> Result<Outcome> {
    sync_with_progress(s, local, v, credentials, &|_, _, _, _| {}, &|_, _, _| {})
}
fn inflate(
    s: &dyn Objects,
    c: &Aes256Gcm,
    index: &Value,
    local: &Snapshot,
    record: &Value,
) -> Result<Value> {
    let mut payload = record["payload"]
        .as_str()
        .ok_or("Missing payload")?
        .to_owned();
    for reference in record["refs"].as_array().ok_or("Invalid references")? {
        let pos = reference[0].as_u64().ok_or("Invalid offset")? as usize;
        let hash = reference[1].as_str().ok_or("Invalid hash")?;
        let downloaded;
        let bytes = match local.files.get(hash) {
            Some(b) => b,
            None => {
                downloaded = fetch(s, c, &index["files"][hash])?;
                &downloaded
            }
        };
        if digest(bytes) != hash || !payload.is_char_boundary(pos) {
            return Err("Attachment verification failed".into());
        }
        payload.insert_str(pos, &STANDARD.encode(bytes));
    }
    let note: Value = serde_json::from_str(&payload)?;
    if note["time"] != record["time"] {
        return Err("Revision mismatch".into());
    }
    Ok(note)
}
fn upload(
    s: &dyn Objects,
    c: &Aes256Gcm,
    index: &mut Value,
    local: &Snapshot,
    id: &str,
    record: &Value,
) -> Result<()> {
    for entry in record["refs"]
        .as_array()
        .ok_or("Missing local references")?
    {
        let hash = entry[1].as_str().ok_or("Missing attachment hash")?;
        if index["files"][hash].is_null() {
            let bytes = local.files.get(hash).ok_or("Missing attachment")?;
            index["files"][hash] = json!(store_object(s, c, "attachments", bytes)?);
        }
    }
    let data = serde_json::to_vec(record)?;
    let key = store_object(s, c, "notes", &data)?;
    index["notes"][id] = json!({"time":record["time"],"key":key,"digest":digest(&data)});
    Ok(())
}
fn sync_with_progress(
    s: &dyn Objects,
    local: Snapshot,
    v: Option<Vault>,
    credentials: &Value,
    progress: &Progress<'_>,
    log: &SyncLog<'_>,
) -> Result<Outcome> {
    match sync_once(s, &local, v.clone(), credentials, progress, log) {
        Err(e) if e.is::<ManifestChanged>() => {
            progress("Rechecking remote changes", 0, 0, Deletions::default());
            sync_once(s, &local, v, credentials, progress, log)
        }
        result => result,
    }
}
fn sync_once(
    s: &dyn Objects,
    local: &Snapshot,
    v: Option<Vault>,
    credentials: &Value,
    progress: &Progress<'_>,
    log: &SyncLog<'_>,
) -> Result<Outcome> {
    progress("Checking S3", 0, 0, Deletions::default());
    let mut etag = None;
    let mut index = json!({"notes":{},"files":{}});
    let mut changed = false;
    let restoring = v.is_none();
    let mut vault = if let Some((bytes, tag)) = s.get(INDEX)? {
        let doc: Value = serde_json::from_slice(&bytes)?;
        let header = &doc["header"];
        let mut current = match v {
            Some(v) => v,
            None => Vault::unlock(
                json!({"header":header}),
                credentials["password"].as_str().unwrap_or(""),
                credentials["recovery"].as_str().unwrap_or(""),
            )?,
        };
        if current.ring["header"]["id"] != header["id"] {
            return Err("This bucket belongs to a different vault. Use an empty bucket or restore the existing vault.".into());
        }
        let aad = format!("nn1:manifest:{header}");
        index = serde_json::from_slice(&vault::open(
            &current.crypto(),
            &aad,
            &STANDARD.decode(doc["data"].as_str().ok_or("Missing manifest")?)?,
        )?)?;
        if !index["notes"].is_object() || !index["files"].is_object() {
            return Err("Invalid encrypted manifest".into());
        }
        let local_header = &current.ring["header"];
        if header != local_header {
            match header["generation"]
                .as_u64()
                .cmp(&local_header["generation"].as_u64())
            {
                std::cmp::Ordering::Greater => current.ring["header"] = header.clone(),
                std::cmp::Ordering::Less => changed = true,
                _ => return Err("Conflicting master password revisions".into()),
            }
        }
        etag = Some(tag);
        current
    } else {
        changed = true;
        v.ok_or("No Nevernote vault found in this bucket.")?
    };
    if restoring && !credentials["recovery"].as_str().unwrap_or("").is_empty() {
        vault.reset(credentials["newPassword"].as_str().unwrap_or(""))?;
        changed = true;
    }
    let c = vault.crypto();
    let mut changes = json!({});
    let mut expected = BTreeMap::new();
    let mut uploaded = 0;
    let mut conflicts = 0;
    // Compare both records against the last committed snapshot, independent of clock skew.
    let mut tasks = Vec::new();
    let remote = index["notes"].as_object().unwrap();
    for id in local
        .notes
        .keys()
        .chain(remote.keys().filter(|id| !local.notes.contains_key(*id)))
    {
        let here = local.notes.get(id).map(record_digest).transpose()?;
        let there = remote
            .get(id)
            .map(|e| e["digest"].as_str().ok_or("Missing remote digest"))
            .transpose()?;
        if here.as_deref() == there {
            continue;
        }
        let base = local.base.get(id).map(String::as_str);
        let push = there.is_none() || (here.is_some() && there == base);
        let conflict = !push && here.is_some() && here.as_deref() != base;
        tasks.push((id.clone(), here, push, conflict));
    }
    let total = tasks.len();
    let mut deletions = Deletions::default();
    for (done, (id, here, push, conflict)) in tasks.into_iter().enumerate() {
        let id = &id;
        let record_action = |action: &str, key: &str, note: &Value| {
            let title = note["title"].as_str().unwrap_or("").trim();
            log(action, key, title);
        };
        if push {
            let payload = local.notes[id]["payload"]
                .as_str()
                .ok_or("Missing payload")?;
            let note: Value = serde_json::from_str(payload)?;
            let deleted = note["deleted"] == true;
            record_action(if deleted { "Sending deletion" } else { "Uploading" }, id, &note);
            let stage = if deleted {
                "Sending deletion to S3"
            } else {
                "Uploading"
            };
            progress(stage, done, total, deletions);
            upload(s, &c, &mut index, local, id, &local.notes[id])?;
            if deleted {
                deletions.sent += 1;
            } else {
                uploaded += 1;
            }
            continue;
        }
        log(if conflict { "Checking conflict" } else { "Downloading" }, id, "");
        progress(
            if conflict {
                "Checking conflict"
            } else {
                "Downloading"
            },
            done,
            total,
            deletions,
        );
        let entry = &index["notes"][id];
        let encoded = fetch(s, &c, &entry["key"])?;
        let remote_digest = digest(&encoded);
        if entry["digest"] != remote_digest {
            return Err("Note verification failed".into());
        }
        let record: Value = serde_json::from_slice(&encoded)?;
        if !entry["time"].is_i64() || record["time"] != entry["time"] {
            return Err("Revision mismatch".into());
        }
        let remote_note = inflate(s, &c, &index, local, &record)?;
        record_action(if remote_note["deleted"] == true { "Receiving deletion" } else { "Downloaded" }, id, &remote_note);
        if let Some(hash) = here.as_ref() {
            expected.insert(id.clone(), hash.clone());
        }
        if conflict {
            let local_note = inflate(s, &c, &index, local, &local.notes[id])?;
            let local_deleted = local_note["deleted"] == true;
            if local_deleted
                && remote_note["deleted"] == true
                && local_note["trashedAt"].is_null()
                && !remote_note["trashedAt"].is_null()
            {
                record_action("Sending deletion", id, &local_note);
                progress("Sending deletion to S3", done, total, deletions);
                upload(s, &c, &mut index, local, id, &local.notes[id])?;
                deletions.sent += 1;
                continue;
            }
            // Keep a deletion on the original ID. The edited content remains visible as a copy.
            if !local_deleted || remote_note["deleted"] != true {
                record_action("Preserving both versions", id, &remote_note);
                progress("Preserving both versions", done, total, deletions);
                let (mut copy, hash) = if local_deleted {
                    (remote_note.clone(), &remote_digest)
                } else {
                    (local_note, here.as_ref().unwrap())
                };
                let copy_id = format!("conflict-{}", digest(&serde_json::to_vec(&(id, hash))?));
                if index["notes"][&copy_id].is_null() && !local.notes.contains_key(&copy_id) {
                    let title = copy["title"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Untitled");
                    copy["title"] = json!(format!("{title} (Conflict copy)"));
                    let (payload, mut refs) = crate::storage::compact(&copy, |_, _| Ok(()))?;
                    refs.reverse();
                    let compact = json!({"time":copy["time"],"payload":payload,"refs":refs});
                    upload(s, &c, &mut index, local, &copy_id, &compact)?;
                    record_action("Uploaded conflict copy", &copy_id, &copy);
                    changes[&copy_id] = copy;
                    conflicts += 1;
                    uploaded += 1;
                }
                if local_deleted {
                    record_action("Sending deletion", id, &remote_note);
                    progress("Sending deletion to S3", done, total, deletions);
                    upload(s, &c, &mut index, local, id, &local.notes[id])?;
                    deletions.sent += 1;
                    continue;
                }
            }
        }
        if remote_note["deleted"] == true {
            deletions.received += 1;
            progress("Receiving deletion from S3", done + 1, total, deletions);
        }
        changes[id] = remote_note;
    }
    changed |= uploaded > 0 || deletions.sent > 0;
    progress("Finalizing", total, total, deletions);
    if changed {
        let header = &vault.ring["header"];
        let payload = vault::seal(
            &c,
            &format!("nn1:manifest:{header}"),
            &serde_json::to_vec(&index)?,
        )?;
        let document = json!({"header":header,"data":STANDARD.encode(payload)});
        s.put(INDEX, &serde_json::to_vec(&document)?, etag.as_deref())?;
    }
    let base = index["notes"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(id, n)| (id.clone(), n["digest"].as_str().unwrap().to_owned()))
        .collect();
    Ok(Outcome {
        deletions,
        vault,
        changes,
        uploaded,
        conflicts,
        base,
        expected,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    fn mock_aws(client: impl aws_sdk_s3::config::HttpClient + 'static) -> Result<Aws> {
        let msg = json!({"bucket":"sample-bucket","auth":"keys","accessKey":"TESTONLY","secretKey":"fakeSecret","s3Path":"s3://sample-bucket/my notes/work"});
        let mut aws = Aws::new(config(&msg)?, &msg, false, None)?;
        aws.client =
            Client::from_conf(aws.client.config().to_builder().http_client(client).build());
        Ok(aws)
    }
    #[test]
    fn r2_routing() -> Result<()> {
        let mut msg = json!({"provider":"r2","accountId":"0123456789abcdef0123456789abcdef",
            "s3Path":"r2://sample-bucket/work","auth":"keys","accessKey":"TESTONLY","secretKey":"testSecret"});
        let cfg = config(&msg)?;
        let aws_cfg = json!({"bucket":"sample-bucket","folder":"work/"});
        assert!(!same_location(&cfg, &aws_cfg));
        assert_ne!(credential_id(&cfg,"vault")?, credential_id(&aws_cfg,"vault")?);
        let mut r2 = Aws::new(cfg.clone(), &msg, false, None)?.discover_region()?;
        let mock = aws_smithy_http_client::test_util::infallible_client_fn(|req| {
            assert_eq!(req.uri().host(), Some("0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com"));
            assert_eq!(req.uri().path(), "/sample-bucket/work/manifest.json");
            assert!(req.headers()["authorization"].to_str().unwrap().contains("/auto/s3/aws4_request"));
            assert_eq!(req.headers()["if-match"], "previous");
            http::Response::builder().status(200).body(String::new()).unwrap()
        });
        r2.client = Client::from_conf(r2.client.config().to_builder().http_client(mock).build());
        r2.put(INDEX, b"encrypted", Some("previous"))?;
        msg["accountId"] = json!("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        let other = config(&msg)?;
        assert!(!same_location(&cfg, &other));
        assert_ne!(credential_id(&cfg,"vault")?, credential_id(&other,"vault")?);
        for (field, value) in [("accountId","bad.host"),("auth","profile"),("s3Path","s3://sample-bucket/work")] {
            let mut bad = msg.clone();
            bad[field] = json!(value);
            assert!(config(&bad).is_err());
        }
        Ok(())
    }

    #[test]
    fn bucket_region_discovery() -> Result<()> {
        for status in [200, 301, 403, 404] {
            let aws = mock_aws(aws_smithy_http_client::test_util::infallible_client_fn(
                move |req| {
                    assert_eq!(req.method().as_str(), "HEAD");
                    let mut res = http::Response::builder().status(status);
                    if status != 404 {
                        res = res.header("x-amz-bucket-region", "eu-west-1");
                    }
                    res.body(String::new()).unwrap()
                },
            ))?
            .discover_region();
            if status == 404 {
                assert!(aws.is_err())
            } else {
                assert_eq!(aws?.client.config().region().unwrap().as_ref(), "eu-west-1");
            }
        }
        Ok(())
    }
    #[test]
    fn connection_probe() -> Result<()> {
        use std::sync::{
            Arc, Mutex,
            atomic::{AtomicBool, Ordering},
        };
        for (r2, failure) in [false, true].into_iter().flat_map(|r2| ["none", "list", "PUT", "GET", "corrupt", "DELETE"].map(|f| (r2, f))) {
            let deleted = Arc::new(AtomicBool::new(false));
            let cleanup = deleted.clone();
            let object = Mutex::new((String::new(), Vec::new()));
            let mut aws = mock_aws(aws_smithy_http_client::test_util::infallible_client_fn(
                move |req| {
                    assert!(
                        req.headers()["authorization"]
                            .to_str()
                            .unwrap()
                            .contains("Credential=TESTONLY/")
                    );
                    let path = req.uri().path();
                    let mut state = object.lock().unwrap();
                    let op = if path == "/" {
                        "list"
                    } else {
                        req.method().as_str()
                    };
                    let mut body = Vec::new();
                    match op {
                        "list" => {
                            assert!(
                                req.uri()
                                    .query()
                                    .unwrap()
                                    .contains("prefix=my%20notes%2Fwork%2F")
                            );
                            body = b"<ListBucketResult><KeyCount>0</KeyCount></ListBucketResult>"
                                .to_vec();
                        }
                        "PUT" => {
                            assert!(path.starts_with("/my%20notes/work/.nevernote-test-"));
                            assert_eq!(req.headers()["if-none-match"], "*");
                            *state = (path.to_owned(), req.body().bytes().unwrap().to_vec());
                            assert_eq!(state.1.len(), 32);
                        }
                        "GET" => {
                            assert_eq!(path, state.0);
                            body = state.1.clone();
                            if failure == "corrupt" {
                                body[0] ^= 1
                            }
                        }
                        "DELETE" => {
                            assert_eq!(path, state.0);
                            assert_eq!(req.headers().contains_key("if-match"), !r2);
                            assert_eq!(req.uri().query().unwrap_or("").contains("versionId=123"), !r2);
                            if !r2 { assert_eq!(req.headers()["if-match"], "tag"); }
                            cleanup.store(true, Ordering::SeqCst);
                        }
                        _ => panic!("unexpected S3 operation"),
                    }
                    if op == failure {
                        return http::Response::builder()
                            .status(403)
                            .body(b"<Error><Code>AccessDenied</Code></Error>".to_vec())
                            .unwrap();
                    }
                    http::Response::builder()
                        .header("etag", "tag")
                        .header("x-amz-version-id", "123")
                        .body(body)
                        .unwrap()
                },
            ))?;
            if r2 { aws.config["provider"] = json!("r2"); }
            let result = aws.runtime.block_on(aws.probe())?;
            let skip = r2 && matches!(failure, "GET" | "corrupt");
            if failure == "DELETE" { assert_eq!(result["cleanupError"], "AccessDenied"); }
            assert_eq!(result["listed"], failure != "list");
            assert_eq!(result["written"], failure != "PUT");
            assert_eq!(deleted.load(Ordering::SeqCst), !skip && failure != "PUT");
            if failure != "PUT" {
                assert_eq!(result["read"], !matches!(failure, "GET" | "corrupt"));
                assert_eq!(result["cleaned"], !skip && failure != "DELETE");
            }
        }
        Ok(())
    }
    #[test]
    fn sdk_object_requests() -> Result<()> {
        let aws = mock_aws(aws_smithy_http_client::test_util::infallible_client_fn(
            |req| {
                let mut response = http::Response::builder();
                let body = if req.method() == "PUT" {
                    assert_eq!(req.headers()["if-match"], "previous");
                    assert_eq!(req.body().bytes().unwrap(), b"encrypted");
                    response = response.status(412);
                    "<Error><Code>PreconditionFailed</Code></Error>"
                } else if req.uri().path().ends_with("missing") {
                    response = response.status(404);
                    "<Error><Code>NoSuchKey</Code></Error>"
                } else {
                    response = response.header("etag", "previous");
                    "encrypted"
                };
                response.body(body).unwrap()
            },
        ))?;

        assert!(aws.get("missing")?.is_none());
        let (data, etag) = aws.get(INDEX)?.unwrap();
        assert_eq!(data, b"encrypted");
        assert!(
            aws.put(INDEX, &data, Some(&etag))
                .unwrap_err()
                .is::<ManifestChanged>()
        );
        Ok(())
    }
    #[test]
    fn auth_and_folder() -> Result<()> {
        let old = json!({"bucket":"test-bucket","s3Path":"s3://test-bucket/nevernote/v1/","region":"us-east-1","profile":"default"});
        let profile = Aws::new(config(&old)?, &old, false, None)?;
        assert!(same_location(&old, &profile.config));
        assert_eq!(profile.key(INDEX), "nevernote/v1/manifest.json");
        let mut msg = json!({"bucket":"test-bucket","region":"us-east-1","auth":"keys","accessKey":"TESTONLY","secretKey":"private+test/key","s3Path":"s3://test-bucket/Work Notes/学习/"});
        let cfg = config(&msg)?;
        assert!(!same_location(&old, &cfg));
        assert!(cfg.get("accessKey").is_none() && cfg.get("secretKey").is_none());
        let aws = Aws::new(cfg, &msg, false, None)?;
        assert_eq!(aws.key(INDEX), "Work Notes/学习/manifest.json");
        msg["s3Path"] = json!("s3://test-bucket");
        assert_eq!(
            Aws::new(config(&msg)?, &msg, false, None)?.key(INDEX),
            INDEX
        );
        for invalid in [
            "test-bucket",
            "https://example.com",
            "s3://a",
            "s3://test-bucket/a/../b",
            "s3://test-bucket//b",
        ] {
            msg["s3Path"] = json!(invalid);
            assert!(config(&msg).is_err());
        }
        msg["secretKey"] = json!("");
        assert!(Keys::parse(&msg).is_err());
        Ok(())
    }
    #[derive(Default)]
    struct Bucket(RefCell<BTreeMap<String, Vec<u8>>>);
    impl Objects for Bucket {
        fn get(&self, name: &str) -> Result<Option<(Vec<u8>, String)>> {
            Ok(self
                .0
                .borrow()
                .get(name)
                .map(|data| (data.clone(), digest(data))))
        }
        fn put(&self, name: &str, data: &[u8], previous: Option<&str>) -> Result<()> {
            if self.get(name)?.map(|(_, tag)| tag).as_deref() != previous {
                return Err("Precondition failed".into());
            }
            self.0.borrow_mut().insert(name.into(), data.to_vec());
            Ok(())
        }
    }
    struct Race<'a>(&'a Bucket, std::cell::Cell<bool>);
    impl Objects for Race<'_> {
        fn get(&self, name: &str) -> Result<Option<(Vec<u8>, String)>> {
            self.0.get(name)
        }
        fn put(&self, name: &str, bytes: &[u8], previous: Option<&str>) -> Result<()> {
            if name == INDEX && !self.1.replace(true) {
                return Err(ManifestChanged.into());
            }
            self.0.put(name, bytes, previous)
        }
    }
    #[test]
    fn switch_providers() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("switch.db");
        let mut db = crate::storage::Store::default();
        let aws = json!({"bucket":"shared","folder":"work/"});
        let r2 = json!({"provider":"r2","accountId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bucket":"shared","folder":"work/"});
        let a = Bucket::default();
        let b = Bucket::default();
        let save = |time| json!({"op":"save","notes":{"n":{"time":time,"title":"Hello"}}});
        db.handle(&save(1), &path)?;
        db.encrypt(&path, Vault::create("temporary password", &vault::recovery())?)?;
        for (target, bucket, time, known) in [(&aws,&a,1,false), (&r2,&b,2,false), (&aws,&a,3,true), (&r2,&b,4,true)] {
            db.handle(&save(time), &path)?;
            let snap = db.snapshot_for(target)?;
            assert_eq!(snap.known_target, known);
            let result = sync(bucket, snap, db.1.clone(), &Value::Null)?;
            assert_eq!((result.uploaded,result.conflicts),(1,0));
            db.finish_sync(&path, target.clone(), result)?;
        }
        Ok(())
    }

    #[test]
    fn concurrent_edits_and_progress() -> Result<()> {
        use crate::storage::Store;
        let bucket = Bucket::default();
        let dir = tempfile::tempdir()?;
        let pa = dir.path().join("a.db");
        let pb = dir.path().join("b.db");
        let mut a = Store::default();
        let mut b = Store::default();
        let pw = "temporary password";
        let cfg = json!({"bucket":"my-bucket","folder":"notes/"});
        let init = json!({"op":"save","notes":{"n":{"title":"Title","text":"start","time":10}}});
        a.handle(&init, &pa)?;
        a.encrypt(&pa, Vault::create(pw, &vault::recovery())?)?;
        b.handle(&json!({"op":"load"}), &pb)?;
        let run = |db: &mut Store, path: &std::path::Path| -> Result<usize> {
            let out = sync(
                &bucket,
                db.snapshot()?,
                db.1.clone(),
                &json!({"password":pw}),
            )?;
            let conflicts = out.conflicts;
            db.finish_sync(path, cfg.clone(), out)?;
            let (pending, last) = db.sync_overview()?;
            assert!(last.is_some());
            assert!(pending.is_empty(), "{pending:?}");
            Ok(conflicts)
        };
        run(&mut a, &pa)?;
        run(&mut b, &pb)?;
        let edit = |text: &str, time: i64| json!({"op":"save","notes":{"n":{"title":"Title","text":text,"time":time,"html":format!("{} data:image/png;base64,YWJj",text),"tags":"dev"}}});
        a.handle(&edit("start ", 11), &pa)?;
        assert!(!a.matches_sync_base("n")?);
        a.handle(&init, &pa)?;
        assert!(a.matches_sync_base("n")?);
        assert!(a.sync_overview()?.0.is_empty());
        a.handle(&edit("first", 20), &pa)?;
        b.handle(&edit("second", 20), &pb)?;
        run(&mut a, &pa)?;
        let stages = RefCell::new(vec![]);
        let details = RefCell::new(vec![]);
        let out = sync_with_progress(
            &Race(&bucket, std::cell::Cell::new(false)),
            b.snapshot()?,
            b.1.clone(),
            &Value::Null,
            &|stage, n, total, _| stages.borrow_mut().push((stage.to_owned(), n, total)),
            &|action, id, title| details.borrow_mut().push((action.to_owned(), id.to_owned(), title.to_owned())),
        )?;
        assert!(details.borrow().iter().any(|(action, id, title)|
            action == "Downloaded" && id == "n" && title == "Title"));
        assert!(details.borrow().iter().any(|(action, id, title)|
            action == "Uploaded conflict copy" && id.starts_with("conflict-") && title == "Title (Conflict copy)"));
        assert_eq!(out.conflicts, 1);
        assert!(
            stages
                .borrow()
                .iter()
                .any(|(stage, _, _)| stage == "Rechecking remote changes")
        );
        assert_eq!(
            stages.borrow().last().unwrap(),
            &("Finalizing".to_owned(), 1, 1)
        );
        b.finish_sync(&pb, cfg.clone(), out)?;
        assert_eq!(run(&mut a, &pa)?, 0);
        assert_eq!(run(&mut b, &pb)?, 0);
        let load = json!({"op":"load"});
        let notes = a.handle(&load, &pa)?;
        assert_eq!(notes, b.handle(&load, &pb)?);
        assert_eq!(notes.as_object().unwrap().len(), 2);
        assert_eq!(notes["n"]["text"], "first");
        let copy = notes
            .as_object()
            .unwrap()
            .values()
            .find(|n| n["text"] == "second")
            .unwrap();
        assert_eq!(copy["title"], "Title (Conflict copy)");
        assert_eq!(copy["html"], "second data:image/png;base64,YWJj");
        // A single edit still propagates if the editing device's clock is behind.
        a.handle(&edit("later", 15), &pa)?;
        assert_eq!(run(&mut a, &pa)?, 0);
        assert_eq!(run(&mut b, &pb)?, 0);
        assert_eq!(b.handle(&load, &pb)?["n"]["text"], "later");
        // A local edit made after the download snapshot must not be overwritten.
        a.handle(&edit("remote", 40), &pa)?;
        run(&mut a, &pa)?;
        let pending = sync(&bucket, b.snapshot()?, b.1.clone(), &Value::Null)?;
        b.handle(&edit("during sync", 30), &pb)?;
        b.finish_sync(&pb, cfg.clone(), pending)?;
        assert_eq!(b.handle(&load, &pb)?["n"]["text"], "during sync");
        assert!(b.sync_overview()?.0.contains("n"));
        assert_eq!(run(&mut b, &pb)?, 1);
        run(&mut a, &pa)?;
        assert_eq!(a.handle(&load, &pa)?, b.handle(&load, &pb)?);
        // Concurrent deletion retains the edited content in a visible copy.
        a.handle(&edit("survives", 50), &pa)?;
        b.handle(
            &json!({"op":"save","notes":{"n":{"time":51,"deleted":true}}}),
            &pb,
        )?;
        run(&mut a, &pa)?;
        let out = sync(&bucket, b.snapshot()?, b.1.clone(), &Value::Null)?;
        assert_eq!((out.conflicts, out.uploaded, out.deletions.sent), (1, 1, 1));
        b.finish_sync(&pb, cfg.clone(), out)?;
        assert_eq!(run(&mut a, &pa)?, 0);
        let notes = b.handle(&load, &pb)?;
        assert_eq!(notes, a.handle(&load, &pa)?);
        assert_eq!(notes["n"]["deleted"], true);
        assert!(
            notes
                .as_object()
                .unwrap()
                .values()
                .any(|n| n["text"] == "survives" && n["title"] == "Title (Conflict copy)")
        );
        // Trash retains the attachment, and restoring on the other device brings it back.
        let mut trash = json!({"time":60,"deleted":true,"trashedAt":60,"title":"Archived","html":"data:image/png;base64,YWJj"});
        a.handle(&json!({"op":"save","notes":{"archived":trash}}), &pa)?;
        run(&mut a, &pa)?;
        run(&mut b, &pb)?;
        assert_eq!(b.handle(&load, &pb)?["archived"], trash);
        trash.as_object_mut().unwrap().remove("deleted");
        trash.as_object_mut().unwrap().remove("trashedAt");
        trash["time"] = json!(61);
        b.handle(&json!({"op":"save","notes":{"archived":trash}}), &pb)?;
        run(&mut b, &pb)?;
        run(&mut a, &pa)?;
        assert_eq!(a.handle(&load, &pa)?["archived"], trash);
        // A deletion-only batch must publish the manifest without counting as a note upload.
        a.handle(
            &json!({"op":"save","notes":{"removed":{"time":12,"deleted":true}}}),
            &pa,
        )?;
        for (db, path, expected, label) in [
            (
                &mut a,
                &pa,
                Deletions {
                    sent: 1,
                    received: 0,
                },
                "Sending deletion to S3",
            ),
            (
                &mut b,
                &pb,
                Deletions {
                    sent: 0,
                    received: 1,
                },
                "Receiving deletion from S3",
            ),
        ] {
            let events = RefCell::new(Vec::new());
            let out = sync_with_progress(
                &bucket,
                db.snapshot()?,
                db.1.clone(),
                &Value::Null,
                &|stage, _, _, counts| events.borrow_mut().push((stage.to_owned(), counts)),
                &|_, _, _| {},
            )?;
            assert_eq!(out.deletions, expected);
            assert_eq!(out.uploaded, 0);
            assert!(events.borrow().iter().any(|(s, _)| s == label));
            assert_eq!(events.borrow().last().unwrap().1, expected);
            db.finish_sync(path, cfg.clone(), out)?;
            let (pending, last) = db.sync_overview()?;
            assert!(last.is_some());
            assert!(pending.is_empty(), "{pending:?}");
            assert_eq!(
                sync(&bucket, db.snapshot()?, db.1.clone(), &Value::Null)?.deletions,
                Deletions::default()
            );
        }
        Ok(())
    }
    #[test]
    fn encrypted_sync() -> Result<()> {
        let bucket = Bucket::default();
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.db");
        let mut db = crate::storage::Store::default();
        let note = json!({"time":2,"title":"private note","html":format!("data:image/png;base64,{}",STANDARD.encode("secret image"))});
        let pw = "password for test";
        let recovery = vault::recovery();
        let v = Vault::create(pw, &recovery)?;
        db.handle(&json!({"op":"save","notes":{"a":note}}), &path)?;
        let first = sync(&bucket, db.snapshot()?, Some(v.clone()), &Value::Null)?;
        assert_eq!(first.uploaded, 1);
        assert_eq!(
            sync(&bucket, db.snapshot()?, Some(v), &Value::Null)?.uploaded,
            0
        );
        assert!(bucket.put(INDEX, b"bad", Some("stale")).is_err());
        for bytes in bucket.0.borrow().values() {
            for phrase in [pw, "private note", "secret image", &recovery] {
                assert!(!String::from_utf8_lossy(bytes).contains(phrase))
            }
        }
        let empty = || Snapshot {
            known_target: false,
            base: BTreeMap::new(),
            notes: BTreeMap::new(),
            files: BTreeMap::new(),
        };
        assert!(sync(&bucket, empty(), None, &json!({"password":"bad"})).is_err());
        let out = sync(&bucket, empty(), None, &json!({"password":pw}))?;
        assert_eq!(out.changes["a"], note);
        assert!(db.requires_separate_restore()?);
        db.handle(
            &json!({"op":"save","notes":{"a":{"time":3,"title":"local edit"}}}),
            &path,
        )?;
        let copy = sync(&bucket, empty(), None, &json!({"password":pw}))?;
        let (file, restored) = db.restore_separately(&path, json!({}), copy)?;
        assert!(restored.requires_separate_restore()?);
        drop(restored);
        let mut catalog = crate::workspaces::Catalog::read(&path)?;
        catalog.activate(&file)?;
        assert_eq!(catalog.last().as_ref(), Some(&file));
        let mut reopened = crate::storage::Store::unlocked(&file, Vault::read(&file, pw, "")?)?;
        assert_eq!(reopened.handle(&json!({"op":"load"}), &file)?["a"], note);
        assert_eq!(
            db.handle(&json!({"op":"load"}), &path)?["a"]["title"],
            "local edit"
        );
        let mut target = crate::storage::Store::default();
        let dest = dir.path().join("target.db");
        target.handle(&json!({"op":"load"}), &dest)?;
        assert!(!target.requires_separate_restore()?);
        target.finish_sync(&dest, json!({}), out)?;
        assert_eq!(target.handle(&json!({"op":"load"}), &dest)?["a"], note);
        assert_eq!(
            sync(&bucket, target.snapshot()?, target.1.clone(), &Value::Null)?.uploaded,
            0
        );
        let reset = sync(
            &bucket,
            empty(),
            None,
            &json!({"recovery":recovery,"newPassword":"replacement password"}),
        )?;
        assert_eq!(reset.changes["a"], note);
        assert!(sync(&bucket, empty(), None, &json!({"password":pw})).is_err());
        bucket
            .0
            .borrow_mut()
            .iter_mut()
            .find(|(k, _)| k.starts_with("attachments/"))
            .unwrap()
            .1[0] ^= 1;
        assert!(sync(&bucket, empty(), Some(reset.vault), &Value::Null).is_err());
        Ok(())
    }
}

#[test]
fn local_credential_file() -> Result<()> {
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("test.enc");
    let mut vault = Vault::create("temporary master password", &vault::recovery())?;
    let msg = json!({"accessKey":"FAKEKEY","secretKey":"fakeSecret"});
    let cfg = json!({"bucket":"my-bucket","region":"us-east-1"});
    assert!(credential_context(&cfg, None).is_err());
    let (id, cipher) = credential_context(&cfg, Some(&vault))?;
    let keys = Keys::parse(&msg)?;
    save_file(&file, &cipher, &id, &keys)?;
    let bytes = std::fs::read(&file)?;
    #[cfg(unix)]
    assert_eq!(std::fs::metadata(&file)?.permissions().mode() & 0o077, 0);
    for secret in ["FAKEKEY", "fakeSecret"] {
        assert!(!String::from_utf8_lossy(&bytes).contains(secret))
    }
    assert_eq!(
        read_file(&file, &cipher, &id)?.secret.as_str(),
        "fakeSecret"
    );
    vault.reset("another master password")?;
    let unlocked = Vault::unlock(vault.ring, "another master password", "")?;
    let (new_id, new_key) = credential_context(&cfg, Some(&unlocked))?;
    assert_eq!(read_file(&file, &new_key, &new_id)?.id.as_str(), "FAKEKEY");
    let other = credential_id(&cfg, "vault-b")?;
    assert!(read_file(&file, &cipher, &other).is_err());
    let mut changed = bytes;
    changed[14] ^= 1;
    std::fs::write(&file, changed)?;
    assert!(read_file(&file, &cipher, &id).is_err());
    Ok(())
}
