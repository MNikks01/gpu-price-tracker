-- Responses stored before secrets were omitted from idempotent replays still hold webhook signing secrets; remove them.
UPDATE idempotency_keys SET response = response - 'signingSecret' WHERE response ? 'signingSecret';
