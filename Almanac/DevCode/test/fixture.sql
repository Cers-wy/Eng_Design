PRAGMA application_id=1095519553;
PRAGMA user_version=1;
BEGIN TRANSACTION;
CREATE TABLE business_numbers(
   prefix TEXT NOT NULL, entity TEXT NOT NULL, code TEXT NOT NULL UNIQUE,
   legacy TEXT, PRIMARY KEY(prefix,entity));
INSERT INTO "business_numbers" VALUES('ZD','doing','ZD2026120001','doing');
INSERT INTO "business_numbers" VALUES('ZD','done','ZD2026120002','done');
INSERT INTO "business_numbers" VALUES('ZD','feature','ZD2026120003','feature');
INSERT INTO "business_numbers" VALUES('ZD','life','ZD2026120004','life');
INSERT INTO "business_numbers" VALUES('ZD','paused','ZD2026120005','paused');
INSERT INTO "business_numbers" VALUES('ZD','todo','ZD2026120006','todo');
INSERT INTO "business_numbers" VALUES('ZD','week','ZD2026120007','week');
INSERT INTO "business_numbers" VALUES('ZD','work','ZD2026120008','work');
INSERT INTO "business_numbers" VALUES('GJ','json','GJ2026120001',NULL);
INSERT INTO "business_numbers" VALUES('PR','p','PR2026120001','p');
INSERT INTO "business_numbers" VALUES('PR','q','PR2026120002','q');
INSERT INTO "business_numbers" VALUES('PR','private','PR2026120003','private');
INSERT INTO "business_numbers" VALUES('IT','["p","V1"]','IT2026120001',NULL);
INSERT INTO "business_numbers" VALUES('IT','["q","V2"]','IT2026120002',NULL);
CREATE TABLE document_assets (
            document TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            name TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(document,name)
        );
CREATE TABLE document_groups (
            document TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
            project TEXT NOT NULL, iteration TEXT
        );
CREATE TABLE document_prototype_files (
            document TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            path TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(document,path)
        );
CREATE TABLE documents (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, markdown TEXT NOT NULL,
            prototype TEXT, updated_at INTEGER NOT NULL DEFAULT (unixepoch())
        );
CREATE TABLE files (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
        name TEXT NOT NULL, original INTEGER NOT NULL DEFAULT 0, data BLOB NOT NULL
    );
CREATE TABLE meeting_notes(document TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE);
CREATE TABLE preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO "preferences" VALUES('projectIterationPlans','[{"project":"p","version":"V1"},{"project":"q","version":"V2"}]');
CREATE TABLE project_folders(project TEXT PRIMARY KEY,folder TEXT NOT NULL UNIQUE COLLATE NOCASE);
CREATE TABLE prototype_files (
            prototype TEXT NOT NULL REFERENCES prototypes(id) ON DELETE CASCADE,
            path TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(prototype,path)
        );
CREATE TABLE prototypes (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, entry TEXT NOT NULL, project TEXT, iteration TEXT,
            updated_at INTEGER NOT NULL DEFAULT (unixepoch()), thumbnail BLOB
        );
CREATE TABLE records (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('task','requirement','invoice','project','status','category')),
        payload TEXT NOT NULL, source TEXT REFERENCES records(id) ON DELETE CASCADE
    );
INSERT INTO "records" VALUES('todo','status','{"enabled":true,"note":"","title":"待办","code":"ZD2026120006"}',NULL);
INSERT INTO "records" VALUES('doing','status','{"enabled":true,"note":"","title":"进行中","code":"ZD2026120001"}',NULL);
INSERT INTO "records" VALUES('week','status','{"enabled":true,"note":"","title":"本周","code":"ZD2026120007"}',NULL);
INSERT INTO "records" VALUES('done','status','{"enabled":true,"note":"","title":"已完成","code":"ZD2026120002"}',NULL);
INSERT INTO "records" VALUES('paused','status','{"enabled":true,"note":"","title":"暂停","code":"ZD2026120005"}',NULL);
INSERT INTO "records" VALUES('work','category','{"enabled":true,"note":"","title":"工作","code":"ZD2026120008"}',NULL);
INSERT INTO "records" VALUES('life','category','{"enabled":true,"note":"","title":"生活","code":"ZD2026120004"}',NULL);
INSERT INTO "records" VALUES('feature','category','{"enabled":true,"note":"","title":"需求","code":"ZD2026120003"}',NULL);
INSERT INTO "records" VALUES('p','project','{"title":"p","code":"PR2026120001"}',NULL);
INSERT INTO "records" VALUES('q','project','{"title":"q","code":"PR2026120002"}',NULL);
INSERT INTO "records" VALUES('private','project','{"title":"private","code":"PR2026120003"}',NULL);
CREATE INDEX source_idx ON records(source);
CREATE INDEX records_kind_idx ON records(kind);
CREATE INDEX owner_idx ON files(owner);
CREATE UNIQUE INDEX invoice_original ON files(owner) WHERE original = 1;
CREATE INDEX documents_updated_idx ON documents(updated_at);
CREATE INDEX prototypes_updated_idx ON prototypes(updated_at);
CREATE INDEX number_entity ON business_numbers(entity);
COMMIT;