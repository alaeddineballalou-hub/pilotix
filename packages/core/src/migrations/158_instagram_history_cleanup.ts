// Instagram's old messages put in the wrong chats (the owner, 12 Dec 2026, his choice 2: « fix it, then put it live »).
// On 11 Dec 2026 the old chats were read again from Meta (dellal › historyMessages). For Instagram, Meta answered the
// inbox's newest chats instead of each customer's own, so the messages of a few chats went into 17 other Instagram chats
// at Baby Joy, and Dellal read them (chat 2439). Here, every message brought back that way into an Instagram chat leaves
// (a customer's: meta.history; the shop's: meta.outside.history); a chat whose last message was one of them gets its own
// last message back (its time and its preview); and the Instagram chats are read once more, now only from the chat the
// customer is really in (dellal-server › chatOf). Messenger's old messages were right: nothing changes there.
// Safe on any server: a server that never read the old chats has none of these messages and no « dellal_history » to reset.
export default `
UPDATE conversations c
   SET last_message_at = l.created_at, last_preview = left(l.body, 140)
  FROM (SELECT m.conversation_id AS id, max(m.created_at) AS at
          FROM conv_messages m JOIN conversations x ON x.id = m.conversation_id
         WHERE x.channel = 'instagram'
           AND ((m.role = 'customer' AND m.meta->>'history' = 'true') OR (m.role = 'staff' AND m.meta->'outside'->>'history' = 'true'))
         GROUP BY m.conversation_id) h,
       LATERAL (SELECT y.created_at, y.body FROM conv_messages y
                 WHERE y.conversation_id = h.id AND y.role IN ('customer', 'agent', 'staff')
                   AND NOT ((y.role = 'customer' AND y.meta->>'history' = 'true') OR (y.role = 'staff' AND y.meta->'outside'->>'history' = 'true'))
                 ORDER BY y.created_at DESC, y.id DESC LIMIT 1) l
 WHERE c.id = h.id AND c.last_message_at <= h.at;

DELETE FROM conv_messages m USING conversations c
 WHERE m.conversation_id = c.id AND c.channel = 'instagram'
   AND ((m.role = 'customer' AND m.meta->>'history' = 'true') OR (m.role = 'staff' AND m.meta->'outside'->>'history' = 'true'));

UPDATE settings
   SET value = '{"after":0,"done":false,"chats":0,"added":0,"at":null,"error":null,"failedId":null,"channels":["instagram"]}'::jsonb, updated_at = now()
 WHERE key = 'dellal_history';
`;
