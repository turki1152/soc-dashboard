"""
collector.py — pulls all system data via psutil + subprocess.
Slow operations (security scan, process list) are cached to avoid
hammering the OS every single second.
"""

import json
import os
import socket
import subprocess
import time
from datetime import datetime

import psutil

CONFIG_FILE = 'config.json'

DEFAULT_CONFIG = {
    "safe_ports": [
        21, 22, 25, 53, 67, 68, 80, 110, 135, 137, 138, 139,
        143, 443, 445, 587, 993, 995, 1433, 3306, 3389,
        5000, 5001, 5432, 8080, 8443
    ],
    "alert_threshold_cpu": 90,
    "alert_threshold_ram": 85,
}


class Collector:
    def __init__(self, db):
        self.db = db
        self.config = self._load_config()

        # Network speed baseline
        self._last_net_io = psutil.net_io_counters()
        self._last_net_time = time.time()

        # Caches
        self._sec_cache = None
        self._sec_cache_time = 0
        self._sec_ttl = 5          # seconds between full security scans

        self._proc_cache = None
        self._proc_cache_time = 0
        self._proc_ttl = 2         # seconds between process-list refreshes

        # Warm up CPU percent (first call always returns 0.0)
        psutil.cpu_percent(interval=None)
        psutil.cpu_percent(interval=None, percpu=True)

    # ── Config ──────────────────────────────────────────────────────────────

    def _load_config(self):
        if os.path.exists(CONFIG_FILE):
            try:
                with open(CONFIG_FILE, 'r') as f:
                    return json.load(f)
            except Exception:
                pass
        self._save_config(DEFAULT_CONFIG)
        return DEFAULT_CONFIG.copy()

    def _save_config(self, cfg):
        with open(CONFIG_FILE, 'w') as f:
            json.dump(cfg, f, indent=2)

    def get_config(self):
        return self.config

    def update_config(self, new_cfg):
        self.config.update(new_cfg)
        self._save_config(self.config)
        self._sec_cache = None      # invalidate security cache

    # ── System ──────────────────────────────────────────────────────────────

    def collect_system(self):
        cpu_pct = psutil.cpu_percent(interval=None)
        cpu_cores = psutil.cpu_percent(interval=None, percpu=True)

        try:
            freq = psutil.cpu_freq()
            freq_info = {'current': round(freq.current, 0),
                         'max': round(freq.max, 0)} if freq else None
        except Exception:
            freq_info = None

        ram = psutil.virtual_memory()
        try:
            swap = psutil.swap_memory()
            swap_info = {'total': swap.total, 'used': swap.used,
                         'percent': round(swap.percent, 1)}
        except Exception:
            swap_info = {'total': 0, 'used': 0, 'percent': 0}

        # Disk partitions
        disks = []
        for part in psutil.disk_partitions(all=False):
            try:
                u = psutil.disk_usage(part.mountpoint)
                disks.append({
                    'device': part.device,
                    'mountpoint': part.mountpoint,
                    'fstype': part.fstype,
                    'total': u.total,
                    'used': u.used,
                    'free': u.free,
                    'percent': round(u.percent, 1),
                })
            except (PermissionError, OSError):
                pass

        # CPU temperature (Linux/macOS; usually empty on Windows)
        temps = {}
        try:
            if hasattr(psutil, 'sensors_temperatures'):
                raw = psutil.sensors_temperatures()
                if raw:
                    for name, entries in raw.items():
                        temps[name] = [
                            {'label': e.label or name,
                             'current': e.current,
                             'high': e.high,
                             'critical': e.critical}
                            for e in entries
                        ]
        except Exception:
            pass

        # Battery
        battery = None
        try:
            b = psutil.sensors_battery()
            if b:
                battery = {
                    'percent': round(b.percent, 1),
                    'plugged': b.power_plugged,
                    'secsleft': (b.secsleft
                                 if b.secsleft not in (
                                     psutil.POWER_TIME_UNLIMITED,
                                     psutil.POWER_TIME_UNKNOWN
                                 ) else -1),
                }
        except Exception:
            pass

        uptime = time.time() - psutil.boot_time()

        # Threshold alerts (deduped so we don't spam the log)
        thr_cpu = self.config.get('alert_threshold_cpu', 90)
        thr_ram = self.config.get('alert_threshold_ram', 85)
        if cpu_pct >= thr_cpu:
            self.db.log_event('WARNING', 'System',
                              f'High CPU usage: {cpu_pct:.1f}%',
                              dedup_key='high_cpu', dedup_seconds=60)
        if ram.percent >= thr_ram:
            self.db.log_event('WARNING', 'System',
                              f'High RAM usage: {ram.percent:.1f}%',
                              dedup_key='high_ram', dedup_seconds=60)

        return {
            'cpu': {
                'percent': cpu_pct,
                'per_core': cpu_cores,
                'count': psutil.cpu_count(logical=True),
                'physical_count': psutil.cpu_count(logical=False),
                'freq': freq_info,
            },
            'ram': {
                'total': ram.total,
                'available': ram.available,
                'used': ram.used,
                'percent': round(ram.percent, 1),
            },
            'swap': swap_info,
            'disks': disks,
            'temps': temps,
            'battery': battery,
            'uptime': uptime,
        }

    # ── Network ─────────────────────────────────────────────────────────────

    def collect_network(self):
        now = time.time()
        io = psutil.net_io_counters()
        elapsed = max(now - self._last_net_time, 0.001)

        dl = max((io.bytes_recv - self._last_net_io.bytes_recv) / elapsed, 0)
        ul = max((io.bytes_sent - self._last_net_io.bytes_sent) / elapsed, 0)

        self._last_net_io = io
        self._last_net_time = now

        try:
            conn_count = len(psutil.net_connections(kind='inet'))
        except Exception:
            conn_count = 0

        interfaces = []
        for name, addrs in psutil.net_if_addrs().items():
            for addr in addrs:
                if addr.family == socket.AF_INET:
                    interfaces.append({
                        'name': name,
                        'ip': addr.address,
                        'netmask': addr.netmask or '',
                    })

        return {
            'download_speed': dl,
            'upload_speed': ul,
            'bytes_sent': io.bytes_sent,
            'bytes_recv': io.bytes_recv,
            'packets_sent': io.packets_sent,
            'packets_recv': io.packets_recv,
            'connections_count': conn_count,
            'interfaces': interfaces,
        }

    # ── Security ────────────────────────────────────────────────────────────

    def collect_security(self):
        now = time.time()
        if self._sec_cache and (now - self._sec_cache_time) < self._sec_ttl:
            return self._sec_cache

        safe = set(self.config.get('safe_ports', []))
        connections, open_ports, suspicious = [], set(), []

        try:
            for c in psutil.net_connections(kind='inet'):
                try:
                    proc_name = (psutil.Process(c.pid).name()
                                 if c.pid else 'Unknown')
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    proc_name = 'Unknown'

                local_port = c.laddr.port if c.laddr else None
                local_addr = (f"{c.laddr.ip}:{c.laddr.port}"
                              if c.laddr else '')
                remote_addr = (f"{c.raddr.ip}:{c.raddr.port}"
                               if c.raddr else '')

                is_susp = (c.status == 'LISTEN'
                           and local_port
                           and local_port not in safe)

                connections.append({
                    'pid': c.pid,
                    'process': proc_name,
                    'local': local_addr,
                    'remote': remote_addr,
                    'status': c.status,
                    'family': ('TCP' if c.type == socket.SOCK_STREAM
                               else 'UDP'),
                    'suspicious': is_susp,
                })

                if c.status == 'LISTEN' and local_port:
                    open_ports.add(local_port)
                    if local_port not in safe:
                        suspicious.append({
                            'port': local_port,
                            'process': proc_name,
                            'pid': c.pid,
                        })
                        self.db.log_event(
                            'WARNING', 'Security',
                            f'Suspicious listening port {local_port} '
                            f'({proc_name})',
                            dedup_key=f'port_{local_port}',
                            dedup_seconds=3600,
                        )
        except Exception:
            pass

        # Failed logins via Windows Security Event Log
        failed_logins = 0
        try:
            r = subprocess.run(
                ['wevtutil', 'qe', 'Security',
                 '/q:*[System[EventID=4625]]', '/c:100', '/f:text'],
                capture_output=True, text=True, timeout=4
            )
            if r.returncode == 0 and r.stdout:
                failed_logins = r.stdout.count('Event ID: 4625')
        except Exception:
            pass

        # USB devices via PowerShell
        usb_devices = []
        try:
            r = subprocess.run(
                ['powershell', '-NoProfile', '-Command',
                 'Get-PnpDevice -Class USB | '
                 'Where-Object Status -eq OK | '
                 'Select-Object -ExpandProperty FriendlyName'],
                capture_output=True, text=True, timeout=6
            )
            if r.returncode == 0:
                for line in r.stdout.strip().splitlines():
                    name = line.strip()
                    if name:
                        usb_devices.append({'name': name})
        except Exception:
            pass

        result = {
            'connections': connections[:60],
            'open_ports': sorted(open_ports),
            'suspicious_ports': suspicious,
            'safe_ports': sorted(safe),
            'failed_logins': failed_logins,
            'usb_devices': usb_devices,
        }
        self._sec_cache = result
        self._sec_cache_time = now
        return result

    # ── Processes ────────────────────────────────────────────────────────────

    def collect_processes(self):
        now = time.time()
        if self._proc_cache and (now - self._proc_cache_time) < self._proc_ttl:
            return self._proc_cache

        # Windows pseudo-processes that inflate CPU readings
        _SKIP = {'System Idle Process', 'Idle', 'System'}

        cpu_count = max(psutil.cpu_count(logical=True) or 1, 1)

        procs = []
        attrs = ['pid', 'name', 'cpu_percent', 'memory_percent',
                 'status', 'create_time', 'username']
        for p in psutil.process_iter(attrs):
            try:
                i = p.info
                name = i['name'] or 'Unknown'

                # Skip Windows idle/system pseudo-processes
                if name in _SKIP:
                    continue

                # Normalize: psutil returns per-core %, divide by cpu_count
                # so 100% = all logical cores fully loaded.
                # Then cap at 100 so no process ever shows > 100%.
                raw_cpu = i['cpu_percent'] or 0
                cpu_pct = min(round(raw_cpu / cpu_count, 1), 100.0)

                procs.append({
                    'pid': i['pid'],
                    'name': name,
                    'cpu': cpu_pct,
                    'ram': round(i['memory_percent'] or 0, 2),
                    'status': i['status'] or 'unknown',
                    'create_time': i['create_time'] or 0,
                    'username': (i['username'] or '').split('\\')[-1],
                })
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass

        procs.sort(key=lambda x: x['cpu'], reverse=True)
        self._proc_cache = procs[:30]
        self._proc_cache_time = now
        return self._proc_cache


    # ── Kill ────────────────────────────────────────────────────────────────

    def kill_process(self, pid):
        try:
            p = psutil.Process(int(pid))
            name = p.name()
            p.terminate()
            self.db.log_event('INFO', 'Process',
                              f'Process terminated: {name} (PID {pid})')
            self._proc_cache = None      # force refresh next call
            return {'success': True,
                    'message': f'Terminated {name} (PID {pid})'}
        except psutil.NoSuchProcess:
            return {'success': False, 'message': 'Process not found'}
        except psutil.AccessDenied:
            return {'success': False,
                    'message': 'Access denied — run as Administrator'}
        except Exception as e:
            return {'success': False, 'message': str(e)}

    # ── All ──────────────────────────────────────────────────────────────────

    def collect_all(self):
        return {
            'timestamp': datetime.now().isoformat(),
            'system': self.collect_system(),
            'network': self.collect_network(),
            'security': self.collect_security(),
            'processes': self.collect_processes(),
        }
