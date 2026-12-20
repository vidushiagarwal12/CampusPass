
import sqlite3
import os

DATABASE = os.path.join("instance", "campuspass.db")


def get_connection():
    os.makedirs("instance", exist_ok=True)

    conn = sqlite3.connect(DATABASE, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")

    return conn


def init_db():
    conn = get_connection()

    conn.executescript("""
        CREATE TABLE IF NOT EXISTS students (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            student_id TEXT NOT NULL UNIQUE,
            email TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workshops (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            capacity INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS passes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id INTEGER NOT NULL,
            workshop_id INTEGER NOT NULL,
            token TEXT NOT NULL UNIQUE,
            status TEXT NOT NULL DEFAULT 'unused',
            checked_in_at TEXT,

            FOREIGN KEY (student_id)
                REFERENCES students(id),

            FOREIGN KEY (workshop_id)
                REFERENCES workshops(id),

            UNIQUE(student_id, workshop_id)
        );

        CREATE TABLE IF NOT EXISTS checkins (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pass_id INTEGER NOT NULL,
            checkin_uuid TEXT NOT NULL UNIQUE,
            checked_in_at TEXT NOT NULL,
            sync_status TEXT DEFAULT 'synced',

            FOREIGN KEY (pass_id)
                REFERENCES passes(id)
        );
    """)

    workshops = [
        ("Web Development", 125),
        ("Artificial Intelligence", 125),
        ("Cybersecurity", 125),
        ("Cloud Computing", 125)
    ]

    conn.executemany(
        """
        INSERT OR IGNORE INTO workshops (name, capacity)
        VALUES (?, ?)
        """,
        workshops
    )

    conn.commit()
    conn.close()