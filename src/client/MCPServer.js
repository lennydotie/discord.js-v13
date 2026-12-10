'use strict';

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { version } = require('../../package.json');
const SnowflakeUtil = require('../util/SnowflakeUtil');

const id = z.string().regex(/^\d{16,21}$/, 'Snowflake ID');
const text = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });

const user = u => u && { id: u.id, username: u.username, globalName: u.globalName, bot: u.bot };
const channel = c => ({
  id: c.id,
  type: c.type,
  name: c.name ?? null,
  guildId: c.guildId ?? null,
  parentId: c.parentId ?? null,
  recipients: c.recipients ? [...c.recipients.values()].map(user) : c.recipient ? [user(c.recipient)] : undefined,
});
const message = m => ({
  id: m.id,
  channelId: m.channelId,
  author: user(m.author),
  content: m.content,
  createdAt: m.createdAt?.toISOString(),
  editedAt: m.editedAt?.toISOString() ?? null,
  replyTo: m.reference?.messageId ?? null,
  attachments: [...m.attachments.values()].map(a => ({ name: a.name, url: a.url })),
  embeds: m.embeds.map(e => e.toJSON()),
  reactions: [...m.reactions.cache.values()].map(r => ({ emoji: r.emoji.toString(), count: r.count, me: r.me })),
});

/**
 * Exposes a {@link Client} over the Model Context Protocol.
 */
class MCPServer {
  /**
   * @param {Client} client The logged-in client to expose
   * @param {MCPServerOptions} [options] Server options
   */
  constructor(client, { name = 'discord-selfbot', readOnly = false } = {}) {
    /**
     * The client this server controls
     * @type {Client}
     */
    this.client = client;

    /**
     * The underlying MCP SDK server
     * @type {McpServer}
     */
    this.server = new McpServer({ name, version });

    const fetchChannel = async channelId => {
      const c = await client.channels.fetch(channelId);
      if (!c) throw new Error(`Unknown channel ${channelId}`);
      return c;
    };
    const fetchMessage = async (channelId, messageId) => (await fetchChannel(channelId)).messages.fetch(messageId);
    const tool = (toolName, description, inputSchema, fn, write = false) => {
      if (write && readOnly) return;
      this.server.registerTool(
        toolName,
        { description, inputSchema, annotations: { readOnlyHint: !write } },
        async args => {
          try {
            return text(await fn(args));
          } catch (err) {
            return { isError: true, content: [{ type: 'text', text: `${err.name}: ${err.message}` }] };
          }
        },
      );
    };

    // Read
    tool('get_self', 'Get the logged-in account.', {}, () => ({
      ...user(client.user),
      status: client.user.presence?.status,
    }));

    tool('list_guilds', 'List guilds (servers) the account is in.', {}, () =>
      client.guilds.cache.map(g => ({ id: g.id, name: g.name, memberCount: g.memberCount, ownerId: g.ownerId })),
    );

    tool('get_guild', 'Get details of a guild including roles.', { guild_id: id }, async ({ guild_id }) => {
      const g = await client.guilds.fetch(guild_id);
      return {
        id: g.id,
        name: g.name,
        description: g.description,
        ownerId: g.ownerId,
        memberCount: g.memberCount,
        roles: g.roles.cache.map(r => ({ id: r.id, name: r.name, position: r.position, color: r.hexColor })),
      };
    });

    tool('list_channels', 'List channels in a guild.', { guild_id: id }, async ({ guild_id }) =>
      (await client.guilds.fetch(guild_id)).channels.cache.map(channel),
    );

    tool('list_dms', 'List open DM and group DM channels.', {}, () =>
      client.channels.cache.filter(c => c.type === 'DM' || c.type === 'GROUP_DM').map(channel),
    );

    tool('get_channel', 'Get a channel by ID.', { channel_id: id }, async ({ channel_id }) =>
      channel(await fetchChannel(channel_id)),
    );

    tool(
      'get_messages',
      'Fetch messages from a channel (newest first). Use before/after/around to paginate.',
      {
        channel_id: id,
        limit: z.int().min(1).max(100).optional(),
        before: id.optional(),
        after: id.optional(),
        around: id.optional(),
      },
      async ({ channel_id, limit = 50, before, after, around }) =>
        (await fetchChannel(channel_id)).messages.fetch({ limit, before, after, around }).then(c => c.map(message)),
    );

    tool('get_message', 'Fetch a single message.', { channel_id: id, message_id: id }, async a =>
      message(await fetchMessage(a.channel_id, a.message_id)),
    );

    tool('get_user', 'Fetch a user by ID.', { user_id: id }, async ({ user_id }) =>
      user(await client.users.fetch(user_id)),
    );

    tool('get_member', 'Fetch a guild member.', { guild_id: id, user_id: id }, async ({ guild_id, user_id }) => {
      const m = await (await client.guilds.fetch(guild_id)).members.fetch(user_id);
      return {
        ...user(m.user),
        nickname: m.nickname,
        joinedAt: m.joinedAt?.toISOString(),
        roles: [...m.roles.cache.keys()],
      };
    });

    tool('list_relationships', 'List friends, blocked users and pending requests.', {}, () =>
      client.relationships.toJSON(),
    );

    tool(
      'get_mentions',
      'Check pings, newest first: direct @user mentions (incl. reply pings), @role mentions for roles you have, ' +
        '@everyone/@here, and DMs from others. Use `after` to only get items since your last check.',
      {
        types: z.array(z.enum(['user', 'role', 'everyone', 'dm'])).optional(),
        limit: z.int().min(1).max(100).optional(),
        guild_id: id.optional(),
        after: z.string().optional().describe('Message ID or ISO date; only return newer items'),
      },
      async ({ types = ['user', 'role', 'everyone', 'dm'], limit = 25, guild_id, after }) => {
        const min = after && (/^\d+$/.test(after) ? after : SnowflakeUtil.generate(new Date(after)));
        const newer = msgId => !min || BigInt(msgId) > BigInt(min);
        const out = [];

        if (types.some(t => t !== 'dm')) {
          const raw = await client.api.users('@me').mentions.get({
            query: { limit, roles: types.includes('role'), everyone: types.includes('everyone'), guild_id },
          });
          for (const m of raw) {
            const type = m.mentions.some(u => u.id === client.user.id)
              ? 'user'
              : m.mention_everyone
              ? 'everyone'
              : m.mention_roles.length
              ? 'role'
              : null;
            if (!types.includes(type) || !newer(m.id)) continue;
            const guild = client.guilds.cache.get(m.guild_id);
            out.push({
              type,
              id: m.id,
              guildId: m.guild_id,
              guildName: guild?.name,
              channelId: m.channel_id,
              channelName: client.channels.cache.get(m.channel_id)?.name,
              author: user(m.author),
              content: m.content,
              createdAt: m.timestamp,
              roles: m.mention_roles.map(r => ({ id: r, name: guild?.roles.cache.get(r)?.name })),
            });
          }
        }

        if (types.includes('dm')) {
          const dms = client.channels.cache
            .filter(c => (c.type === 'DM' || c.type === 'GROUP_DM') && c.lastMessageId && newer(c.lastMessageId))
            .sort(
              (a, b) =>
                b.lastMessageId.length - a.lastMessageId.length || b.lastMessageId.localeCompare(a.lastMessageId),
            )
            .first(10);
          for (const c of dms) {
            for (const m of (await c.messages.fetch({ limit: 10, after: min || undefined })).values()) {
              if (m.author.id !== client.user.id) out.push({ type: 'dm', ...message(m), channelName: c.name ?? null });
            }
          }
        }

        return out.sort((a, b) => b.id.length - a.id.length || b.id.localeCompare(a.id)).slice(0, limit);
      },
    );

    // Write
    tool(
      'send_message',
      'Send a message to a channel, optionally replying to a message and attaching files by URL.',
      {
        channel_id: id,
        content: z.string().max(4000),
        reply_to: id.optional(),
        files: z.array(z.string().url()).optional(),
      },
      async ({ channel_id, content, reply_to, files }) =>
        message(
          await (
            await fetchChannel(channel_id)
          ).send({
            content,
            files,
            reply: reply_to ? { messageReference: reply_to } : undefined,
          }),
        ),
      true,
    );

    tool(
      'send_dm',
      'Send a direct message to a user.',
      { user_id: id, content: z.string().max(4000) },
      async ({ user_id, content }) => message(await (await client.users.fetch(user_id)).send(content)),
      true,
    );

    tool(
      'edit_message',
      'Edit one of your own messages.',
      { channel_id: id, message_id: id, content: z.string().max(4000) },
      async a => message(await (await fetchMessage(a.channel_id, a.message_id)).edit(a.content)),
      true,
    );

    tool(
      'delete_message',
      'Delete a message (your own, or any if you have Manage Messages).',
      { channel_id: id, message_id: id },
      async a => {
        await (await fetchMessage(a.channel_id, a.message_id)).delete();
        return { deleted: a.message_id };
      },
      true,
    );

    tool(
      'react',
      'Add (or remove) a reaction. emoji is a unicode emoji or name:id for custom emojis.',
      { channel_id: id, message_id: id, emoji: z.string(), remove: z.boolean().default(false) },
      async a => {
        const m = await fetchMessage(a.channel_id, a.message_id);
        if (a.remove) await m.reactions.resolve(a.emoji)?.users.remove(client.user.id);
        else await m.react(a.emoji);
        return { ok: true };
      },
      true,
    );

    tool(
      'set_status',
      'Set presence status and optional custom status text.',
      { status: z.enum(['online', 'idle', 'dnd', 'invisible']), custom_text: z.string().max(128).optional() },
      ({ status, custom_text }) => {
        client.user.setPresence({
          status,
          activities: custom_text ? [{ type: 'CUSTOM', name: 'Custom Status', state: custom_text }] : [],
        });
        return { ok: true };
      },
      true,
    );

    tool(
      'accept_invite',
      'Join a guild or group DM via invite code or URL.',
      { invite: z.string() },
      async ({ invite }) => {
        const res = await client.acceptInvite(invite);
        return { id: res.id, name: res.name };
      },
      true,
    );

    // Full access
    tool(
      'api_request',
      'Make a raw authenticated request to the Discord REST API (v9/v10 per client options). ' +
        'path is relative, e.g. "/users/@me/guilds". Use for anything the other tools do not cover.',
      {
        method: z.enum(['get', 'post', 'patch', 'put', 'delete']),
        path: z.string().startsWith('/'),
        body: z.record(z.string(), z.any()).optional(),
        query: z.record(z.string(), z.any()).optional(),
        reason: z.string().optional(),
      },
      ({ method, path, body, query, reason }) =>
        client.rest.request(method, path, { data: body, query, reason, route: path, versioned: client.rest.versioned }),
      true,
    );
  }

  /**
   * Connects the server to a transport. Defaults to stdio.
   * @param {Transport} [transport] MCP transport
   * @returns {Promise<MCPServer>}
   */
  async start(transport = new StdioServerTransport()) {
    await this.server.connect(transport);
    return this;
  }
}

module.exports = MCPServer;

/**
 * @typedef {Object} MCPServerOptions
 * @property {string} [name='discord-selfbot'] Server name reported to MCP clients
 * @property {boolean} [readOnly=false] Only register read tools
 */
