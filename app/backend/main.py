"""
BPM Trainer API — FastAPI + SQLite

Guarda sesiones de entrenamiento (nombre, config de series/rangos), la curva
completa de BPM leída del sensor, y el resumen de cada serie.
"""

import os
import time
import sqlite3
from contextlib import contextmanager
from typing import List, Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

DB_PATH = os.environ.get("DB_PATH", "/data/bpm.db")

app = FastAPI(title="BPM Trainer API")

# Ajusta allow_origins si sirves el front en un dominio distinto al backend.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@contextmanager
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    with db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                created_at REAL NOT NULL,
                series_count INTEGER NOT NULL,
                series_duration_sec INTEGER NOT NULL,
                range_green_max INTEGER NOT NULL,
                range_yellow_max INTEGER NOT NULL,
                range_red_max INTEGER NOT NULL,
                finished_at REAL
            );

            CREATE TABLE IF NOT EXISTS series (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL REFERENCES sessions(id),
                idx INTEGER NOT NULL,
                target_duration_sec INTEGER NOT NULL,
                actual_push_sec REAL,
                max_bpm INTEGER,
                avg_bpm REAL,
                completed_at REAL
            );

            CREATE TABLE IF NOT EXISTS bpm_readings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id INTEGER NOT NULL REFERENCES sessions(id),
                series_idx INTEGER,
                phase TEXT,
                t_ms REAL NOT NULL,
                bpm INTEGER NOT NULL
            );
            """
        )


init_db()


class SessionCreate(BaseModel):
    name: str
    series_count: int = 5
    series_duration_sec: int = 300
    range_green_max: int = 132
    range_yellow_max: int = 154
    range_red_max: int = 175


class BpmReading(BaseModel):
    t_ms: float
    bpm: int
    phase: str
    series_idx: Optional[int] = None


class SeriesComplete(BaseModel):
    actual_push_sec: float
    max_bpm: int
    avg_bpm: float


@app.post("/api/sessions")
def create_session(payload: SessionCreate):
    with db() as conn:
        cur = conn.execute(
            """INSERT INTO sessions
               (name, created_at, series_count, series_duration_sec,
                range_green_max, range_yellow_max, range_red_max)
               VALUES (?,?,?,?,?,?,?)""",
            (
                payload.name,
                time.time(),
                payload.series_count,
                payload.series_duration_sec,
                payload.range_green_max,
                payload.range_yellow_max,
                payload.range_red_max,
            ),
        )
        return {"session_id": cur.lastrowid}


@app.post("/api/sessions/{session_id}/bpm")
def add_bpm(session_id: int, readings: List[BpmReading]):
    with db() as conn:
        conn.executemany(
            """INSERT INTO bpm_readings (session_id, series_idx, phase, t_ms, bpm)
               VALUES (?,?,?,?,?)""",
            [(session_id, r.series_idx, r.phase, r.t_ms, r.bpm) for r in readings],
        )
    return {"inserted": len(readings)}


@app.post("/api/sessions/{session_id}/series/{idx}/complete")
def complete_series(session_id: int, idx: int, payload: SeriesComplete):
    with db() as conn:
        row = conn.execute(
            "SELECT series_duration_sec FROM sessions WHERE id=?", (session_id,)
        ).fetchone()
        if not row:
            raise HTTPException(404, "session not found")
        conn.execute(
            """INSERT INTO series
               (session_id, idx, target_duration_sec, actual_push_sec, max_bpm, avg_bpm, completed_at)
               VALUES (?,?,?,?,?,?,?)""",
            (
                session_id,
                idx,
                row["series_duration_sec"],
                payload.actual_push_sec,
                payload.max_bpm,
                payload.avg_bpm,
                time.time(),
            ),
        )
    return {"ok": True}


@app.post("/api/sessions/{session_id}/finish")
def finish_session(session_id: int):
    with db() as conn:
        cur = conn.execute(
            "UPDATE sessions SET finished_at=? WHERE id=?", (time.time(), session_id)
        )
        if cur.rowcount == 0:
            raise HTTPException(404, "session not found")
    return {"ok": True}


@app.get("/api/sessions")
def list_sessions():
    with db() as conn:
        rows = conn.execute("SELECT * FROM sessions ORDER BY created_at DESC").fetchall()
        return [dict(r) for r in rows]


@app.get("/api/sessions/{session_id}")
def get_session(session_id: int):
    with db() as conn:
        session = conn.execute("SELECT * FROM sessions WHERE id=?", (session_id,)).fetchone()
        if not session:
            raise HTTPException(404, "not found")
        series = conn.execute(
            "SELECT * FROM series WHERE session_id=? ORDER BY idx", (session_id,)
        ).fetchall()
        readings = conn.execute(
            "SELECT t_ms, bpm, phase, series_idx FROM bpm_readings WHERE session_id=? ORDER BY t_ms",
            (session_id,),
        ).fetchall()
        return {
            "session": dict(session),
            "series": [dict(s) for s in series],
            "readings": [dict(r) for r in readings],
        }


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/health")
def health_root():
    return {"ok": True}


# Montado al final para que no tape las rutas /api/* de arriba: cualquier
# path que no matchee una ruta ya declarada cae aquí y sirve los estáticos
# (con index.html para "/").
app.mount("/", StaticFiles(directory="frontend", html=True), name="frontend")
