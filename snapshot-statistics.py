#!/usr/bin/env python3
"""Validate and publish the fixed public statistics snapshot without third-party dependencies."""
from __future__ import annotations

import base64
import ipaddress
import json
import os
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

MAX_STATS_BYTES = 900_000
MAX_INSTALLATIONS = 3000
MAX_OPENS_PER_PLAYER = 1_000_000_000
MAX_PLAY_SECONDS_PER_PLAYER = 3_155_760_000
FRONTEND_VERSION = "8.2.2.2exp"
SNAPSHOT_PATH = Path("statistics.json")
GITHUB_REPOSITORY = "xianxiano1/fantasy-updates"
GITHUB_BRANCH = "main"
GITHUB_PATH = "statistics.json"
GITHUB_API_URL = f"https://api.github.com/repos/{GITHUB_REPOSITORY}/contents/{GITHUB_PATH}"
GITHUB_API_READ_URL = f"{GITHUB_API_URL}?ref={GITHUB_BRANCH}"
MAX_API_RESPONSE_BYTES = 2_000_000
VERSION_RE = re.compile(r"v?\d+(?:\.\d+){1,4}(?:-?(?:stable|preview|exp)(?:-v?\d+)?)?", re.ASCII)
SHA_RE = re.compile(r"[0-9a-f]{40}")
DNS_NAME_RE = re.compile(r"(?=.{1,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*")
# Unicode 15.1–17 letters/numbers missing from Python 3.12's Unicode 15.0.
# Exact additions derived from Node's Unicode 17 \p{L}/\p{N} properties;
# keep accepting the browser/Worker alphabet without accepting arbitrary symbols.
NEW_LETTER_NUMBER_RANGES = (
    (0x088F, 0x088F), (0x0C5C, 0x0C5C), (0x0CDC, 0x0CDC), (0x1C89, 0x1C8A),
    (0xA7CB, 0xA7CF), (0xA7D2, 0xA7D2), (0xA7D4, 0xA7D4), (0xA7DA, 0xA7DC), (0xA7F1, 0xA7F1),
    (0x105C0, 0x105F3), (0x10940, 0x10959), (0x10D40, 0x10D65), (0x10D6F, 0x10D85), (0x10EC2, 0x10EC7),
    (0x11380, 0x11389), (0x1138B, 0x1138B), (0x1138E, 0x1138E), (0x11390, 0x113B5),
    (0x113B7, 0x113B7), (0x113D1, 0x113D1), (0x113D3, 0x113D3), (0x116D0, 0x116E3),
    (0x11BC0, 0x11BE0), (0x11BF0, 0x11BF9), (0x11DB0, 0x11DDB), (0x11DE0, 0x11DE9),
    (0x13460, 0x143FA), (0x16100, 0x1611D), (0x16130, 0x16139), (0x16D40, 0x16D6C), (0x16D70, 0x16D79),
    (0x16EA0, 0x16EB8), (0x16EBB, 0x16ED3), (0x16FF2, 0x16FF6), (0x187F8, 0x187FF), (0x18CFF, 0x18CFF),
    (0x18D09, 0x18D1E), (0x18D80, 0x18DF2), (0x1CCF0, 0x1CCF9), (0x1E5D0, 0x1E5ED), (0x1E5F0, 0x1E5FA),
    (0x1E6C0, 0x1E6DE), (0x1E6E0, 0x1E6E2), (0x1E6E4, 0x1E6E5), (0x1E6E7, 0x1E6ED),
    (0x1E6F0, 0x1E6F4), (0x1E6FE, 0x1E6FF), (0x2B73A, 0x2B73F), (0x2CEA2, 0x2CEAD),
    (0x2EBF0, 0x2EE5D), (0x323B0, 0x33479),
)
# Numeric members of the additions above must also take part in screening on
# Python versions whose unicodedata cannot classify them yet.
NEW_NUMBER_RANGES = (
    (0x10D40, 0x10D49), (0x116D0, 0x116E3), (0x11BF0, 0x11BF9),
    (0x11DE0, 0x11DE9), (0x16130, 0x16139), (0x16D70, 0x16D79),
    (0x16FF4, 0x16FF6), (0x1CCF0, 0x1CCF9), (0x1E5F1, 0x1E5FA),
)


class SnapshotError(Exception):
    """A safe, user-facing validation or network error."""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


NO_REDIRECT_OPENER = urllib.request.build_opener(NoRedirect)


def _no_duplicate_keys(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj or key in {"__proto__", "constructor", "prototype"}:
            raise SnapshotError("JSON contains duplicate or forbidden object keys")
        obj[key] = value
    return obj


def _reject_constant(value):
    raise SnapshotError("JSON contains a non-standard numeric constant")


def decode_json(raw: bytes):
    if not isinstance(raw, bytes) or len(raw) > MAX_STATS_BYTES:
        raise SnapshotError("statistics JSON exceeds the byte limit")
    try:
        return json.loads(raw.decode("utf-8", errors="strict"), object_pairs_hook=_no_duplicate_keys,
                          parse_constant=_reject_constant)
    except SnapshotError:
        raise
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise SnapshotError("statistics JSON is not valid UTF-8 JSON") from exc


def _integer(value, minimum=0, maximum=9_007_199_254_740_991):
    return type(value) is int and minimum <= value <= maximum


def _valid_nickname(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 24:
        return False
    if value != unicodedata.normalize("NFC", value) or value != value.strip() or re.sub(r"\s+", " ", value) != value:
        return False
    for char in value:
        category = unicodedata.category(char)
        if (category[0] not in ("L", "N") and char not in "_· -"
                and not any(start <= ord(char) <= end for start, end in NEW_LETTER_NUMBER_RANGES)):
            return False
    folded = unicodedata.normalize("NFKC", value).lower()
    compact = re.sub(r"[ _·-]", "", folded)
    raw_compact = re.sub(r"[ _·-]", "", value)
    for candidate in (raw_compact, compact):
        if len(candidate) >= 6 and all(
                unicodedata.category(char).startswith("N")
                or any(start <= ord(char) <= end for start, end in NEW_NUMBER_RANGES)
                for char in candidate):
            return False
    if re.search(r"http|www|javascript|apikey|apitoken|accesstoken|refreshtoken|privatekey|clientsecret|secret|password|passwd|authorization|bearer|credential|密钥|令牌|密码|授权", compact):
        return False
    if re.search(r"(?:(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs])[_-][a-z0-9_-]{4,}|(?:aiza|akia|asia)[a-z0-9]{8,})", folded):
        return False
    return re.search(r"[a-f0-9]{12,}|[a-z0-9]{16,}", compact) is None


def validate_statistics(data) -> dict:
    if not isinstance(data, dict) or set(data) != {"schemaVersion", "frontendVersion", "totals", "players"}:
        raise SnapshotError("unexpected top-level statistics fields")
    if type(data["schemaVersion"]) is not int or data["schemaVersion"] != 1:
        raise SnapshotError("unsupported statistics schema version")
    if data["frontendVersion"] != FRONTEND_VERSION:
        raise SnapshotError("unexpected frontend version")
    totals = data["totals"]
    if not isinstance(totals, dict) or set(totals) != {"installations", "opens", "playSeconds"}:
        raise SnapshotError("invalid totals fields")
    if not _integer(totals["installations"], 0, MAX_INSTALLATIONS):
        raise SnapshotError("installation total exceeds the allowed range")
    if not _integer(totals["opens"]) or not _integer(totals["playSeconds"]):
        raise SnapshotError("invalid aggregate total")
    players = data["players"]
    if not isinstance(players, list) or len(players) != totals["installations"]:
        raise SnapshotError("player count does not match installation total")
    opens_sum = 0
    play_sum = 0
    for player in players:
        if not isinstance(player, dict) or set(player) != {"nickname", "opens", "playSeconds", "version"}:
            raise SnapshotError("invalid player fields")
        if not _valid_nickname(player["nickname"]):
            raise SnapshotError("invalid player nickname")
        if not _integer(player["opens"], 1, MAX_OPENS_PER_PLAYER):
            raise SnapshotError("invalid player opens count")
        if not _integer(player["playSeconds"], 0, MAX_PLAY_SECONDS_PER_PLAYER):
            raise SnapshotError("invalid player play duration")
        version = player["version"]
        if not isinstance(version, str) or len(version) > 32 or VERSION_RE.fullmatch(version) is None:
            raise SnapshotError("invalid player version")
        opens_sum += player["opens"]
        play_sum += player["playSeconds"]
    if opens_sum != totals["opens"] or play_sum != totals["playSeconds"]:
        raise SnapshotError("player sums do not match aggregate totals")
    public = {"schemaVersion": 1, "frontendVersion": FRONTEND_VERSION,
              "totals": {key: totals[key] for key in ("installations", "opens", "playSeconds")},
              "players": [{key: player[key] for key in ("nickname", "opens", "playSeconds", "version")} for player in players]}
    serialized = json.dumps(public, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8") + b"\n"
    if len(serialized) > MAX_STATS_BYTES:
        raise SnapshotError("normalized statistics JSON exceeds the byte limit")
    return public


def canonical_snapshot(data) -> bytes:
    public = validate_statistics(data)
    return json.dumps(public, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8") + b"\n"


def _host_allowed(host: str, configured: str) -> bool:
    # Repository variables cannot extend the project's fixed source allowlist.
    return host == "fantasy-stats-service.fantasy-xianxiano1.workers.dev"


def validate_source_url(value: str, allowed_hosts: str = "") -> str:
    if not isinstance(value, str) or len(value) > 2048 or any(ord(char) <= 32 or ord(char) == 127 for char in value):
        raise SnapshotError("invalid public statistics URL")
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except (ValueError, AttributeError) as exc:
        raise SnapshotError("invalid public statistics URL") from exc
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or parsed.username is not None or parsed.password is not None:
        raise SnapshotError("statistics URL must use HTTPS without credentials")
    if port not in (None, 443) or parsed.query or parsed.fragment or parsed.path not in ("/statistics.json", "/v1/stats"):
        raise SnapshotError("statistics URL path or URL options are not allowed")
    if (not _host_allowed(host, allowed_hosts) or value not in (
            "https://fantasy-stats-service.fantasy-xianxiano1.workers.dev/statistics.json",
            "https://fantasy-stats-service.fantasy-xianxiano1.workers.dev/v1/stats")):
        raise SnapshotError("statistics URL host is not allowlisted")
    return value


def fetch_statistics(url: str, allowed_hosts: str = "") -> bytes:
    source = validate_source_url(url, allowed_hosts)
    request = urllib.request.Request(source, headers={"Accept": "application/json", "User-Agent": "fantasy-statistics-snapshot/1"}, method="GET")
    try:
        with NO_REDIRECT_OPENER.open(request, timeout=20) as response:
            if response.status != 200 or response.geturl() != source:
                raise SnapshotError("statistics endpoint returned an unexpected response")
            content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            if content_type != "application/json":
                raise SnapshotError("statistics endpoint did not return JSON")
            raw = response.read(MAX_STATS_BYTES + 1)
    except SnapshotError:
        raise
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise SnapshotError("statistics endpoint could not be fetched") from exc
    data = decode_json(raw)
    return canonical_snapshot(data)


def _api_request(method: str, token: str, body: bytes | None = None):
    if method not in ("GET", "PUT") or (method == "GET" and body is not None) or (method == "PUT" and type(body) is not bytes):
        raise SnapshotError("unsupported GitHub API request")
    headers = {"Accept": "application/vnd.github+json", "Authorization": f"Bearer {token}",
               "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "fantasy-statistics-snapshot/1"}
    if body is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
    target_url = GITHUB_API_READ_URL if method == "GET" else GITHUB_API_URL
    request = urllib.request.Request(target_url, data=body, headers=headers, method=method)
    try:
        with NO_REDIRECT_OPENER.open(request, timeout=20) as response:
            if response.geturl() != target_url:
                raise SnapshotError("GitHub API redirected unexpectedly")
            raw = response.read(MAX_API_RESPONSE_BYTES + 1)
            if len(raw) > MAX_API_RESPONSE_BYTES:
                raise SnapshotError("GitHub API response exceeds the byte limit")
            return response.status, raw
    except urllib.error.HTTPError as exc:
        if method == "GET" and exc.code == 404:
            return 404, b""
        raise SnapshotError(f"GitHub Contents API returned HTTP {exc.code}") from exc
    except SnapshotError:
        raise
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise SnapshotError("GitHub Contents API request failed") from exc


def publish_snapshot():
    token = os.environ.get("GITHUB_TOKEN", "")
    if not token or len(token) > 5000 or any(char.isspace() for char in token):
        raise SnapshotError("GITHUB_TOKEN is unavailable")
    try:
        raw = SNAPSHOT_PATH.read_bytes()
    except OSError as exc:
        raise SnapshotError("fixed statistics.json snapshot is missing") from exc
    data = decode_json(raw)
    snapshot = canonical_snapshot(data)
    status, response_raw = _api_request("GET", token)
    sha = None
    if status == 200:
        try:
            current = json.loads(response_raw.decode("utf-8", errors="strict"), object_pairs_hook=_no_duplicate_keys)
            if not isinstance(current, dict) or current.get("path") != GITHUB_PATH or current.get("encoding") != "base64" or not isinstance(current.get("sha"), str) or not SHA_RE.fullmatch(current["sha"]):
                raise SnapshotError("GitHub returned an unexpected file descriptor")
            if type(current.get("size")) is not int or current["size"] > MAX_STATS_BYTES:
                raise SnapshotError("existing GitHub snapshot exceeds the byte limit")
            existing_content = current.get("content")
            if not isinstance(existing_content, str) or len(existing_content) > 2 * MAX_STATS_BYTES:
                raise SnapshotError("GitHub file content is missing or too large")
            existing = base64.b64decode("".join(existing_content.split()), validate=True)
            if len(existing) > MAX_STATS_BYTES:
                raise SnapshotError("existing GitHub snapshot exceeds the byte limit")
            if existing == snapshot:
                print("unchanged")
                return
            sha = current["sha"]
        except SnapshotError:
            raise
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, TypeError, KeyError) as exc:
            raise SnapshotError("GitHub file descriptor is invalid") from exc
    elif status != 404:
        raise SnapshotError("GitHub Contents API returned an unexpected status")

    # Validate again immediately before the only write operation.
    data = decode_json(snapshot)
    snapshot = canonical_snapshot(data)
    body = {"message": "Update public statistics snapshot", "content": base64.b64encode(snapshot).decode("ascii"),
            "branch": GITHUB_BRANCH}
    if sha is not None:
        body["sha"] = sha
    put_status, put_raw = _api_request("PUT", token, json.dumps(body, separators=(",", ":")).encode("utf-8"))
    try:
        result = json.loads(put_raw.decode("utf-8", errors="strict"), object_pairs_hook=_no_duplicate_keys)
        if put_status not in (200, 201) or result.get("content", {}).get("path") != GITHUB_PATH:
            raise SnapshotError("GitHub did not confirm the fixed file update")
    except SnapshotError:
        raise
    except (UnicodeDecodeError, json.JSONDecodeError, AttributeError, TypeError) as exc:
        raise SnapshotError("GitHub update response is invalid") from exc
    print("updated")


def main(argv):
    if argv == ["fetch"]:
        url = os.environ.get("STATS_PUBLIC_URL", "")
        allowed = os.environ.get("STATS_ALLOWED_HOSTS", "")
        snapshot = fetch_statistics(url, allowed)
        SNAPSHOT_PATH.write_bytes(snapshot)
        print("validated")
    elif argv == ["publish"]:
        publish_snapshot()
    else:
        raise SnapshotError("usage: snapshot-statistics.py fetch|publish")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except SnapshotError as exc:
        print(f"statistics snapshot failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from None
