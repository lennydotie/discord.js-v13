'use strict';

module.exports = (client, { d: data }) => {
  if (data.ack_type || !data.channel_id) return; // Only channel message acks
  client.readStates.set(data.channel_id, { lastMessageId: data.message_id, mentionCount: data.mention_count ?? 0 });
};
