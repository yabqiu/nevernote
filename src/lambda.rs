use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, OsRng, Payload, rand_core::RngCore},
};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use security_framework::passwords::{get_generic_password, set_generic_password};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SERVICE: &str = "local.nevernote.lambda.v1";

fn config(v: &Value) -> Result<Value> {
    let mut out = json!({});
    for (field, limit) in [("function", 64), ("region", 32), ("profile", 128)] {
        let s = v[field].as_str().unwrap_or("").trim();
        if s.is_empty()
            || s.len() > limit
            || s.starts_with('-')
            || !s
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        {
            return Err(format!("Invalid {field}").into());
        }
        out[field] = json!(s);
    }
    Ok(out)
}
fn encode(key: &Aes256Gcm, body: Value) -> Result<([u8; 12], String)> {
    let mut nonce = [0; 12];
    OsRng.fill_bytes(&mut nonce);
    let data = key
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &serde_json::to_vec(&body)?,
                aad: b"nevernote:request:1",
            },
        )
        .map_err(|_| "Encryption failed")?;
    let request = json!({"nonce":B64.encode(nonce),"data":B64.encode(data)}).to_string();
    if request.len() > 6_000_000 {
        return Err("Note exceeds the encrypted Lambda request limit".into());
    }
    Ok((nonce, request))
}
fn invoke(cfg: &Value, key: &Aes256Gcm, body: Value) -> Result<Value> {
    let (nonce, request) = encode(key, body)?;
    let tmp = tempfile::tempdir()?;
    let input = tmp.path().join("input.json");
    let output = tmp.path().join("output.json");
    fs::write(&input, request)?;
    let aws = ["/opt/homebrew/bin/aws", "/usr/local/bin/aws"]
        .into_iter()
        .find(|p| Path::new(p).is_file())
        .ok_or("Install AWS CLI v2")?;
    let result = Command::new(aws)
        .args([
            "lambda",
            "invoke",
            "--no-cli-pager",
            "--output",
            "json",
            "--cli-connect-timeout",
            "10",
            "--cli-read-timeout",
            "60",
            "--profile",
            cfg["profile"].as_str().unwrap(),
            "--region",
            cfg["region"].as_str().unwrap(),
            "--function-name",
            cfg["function"].as_str().unwrap(),
            "--payload",
            &format!("fileb://{}", input.display()),
        ])
        .arg(output.as_os_str())
        .output()?;
    if !result.status.success() {
        return Err(
            "AWS invocation failed. Check profile, login, region, function and IAM permissions."
                .into(),
        );
    }
    let meta: Value = serde_json::from_slice(&result.stdout)?;
    if meta.get("FunctionError").is_some() {
        return Err("Lambda failed. Check the function and shared key.".into());
    }
    decode(key, &nonce, &fs::read(output)?)
}
fn decode(key: &Aes256Gcm, nonce: &[u8], bytes: &[u8]) -> Result<Value> {
    let res: Value = serde_json::from_slice(bytes)?;
    let iv = B64.decode(res["nonce"].as_str().ok_or("Missing nonce")?)?;
    if iv.len() != 12 {
        return Err("Invalid response nonce".into());
    }
    let aad = [b"nevernote:response:1".as_slice(), nonce].concat();
    let data = B64.decode(res["data"].as_str().ok_or("Missing payload")?)?;
    let plain = key
        .decrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: &data,
                aad: &aad,
            },
        )
        .map_err(|_| "Invalid encrypted reply")?;
    let reply: Value = serde_json::from_slice(&plain)?;
    if let Some(error) = reply["error"].as_str() {
        return Err(error.to_string().into());
    }
    Ok(reply)
}

fn reconcile(local: &Value, mut call: impl FnMut(Value) -> Result<Value>) -> Result<Value> {
    let index = call(json!({"op":"index"}))?;
    let remote = index["notes"].as_object().ok_or("Invalid remote index")?;
    let mut changes = json!({});
    for (id, time) in remote {
        let t = time.as_u64().ok_or("Invalid timestamp")?;
        if t > local[id]["time"].as_u64().unwrap_or(0) {
            let n = call(json!({"op":"get","id":id}))?["note"].take();
            if n["time"].as_u64() != Some(t)
                || (n["deleted"] != true
                    && !["title", "tags", "text", "html"]
                        .iter()
                        .all(|k| n[k].is_string()))
            {
                return Err("Remote note changed or invalid. Retry sync.".into());
            }
            changes[id] = n;
        }
    }
    for (id, n) in local.as_object().ok_or("Invalid notes")? {
        if n["time"].as_u64() > remote.get(id).and_then(Value::as_u64) {
            let reply = call(json!({"op":"put","id":id,"note":n,"previous":remote.get(id)}))?;
            if reply["saved"] != true {
                return Err("Missing upload confirmation".into());
            }
        }
    }
    Ok(changes)
}
pub fn handle(v: &Value, path: &Path) -> Result<Value> {
    let file = path.with_file_name("lambda.json");
    if v["op"] == "settings" {
        return match fs::read(file) {
            Ok(b) => config(&serde_json::from_slice(&b)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
            Err(e) => Err(e.into()),
        };
    }
    let cfg = config(v)?;
    let account = cfg.to_string();
    let value = v["key"].as_str().unwrap_or("").trim();
    let bytes = if value.is_empty() {
        get_generic_password(SERVICE, &account)
            .map_err(|_| "Enter the shared key for this configuration")?
    } else {
        B64.decode(value).map_err(|_| "Invalid Base64 key")?
    };
    let key = Aes256Gcm::new_from_slice(&bytes).map_err(|_| "Use a Base64 encoded 32-byte key")?;
    match v["op"].as_str() {
        Some("configure") => {
            if !value.is_empty() {
                set_generic_password(SERVICE, &account, &bytes)?
            }
            super::write(&file, &serde_json::to_vec(&cfg)?)?;
            Ok(cfg)
        }
        Some("test") => {
            if invoke(&cfg, &key, json!({"op":"ping"}))?["ok"] != true {
                return Err("Unexpected Lambda response".into());
            }
            Ok(json!(true))
        }
        Some("lambda") => {
            let mut store = super::storage::Store::default();
            let local = store.handle(&json!({"op":"load"}), path)?;
            let updates = reconcile(&local, |body| invoke(&cfg, &key, body))?;
            store.handle(&json!({"op":"pull","notes":updates}), path)
        }
        _ => Err("Unknown operation".into()),
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires Python cryptography"]
fn python_roundtrip() -> Result<()> {
    use std::io::{BufRead, BufReader, Write};
    use std::process::Stdio;
    let mut child = Command::new("python3")
        .args(["-B", "lambda_mock.py"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let key = Aes256Gcm::new_from_slice(&[7; 32]).unwrap();
    let mut call = |body| {
        let (nonce, req) = encode(&key, body)?;
        writeln!(input, "{req}")?;
        let mut line = String::new();
        output.read_line(&mut line)?;
        assert!(decode(&key, &[1; 12], line.as_bytes()).is_err());
        decode(&key, &nonce, line.as_bytes())
    };
    let first =
        json!({"a":{"time":1,"title":"test","tags":"rust","html":"<p>你好</p>","text":"你好"}});
    assert_eq!(reconcile(&first, &mut call)?, json!({}));
    assert_eq!(reconcile(&json!({}), &mut call)?, first);
    assert_eq!(reconcile(&first, &mut call)?, json!({}));
    let deletion = json!({"a":{"time":2,"deleted":true}});
    reconcile(&deletion, &mut call)?;
    assert_eq!(reconcile(&first, &mut call)?, deletion);
    drop(input);
    assert!(child.wait()?.success());
    Ok(())
}
