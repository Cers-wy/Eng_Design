use crate::store::{Save, Store};
use serde_json::{json, Value};

fn create(store: &mut Store, kind: &str, fields: Value) -> String {
    store
        .save(Save {
            kind: kind.into(),
            id: None,
            fields,
            added_files: vec![],
            removed_files: vec![],
        })
        .unwrap()
}

#[test]
fn requirement_conversion_is_idempotent_and_cascades_with_files() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("test.sqlite")).unwrap();
    let project = create(&mut store, "project", json!({"title":"示例项目"}));
    let original = tmp.path().join("notes.txt");
    std::fs::write(&original, b"sample attachment").unwrap();
    let requirement = store.save(Save {
        id: None, kind: "requirement".into(), added_files: vec![original], removed_files: vec![],
        fields: json!({"title":"示例需求","project":project,"version":"v1","status":"develop","description":"<b>文本</b>","dependencies":[]}),
    }).unwrap();
    let task = store.convert(&requirement).unwrap();
    assert_eq!(store.convert(&requirement).unwrap(), task);
    let state = store.snapshot().unwrap();
    let records = state["records"].as_array().unwrap();
    let created = records.iter().find(|record| record["id"] == task).unwrap();
    assert_eq!(created["source"], requirement);
    assert!(created["fields"]["version"].is_null());
    assert_eq!(created["fields"]["description"], "<b>文本</b>");
    assert_eq!(created["files"][0]["name"], "notes.txt");
    store.remove(vec![requirement]).unwrap();
    assert!(!store.snapshot().unwrap()["records"]
        .as_array()
        .unwrap()
        .iter()
        .any(|record| record["id"] == task));
    assert_eq!(
        store
            .db
            .query_row("SELECT count(*) FROM files", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn rejects_cycle_and_batch_import_rolls_back_on_bad_input() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("test.sqlite")).unwrap();
    let project = create(&mut store, "project", json!({"title":"示例项目"}));
    let a = create(
        &mut store,
        "requirement",
        json!({"title":"A","project":project}),
    );
    let b = create(
        &mut store,
        "requirement",
        json!({"title":"B","project":project,"dependencies":[a]}),
    );
    let cycle = store.save(Save {
        id: Some(a),
        kind: "requirement".into(),
        added_files: vec![],
        removed_files: vec![],
        fields: json!({"title":"A","project":project,"dependencies":[b]}),
    });
    assert!(cycle.unwrap_err().contains("环形依赖"));
    let valid = tmp.path().join("test.pdf");
    let missing = tmp.path().join("missing.pdf");
    std::fs::write(&valid, b"%PDF-1.7\n synthetic").unwrap();
    assert!(store.import_invoices(vec![valid.clone(), missing]).is_err());
    assert!(store.snapshot().unwrap()["records"]
        .as_array()
        .unwrap()
        .iter()
        .all(|record| record["kind"] != "invoice"));
    assert_eq!(store.import_invoices(vec![valid]).unwrap().len(), 1);
}

#[test]
fn gantt_moves_follow_dependencies_atomically_for_tasks_and_requirements() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("test.sqlite")).unwrap();
    let project = create(&mut store, "project", json!({"title":"示例项目"}));
    for kind in ["task", "requirement"] {
        let lead = create(
            &mut store,
            kind,
            json!({
                "title":"A","project":project,"start":"2026-11-27","end":"2026-11-28"
            }),
        );
        let other = create(
            &mut store,
            kind,
            json!({
                "title":"B","project":project,"start":"2026-12-01","end":"2026-12-03"
            }),
        );
        let next = create(
            &mut store,
            kind,
            json!({
                "title":"C","project":project,"start":"2026-12-05","end":"2026-12-06","dependencies":[lead,other]
            }),
        );
        let last = create(
            &mut store,
            kind,
            json!({
                "title":"D","project":project,"end":"2026-12-07","dependencies":[next]
            }),
        );
        let fields = |store: &Store, id: &str| {
            store.snapshot().unwrap()["records"]
                .as_array()
                .unwrap()
                .iter()
                .find(|record| record["id"] == id)
                .unwrap()["fields"]
                .clone()
        };
        assert_eq!(store.move_schedule(&next, -20).unwrap(), 1);
        assert_eq!(fields(&store, &next)["start"], "2026-12-04");
        assert_eq!(fields(&store, &next)["end"], "2026-12-05");
        assert_eq!(fields(&store, &last)["end"], "2026-12-07");
        assert_eq!(store.move_schedule(&lead, 7).unwrap(), 3);
        assert_eq!(fields(&store, &lead)["start"], "2026-12-04");
        assert_eq!(fields(&store, &next)["start"], "2026-12-06");
        assert_eq!(fields(&store, &next)["end"], "2026-12-07");
        assert_eq!(fields(&store, &last)["end"], "2026-12-08");
        assert!(fields(&store, &last)["start"].is_null());
        assert_eq!(fields(&store, &other)["end"], "2026-12-03");
        let before = store.snapshot().unwrap();
        let overflow = chrono::NaiveDate::from_ymd_opt(9999, 12, 30).unwrap()
            - chrono::NaiveDate::from_ymd_opt(2026, 12, 4).unwrap();
        assert!(store
            .move_schedule(&lead, overflow.num_days() as i32)
            .is_err());
        assert_eq!(store.snapshot().unwrap(), before);
        store.remove(vec![lead]).unwrap();
        assert_eq!(fields(&store, &next)["dependencies"], json!([other]));
    }
}

#[test]
fn recognition_keeps_concurrently_edited_fields() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("test.sqlite")).unwrap();
    let path = tmp.path().join("票据.pdf");
    std::fs::write(&path, b"%PDF-1.7\n synthetic").unwrap();
    let id = store.import_invoices(vec![path]).unwrap().remove(0);
    store
        .save(Save {
            id: Some(id.clone()),
            kind: "invoice".into(),
            fields: json!({"title":"票据","cents":1252}),
            added_files: vec![],
            removed_files: vec![],
        })
        .unwrap();
    store
        .recognize(
            &id,
            json!({"title":"票据"}),
            json!({"title":"电子发票","cents":1952,"number":"12345678","ocr":"已识别"}),
        )
        .unwrap();
    let snapshot = store.snapshot().unwrap();
    let record = snapshot["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|record| record["id"] == id)
        .unwrap();
    assert_eq!(record["fields"]["cents"], 1252);
    assert_eq!(record["fields"]["number"], "12345678");
}

#[test]
fn setting_successors_updates_the_same_graph_and_rejects_cycles_atomically() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("test.sqlite")).unwrap();
    let project = create(&mut store, "project", json!({"title":"示例项目"}));
    let a = create(
        &mut store,
        "requirement",
        json!({"title":"A","project":project}),
    );
    let b = create(
        &mut store,
        "requirement",
        json!({"title":"B","project":project}),
    );
    let revise = |dependencies: Vec<String>| Save {
        id: Some(a.clone()),
        kind: "requirement".into(),
        fields: json!({"title":"A","project":project,"dependencies":dependencies,"successors":[b]}),
        added_files: vec![],
        removed_files: vec![],
    };
    assert!(store
        .save(revise(vec![b.clone()]))
        .unwrap_err()
        .contains("环形依赖"));
    store.save(revise(vec![])).unwrap();
    let state = store.snapshot().unwrap();
    let node = state["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == b)
        .unwrap();
    assert_eq!(node["fields"]["dependencies"], json!([a]));
    assert!(node["fields"]["successors"].is_null());
}

#[test]
fn backup_restore_preserves_preferences_and_basic_configuration() {
    let temp = tempfile::tempdir().unwrap();
    let database = temp.path().join("almanac.sqlite");
    let mut store = Store::open(database.clone()).unwrap();
    let project = create(
        &mut store,
        "project",
        json!({"title":"测试项目","note":"保留备注"}),
    );
    let status = create(
        &mut store,
        "status",
        json!({"title":"已暂停","enabled":false}),
    );
    let category = create(&mut store, "category", json!({"title":"外部协作"}));
    store.set_preference("mode", json!("light")).unwrap();
    store.set_preference("density", json!("compact")).unwrap();
    store
        .db
        .backup(rusqlite::MAIN_DB, temp.path().join("backup.sqlite"), None)
        .unwrap();

    store.set_preference("mode", json!("dark")).unwrap();
    store
        .remove(vec![project.clone(), status.clone(), category.clone()])
        .unwrap();
    crate::store::restore_snapshot(&mut store, &temp.path().join("backup.sqlite")).unwrap();
    drop(store);

    let reopened = Store::open(database).unwrap();
    assert_eq!(reopened.preference("mode").unwrap(), Some(json!("light")));
    assert_eq!(
        reopened.preference("density").unwrap(),
        Some(json!("compact"))
    );

    let snapshot = reopened.snapshot().unwrap();
    let records = snapshot["records"].as_array().unwrap();
    assert!(records
        .iter()
        .any(|item| item["id"] == project && item["fields"]["note"] == "保留备注"));
    assert!(records
        .iter()
        .any(|item| item["id"] == status && item["fields"]["enabled"] == false));
    assert!(records
        .iter()
        .any(|item| item["id"] == category && item["fields"]["title"] == "外部协作"));

    let before_restore = Store::open(temp.path().join("before-restore.sqlite")).unwrap();
    assert_eq!(
        before_restore.preference("mode").unwrap(),
        Some(json!("dark"))
    );
}

#[test]
fn recognition_clears_a_duplicated_seller_tax_only_if_buyer_tax_has_not_changed() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("test.sqlite")).unwrap();
    let corrected = json!({"buyer":"示例","buyerTax":"","buyerNameVerified":true,"clearBuyerTax":true,"ocr":"待核对"});
    let before = json!({"title":"原始票据","buyer":"示例销","buyerTax":"914400000000000002","sellerTax":"914400000000000002"});
    for changed in [false, true] {
        let mut fields = before.clone();
        if changed {
            fields["buyerTax"] = json!("913100000000000001");
        }
        let path = tmp.path().join(if changed { "edited.pdf" } else { "duplicate.pdf" });
        std::fs::write(&path, b"%PDF-1.7\n synthetic").unwrap();
        let id = store.import_invoices(vec![path]).unwrap().remove(0);
        store
            .save(Save {
                id: Some(id.clone()),
                kind: "invoice".into(),
                fields,
                added_files: vec![],
                removed_files: vec![],
            })
            .unwrap();
        store.recognize(&id, before.clone(), corrected.clone()).unwrap();
        let snapshot = store.snapshot().unwrap();
        let record = snapshot["records"].as_array().unwrap().iter()
            .find(|record| record["id"] == id).unwrap();
        assert_eq!(record["fields"]["buyer"], "示例");
        assert_eq!(record["fields"]["buyerTax"], if changed { "913100000000000001" } else { "" });
        assert_eq!(record["fields"]["sellerTax"], "914400000000000002");
    }
}
