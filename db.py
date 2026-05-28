import sqlite3
import threading
import time
from datetime import datetime


class Database:
    def __init__(self, db_path='soc_events.db'):
        self.db_path = db_path
        self._lock = threading.Lock()
        self._dedup = {}   # key -> last logged timestamp
        self._init_db()

    def _init_db(self):
        with sqlite3.connect(self.db_path) as conn:
            conn.execute('''
                CREATE TABLE IF NOT EXISTS events (
                    id        INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT NOT NULL,
                    severity  TEXT NOT NULL,
                    category  TEXT NOT NULL,
                    message   TEXT NOT NULL
                )
            ''')
            conn.commit()

    def log_event(self, severity, category, message,
                  dedup_key=None, dedup_seconds=300):
        """Insert an event row.
        If *dedup_key* is given, the same key won't produce another row
        within *dedup_seconds* seconds.
        """
        if dedup_key:
            now = time.time()
            last = self._dedup.get(dedup_key, 0)
            if now - last < dedup_seconds:
                return
            self._dedup[dedup_key] = now

        with self._lock:
            with sqlite3.connect(self.db_path) as conn:
                conn.execute(
                    'INSERT INTO events (timestamp, severity, category, message) '
                    'VALUES (?, ?, ?, ?)',
                    (datetime.now().isoformat(), severity, category, message)
                )
                conn.commit()

    def get_recent_events(self, limit=100):
        with sqlite3.connect(self.db_path) as conn:
            rows = conn.execute(
                'SELECT timestamp, severity, category, message '
                'FROM events ORDER BY id DESC LIMIT ?',
                (limit,)
            ).fetchall()
        return [
            {'timestamp': r[0], 'severity': r[1],
             'category': r[2], 'message': r[3]}
            for r in rows
        ]

    def get_all_events(self):
        with sqlite3.connect(self.db_path) as conn:
            return conn.execute(
                'SELECT timestamp, severity, category, message '
                'FROM events ORDER BY id DESC'
            ).fetchall()
