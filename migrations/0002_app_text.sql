-- What the app's code said (preview line, "Order placed") apart from what the model said. The model is never shown it:
-- when it was, it learned to write "Say yes to order" itself instead of calling the tools.
ALTER TABLE messages ADD COLUMN app_text TEXT NOT NULL DEFAULT '';
