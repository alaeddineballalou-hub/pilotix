// Step 161 took Meta's « You are responding to a user comment… » lines out of the chats, but in some chats the line
// stayed as the chat's last message in the inbox list (its time in the chat was a few milliseconds later than the
// line's own: 10 chats at Baby Joy, seen on 12 Dec 2026 after the deploy). Here each chat whose last message shown
// is still that line gets its real last message back, by the line's own words, not by its time. Nothing else changes.
// Safe on any server: a server without such chats changes nothing.
export default `
UPDATE conversations c
   SET last_message_at = COALESCE((SELECT y.created_at FROM conv_messages y
                                    WHERE y.conversation_id = c.id AND y.role IN ('customer', 'agent', 'staff')
                                    ORDER BY y.created_at DESC, y.id DESC LIMIT 1), c.last_message_at),
       last_preview = COALESCE((SELECT left(y.body, 140) FROM conv_messages y
                                 WHERE y.conversation_id = c.id AND y.role IN ('customer', 'agent', 'staff')
                                 ORDER BY y.created_at DESC, y.id DESC LIMIT 1), c.last_preview)
 WHERE c.last_preview ILIKE 'You are responding to a user comment%'
    OR c.last_preview ILIKE 'Vous répondez à un commentaire%'
    OR (c.last_preview LIKE '%comment_id=%' AND (c.last_preview ILIKE '%commentaire d_un utilisateur%' OR c.last_preview LIKE '%تعليق%'));
`;
