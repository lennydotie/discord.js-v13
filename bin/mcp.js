#!/usr/bin/env node
'use strict';

// Usage: DISCORD_TOKEN=xxx [MCP_READ_ONLY=1] [MCP_DRAFTS_FILE=path] [MCP_STYLE_FILE=path] npx discord-selfbot-mcp
// Push mode (Claude Code channels): MCP_PUSH=1 [MCP_PUSH_GUILDS=id,id] [MCP_PUSH_CATEGORIES=id,id] [MCP_PUSH_DMS=0]
const process = require('node:process');
const { Client } = require('../src');

const ids = list => list?.split(',').filter(Boolean) ?? [];
const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('DISCORD_TOKEN env var is required');
  process.exit(1);
}

const client = new Client();
client.once('ready', () =>
  client
    .startMCP({
      readOnly: process.env.MCP_READ_ONLY === '1',
      draftsFile: process.env.MCP_DRAFTS_FILE,
      styleFile: process.env.MCP_STYLE_FILE,
      push: process.env.MCP_PUSH === '1' && {
        guilds: ids(process.env.MCP_PUSH_GUILDS),
        categories: ids(process.env.MCP_PUSH_CATEGORIES),
        dms: process.env.MCP_PUSH_DMS !== '0',
      },
    })
    .then(() => console.error(`MCP server ready as ${client.user.tag}`)),
);
client.login(token).catch(err => {
  console.error(err);
  process.exit(1);
});
