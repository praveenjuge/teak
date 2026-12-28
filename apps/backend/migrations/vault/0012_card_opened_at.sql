ALTER TABLE `cards` ADD `opened_at` integer;
--> statement-breakpoint
-- Keyword search reads highlights: each highlighted card's search text gains
-- its highlights' quotes and notes, in the order `highlightSearchText`
-- (packages/shared/search/searchText.ts) writes them. The FTS update trigger
-- reindexes each row.
UPDATE `card_search_documents`
SET `searchable_text` = (
	SELECT CASE WHEN `card_search_documents`.`searchable_text` = '' THEN h.text
		ELSE `card_search_documents`.`searchable_text` || char(10) || h.text END
	FROM (
		SELECT group_concat(piece, char(10)) AS text FROM (
			SELECT `quote` || CASE WHEN trim(coalesce(`note`, '')) = '' THEN '' ELSE char(10) || `note` END AS piece
			FROM `highlights`
			WHERE `highlights`.`card_id` = `card_search_documents`.`card_id` AND trim(`quote`) <> ''
			ORDER BY `created_at`, `creation_time`
		)
	) AS h
)
WHERE EXISTS (
	SELECT 1 FROM `highlights`
	WHERE `highlights`.`card_id` = `card_search_documents`.`card_id` AND trim(`quote`) <> ''
);
