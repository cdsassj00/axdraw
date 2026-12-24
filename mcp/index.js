#!/usr/bin/env node
/**
 * axdraw MCP server over stdio — lets an AI agent draw on https://axdraw.org.
 *
 * Needs Node 20 or later and nothing else: the bundle next to it is committed,
 * so there is no npm install. (Node 22 or later to appear live to people who
 * already have the room open.)
 *
 * Register with Claude Code:
 *   claude mcp add axdraw -- node /path/to/axdraw/mcp/index.js
 *
 * The source is in src/ (stdio.ts is the entry); the same tools are served
 * remotely by src/worker.ts. After changing src/, run `npm run build` here.
 */
import "./build/stdio.mjs";
