"""Socket worker exposing only append of a voice summary through native MemStem."""

import asyncio
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def append_memory(vault, request, cli):
    memory_id = str(UUID(request["id"]))
    title = request.get("title")
    body = request.get("summary")
    if not isinstance(title, str) or not title.strip() or len(title) > 180:
        raise ValueError("Invalid title")
    if not isinstance(body, str) or not body.strip() or len(body) > 12000:
        raise ValueError("Invalid summary")
    relative = Path("memories", "pocket-voice", f"{memory_id}.md")
    target = vault.joinpath(relative)
    if target.resolve() != target or target.exists():
        raise ValueError("Memory path already exists or has been redirected")
    stamp = datetime.now(timezone.utc).isoformat()
    arguments = {
        "path": relative.as_posix(),
        "frontmatter": {"id": memory_id, "created": stamp, "updated": stamp, "type": "memory",
                        "title": title, "source": "pocket-voice", "tags": ["pocket-voice"]},
        "body": body,
    }
    await native_upsert(vault, cli, arguments)
    return {"memory_id": memory_id}


async def native_upsert(vault, cli, arguments):
    target = vault / arguments["path"]
    if target.resolve() != target:
        raise ValueError("Unexpected memory path")
    server = StdioServerParameters(command=cli, args=["mcp", "--vault", str(vault)])
    with open(os.devnull, "w") as quiet:
        async with stdio_client(server, errlog=quiet) as streams:
            async with ClientSession(*streams, read_timeout_seconds=35) as session:
                await session.initialize()
                result = await session.call_tool("memstem_upsert", arguments)
    if result.is_error or not target.is_file():
        raise RuntimeError("MemStem did not confirm the write")


def main():
    try:
        incoming = sys.stdin.buffer.read(65537)
        if len(incoming) > 65536:
            raise ValueError("Request too large")
        vault = Path(os.environ["VOICE_MEMSTEM_VAULT"]).resolve(strict=True)
        cli = os.environ["VOICE_MEMSTEM_CLI"]
        with asyncio.Runner() as runner:
            result = runner.run(append_memory(vault, json.loads(incoming), cli))
        print(json.dumps({"result": result}))
    except Exception:
        print(json.dumps({"error": "MemStem did not confirm the write."}))


if __name__ == "__main__":
    main()
