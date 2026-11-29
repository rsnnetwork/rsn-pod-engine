-- Shradha, 29 Nov 2026: "Pin the chat option."
--
-- A member pins up to 3 chats (one-to-one conversations and group chats together; chat-pin.service.ts holds the cap
-- under a lock per member) to the top of their Messages. A pin is private to the person who made it, so it lives on
-- their own side of the chat, as a conversation's per-side soft delete does:
--
-- 1. dm_conversations.user_a_pinned_at / user_b_pinned_at: when user_a (or user_b) pinned the conversation, NULL when
--    they have not. Deleting the conversation from one's own view clears one's own pin.
-- 2. dm_group_members.pinned_at: when this member pinned the group chat. Leaving or being removed deletes the row, and
--    the pin with it.
--
-- Unrelated to the wall posts' pinned_at (migrations 077 and 115). Additive and safe to run twice. No BEGIN/COMMIT:
-- the runner wraps this file in its own transaction.

ALTER TABLE dm_conversations ADD COLUMN IF NOT EXISTS user_a_pinned_at TIMESTAMPTZ NULL;
ALTER TABLE dm_conversations ADD COLUMN IF NOT EXISTS user_b_pinned_at TIMESTAMPTZ NULL;
ALTER TABLE dm_group_members ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ NULL;

-- The cap counts a member's pins on every pin; only pinned rows are indexed, so the indexes stay tiny.
CREATE INDEX IF NOT EXISTS idx_dm_conv_user_a_pinned ON dm_conversations (user_a_id) WHERE user_a_pinned_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dm_conv_user_b_pinned ON dm_conversations (user_b_id) WHERE user_b_pinned_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dm_group_members_pinned ON dm_group_members (user_id) WHERE pinned_at IS NOT NULL;
