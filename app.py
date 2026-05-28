"""
app.py — Flask + Socket.IO server.
Starts a background thread that collects stats every second
and pushes them to all connected browsers via WebSocket.
"""

import csv
import io
import json
import threading
import time
import urllib.request
import urllib.error

from flask import Flask, Response, jsonify, request
from flask_socketio import SocketIO

from collector import Collector
from db import Database

app = Flask(__name__, static_folder='static', static_url_path='')
app.config['SECRET_KEY'] = 'soc-dashboard-2024'

socketio = SocketIO(app, cors_allowed_origins='*', async_mode='threading')

db = Database()
collector = Collector(db)


# ── Background data collection ──────────────────────────────────────────────

def _collect_loop():
    while True:
        try:
            data = collector.collect_all()
            data['events'] = db.get_recent_events(100)
            socketio.emit('stats_update', data)
        except Exception as exc:
            print(f'[Collector] {exc}')
        time.sleep(1)


# ── Routes ───────────────────────────────────────────────────────────────────

@app.route('/')
def index():
    return app.send_static_file('index.html')


@app.route('/api/kill', methods=['POST'])
def kill_process():
    body = request.get_json(silent=True) or {}
    return jsonify(collector.kill_process(body.get('pid')))


@app.route('/api/export')
def export_csv():
    rows = db.get_all_events()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(['Timestamp', 'Severity', 'Category', 'Message'])
    w.writerows(rows)
    buf.seek(0)
    return Response(
        buf.getvalue(),
        mimetype='text/csv',
        headers={'Content-Disposition': 'attachment; filename=soc_events.csv'},
    )


@app.route('/api/config', methods=['GET'])
def get_config():
    return jsonify(collector.get_config())


@app.route('/api/config', methods=['POST'])
def set_config():
    collector.update_config(request.get_json(silent=True) or {})
    return jsonify({'status': 'ok'})


# ── Ollama AI proxy ──────────────────────────────────────────────────────────

OLLAMA_BASE = 'http://localhost:11434'

@app.route('/api/ai/models')
def ai_models():
    """Return list of locally installed Ollama models."""
    try:
        req = urllib.request.Request(f'{OLLAMA_BASE}/api/tags')
        with urllib.request.urlopen(req, timeout=4) as resp:
            data = json.loads(resp.read())
        models = [m['name'] for m in data.get('models', [])]
        return jsonify({'models': models, 'available': True})
    except Exception as e:
        return jsonify({'models': [], 'available': False, 'error': str(e)})


@app.route('/api/ai/chat', methods=['POST'])
def ai_chat():
    """Proxy chat request to Ollama with live system stats injected as context."""
    body     = request.get_json(silent=True) or {}
    message  = body.get('message', '')
    model    = body.get('model', 'llama3.2')
    ctx_json = body.get('context', {})

    # Build a readable context block from the stats passed by the browser
    def _fmt(ctx):
        try:
            sys  = ctx.get('system', {})
            net  = ctx.get('network', {})
            sec  = ctx.get('security', {})
            procs = ctx.get('processes', [])
            cpu  = sys.get('cpu', {})
            ram  = sys.get('ram', {})
            lines = [
                f"CPU: {cpu.get('percent',0):.1f}%  ({cpu.get('count',0)} logical cores)",
                f"RAM: {ram.get('percent',0):.1f}%  ({ram.get('used',0)//1024**2} MB used / {ram.get('total',0)//1024**2} MB total)",
                f"Uptime: {int(sys.get('uptime',0))} seconds",
                "",
                "DISKS:",
            ]
            for d in sys.get('disks', []):
                lines.append(f"  {d['mountpoint']} ({d['fstype']}): {d['percent']}% used  "
                             f"({d['used']//1024**3:.1f} GB / {d['total']//1024**3:.1f} GB)")
            lines += [
                "",
                f"Network download: {net.get('download_speed',0)/1024:.1f} KB/s",
                f"Network upload:   {net.get('upload_speed',0)/1024:.1f} KB/s",
                f"Active connections: {net.get('connections_count',0)}",
                "",
                f"Open ports:        {len(sec.get('open_ports',[]))}  -> {sec.get('open_ports','')}",
                f"Suspicious ports:  {len(sec.get('suspicious_ports',[]))}",
                f"Failed logins:     {sec.get('failed_logins',0)}",
                f"USB devices:       {len(sec.get('usb_devices',[]))}",
                "",
                "TOP PROCESSES (CPU):",
            ]
            for p in procs[:10]:
                lines.append(f"  {p['name']} (PID {p['pid']}): CPU {p['cpu']}%  RAM {p['ram']}%")
            return '\n'.join(lines)
        except Exception:
            return 'System data unavailable'

    system_prompt = (
        "You are an AI system monitoring analyst embedded in a personal SOC Dashboard.\n"
        "You have real-time access to the user's PC metrics shown below.\n"
        "Be concise, specific, and helpful. Use the data to give precise answers.\n\n"
        "=== LIVE SYSTEM DATA ===\n"
        + _fmt(ctx_json)
        + "\n========================\n"
    )

    payload = json.dumps({
        'model': model,
        'messages': [
            {'role': 'system',  'content': system_prompt},
            {'role': 'user',    'content': message},
        ],
        'stream': False,
    }).encode()

    try:
        req = urllib.request.Request(
            f'{OLLAMA_BASE}/api/chat',
            data=payload,
            headers={'Content-Type': 'application/json'},
            method='POST',
        )
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read())
        return jsonify({'response': data['message']['content']})
    except urllib.error.URLError:
        return jsonify({'response': (
            'Cannot reach Ollama. Make sure it is running:\n'
            '  > ollama serve\n'
            'Then pull a model:\n'
            '  > ollama pull llama3.2'
        )}), 503
    except Exception as e:
        return jsonify({'response': f'Error: {e}'}), 500


# ── Entry point ──────────────────────────────────────────────────────────────

if __name__ == '__main__':
    t = threading.Thread(target=_collect_loop, daemon=True)
    t.start()

    print()
    print('  +---------------------------------+')
    print('  |   SOC Dashboard  v1.0           |')
    print('  |   Personal Security Monitor     |')
    print('  +---------------------------------+')
    print('  [*] SOC Dashboard is running')
    print('  [>] Open: http://localhost:5000')
    print('  [x] Press Ctrl+C to stop')
    print()

    socketio.run(app, host='127.0.0.1', port=5000,
                 debug=False, use_reloader=False,
                 allow_unsafe_werkzeug=True)
