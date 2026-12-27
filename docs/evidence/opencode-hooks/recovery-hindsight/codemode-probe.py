import base64
import hashlib
import http.client
import http.server
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import tempfile
import threading
import time
import urllib.parse


RUNTIME = Path(os.environ.get('HINDSIGHT_MCP_SERVER', Path.home() / '.local/share/hindsight/session-memory/mcp-server.mjs'))
FIXTURE_PASSWORD = secrets.token_urlsafe(18)


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def request(port, path, location=None, body=None, method='GET'):
    client = http.client.HTTPConnection('127.0.0.1', port, timeout=20)
    try:
        headers = {'Accept': 'application/json', 'Connection': 'close'}
        headers['Authorization'] = 'Basic ' + base64.b64encode(f'opencode:{FIXTURE_PASSWORD}'.encode()).decode()
        if location:
            headers['x-opencode-directory'] = str(location)
        if body is not None:
            headers['Content-Type'] = 'application/json'
        client.request(method, path, body=None if body is None else json.dumps(body), headers=headers)
        response = client.getresponse()
        data = response.read(2_000_000)
        try:
            body = json.loads(data)
        except (ValueError, UnicodeError):
            body = None
        return response.status, body
    finally:
        client.close()


def get(port, path, location=None):
    return request(port, path, location)


def run():
    with tempfile.TemporaryDirectory(prefix='oc-hs-fixture-') as temporary:
        root = Path(temporary)
        home = root / 'home'
        home.mkdir()
        config_dir = home / 'config/opencode'
        config_dir.mkdir(parents=True)
        project = root / 'approved/project'
        project.mkdir(parents=True)
        outside = root / 'outside'
        outside.mkdir()
        (home / '.hindsight').mkdir()
        (home / '.hindsight/coding-agent.json').write_text(json.dumps({
            'disabled': True, 'optInOnly': True, 'optInPaths': [str(project.parent)],
        }))
        bank = 'session-agent::' + hashlib.sha256(str(project).encode()).hexdigest()
        calls = []
        model_calls = []

        class Fixture(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                return

            def send_json(self, status, data):
                raw = json.dumps(data).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(raw)))
                self.send_header('x-hindsight-session-memory', 'no-llm-v1')
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                assert self.path == '/session-memory/v1/status'
                calls.append('status')
                self.send_json(200, {'status': 'healthy', 'database': 'connected'})

            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if self.path == '/v1/chat/completions':
                    return self.model_response(payload)
                assert payload['project_dir'] == str(project)
                actual_path = urllib.parse.unquote(self.path)
                if actual_path == f'/session-memory/v1/banks/{bank}/recall':
                    assert payload['query'] == 'fixture query'
                    assert payload['types'] == ['world', 'experience', 'observation']
                    calls.append('recall')
                    self.send_json(200, {'results': [{'text': 'fixture sentinel'}]})
                elif actual_path == f'/session-memory/v1/banks/{bank}/retain':
                    assert payload['async'] is False
                    assert len(payload['items']) == 1
                    assert payload['items'][0]['content'] == 'fixture verified fact'
                    calls.append('retain')
                    self.send_json(200, {'success': True, 'items_count': 1, 'async': False, 'bank_id': bank})
                else:
                    self.send_json(404, {})

            def model_response(self, payload):
                tools = [item.get('function', {}) for item in payload.get('tools', [])]
                selected = next((item.get('name') for item in tools if item.get('name') == 'execute'), None)
                messages = payload.get('messages', [])
                serialized = json.dumps(messages)
                catalog_visible = 'hindsight' in serialized
                wants_denial = 'fixture no memory' in serialized
                tool_results = [item for item in messages if item.get('role') == 'tool']
                sentinel = 'fixture sentinel' in json.dumps(tool_results)
                denial = 'disabled for this request' in json.dumps(tool_results)
                found_signature = 'hindsight_recall' in json.dumps(tool_results)
                model_calls.append({'tool_visible': bool(selected and catalog_visible), 'catalog_visible': catalog_visible, 'found_signature': found_signature, 'sentinel': sentinel, 'denial': denial, 'tool_result': bool(tool_results), 'tool_names': [x.get('name') for x in tools]})
                if selected and catalog_visible and not tool_results:
                    script = 'return await search({namespace:"hindsight"});'
                    delta = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'call_fixture_search', 'type': 'function', 'function': {'name': selected, 'arguments': json.dumps({'code':script})}}]}
                    reason = 'tool_calls'
                elif selected and found_signature and not sentinel and not denial and len(tool_results)==1:
                    args = {'project_dir': str(project), 'query': 'fixture query'}
                    if wants_denial:
                        args['no_memory'] = True
                    script = 'return await tools.hindsight.hindsight_recall('+json.dumps(args)+');'
                    delta = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'call_fixture_memory', 'type': 'function', 'function': {'name': selected, 'arguments': json.dumps({'code':script})}}]}
                    reason = 'tool_calls'
                else:
                    delta = {'role': 'assistant', 'content': 'Fixture result delivered.' if sentinel or denial else 'Fixture ready.'}
                    reason = 'stop'
                chunks = []
                for part, stop_reason in [(delta, None), ({}, reason)]:
                    chunks.append({'id': 'chatcmpl_fixture', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'fixture', 'choices': [{'index': 0, 'delta': part, 'finish_reason': stop_reason}]})
                raw = (''.join('data: '+json.dumps(item)+'\n\n' for item in chunks)+'data: [DONE]\n\n').encode()
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        fake = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
        worker = threading.Thread(target=fake.serve_forever, daemon=True)
        worker.start()
        fake_port = fake.server_address[1]
        env = {
            'HOME': str(home), 'PATH': '/usr/bin:/bin', 'XDG_CONFIG_HOME': str(home / 'config'),
            'XDG_DATA_HOME': str(home / 'data'), 'XDG_CACHE_HOME': str(home / 'cache'),
            'XDG_STATE_HOME': str(home / 'state'), 'XDG_RUNTIME_DIR': str(home / 'run'),
            'OPENCODE_DISABLE_MODELS_FETCH': '1', 'OPENCODE_DISABLE_AUTOUPDATE': '1',
            'OPENCODE_DISABLE_DEFAULT_PLUGINS': '1', 'OPENCODE_OFFLINE': '1', 'NPM_CONFIG_OFFLINE': 'true',
            'OPENCODE_SERVER_PASSWORD': FIXTURE_PASSWORD,
            'HTTP_PROXY': 'http://127.0.0.1:9', 'HTTPS_PROXY': 'http://127.0.0.1:9',
            'ALL_PROXY': 'http://127.0.0.1:9', 'NO_PROXY': '127.0.0.1,localhost',
            'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
            'HINDSIGHT_MCP_HARNESS': 'opencode', 'HINDSIGHT_HEALTH_URL': f'http://127.0.0.1:{fake_port}/health',
            'FIXTURE_API_KEY': FIXTURE_PASSWORD,
        }
        (home / 'run').mkdir()
        record = root / 'mcp.jsonl'
        probe = root / 'probe.mjs'
        probe.write_text(f'''import {{createInterface}} from "node:readline";
import {{appendFileSync}} from "node:fs";
import {{handleRequest}} from {json.dumps(str(RUNTIME))};
const record = process.env.HINDSIGHT_PROBE_LOG;
function log(value) {{ appendFileSync(record, JSON.stringify(value)+"\\n"); }}
log({{kind:"start",cwd:process.cwd()}});
for await(const line of createInterface({{input:process.stdin,crlfDelay:Infinity}})) {{
  const req=JSON.parse(line);
  const response=await handleRequest(req);
  if (req.method === "tools/list") log({{kind:"tools/list",tools:response.result.tools.map(t=>t.name)}});
  if (response) console.log(JSON.stringify(response));
}}
''')
        (config_dir / 'opencode.json').write_text(json.dumps({
            'mcp': {'servers': {'hindsight': {'type': 'local', 'command': ['/usr/bin/node', str(probe)],
                'environment': {'HINDSIGHT_MCP_HARNESS': 'opencode', 'HINDSIGHT_PROBE_LOG': str(record), 'HINDSIGHT_HEALTH_URL': f'http://127.0.0.1:{fake_port}/health'}}}},
            'plugins': [], 'providers': {'fixture': {'name': 'Fixture', 'package': '@opencode/ai/providers/openai-compatible',
                'env': ['FIXTURE_API_KEY'], 'settings': {'baseURL': f'http://127.0.0.1:{fake_port}/v1'},
                'models': {'fixture': {'modelID': 'fixture', 'name': 'Fixture'}}}},
        }))
        oc_port = free_port()
        process = None
        try:
            with (root / 'opencode.log').open('w') as log:
                process = subprocess.Popen(['/usr/bin/opencode', 'serve', '--hostname', '127.0.0.1', '--port', str(oc_port)],
                    env=env, cwd=home, stdout=log, stderr=log, start_new_session=True)
                print('fixture subprocess PID', process.pid, flush=True)
                for _ in range(100):
                    if process.poll() is not None:
                        raise RuntimeError('Fixture OpenCode exited before startup')
                    try:
                        status, _ = get(oc_port, '/api/global/health')
                        if status < 500:
                            break
                    except OSError:
                        pass
                    time.sleep(0.1)
                else:
                    raise RuntimeError('Fixture OpenCode did not become ready')

                for directory, label in [(project, 'approved_project'), (outside, 'outside_project')]:
                    status, body = get(oc_port, '/api/mcp', directory)
                    print('OpenCode location initial registry', label, status, 'record count', len(body.get('data', [])), flush=True)
                    assert status == 200
                for _ in range(100):
                    entries = [json.loads(s) for s in record.read_text().splitlines()] if record.exists() else []
                    if sum(i['kind'] == 'tools/list' for i in entries) >= 2:
                        break
                    time.sleep(0.1)
                listed = [i['tools'] for i in entries if i['kind'] == 'tools/list']
                cwd_labels = ['approved_project' if i['cwd'] == str(project) else 'outside_project' if i['cwd'] == str(outside) else 'home' if i['cwd'] == str(home) else 'other' for i in entries if i['kind'] == 'start']
                print('MCP child CWD labels', cwd_labels, 'actual tools/list', listed, flush=True)
                assert len(listed) >= 2 and all(set(x) == {'hindsight_recall', 'hindsight_retain'} for x in listed)

                for directory, label in [(project, 'approved_project'), (outside, 'outside_project')]:
                    for _ in range(30):
                        status, body = get(oc_port, '/api/mcp', directory)
                        if status == 200 and any(item.get('name') == 'hindsight' and item.get('status', {}).get('status') == 'connected' for item in body.get('data', [])):
                            break
                        time.sleep(0.1)
                    data = body.get('data', [])
                    print('OpenCode location settled registry', label, status, data, flush=True)
                    assert status == 200 and any(item.get('name') == 'hindsight' and item.get('status', {}).get('status') == 'connected' for item in data), 'MCP did not show as connected in the location registry'

                for prompt, expecting in [('fixture recall','sentinel'), ('fixture no memory','denial')]:
                    status, body = request(oc_port, '/api/session', body={'location': {'directory': str(project)}, 'model': {'providerID': 'fixture', 'id': 'fixture'}, 'permissions': [{'action':'*','resource':'*','effect':'allow'}]}, method='POST')
                    print('created isolated model session', status, 'has id', bool(body and body.get('data',{}).get('id')), flush=True)
                    assert status == 200 and body.get('data',{}).get('id'), body
                    sid = body['data']['id']
                    status, body = request(oc_port, f'/api/session/{sid}/prompt', body={'text': prompt}, method='POST')
                    print('fixture prompt admission', status, flush=True)
                    assert status == 200, body
                    for _ in range(200):
                        if any(item[expecting] for item in model_calls):
                            break
                        time.sleep(0.1)
                    print('model request evidence', model_calls, flush=True)
                    assert any(item['tool_visible'] for item in model_calls) and any(item[expecting] for item in model_calls), 'Fixture model did not receive MCP result'
                print('Actual OpenCode model tool recall and no_memory denial PASS', flush=True)

            # Exercise the exact same registered module exclusively against the recording fixture.
            # The child starts from the unapproved home, demonstrating explicit project_dir scoping.
            requests = [
                {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-03-26'}},
                {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
            ]
            inputs = [
                ('hindsight_recall', {'project_dir': str(project), 'query': 'fixture query'}),
                ('hindsight_retain', {'project_dir': str(project), 'key': 'fixture-key', 'summary': 'fixture verified fact'}),
                ('hindsight_recall', {'project_dir': str(project), 'query': 'fixture query', 'no_memory': True}),
                ('hindsight_recall', {'project_dir': str(outside), 'query': 'fixture query'}),
                ('hindsight_recall', {'project_dir': str(project), 'query': 'fixture query', 'legacy': True}),
            ]
            for index, (name, arguments) in enumerate(inputs, 3):
                requests.append({'jsonrpc': '2.0', 'id': index, 'method': 'tools/call', 'params': {'name': name, 'arguments': arguments}})
            result = subprocess.run(['/usr/bin/node', str(RUNTIME)], env=env, cwd=home,
                input='\n'.join(map(json.dumps, requests))+'\n', text=True, capture_output=True, timeout=30)
            responses = {obj['id']: obj for obj in map(json.loads, result.stdout.splitlines())}
            assert result.returncode == 0 and not result.stderr
            recalled = json.loads(responses[3]['result']['content'][0]['text'])
            retained = json.loads(responses[4]['result']['content'][0]['text'])
            assert recalled['bank'] == bank and recalled['results'][0]['text'] == 'fixture sentinel'
            assert retained['bank'] == bank and retained['retained'] is True
            assert all(responses[i]['result'].get('isError') is True for i in (5, 6, 7))
            assert calls == ['status','recall','status', 'recall', 'status', 'retain'], calls
            print('MCP fixture results recall sentinel PASS, synchronous retain acknowledgment PASS, no_memory rejection PASS, outside path rejection PASS, unauthorized legacy rejection PASS')
            print('Recorded fake-only HTTP operations', calls, flush=True)
        finally:
            fake.shutdown()
            fake.server_close()
            if process is not None and process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=4)
                print('fixture subprocess terminated', process.pid, process.returncode, flush=True)


if __name__ == '__main__':
    run()
