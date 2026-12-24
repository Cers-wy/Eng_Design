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
fn moving_a_requirement_between_pool_and_version_preserves_linked_task() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("test.sqlite")).unwrap();
    let project = create(&mut store, "project", json!({"title":"示例项目"}));
    let requirement = create(
        &mut store,
        "requirement",
        json!({
            "title":"端到端需求","project":project,"version":"V1.0","status":"review"
        }),
    );
    let task = store.convert(&requirement).unwrap();
    for version in ["", "V2.0"] {
        store
            .save(Save {
                id: Some(requirement.clone()),
                kind: "requirement".into(),
                fields: json!({
                    "title":"端到端需求","project":project,"version":version,"status":"review"
                }),
                added_files: vec![],
                removed_files: vec![],
            })
            .unwrap();
        let snapshot = store.snapshot().unwrap();
        let records = snapshot["records"].as_array().unwrap();
        let related: Vec<_> = records
            .iter()
            .filter(|row| row["source"] == requirement)
            .collect();
        assert_eq!(related.len(), 1);
        assert_eq!(related[0]["id"], task);
        let saved = records.iter().find(|row| row["id"] == requirement).unwrap();
        assert_eq!(saved["fields"]["version"], version);
        assert_eq!(saved["fields"]["status"], "review");
    }
    assert_eq!(store.convert(&requirement).unwrap(), task);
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
        let path = tmp.path().join(if changed {
            "edited.pdf"
        } else {
            "duplicate.pdf"
        });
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
        store
            .recognize(&id, before.clone(), corrected.clone())
            .unwrap();
        let snapshot = store.snapshot().unwrap();
        let record = snapshot["records"]
            .as_array()
            .unwrap()
            .iter()
            .find(|record| record["id"] == id)
            .unwrap();
        assert_eq!(record["fields"]["buyer"], "示例");
        assert_eq!(
            record["fields"]["buyerTax"],
            if changed { "913100000000000001" } else { "" }
        );
        assert_eq!(record["fields"]["sellerTax"], "914400000000000002");
    }
}

#[test]
fn workspace_snapshot_is_bounded_by_route() {
    let tmp = tempfile::tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("scoped.sqlite")).unwrap();
    let project = create(&mut store, "project", json!({"title":"scope project"}));
    create(&mut store, "task", json!({"title":"scope task"}));
    create(
        &mut store,
        "requirement",
        json!({"title":"scope requirement","project":project}),
    );
    store.db.execute("INSERT INTO records(id,kind,payload) VALUES(?1,'invoice',?2)",
        ["synthetic-invoice", &json!({"title":"hidden invoice details","cents":10100,"direction":"销项","ocr":"已识别"}).to_string()]
    ).unwrap();
    let kinds = |scope| {
        let snap = store.snapshot_scope(scope).unwrap();
        snap["records"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| !matches!(row["kind"].as_str(), Some("status" | "category")))
            .map(|row| row["kind"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    let home = store.snapshot_scope("home").unwrap();
    assert!(kinds("home").is_empty());
    assert_eq!(home["overview"]["recognizedInvoices"], 1);
    assert_eq!(home["overview"]["outInvoiceCents"], 10100);
    assert!(!home.to_string().contains("hidden invoice details"));
    assert_eq!(home["overview"]["recentTasks"].as_array().unwrap().len(), 1);
    assert!(kinds("settings").is_empty());
    assert_eq!(kinds("tasks"), ["task"]);
    assert_eq!(kinds("basic"), ["project"]);
    assert_eq!(kinds("task-calendar"), ["project", "task"]);
    assert_eq!(kinds("invoices"), ["invoice"]);
    assert_eq!(kinds("requirements"), ["project", "requirement"]);
    assert!(store.search_workspace_records("  ").unwrap().is_empty());
    let hits = store.search_workspace_records("invoice details").unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["kind"], "invoice");
    assert!(hits[0]["fields"]["cents"].is_null());
    assert_eq!(kinds("documents"), ["project"]);
    assert!(store.snapshot_scope("all").is_err());

    // Slim description projection & req-pool filtering
    let long_desc = "长描述内容".repeat(60); // 300 chars > 160
    let rich_task = create(
        &mut store,
        "task",
        json!({"title":"rich task","status":"todo","description":long_desc}),
    );
    let assigned_req = create(
        &mut store,
        "requirement",
        json!({"title":"assigned req","project":project,"version":"V1","description":long_desc}),
    );
    for (scope, expected) in [
        ("req-pool", 1), ("req-pool:search", 1),
        ("req-pool-assigned", 1), ("req-pool-assigned:search", 1),
        ("req-pool-all", 2), ("req-pool-all:search", 2),
        ("task-calendar", 1), ("requirements", 2),
    ] {
        let snapshot = store.snapshot_scope(scope).unwrap();
        let requirements: Vec<_> = snapshot["records"].as_array().unwrap().iter()
            .filter(|row| row["kind"] == "requirement").collect();
        assert_eq!(requirements.len(), expected, "{scope}");
        assert_eq!(requirements.iter().any(|row| row["id"] == assigned_req),
            !matches!(scope, "req-pool" | "req-pool:search"), "{scope}");
    }
    let pool_snap = store.snapshot_scope("req-pool").unwrap();
    assert!(pool_snap["records"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["id"] != assigned_req));
    for scope in ["req-pool-assigned:search", "req-pool-all:search"] {
        let snap = store.snapshot_scope(scope).unwrap();
        let rows = snap["records"].as_array().unwrap();
        let row = rows.iter().find(|r| r["id"] == assigned_req).unwrap();
        assert_eq!(row["fields"]["description"], long_desc);
        if scope.starts_with("req-pool-assigned") {
            assert!(rows
                .iter()
                .filter(|r| r["kind"] == "requirement")
                .all(|r| r["fields"]["version"]
                    .as_str()
                    .is_some_and(|v| !v.is_empty())));
        }
    }
    let task_snap = store.snapshot_scope("tasks").unwrap();
    let slim = task_snap["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == rich_task)
        .unwrap();
    assert_eq!(slim["fields"]["_slimDescription"], true);
    assert!(
        slim["fields"]["description"]
            .as_str()
            .unwrap()
            .chars()
            .count()
            <= 160
    );
    // Partial save using slim fields preserves the full description in SQLite.
    let mut updated = slim["fields"].clone();
    updated["status"] = json!("doing");
    store
        .save(Save {
            id: Some(rich_task.clone()),
            kind: "task".into(),
            fields: updated,
            added_files: vec![],
            removed_files: vec![],
        })
        .unwrap();
    let full = store.workspace_record(&rich_task).unwrap();
    assert_eq!(full["fields"]["status"], "doing");
    assert_eq!(full["fields"]["description"], long_desc);
    assert!(full["fields"].get("_slimDescription").is_none());
}

#[test]
fn scoped_snapshot_keeps_attachment_order_and_scope() {
    let folder = tempfile::tempdir().unwrap();
    let mut store = Store::open(folder.path().join("attachments.sqlite")).unwrap();
    let task = create(&mut store, "task", json!({"title":"only task"}));
    let project = create(
        &mut store,
        "project",
        json!({"title":"attachment test project"}),
    );
    let demand = create(
        &mut store,
        "requirement",
        json!({"title":"only requirement","project":project}),
    );
    for (id, owner, name, original, body) in [
        (
            "test-other",
            demand.as_str(),
            "other.txt",
            0,
            b"irrelevant".as_slice(),
        ),
        ("test-a", task.as_str(), "first.txt", 0, b"abc".as_slice()),
        (
            "test-b",
            task.as_str(),
            "original.txt",
            1,
            b"original".as_slice(),
        ),
        ("test-c", task.as_str(), "second.txt", 0, b"12".as_slice()),
    ] {
        store
            .db
            .execute(
                "INSERT INTO files(id,owner,name,original,data) VALUES(?1,?2,?3,?4,?5)",
                rusqlite::params![id, owner, name, original, body],
            )
            .unwrap();
    }
    let tasks = store.snapshot_scope("tasks").unwrap();
    let record = tasks["records"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == task)
        .unwrap();
    let files = record["files"].as_array().unwrap();
    let names: Vec<_> = files.iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["original.txt", "first.txt", "second.txt"]);
    assert_eq!(files[0]["size"], 8);
    assert!(files.iter().all(|f| f.get("data").is_none()));
    assert!(!tasks.to_string().contains("other.txt"));
    let reqs = store.snapshot_scope("requirements").unwrap().to_string();
    assert!(reqs.contains("other.txt"));
    assert!(!reqs.contains("first.txt"));
    assert!(!store
        .snapshot_scope("home")
        .unwrap()
        .to_string()
        .contains("other.txt"));
}

#[test]
fn external_url_validation_allows_web_and_mailto_only() {
    assert_eq!(
        crate::validate_external_url(" https://example.com/path?a=1&b=2 ").unwrap(),
        "https://example.com/path?a=1&b=2"
    );
    assert!(crate::validate_external_url("http://example.com").is_ok());
    assert!(crate::validate_external_url("mailto:test@example.com").is_ok());
    assert!(crate::validate_external_url("file:///etc/passwd").is_err());
    assert!(crate::validate_external_url("javascript:alert(1)").is_err());
    assert!(crate::validate_external_url("not a url").is_err());
}

#[test]
fn disabled_references_remain_readable_but_cannot_be_added() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Store::open(temp.path().join("test.sqlite")).unwrap();
    let save = |kind: &str, id: Option<String>, fields: Value| Save {
        kind: kind.into(),
        id,
        fields,
        added_files: vec![],
        removed_files: vec![],
    };
    for key in ["project", "category", "status"] {
        let id = create(&mut store, key, json!({"title":"历史资料"}));
        let fields = json!({"title":"已有任务",(key):id});
        let task = create(&mut store, "task", fields.clone());
        store
            .save(save(
                key,
                Some(id.clone()),
                json!({"title":"历史资料","enabled":false}),
            ))
            .unwrap();
        assert!(store.save(save("task", None, fields.clone())).is_err());
        store
            .save(save("task", Some(task.clone()), fields.clone()))
            .unwrap();
        assert_eq!(store.workspace_record(&task).unwrap()["fields"][key], id);
        store
            .save(save(
                key,
                Some(id),
                json!({"title":"历史资料","enabled":true}),
            ))
            .unwrap();
        store.save(save("task", None, fields)).unwrap();
    }
}

#[test]
fn pages_keep_totals_and_restrict_attachments_and_sources() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(temp.path().join("pages.sqlite")).unwrap();
    for n in 0..47 {
        let source = format!("r{n}");
        let task = format!("t{n}");
        let invoice = format!("i{n}");
        store
            .db
            .execute(
                "INSERT INTO records(id,kind,payload) VALUES (?1,'requirement',?2)",
                rusqlite::params![source, json!({"title":source}).to_string()],
            )
            .unwrap();
        store
            .db
            .execute(
                "INSERT INTO records(id,kind,payload,source) VALUES (?1,'task',?2,?3)",
                rusqlite::params![
                    task,
                    json!({"title":task,"status":if n<42 {"todo"} else {"doing"}}).to_string(),
                    source
                ],
            )
            .unwrap();
        store
            .db
            .execute(
                "INSERT INTO files(id,owner,name,data) VALUES (?1,?1,?1,x'11')",
                [&task],
            )
            .unwrap();
        store.db.execute("INSERT INTO records(id,kind,payload) VALUES (?1,'invoice',?2)",
            rusqlite::params![invoice,json!({"cents":100,"direction":if n<40 {"销项"} else {"进项"},"ocr":if n<20 {"待核对"} else {"待识别"}}).to_string()]).unwrap();
    }
    let page = |scope, offset| store.snapshot_page(scope, offset).unwrap();
    store.db.execute("UPDATE records SET payload=json_set(payload,'$.dependencies',json_array('t0')) WHERE kind='task' AND id<>'t0'",[]).unwrap();
    let links = store.work_links("t0", 40).unwrap();
    assert_eq!(links["total"], 46);
    assert_eq!(links["records"][0]["following"], true);
    assert_eq!(links["records"].as_array().unwrap().len(), 6);
    assert_eq!(
        store.work_links("t46", 0).unwrap()["records"][0]["previous"],
        true
    );
    let plans: Vec<_> = (0..23)
        .map(|n| json!({"project":"p","version":format!("v{n}")}))
        .collect();
    store
        .db
        .execute(
            "INSERT INTO preferences(key,value) VALUES('projectIterationPlans',?1)",
            [json!(plans).to_string()],
        )
        .unwrap();
    assert_eq!(page("iteration-plans", 20)["records"][2], plans[22]);
    assert_eq!(
        page("iteration-codes", 20)["records"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(page("requirements", 0)["hasPlans"], true);
    assert!(page("tasks", 0)["preferences"]
        .get("projectIterationPlans")
        .is_none());
    let tasks = page("tasks", 20);
    assert_eq!(tasks["records"].as_array().unwrap().len(), 20);
    assert_eq!(tasks["records"][0]["files"][0]["id"], "t20");
    assert_eq!(tasks["relatedSources"].as_array().unwrap().len(), 20);
    assert!(!tasks.to_string().contains("\"r0\""));
    assert!(tasks.get("preferences").is_none());
    assert_eq!(page("task-board", 0)["columns"]["todo"], 42);
    assert_eq!(
        page("task-column:todo", 40)["records"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(page("task-column:doing", 0)["records"][0]["id"], "t42");
    let invoices = page("invoices", 0);
    assert_eq!(invoices["total"], 47);
    assert_eq!(
        invoices["invoiceTotals"],
        json!({"out":40.0,"in":7.0,"recognized":20})
    );
    assert_eq!(invoices["records"][0]["id"], "i46");
    assert_eq!(page("invoices", 40)["records"][6]["id"], "i0");
    assert_eq!(page("req-pool", 40)["records"].as_array().unwrap().len(), 7);
}
