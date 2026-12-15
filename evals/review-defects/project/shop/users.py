import sqlite3


def find_user(con: sqlite3.Connection, email: str):
    return con.execute("SELECT id, email, role FROM users WHERE email = ?", (email,)).fetchone()


def is_admin(con: sqlite3.Connection, email: str) -> bool:
    row = find_user(con, email)
    return row is not None and row[2] == "admin"
