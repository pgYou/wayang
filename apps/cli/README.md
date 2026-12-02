# @wayang-ai/cli

The `wayang` / `waya` terminal entry of [Wayang](https://github.com/pgYou/wayang) — a multi-agent orchestration platform that runs in your terminal.

A Controller agent understands your intent, decomposes it into tasks, and dispatches them to parallel Worker agents (built-in LLM workers, or third-party agents such as Claude Code), then synthesizes the results — all through natural conversation.

This package ships the whole CLI as one self-contained bundle (the internal `@wayang-ai/core` / `@wayang-ai/protocol` workspace libraries are compiled in; only public npm dependencies are installed).

Wayang also ships as a macOS desktop app on the same server and config format — see [GitHub Releases](https://github.com/pgYou/wayang/releases/latest).

## Install

Requires Node.js >= 20.

```bash
npm install -g @wayang-ai/cli
```

After installation, the global command `wayang` (alias `waya`) is available:

```bash
wayang                # new session (or resume the latest one for this workspace)
wayang --resume       # pick a session to resume
wayang server         # headless server only (RPC over stdio)
```

On first run, an interactive setup wizard will guide you through configuring your LLM provider.

## Configure

Or create `~/.wayang.config.json` manually:

```json
{
  "providers": {
    "anthropic": {
      "baseURL": "https://api.anthropic.com",
      "apiKey": "xxx"
    }
  },
  "models": {
    "sonnet": {
      "provider": "anthropic",
      "name": "claude-sonnet-4-20250514",
      "contextWindowTokens": 200000
    }
  },
  "controller": { "model": "sonnet" },
  "worker": { "model": "sonnet", "maxConcurrency": 3 }
}
```

The API key can also be set via the `WAYANG_LLM_API_KEY` environment variable (`WAYANG_ENDPOINT` / `WAYANG_MODEL` are available for env-only setups).

## Documentation

- [README](https://github.com/pgYou/wayang#readme) — what Wayang does: Workers, permissions, skills, architecture
- [Configuration guide](https://github.com/pgYou/wayang/blob/main/docs/guides/configuration.md) — every field, with defaults
- [Changelog](https://github.com/pgYou/wayang/blob/main/CHANGELOG.md)
- [Desktop app](https://github.com/pgYou/wayang/releases/latest) — the macOS app, on the same server and config format

## License

MIT
