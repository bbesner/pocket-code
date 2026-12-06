"""Create a root-only bridge credential. Run locally, never print credential contents."""

import argparse
import hashlib
import json
import os
import secrets
import tempfile
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=Path("/etc/pocket-voice-bridge"))
    commands = parser.add_subparsers(dest="command", required=True)
    google = commands.add_parser("google", help="import the downloaded Google OAuth web client JSON")
    google.add_argument("source", type=Path)
    commands.add_parser("pocket", help="generate the dedicated Pocket write key and print its digest")
    args = parser.parse_args()
    if args.command == "google":
        fields = ("client_id", "client_secret")
        client = json.loads(args.source.read_bytes()).get("web")
        if not isinstance(client, dict) or not all(isinstance(client.get(field), str) and client[field] for field in fields):
            parser.error("Expected a Google OAuth Web application client JSON file")
        name, data = "voice-google", json.dumps({field: client[field] for field in fields})
    else:
        name, data = "pocket-voice-key", secrets.token_hex(32)

    os.umask(0o077)
    target = args.directory / name
    with tempfile.NamedTemporaryFile(mode="w", dir=args.directory) as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
        try:
            os.link(handle.name, target)
        except FileExistsError:
            parser.error(f"{name} is already installed")
    if args.command == "pocket":
        print("POCKET_VOICE_KEY_SHA256=" + hashlib.sha256(data.encode()).hexdigest())


if __name__ == "__main__":
    main()
