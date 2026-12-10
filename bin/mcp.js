#!/usr/bin/env node
'use strict';

// Usage: DISCORD_TOKEN=xxx [MCP_READ_ONLY=1] [MCP_DRAFTS_FILE=path] [MCP_STYLE_FILE=path] npx discord-selfbot-mcp
const process = require('node:process');
const { Client } = require('../src');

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
    })
    .then(() => console.error(`MCP server ready as ${client.user.tag}`)),
);
client.login(token).catch(err => {
  console.error(err);
  process.exit(1);
});
