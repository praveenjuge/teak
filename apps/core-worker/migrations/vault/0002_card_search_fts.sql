-- Keyword search: FTS5 indexes over the two tables Convex searches
-- (`cardSearchDocuments` and `cardTextContents`). Each is an external-content
-- index (https://www.sqlite.org/fts5.html#external_content_tables): it keeps
-- only the index, keyed by the content table's `seq`, and triggers keep it in
-- step inside the same write that changes a row. A query joins back to the
-- content table on `seq` for its filters (deleted, archived, type, kind...).
CREATE VIRTUAL TABLE `card_search_fts` USING fts5(
	searchable_text,
	ocr_text,
	content='card_search_documents',
	content_rowid='seq',
	tokenize='unicode61 remove_diacritics 2',
	prefix='2 3'
);
--> statement-breakpoint
CREATE TRIGGER `card_search_documents_fts_insert` AFTER INSERT ON `card_search_documents` BEGIN
	INSERT INTO card_search_fts(rowid, searchable_text, ocr_text) VALUES (new.seq, new.searchable_text, new.ocr_text);
END;
--> statement-breakpoint
CREATE TRIGGER `card_search_documents_fts_delete` AFTER DELETE ON `card_search_documents` BEGIN
	INSERT INTO card_search_fts(card_search_fts, rowid, searchable_text, ocr_text) VALUES ('delete', old.seq, old.searchable_text, old.ocr_text);
END;
--> statement-breakpoint
CREATE TRIGGER `card_search_documents_fts_update` AFTER UPDATE OF searchable_text, ocr_text ON `card_search_documents` BEGIN
	INSERT INTO card_search_fts(card_search_fts, rowid, searchable_text, ocr_text) VALUES ('delete', old.seq, old.searchable_text, old.ocr_text);
	INSERT INTO card_search_fts(rowid, searchable_text, ocr_text) VALUES (new.seq, new.searchable_text, new.ocr_text);
END;
--> statement-breakpoint
CREATE VIRTUAL TABLE `card_text_fts` USING fts5(
	text,
	content='card_text_contents',
	content_rowid='seq',
	tokenize='unicode61 remove_diacritics 2',
	prefix='2 3'
);
--> statement-breakpoint
CREATE TRIGGER `card_text_contents_fts_insert` AFTER INSERT ON `card_text_contents` BEGIN
	INSERT INTO card_text_fts(rowid, text) VALUES (new.seq, new.text);
END;
--> statement-breakpoint
CREATE TRIGGER `card_text_contents_fts_delete` AFTER DELETE ON `card_text_contents` BEGIN
	INSERT INTO card_text_fts(card_text_fts, rowid, text) VALUES ('delete', old.seq, old.text);
END;
--> statement-breakpoint
CREATE TRIGGER `card_text_contents_fts_update` AFTER UPDATE OF text ON `card_text_contents` BEGIN
	INSERT INTO card_text_fts(card_text_fts, rowid, text) VALUES ('delete', old.seq, old.text);
	INSERT INTO card_text_fts(rowid, text) VALUES (new.seq, new.text);
END;
