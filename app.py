import os
from datetime import date, datetime
from functools import wraps

import mysql.connector
import pandas as pd
from flask import Flask, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE = os.path.dirname(os.path.abspath(__file__))
app = Flask(__name__, static_folder=None)
app.secret_key = os.getenv("SECRET_KEY", "change-this-secret-key")

DB_CONFIG = dict(
    host=os.getenv("DB_HOST", "localhost"),
    user=os.getenv("DB_USER", "root"),
    password=os.getenv("DB_PASSWORD", ""),
    database=os.getenv("DB_NAME", "finance_db"),
)

DEFAULT_CATEGORIES = [
    ("Salary", "income"), ("Pocket Money", "income"), ("Business", "income"),
    ("Food", "expense"), ("Shopping", "expense"), ("Travel", "expense"),
    ("Bills", "expense"),
]


# ---------- helpers ----------
def db():
    if "db" not in g:
        g.db = mysql.connector.connect(**DB_CONFIG)
    return g.db


@app.teardown_appcontext
def close_db(_):
    conn = g.pop("db", None)
    if conn:
        conn.close()


def query(sql, params=(), one=False, write=False):
    cur = db().cursor(dictionary=True)
    cur.execute(sql, params)
    if write:
        db().commit()
        last_id = cur.lastrowid
        cur.close()
        return last_id
    rows = cur.fetchall()
    cur.close()
    return (rows[0] if rows else None) if one else rows


def clean(row):
    """Make a DB row JSON friendly (Decimal -> float, date -> text)."""
    out = {}
    for k, v in row.items():
        if hasattr(v, "isoformat"):
            v = v.isoformat()
        elif v.__class__.__name__ == "Decimal":
            v = float(v)
        out[k] = v
    return out


def fail(msg, code=400):
    return jsonify(error=msg), code


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if "user_id" not in session:
            return fail("Please log in.", 401)
        return view(*args, **kwargs)
    return wrapped


def body():
    return request.get_json(silent=True) or {}


# ---------- the single page ----------
@app.route("/")
def index():
    return send_from_directory(BASE, "index.html")


@app.route("/style.css")
def css():
    return send_from_directory(BASE, "style.css")


@app.route("/app.js")
def js():
    return send_from_directory(BASE, "app.js")


# ---------- A. user management ----------
@app.route("/api/me")
def me():
    if "user_id" not in session:
        return jsonify(user=None)
    user = query("SELECT id, name, email FROM users WHERE id=%s", (session["user_id"],), one=True)
    return jsonify(user=user)


@app.route("/api/register", methods=["POST"])
def register():
    d = body()
    name = (d.get("name") or "").strip()
    email = (d.get("email") or "").strip().lower()
    password = d.get("password") or ""
    if not name or not email or len(password) < 6:
        return fail("Fill all fields. Password needs at least 6 characters.")
    if query("SELECT id FROM users WHERE email=%s", (email,), one=True):
        return fail("This email is already registered. Log in instead.")
    uid = query("INSERT INTO users (name, email, password_hash) VALUES (%s,%s,%s)",
                (name, email, generate_password_hash(password)), write=True)
    for cname, ctype in DEFAULT_CATEGORIES:
        query("INSERT INTO categories (user_id, name, type) VALUES (%s,%s,%s)",
              (uid, cname, ctype), write=True)
    return jsonify(ok=True), 201


@app.route("/api/login", methods=["POST"])
def login():
    d = body()
    email = (d.get("email") or "").strip().lower()
    user = query("SELECT * FROM users WHERE email=%s", (email,), one=True)
    if not user or not check_password_hash(user["password_hash"], d.get("password") or ""):
        return fail("Email or password is wrong.", 401)
    session["user_id"] = user["id"]
    return jsonify(user=dict(id=user["id"], name=user["name"], email=user["email"]))


@app.route("/api/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify(ok=True)


@app.route("/api/profile", methods=["GET", "PUT"])
@login_required
def profile():
    uid = session["user_id"]
    if request.method == "PUT":
        d = body()
        name = (d.get("name") or "").strip()
        if not name:
            return fail("Name cannot be empty.")
        query("UPDATE users SET name=%s, phone=%s WHERE id=%s",
              (name, (d.get("phone") or "").strip()[:15], uid), write=True)
    user = query("SELECT name, email, phone, created_at FROM users WHERE id=%s", (uid,), one=True)
    return jsonify(user=clean(user))


# ---------- B. expense management ----------
def parse_transaction(d):
    ttype = d.get("type")
    try:
        amount = round(float(d.get("amount")), 2)
        when = datetime.strptime(d.get("date") or "", "%Y-%m-%d").date()
        cat_id = int(d.get("category_id"))
    except (TypeError, ValueError):
        return None, "Enter a valid amount, date and category."
    if ttype not in ("income", "expense") or amount <= 0:
        return None, "Amount must be greater than zero."
    cat = query("SELECT id FROM categories WHERE id=%s AND user_id=%s AND type=%s",
                (cat_id, session["user_id"], ttype), one=True)
    if not cat:
        return None, "Pick a category that matches the transaction type."
    return (ttype, cat_id, amount, (d.get("description") or "").strip()[:255], when), None


@app.route("/api/transactions", methods=["GET", "POST"])
@login_required
def transactions():
    uid = session["user_id"]
    if request.method == "POST":
        data, error = parse_transaction(body())
        if error:
            return fail(error)
        query("INSERT INTO transactions (user_id, type, category_id, amount, description, date) "
              "VALUES (%s,%s,%s,%s,%s,%s)", (uid, *data), write=True)
        return jsonify(ok=True), 201

    sql = ("SELECT t.id, t.type, t.category_id, t.amount, t.description, t.date, c.name AS category "
           "FROM transactions t JOIN categories c ON c.id=t.category_id WHERE t.user_id=%s")
    params = [uid]
    if request.args.get("type") in ("income", "expense"):
        sql += " AND t.type=%s"
        params.append(request.args["type"])
    if request.args.get("month"):
        sql += " AND DATE_FORMAT(t.date,'%%Y-%%m')=%s"
        params.append(request.args["month"])
    sql += " ORDER BY t.date DESC, t.id DESC"
    return jsonify(transactions=[clean(r) for r in query(sql, tuple(params))])


@app.route("/api/transactions/<int:tid>", methods=["PUT", "DELETE"])
@login_required
def transaction(tid):
    uid = session["user_id"]
    if not query("SELECT id FROM transactions WHERE id=%s AND user_id=%s", (tid, uid), one=True):
        return fail("Transaction not found.", 404)
    if request.method == "DELETE":
        query("DELETE FROM transactions WHERE id=%s AND user_id=%s", (tid, uid), write=True)
        return jsonify(ok=True)
    data, error = parse_transaction(body())
    if error:
        return fail(error)
    query("UPDATE transactions SET type=%s, category_id=%s, amount=%s, description=%s, date=%s "
          "WHERE id=%s AND user_id=%s", (*data, tid, uid), write=True)
    return jsonify(ok=True)


@app.route("/api/categories", methods=["GET", "POST"])
@login_required
def categories():
    uid = session["user_id"]
    if request.method == "POST":
        d = body()
        name = (d.get("name") or "").strip()[:60]
        if not name or d.get("type") not in ("income", "expense"):
            return fail("Enter a category name and type.")
        try:
            query("INSERT INTO categories (user_id, name, type) VALUES (%s,%s,%s)",
                  (uid, name, d["type"]), write=True)
        except mysql.connector.IntegrityError:
            return fail("That category already exists.")
        return jsonify(ok=True), 201
    rows = query("SELECT id, name, type FROM categories WHERE user_id=%s ORDER BY name", (uid,))
    return jsonify(categories=rows)


@app.route("/api/categories/<int:cid>", methods=["DELETE"])
@login_required
def delete_category(cid):
    try:
        query("DELETE FROM categories WHERE id=%s AND user_id=%s",
              (cid, session["user_id"]), write=True)
    except mysql.connector.IntegrityError:
        return fail("This category has transactions. Delete or move them first.")
    return jsonify(ok=True)


# ---------- C. analytics (Pandas) ----------
@app.route("/api/summary")
@login_required
def summary():
    month = request.args.get("month") or date.today().strftime("%Y-%m")
    rows = query("SELECT t.type, t.amount, t.date, c.name AS category "
                 "FROM transactions t JOIN categories c ON c.id=t.category_id "
                 "WHERE t.user_id=%s", (session["user_id"],))
    df = pd.DataFrame(rows, columns=["type", "amount", "date", "category"])
    df["amount"] = df["amount"].astype(float)
    df["month"] = pd.to_datetime(df["date"]).dt.strftime("%Y-%m")

    cur = df[df["month"] == month]
    income = float(cur.loc[cur["type"] == "income", "amount"].sum())
    expense = float(cur.loc[cur["type"] == "expense", "amount"].sum())
    by_cat = (cur[cur["type"] == "expense"]
              .groupby("category")["amount"].sum().sort_values(ascending=False))
    monthly = (df.pivot_table(index="month", columns="type", values="amount",
                              aggfunc="sum", fill_value=0)
               .reindex(columns=["income", "expense"], fill_value=0)
               .sort_index().tail(12))

    return jsonify(
        month=month, income=round(income, 2), expense=round(expense, 2),
        savings=round(income - expense, 2),
        categories=dict(labels=list(by_cat.index), values=[round(v, 2) for v in by_cat.values]),
        monthly=dict(labels=list(monthly.index),
                     income=[round(v, 2) for v in monthly["income"]],
                     expense=[round(v, 2) for v in monthly["expense"]]),
    )


if __name__ == "__main__":
    app.run(debug=True)