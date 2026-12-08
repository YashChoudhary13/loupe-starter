import http.server,pathlib,runpy,sys,tempfile,threading,urllib.request,urllib.error
seen=[];body=b'fictional-photo-bytes\0'
class Handler(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  ua=self.headers.get('User-Agent');seen.append(ua)
  if ua not in ['qimati-parcel-runner','explicit-test']:
   self.send_response(403);self.end_headers();return
  payload=b'x' if self.path=='/short' else body
  self.send_response(200);self.send_header('Content-Length',str(5 if self.path=='/short' else len(payload)));self.end_headers();self.wfile.write(payload)
server=http.server.HTTPServer(('127.0.0.1',0),Handler);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start();old=urllib.request._opener
try:
 urllib.request.install_opener(urllib.request.build_opener())
 base='http://127.0.0.1:'+str(server.server_port)
 with tempfile.TemporaryDirectory() as folder:
  target=pathlib.Path(folder)/'image'
  try:urllib.request.urlretrieve(base+'/ok',target)
  except urllib.error.HTTPError as e:assert e.code==403
  else:raise AssertionError('default identity unexpectedly accepted')
  module=pathlib.Path(sys.argv[1]) if len(sys.argv)>1 else pathlib.Path(__file__).resolve().parents[1]/'deploy/agent-runner/parcel-runner.py'
  runpy.run_path(str(module))
  urllib.request.urlretrieve(base+'/ok',target);assert target.read_bytes()==body and seen[-1]=='qimati-parcel-runner'
  try:urllib.request.urlretrieve(base+'/short',target)
  except urllib.error.ContentTooShortError:pass
  else:raise AssertionError('truncated download accepted')
  with urllib.request.urlopen(urllib.request.Request(base+'/ok',headers={'User-Agent':'explicit-test'})) as response:assert response.read()==body
  assert seen[-1]=='explicit-test'
 print('PASS real HTTP download identity, exact bytes, truncated-response refusal and explicit-header preservation; no API jobs run')
finally:
 urllib.request._opener=old;server.shutdown();server.server_close();thread.join()
