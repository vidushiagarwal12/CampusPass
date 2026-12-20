
import io
import base64
import secrets
import uuid
import re

from datetime import datetime, timezone

import qrcode

from flask import (
    Flask, render_template, request,
    jsonify, send_file
)

from database import get_connection, init_db


app = Flask(__name__)

init_db()


def current_time():
    return datetime.now(timezone.utc).isoformat()


@app.route("/")
def home():
    return render_template("index.html")


@app.route("/scanner")
def scanner():
    return render_template("scanner.html")


@app.route("/api/workshops")
def get_workshops():
    conn = get_connection()

    workshops = conn.execute("""
        SELECT w.id, w.name, w.capacity,
        COUNT(p.id) AS registered
        FROM workshops w
        LEFT JOIN passes p ON w.id = p.workshop_id
        GROUP BY w.id
    """).fetchall()

    conn.close()

    return jsonify([dict(w) for w in workshops])


@app.route("/api/register", methods=["POST"])
def register_student():

    data = request.get_json(silent=True) or {}

    name = data.get("name", "").strip()
    student_id = data.get("student_id", "").strip()
    email = data.get("email", "").strip()
    workshop_id = data.get("workshop_id")

    if not all([name, student_id, email, workshop_id]):
        return jsonify({"error": "All fields are required"}), 400

    if len(name) > 100 or len(student_id) > 50:
        return jsonify({"error": "Input is too long"}), 400

    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return jsonify({"error": "Invalid email address"}), 400

    try:
        workshop_id = int(workshop_id)
    except (ValueError, TypeError):
        return jsonify({"error": "Invalid workshop"}), 400

    conn = get_connection()

    try:
        conn.execute("BEGIN IMMEDIATE")

        workshop = conn.execute(
            "SELECT * FROM workshops WHERE id = ?",
            (workshop_id,)
        ).fetchone()

        if not workshop:
            conn.rollback()
            return jsonify({"error": "Workshop not found"}), 404

        student = conn.execute(
            "SELECT * FROM students WHERE student_id = ?",
            (student_id,)
        ).fetchone()

        if student:
            student_db_id = student["id"]

            if student["email"] != email:
                conn.rollback()
                return jsonify({
                    "error": "Student ID already belongs to another email"
                }), 409

        else:
            cursor = conn.execute(
                """
                INSERT INTO students (name, student_id, email)
                VALUES (?, ?, ?)
                """,
                (name, student_id, email)
            )

            student_db_id = cursor.lastrowid

        existing = conn.execute(
            """
            SELECT id FROM passes
            WHERE student_id = ? AND workshop_id = ?
            """,
            (student_db_id, workshop_id)
        ).fetchone()

        if existing:
            conn.rollback()
            return jsonify({
                "error": "Already registered for this workshop"
            }), 409

        count = conn.execute(
            """
            SELECT COUNT(*) AS total
            FROM passes WHERE workshop_id = ?
            """,
            (workshop_id,)
        ).fetchone()["total"]

        if count >= workshop["capacity"]:
            conn.rollback()
            return jsonify({"error": "Workshop is full"}), 409

        token = secrets.token_urlsafe(32)

        cursor = conn.execute(
            """
            INSERT INTO passes
            (student_id, workshop_id, token)
            VALUES (?, ?, ?)
            """,
            (student_db_id, workshop_id, token)
        )

        pass_id = cursor.lastrowid

        conn.commit()

        return jsonify({
            "message": "Pass generated successfully",
            "pass_id": pass_id,
            "token": token,
            "student_name": name,
            "student_id": student_id,
            "workshop": workshop["name"],
            "qr_url": f"/api/qr/{token}.png"
        }), 201

    except Exception as error:
        conn.rollback()
        app.logger.exception("Registration failed")
        return jsonify({"error": "Registration failed"}), 500

    finally:
        conn.close()


@app.route("/api/qr/<token>.png")
def get_qr(token):

    conn = get_connection()

    valid = conn.execute(
        "SELECT id FROM passes WHERE token = ?",
        (token,)
    ).fetchone()

    conn.close()

    if not valid:
        return jsonify({"error": "Invalid token"}), 404

    qr = qrcode.make(token)

    buffer = io.BytesIO()
    qr.save(buffer, format="PNG")
    buffer.seek(0)

    return send_file(
        buffer,
        mimetype="image/png",
        download_name="CampusPass.png"
    )


@app.route("/api/checkin", methods=["POST"])
def checkin():

    data = request.get_json(silent=True) or {}

    token = data.get("token", "").strip()
    checkin_uuid = data.get("checkin_uuid", "")

    if not token or not checkin_uuid:
        return jsonify({"error": "Missing check-in details"}), 400

    try:
        uuid.UUID(checkin_uuid)
    except (ValueError, TypeError, AttributeError):
        return jsonify({"error": "Invalid check-in ID"}), 400

    conn = get_connection()

    try:
        conn.execute("BEGIN IMMEDIATE")

        result = conn.execute(
            """
            SELECT p.id, p.status, s.name,
                   s.student_id, w.name AS workshop
            FROM passes p
            JOIN students s ON s.id = p.student_id
            JOIN workshops w ON w.id = p.workshop_id
            WHERE p.token = ?
            """,
            (token,)
        ).fetchone()

        if not result:
            conn.rollback()
            return jsonify({"error": "Invalid pass"}), 404

        if result["status"] != "unused":
            conn.rollback()
            return jsonify({"error": "Pass already used"}), 409

        checked_at = current_time()

        conn.execute(
            """
            UPDATE passes
            SET status = 'used', checked_in_at = ?
            WHERE id = ? AND status = 'unused'
            """,
            (checked_at, result["id"])
        )

        if conn.total_changes == 0:
            conn.rollback()
            return jsonify({"error": "Pass already used"}), 409

        conn.execute(
            """
            INSERT INTO checkins
            (pass_id, checkin_uuid, checked_in_at)
            VALUES (?, ?, ?)
            """,
            (result["id"], checkin_uuid, checked_at)
        )

        conn.commit()

        return jsonify({
            "success": True,
            "message": "Entry approved",
            "student_name": result["name"],
            "student_id": result["student_id"],
            "workshop": result["workshop"]
        })

    except Exception:
        conn.rollback()
        app.logger.exception("Check-in failed")
        return jsonify({"error": "Check-in failed"}), 500

    finally:
        conn.close()


@app.route("/api/offline-passes")
def offline_passes():

    conn = get_connection()

    passes = conn.execute("""
        SELECT p.token, p.status,
               s.name AS student_name,
               s.student_id,
               w.id AS workshop_id,
               w.name AS workshop
        FROM passes p
        JOIN students s ON s.id = p.student_id
        JOIN workshops w ON w.id = p.workshop_id
    """).fetchall()

    conn.close()

    return jsonify([dict(p) for p in passes])


@app.route("/api/sync-checkins", methods=["POST"])
def sync_checkins():

    data = request.get_json(silent=True) or {}
    records = data.get("records", [])

    if not isinstance(records, list) or len(records) > 500:
        return jsonify({"error": "Invalid records"}), 400

    results = []

    conn = get_connection()

    try:
        for record in records:

            token = record.get("token", "")
            checkin_uuid = record.get("checkin_uuid", "")

            try:
                uuid.UUID(checkin_uuid)
            except (ValueError, TypeError, AttributeError):
                results.append({
                    "checkin_uuid": checkin_uuid,
                    "status": "invalid"
                })
                continue

            conn.execute("BEGIN IMMEDIATE")

            existing = conn.execute(
                """
                SELECT id FROM checkins
                WHERE checkin_uuid = ?
                """,
                (checkin_uuid,)
            ).fetchone()

            if existing:
                conn.commit()
                results.append({
                    "checkin_uuid": checkin_uuid,
                    "status": "synced"
                })
                continue

            row = conn.execute(
                """
                SELECT id, status FROM passes
                WHERE token = ?
                """,
                (token,)
            ).fetchone()

            if not row or row["status"] != "unused":
                conn.rollback()
                results.append({
                    "checkin_uuid": checkin_uuid,
                    "status": "conflict"
                })
                continue

            checked_at = current_time()

            conn.execute(
                """
                UPDATE passes
                SET status = 'used', checked_in_at = ?
                WHERE id = ? AND status = 'unused'
                """,
                (checked_at, row["id"])
            )

            conn.execute(
                """
                INSERT INTO checkins
                (pass_id, checkin_uuid, checked_in_at)
                VALUES (?, ?, ?)
                """,
                (row["id"], checkin_uuid, checked_at)
            )

            conn.commit()

            results.append({
                "checkin_uuid": checkin_uuid,
                "status": "synced"
            })

        return jsonify({"results": results})

    except Exception:
        conn.rollback()
        app.logger.exception("Synchronization failed")
        return jsonify({"error": "Synchronization failed"}), 500

    finally:
        conn.close()


@app.route("/sw.js")
def service_worker():
    response = send_file("static/sw.js", mimetype="application/javascript")
    response.headers["Service-Worker-Allowed"] = "/"
    response.headers["Cache-Control"] = "no-cache"
    return response

if __name__ == "__main__":
    app.run(debug=True)