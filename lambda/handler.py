"""Private IAM invocation. One S3 bucket and one key per user."""
import base64
import hashlib
import json
import os
from functools import lru_cache

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


@lru_cache(maxsize=1)
def clients():
    import boto3
    secret = boto3.client("secretsmanager").get_secret_value(
        SecretId=os.environ["SECRET_ARN"])["SecretString"]
    key = base64.b64decode(secret.strip(), validate=True)
    if len(key) != 32:
        raise ValueError("Invalid key length")
    return boto3.client("s3"), os.environ["BUCKET"], AESGCM(key)


def encode(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def process(s3, bucket, req):
    op = req["op"]
    if op == "ping":
        s3.head_bucket(Bucket=bucket)
        return {"ok": True}
    try:
        obj = s3.get_object(Bucket=bucket, Key="index.json")
        index = json.loads(obj["Body"].read())
        condition = {"IfMatch": obj["ETag"]}
    except s3.exceptions.NoSuchKey:
        index, condition = {}, {"IfNoneMatch": "*"}
    if op == "index":
        return {"notes": {k: v["time"] for k, v in index.items()}}
    name = req["id"]
    if op == "get":
        obj = s3.get_object(Bucket=bucket, Key=index[name]["key"])
        return {"note": json.loads(obj["Body"].read())}
    if op != "put":
        return {"error": "Unsupported operation"}
    note = req["note"]
    previous = index.get(name, {}).get("time")
    if previous != req.get("previous") or note["time"] <= (previous or 0):
        return {"error": "Remote change detected. Retry sync."}
    body = encode(note)
    key = "notes/" + hashlib.sha256(body).hexdigest() + ".json"
    s3.put_object(Bucket=bucket, Key=key, Body=body, ContentType="application/json")
    index[name] = {"time": note["time"], "key": key}
    s3.put_object(Bucket=bucket, Key="index.json", Body=encode(index),
                  ContentType="application/json", **condition)
    return {"saved": True}


def handler(event, context):
    s3, bucket, aes = clients()
    nonce = base64.b64decode(event["nonce"], validate=True)
    data = base64.b64decode(event["data"], validate=True)
    request = json.loads(aes.decrypt(nonce, data, b"nevernote:request:1"))
    try:
        result = encode(process(s3, bucket, request))
        if len(result) > 4_490_000:
            result = encode({"error": "Response too large for Lambda"})
    except Exception:
        result = encode({"error": "Storage error or concurrent sync. Check S3 and retry."})
    iv = os.urandom(12)
    encrypted = aes.encrypt(iv, result, b"nevernote:response:1" + nonce)
    return {"nonce": base64.b64encode(iv).decode(), "data": base64.b64encode(encrypted).decode()}
