// Business numbers are permanent reservations. Foreign keys always use the original IDs.
use crate::{error, Result};
use rusqlite::Connection;

pub fn install(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(error)?;
    tx.execute_batch(r#"
 CREATE TABLE IF NOT EXISTS business_numbers(
   prefix TEXT NOT NULL, entity TEXT NOT NULL, code TEXT NOT NULL UNIQUE,
   legacy TEXT, PRIMARY KEY(prefix,entity));
 CREATE INDEX IF NOT EXISTS number_entity ON business_numbers(entity);
 CREATE TEMP VIEW IF NOT EXISTS number_requests AS SELECT prefix,entity,legacy FROM business_numbers WHERE 0;
 CREATE TEMP TRIGGER IF NOT EXISTS reserve INSTEAD OF INSERT ON number_requests
 WHEN NOT EXISTS(SELECT 1 FROM business_numbers WHERE prefix=new.prefix AND entity=new.entity)
 BEGIN
 INSERT INTO business_numbers(prefix,entity,legacy,code)
 SELECT new.prefix,new.entity,new.legacy,base ||
 CASE WHEN last>=9999 THEN raise(ABORT,'该模块当月编号已达 9999，请检查数据容量') ELSE printf('%04d',last+1) END
 FROM (SELECT base,coalesce(cast(substr((SELECT max(code) FROM business_numbers WHERE code BETWEEN base||'0000' AND base||'9999'),9) AS INTEGER),0) last
 FROM (SELECT new.prefix||strftime('%Y%m','now','localtime') base));
 END;
 CREATE TEMP VIEW IF NOT EXISTS record_numbers AS
 SELECT CASE kind WHEN 'task' THEN 'TA' WHEN 'requirement' THEN 'RE' WHEN 'invoice' THEN 'IN' WHEN 'project' THEN 'PR' ELSE 'ZD' END prefix,
 id entity,coalesce(json_extract(payload,'$.code'),substr(id,1,8)) legacy FROM records;
 CREATE TEMP VIEW IF NOT EXISTS iteration_numbers AS
 SELECT json_array(coalesce(json_extract(payload,'$.project'),''),json_extract(payload,'$.version')) entity FROM records
 WHERE kind='requirement' AND coalesce(json_extract(payload,'$.version'),'')<>''
 UNION SELECT json_array(coalesce(j.value->>'project',''),j.value->>'version')
 FROM preferences p,json_each(p.value) j WHERE p.key='projectIterationPlans' AND j.type='object' AND coalesce(j.value->>'version','')<>'';
 INSERT INTO number_requests SELECT * FROM record_numbers ORDER BY entity;
 INSERT INTO number_requests SELECT 'IT',entity,NULL FROM iteration_numbers ORDER BY entity;
 INSERT INTO number_requests SELECT CASE WHEN document IS NULL THEN 'DO' ELSE 'ME' END,id,NULL FROM documents LEFT JOIN meeting_notes ON document=id ORDER BY id;
 INSERT INTO number_requests SELECT 'YX',id,NULL FROM prototypes ORDER BY id;
 INSERT INTO number_requests VALUES('GJ','json',NULL);
 UPDATE records SET payload=json_set(payload,'$.code',b.code)
 FROM business_numbers b WHERE b.entity=records.id AND b.prefix IN ('TA','RE','IN','PR','ZD')
 AND json_extract(payload,'$.code') IS NOT b.code;
 CREATE TEMP TRIGGER IF NOT EXISTS number_record AFTER INSERT ON records BEGIN
 INSERT INTO number_requests SELECT * FROM record_numbers WHERE entity=new.id;
 UPDATE records SET payload=json_set(payload,'$.code',(SELECT code FROM business_numbers WHERE entity=new.id AND prefix IN ('TA','RE','IN','PR','ZD'))) WHERE id=new.id; END;
 CREATE TEMP TRIGGER IF NOT EXISTS number_prototype AFTER INSERT ON prototypes BEGIN
 INSERT INTO number_requests VALUES('YX',new.id,NULL); END;
 CREATE TEMP TRIGGER IF NOT EXISTS number_doc AFTER INSERT ON documents BEGIN
 INSERT INTO number_requests VALUES('DO',new.id,NULL); END;
 CREATE TEMP TRIGGER IF NOT EXISTS number_meeting AFTER INSERT ON meeting_notes BEGIN
 INSERT INTO number_requests VALUES('ME',new.document,NULL); END;
 CREATE TEMP TRIGGER IF NOT EXISTS number_prd AFTER DELETE ON meeting_notes BEGIN
 INSERT INTO number_requests VALUES('DO',old.document,NULL); END;
 "#).map_err(error)?;
    for op in ["INSERT", "UPDATE"] {
        tx.execute_batch(&format!(r#"
 CREATE TEMP TRIGGER IF NOT EXISTS number_plan_{op} AFTER {op} ON preferences WHEN new.key='projectIterationPlans' BEGIN
 INSERT INTO number_requests SELECT 'IT',entity,NULL FROM iteration_numbers; END;
 CREATE TEMP TRIGGER IF NOT EXISTS number_member_{op} AFTER {op} ON records WHEN new.kind='requirement' AND coalesce(new.payload->>'version','')<>'' BEGIN
 INSERT INTO number_requests VALUES('IT',json_array(coalesce(new.payload->>'project',''),new.payload->>'version'),NULL); END;
 "#)).map_err(error)?;
    }
    tx.commit().map_err(error)
}

#[cfg(test)]
mod tests {
    use crate::Store;
    #[test]
    fn reservations_survive_delete_reopen_and_limit() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("test.sqlite");
        let store = Store::open(path.clone()).unwrap();
        store.db.execute_batch(r#"INSERT INTO records VALUES('x','requirement','{"version":"V1","project":"p"}',NULL);
  INSERT INTO records VALUES('a','task','{"title":"任务"}','x');
  DELETE FROM records WHERE id='a';
  INSERT INTO records VALUES('b','task','{"title":"任务"}','x');
  INSERT INTO preferences VALUES('projectIterationPlans','[{"project":"p","version":"V1"},{"project":"p","version":"V2"}]');
  INSERT INTO records VALUES('f','invoice','{"number":"000123"}',NULL);"#).unwrap();
        let code = store.workspace_record("b").unwrap()["fields"]["code"].clone();
        assert!(
            code.as_str().unwrap().starts_with("TA") && code.as_str().unwrap().ends_with("0002")
        );
        drop(store);
        let store = Store::open(path).unwrap();
        assert_eq!(store.workspace_record("b").unwrap()["fields"]["code"], code);
        assert_eq!(store.workspace_record("b").unwrap()["source"], "x");
        assert_eq!(
            store.workspace_record("f").unwrap()["fields"]["number"],
            "000123"
        );
        assert_eq!(
            store
                .db
                .query_row(
                    "SELECT count(*) FROM business_numbers WHERE prefix='IT'",
                    [],
                    |r| r.get::<_, u32>(0)
                )
                .unwrap(),
            2
        );
        store.db.execute_batch("INSERT INTO business_numbers VALUES('TA','last','TA'||strftime('%Y%m','now','localtime')||'9999',NULL)").unwrap();
        assert!(store
            .db
            .execute_batch("INSERT INTO records VALUES('c','task','{}',NULL)")
            .unwrap_err()
            .to_string()
            .contains("9999"));
        assert!(store.workspace_record("c").is_err());
    }
}
