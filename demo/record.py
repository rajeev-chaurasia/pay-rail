#!/usr/bin/env python3
"""Break real payments on a running PayRail and save what happened for the demo page.

Starts its own copy of the service, removes it afterwards and writes demo/runs.json.
Build the jar first with `mvn package`.
"""

import json
import os
import socket
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROJECT = "payrail-rec"
PORTS = {"HTTP": 28080, "POSTGRES": 25432, "REDIS": 26379, "KAFKA": 29092}
PRICE = 2500
APP, KAFKA, POSTGRES = (f"{PROJECT}-{name}-1" for name in ("app", "kafka", "postgres"))


def docker(*args):
    env = os.environ | {f"PAYRAIL_{k}_PORT": str(v) for k, v in PORTS.items()}
    done = subprocess.run(
        ["docker", *args], cwd=ROOT, env=env, capture_output=True, text=True
    )
    if done.returncode:
        raise RuntimeError(done.stderr)
    return done.stdout


class Database:
    def __init__(self):
        self.psql = subprocess.Popen(
            ["docker", "exec", "-i", POSTGRES]
            + ["psql", "-U", "payrail", "-qAt", "payrail"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        self.ask("select 1")
        # The database and this script use different clocks, so measure the gap.
        samples = []
        for _ in range(20):
            before = time.time()
            there = float(self.ask("select extract(epoch from clock_timestamp())")[0])
            after = time.time()
            samples.append((after - before, there - (before + after) / 2))
        self.ahead = min(samples)[1]

    def ask(self, sql):
        self.psql.stdin.write(sql + ";\n\\echo done\n")
        lines = []
        while (line := self.psql.stdout.readline().rstrip("\n")) != "done":
            lines.append(line)
        return lines

    def rows(self, sql):
        answer = self.ask(f"select coalesce(json_agg(r), '[]') from ({sql}) r")
        return json.loads("".join(answer))


class Run:
    def __init__(self, db):
        self.db = db
        self.start = time.time()
        self.steps = []
        self.payments = []

    def at(self, when):
        return round((when - self.start) * 1000, 1)

    def note(self, kind, when=None, **more):
        self.steps.append({"t": self.at(when or time.time()), "kind": kind, **more})

    def call(self, name, path, body=None, key=None, lose_reply=False):
        key = key or f"{name}-{uuid.uuid4().hex[:8]}"
        data = json.dumps(body or {}).encode()
        headers = {
            "Authorization": "Bearer pr_test_demo",
            "Content-Type": "application/json",
            "Idempotency-Key": key,
        }
        sent = time.time()
        if lose_reply:
            self.send_and_hang_up(path, data, headers)
            self.note("request", sent, name=name, key=key, lost=True)
            return None
        request = urllib.request.Request(
            f"http://127.0.0.1:{PORTS['HTTP']}{path}", data, headers, method="POST"
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as reply:
                status, text = reply.status, reply.read().decode()
        except urllib.error.HTTPError as error:
            status, text = error.code, error.read().decode()
        answer = json.loads(text)
        self.note(
            "request",
            sent,
            name=name,
            key=key,
            ms=round((time.time() - sent) * 1000, 1),
            status=status,
            reply=text,
        )
        if name == "create" and status == 201 and answer["id"] not in self.payments:
            self.payments.append(answer["id"])
        return answer

    def send_and_hang_up(self, path, data, headers):
        lines = [f"POST {path} HTTP/1.1", "Host: localhost"]
        lines += [f"{k}: {v}" for k, v in headers.items()]
        lines += [f"Content-Length: {len(data)}", "", ""]
        with socket.create_connection(("127.0.0.1", PORTS["HTTP"])) as wire:
            wire.sendall("\r\n".join(lines).encode() + data)
            key = headers["Idempotency-Key"]
            saved = f"select completed from idempotency_records where idempotency_key='{key}'"
            wait(lambda: self.db.ask(saved) == ["t"])

    def create(self, key=None, card=None):
        body = {"amount": PRICE, "currency": "usd"}
        if card:
            body["metadata"] = {"test_card": card}
        return self.call("create", "/v1/payment_intents", body, key)["id"]

    def confirm(self, payment, key=None, lose_reply=False):
        path = f"/v1/payment_intents/{payment}/confirm"
        return self.call("confirm", path, None, key, lose_reply)

    def refund(self, payment, amount):
        path = f"/v1/payment_intents/{payment}/refunds"
        return self.call("refund", path, {"amount": amount})

    def status(self):
        ids = ",".join(f"'{p}'" for p in self.payments)
        return self.db.ask(
            f"select distinct status from payment_intents where id in ({ids})"
        )

    def settled(self, status="succeeded", seconds=30):
        wait(lambda: self.status() == [status], seconds)

    def finish(self):
        """Add what the database, the queue and the provider recorded for these payments."""
        ids = ",".join(f"'{p}'" for p in self.payments)
        wait(
            lambda: (
                self.db.ask(
                    f"select count(*) from outbox_events where aggregate_id in ({ids}) and published_at is null"
                )
                == ["0"]
            )
        )

        def when(column):
            return f"extract(epoch from {column}) - {self.db.ahead}"

        for e in self.db.rows(
            f"select event_type, attempts, {when('created_at')} made, {when('published_at')} sent"
            f" from outbox_events where aggregate_id in ({ids})"
        ):
            self.note("saved", e["made"], event=e["event_type"])
            self.note(
                "queued", e["sent"], event=e["event_type"], attempts=e["attempts"]
            )
        for p in self.db.rows(
            f"select status, {when('created_at')} moment from simulated_provider_operations"
            f" where split_part(stable_key, ':', 2) in ({ids})"
        ):
            self.note("provider", p["moment"], answer=p["status"])
        for j in self.db.rows(
            f"select split_part(effect_key, ':', 1) effect, {when('t.created_at')} moment,"
            " json_agg(json_build_object('account', account, 'debit', debit, 'credit', credit) order by e.id) entries"
            " from ledger_transactions t join ledger_entries e on e.ledger_transaction_id = t.id"
            f" where payment_intent_id in ({ids}) group by t.id"
        ):
            self.note("ledger", j["moment"], effect=j["effect"], entries=j["entries"])
        self.steps.sort(key=lambda s: s["t"])
        totals = self.db.rows(
            "select count(*) payments, sum(amount_received) charged, sum(amount_refunded) refunded,"
            f" min(status) status from payment_intents where id in ({ids})"
        )[0]
        return {"steps": self.steps, "result": totals}


def wait(ready, seconds=30):
    end = time.time() + seconds
    while not ready():
        if time.time() > end:
            raise TimeoutError
        time.sleep(0.01)


def at_once(calls):
    with ThreadPoolExecutor(len(calls)) as pool:
        return [f.result() for f in [pool.submit(c) for c in calls]]


def healthy():
    try:
        url = f"http://127.0.0.1:{PORTS['HTTP']}/actuator/health"
        return urllib.request.urlopen(url, timeout=2).status == 200
    except OSError:
        return False


def normal(run):
    run.confirm(run.create())
    run.settled()


def clicks(run):
    create, confirm = f"create-{uuid.uuid4().hex[:8]}", f"pay-{uuid.uuid4().hex[:8]}"
    at_once([lambda: run.confirm(run.create(create), confirm)] * 8)
    run.settled()


def clicks_without_key(run):
    at_once([lambda: run.confirm(run.create())] * 8)
    run.settled()


def lost_reply(run):
    payment, key = run.create(), f"pay-{uuid.uuid4().hex[:8]}"
    run.confirm(payment, key, lose_reply=True)
    time.sleep(1)
    run.confirm(payment, key)
    run.settled()


def lost_reply_without_key(run):
    run.confirm(run.create(), lose_reply=True)
    time.sleep(1)
    run.confirm(run.create())
    run.settled()


def provider_silent(run):
    docker("stop", APP)
    image = docker("inspect", "-f", "{{.Config.Image}}", APP).strip()
    settings = docker("inspect", "-f", "{{json .Config.Env}}", APP)
    name = f"{PROJECT}-silent"
    flags = [x for e in json.loads(settings) for x in ("-e", e)]
    flags += ["-e", "PAYRAIL_PROVIDER_FAIL_AFTER_ACCEPT_EVERY=1"]
    flags += ["-p", f"127.0.0.1:{PORTS['HTTP']}:8080"]
    docker(
        "run", "-d", "--name", name, "--network", f"{PROJECT}_default", *flags, image
    )
    try:
        wait(healthy, 60)
        # The first payment joins the queue's consumer group; the second is recorded.
        warm = Run(run.db)
        normal(warm)
        run.start = time.time()
        normal(run)
    finally:
        docker("rm", "-f", name)
        docker("start", APP)
        wait(healthy, 60)


def crash(run):
    for _ in range(10):
        run.steps, run.payments, run.start = [], [], time.time()
        run.confirm(run.create())
        docker("kill", APP)
        run.note("killed")
        waiting = run.db.ask(
            "select count(*) from outbox_events where published_at is null"
            f" and aggregate_id='{run.payments[0]}' and event_type like 'provider%'"
        )
        docker("start", APP)
        wait(healthy, 60)
        run.note("restarted")
        run.settled(seconds=90)
        if waiting == ["1"]:
            return
    raise RuntimeError("the server always finished before it was killed")


def lost_message(run):
    payment = run.create()
    # With the queue down, mark the message as sent: PayRail believes it, and nobody gets it.
    wait(lambda: run.db.ask(pending(payment)) == ["0"])
    docker("kill", KAFKA)
    try:
        run.confirm(payment)
        run.db.ask(
            "update outbox_events set published_at=now(), lease_token=null, lease_until=null"
            f" where aggregate_id='{payment}' and published_at is null"
        )
        docker("stop", "-t", "0", APP)
    finally:
        docker("start", KAFKA)
    run.note("dropped")
    docker("start", APP)
    wait(healthy, 60)
    run.settled(seconds=200)


def pending(payment):
    return f"select count(*) from outbox_events where aggregate_id='{payment}' and published_at is null"


def declined(run):
    run.confirm(run.create(card="declined"))
    run.settled("failed")


def two_refunds(run):
    payment = run.create()
    run.confirm(payment)
    run.settled()
    time.sleep(0.5)
    at_once([lambda: run.refund(payment, 2000)] * 2)


def edited_books(run):
    normal(run)
    entry = (
        "ledger_transaction_id in (select id from ledger_transactions"
        f" where payment_intent_id='{run.payments[0]}')"
    )
    for sql in (
        f"update ledger_entries set credit = 9900 where credit > 0 and {entry}",
        f"delete from ledger_entries where {entry}",
    ):
        time.sleep(0.5)
        done = subprocess.run(
            ["docker", "exec", POSTGRES, "psql", "-U", "payrail", "-c", sql, "payrail"],
            capture_output=True,
            text=True,
        )
        assert done.returncode, "the database accepted the edit"
        answer = done.stderr.split("ERROR:")[1].splitlines()[0].strip()
        run.note("edit", sql=sql.split(" where ")[0], answer=answer)


SCENARIOS = {
    "normal": normal,
    "clicks": clicks,
    "clicks_without_key": clicks_without_key,
    "lost_reply": lost_reply,
    "lost_reply_without_key": lost_reply_without_key,
    "declined": declined,
    "two_refunds": two_refunds,
    "edited_books": edited_books,
    "provider_silent": provider_silent,
    "crash": crash,
    "lost_message": lost_message,
}


def main():
    compose = ("compose", "-p", PROJECT)
    docker(*compose, "up", "-d", "--build", "app")
    try:
        wait(healthy, 90)
        db = Database()
        normal(Run(db))
        runs = {}
        for name, scenario in SCENARIOS.items():
            run = Run(db)
            scenario(run)
            runs[name] = run.finish()
            if scenario is provider_silent:
                times = {s["kind"]: s["t"] for s in runs[name]["steps"]}
                asked_again = times["ledger"] - times["provider"] > 900
                assert asked_again, "the provider's reply was not lost"
            print(name, runs[name]["result"], flush=True)
        out = ROOT / "demo/runs.json"
        out.write_text(json.dumps(runs, indent=1) + "\n")
    finally:
        docker(*compose, "down", "--volumes")


if __name__ == "__main__":
    main()
