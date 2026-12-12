// Meta's own line on a chat opened from a comment (the owner, 12 Dec 2026, « fix all 11 » of the report « Dellal: how
// she talks », its 11th point): « You are responding to a user comment to a post on your Page. View comment.
// (…comment_id=…) » came in as a reply of the team (« Envoyé depuis Facebook · réponse automatique »). It is not one:
// Pilotix no longer takes it (chatstyle › isMetaCommentNote), and the ones already in the chats leave here, each chat
// getting its own last message back when that line was its last. Nothing else is touched (not the chat's mode).
// Safe on any server: a server without these lines changes nothing.
export default `
UPDATE conversations c
   SET last_message_at = l.created_at, last_preview = left(l.body, 140)
  FROM (SELECT m.conversation_id AS id, max(m.created_at) AS at
          FROM conv_messages m
         WHERE m.role = 'staff' AND m.meta->'outside' IS NOT NULL AND m.body ~ 'comment_id=[0-9]+'
           AND (m.body ILIKE '%responding to a user comment%' OR m.body ILIKE '%commentaire d_un utilisateur%' OR m.body ILIKE '%répondez à un commentaire%' OR m.body LIKE '%تعليق%')
         GROUP BY m.conversation_id) h,
       LATERAL (SELECT y.created_at, y.body FROM conv_messages y
                 WHERE y.conversation_id = h.id AND y.role IN ('customer', 'agent', 'staff')
                   AND NOT (y.role = 'staff' AND y.meta->'outside' IS NOT NULL AND y.body ~ 'comment_id=[0-9]+'
                            AND (y.body ILIKE '%responding to a user comment%' OR y.body ILIKE '%commentaire d_un utilisateur%' OR y.body ILIKE '%répondez à un commentaire%' OR y.body LIKE '%تعليق%'))
                 ORDER BY y.created_at DESC, y.id DESC LIMIT 1) l
 WHERE c.id = h.id AND c.last_message_at <= h.at;

DELETE FROM conv_messages m
 WHERE m.role = 'staff' AND m.meta->'outside' IS NOT NULL AND m.body ~ 'comment_id=[0-9]+'
   AND (m.body ILIKE '%responding to a user comment%' OR m.body ILIKE '%commentaire d_un utilisateur%' OR m.body ILIKE '%répondez à un commentaire%' OR m.body LIKE '%تعليق%');
`;
