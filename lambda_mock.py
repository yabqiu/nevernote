import sys, json, io
sys.path.insert(0, 'lambda')
import handler
class Bucket:
    class exceptions:
        class NoSuchKey(Exception): pass
    def __init__(self): self.objects = {}
    def get_object(self, Bucket, Key):
        if Key not in self.objects: raise self.exceptions.NoSuchKey
        return dict(Body=io.BytesIO(self.objects[Key]), ETag='test')
    def put_object(self, Bucket, Key, Body, **kw):
        self.objects[Key] = Body
s3 = Bucket()
handler.clients=lambda: (s3,'test',handler.AESGCM(bytes([7])*32))
for line in sys.stdin:
    print(json.dumps(handler.handler(json.loads(line),None)),flush=True)
