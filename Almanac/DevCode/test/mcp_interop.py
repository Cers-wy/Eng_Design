"""Run only from the ignored Rust test, with its disposable Store."""
import json
import hashlib
import base64
import io
import zipfile
import time
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
from contextlib import ExitStack

exe, root = sys.argv[1:]
db_path = (Path(root) / "数据库/业务数据.sqlite").resolve()
fixture = sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)
if set(fixture.execute("SELECT id FROM records WHERE kind='project'")) != {("p",), ("q",), ("private",)}:
    raise RuntimeError("仅允许在隔离模拟库中测试")
fixture.close()
home = Path(root) / "codex"
home.mkdir()
env = dict(os.environ, CODEX_HOME=str(home))
args = ["--mcp", root, "p,q", "DO,ME", "--workflow", "--write"]
server = "engdesign"
client_info = {"name": "engdesign_test", "version": "1.0.0"}
signal.alarm(45)


class Rpc:
    def __init__(self, stack, cmd):
        self.p = subprocess.Popen(cmd, cwd=root, env=env, text=True,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL)
        stack.callback(self.close)
        self.i = 0

    def close(self):
        self.p.stdin.close()
        try:
            self.p.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.p.kill()
            self.p.wait()

    def call(self, method, params, notify=False):
        self.i += 1
        msg = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            msg["id"] = self.i
        print(json.dumps(msg), file=self.p.stdin, flush=True)
        if notify:
            return
        for line in self.p.stdout:
            reply = json.loads(line)
            if reply.get("id") == self.i:
                assert "error" not in reply, reply
                return reply["result"]
        raise RuntimeError(method)


with ExitStack() as stack:
    # Document-only grants cannot discover or invoke workflow tools.
    for flags, allowed in [(["--write"], False), (["--workflow"], True)]:
        client = Rpc(stack, [exe, "--mcp", root, "p,q", "DO,ME", *flags])
        client.call("initialize", {"clientInfo": client_info, "capabilities": {},
                                   "protocolVersion": "2025-06-18"})
        client.call("notifications/initialized", {}, True)
        names = {t["name"] for t in client.call("tools/list", {})["tools"]}
        assert ("delivery_report" in names) == allowed and "create_requirement" not in names
        assert ("list_record_files" in names) == allowed
        assert "list_document_files" in names
        assert "read_document_file" in names
        assert client.call("tools/call", {"name": "read_record_file", "arguments": {}})["isError"]
        assert client.call("tools/call", {"name": "create_requirement", "arguments": {}})["isError"]

    # A managed, workflow-only grant must fail closed after revocation.
    pointer = Path(root) / "library.json"
    pointer.write_text(json.dumps(root))
    grant = Path(root) / "AI授权-codex.json"
    grant.write_text(json.dumps(dict(root=str(Path(root).resolve()), projects=["p"],
                                    kinds="", workflow=True, write=False, generation="test")))
    managed = Rpc(stack, [exe, "--mcp", "--grant", str(grant)])
    managed.call("initialize", {"clientInfo": client_info, "capabilities": {},
                                "protocolVersion": "2025-06-18"})
    managed.call("notifications/initialized", {}, True)
    names = {t["name"] for t in managed.call("tools/list", {})["tools"]}
    assert "delivery_report" in names and "list_documents" not in names
    assert {"list_record_files", "read_record_file"} <= names
    assert not {"list_document_files", "read_document_file"} & names
    request = {"name": "list_projects", "arguments": {}}
    result = managed.call("tools/call", request)
    assert len(json.loads(result["content"][0]["text"])["projects"]) == 1
    project = json.loads(result["content"][0]["text"])["projects"][0]["code"]
    assert managed.call("tools/call", {"name": "list_documents", "arguments": {
        "project": project, "kind": "DO"}})["isError"]
    grant.unlink()
    assert managed.call("tools/call", request)["isError"]

    # Dynamic scope refreshes without restarting, including an empty library.
    grant.write_text(json.dumps(dict(root=str(Path(root).resolve()), projects=[], all_projects=True,
                                    kinds="DO", workflow=True, write=False, generation="all")))
    dynamic = Rpc(stack, [exe, "--mcp", "--grant", str(grant)])
    dynamic.call("initialize", {"clientInfo": client_info, "capabilities": {},
                                "protocolVersion": "2025-06-18"})
    dynamic.call("notifications/initialized", {}, True)
    def enabled():
        reply = dynamic.call("tools/call", request)
        return json.loads(reply["content"][0]["text"])["projects"]
    assert len(enabled()) == 3
    db = sqlite3.connect(db_path)
    with db:
        db.execute("UPDATE records SET payload=json_set(payload,'$.enabled',0) WHERE kind='project'")
    assert not enabled()
    assert dynamic.call("tools/call", {"name": "delivery_report", "arguments": {"project":project}})["isError"]
    with db:
        db.execute("UPDATE records SET payload=json_remove(payload,'$.enabled') WHERE kind='project'")
        db.execute("INSERT INTO records VALUES('new','project',?,NULL)", (json.dumps({"title":"New"}),))
        db.execute("INSERT INTO business_numbers(prefix,entity,code) VALUES('PR','new','PR2020010999')")
    db.close()
    assert len(enabled()) == 4
    assert not dynamic.call("tools/call", {"name":"list_documents","arguments":{
        "project":"PR2020010999","kind":"DO"}})["isError"]
    assert dynamic.call("tools/call", {"name":"list_inspirations","arguments":{}})["isError"]

    grant.unlink()

    # Library-wide inspirations must work without document and project permissions.
    for writable in (False, True):
        grant.write_text(json.dumps(dict(root=str(Path(root).resolve()), projects=[], all_projects=True,
                                        kinds="", workflow=False, inspirations=True, write=writable, generation=str(writable))))
        art = Rpc(stack, [exe, "--mcp", "--grant", str(grant)])
        art.call("initialize", {"clientInfo": client_info, "capabilities": {}, "protocolVersion": "2025-06-18"})
        art.call("notifications/initialized", {}, True)
        def inspiration(name, fail=False, **data):
            reply = art.call("tools/call", {"name":name, "arguments":data})
            assert bool(reply.get("isError")) == fail, reply
            if not fail:
                return json.loads(reply["content"][0]["text"])
        names = {t["name"] for t in art.call("tools/list", {})["tools"]}
        assert len(names) == (6 if writable else 2)
        inspiration("list_projects", True)
        assert len(inspiration("list_inspirations")["items"]) == 8
        original = inspiration("read_inspiration", id="list")
        assert original["html"] and "## 配色" in original["analysis"]
        fields = dict(title="测试", kind="组件", html="<button>确认</button>", analysis="## 说明")
        if not writable:
            inspiration("create_inspiration", True, **fields)
            continue
        inspiration("create_inspiration", True, kind="页面", title="空内容")
        new = inspiration("create_inspiration", **fields)
        key = dict(id=new["id"], revision=new["revision"])
        edit = inspiration("update_inspiration", **key, analysis="更新后的说明")
        inspiration("delete_inspiration", True, **key)
        row = inspiration("read_inspiration", id=new["id"])
        assert row["html"] == fields["html"] and row["analysis"] == "更新后的说明"
        deleted = inspiration("delete_inspiration", id=row["id"], revision=edit["revision"])
        assert len(inspiration("list_inspirations")["items"]) == 8
        assert inspiration("list_inspirations", deleted=True)["items"][0]["id"] == row["id"]
        inspiration("restore_inspiration", id=row["id"], revision=deleted["revision"])
        assert len(inspiration("list_inspirations")["items"]) == 9
        grant.unlink()
        inspiration("list_inspirations", True)

    # Antigravity-compatible command/args, exercised via a second stdio process.
    config = {"mcpServers": {server: {"command": exe, "args": args}}}
    spec = json.loads(json.dumps(config))["mcpServers"][server]
    peer = Rpc(stack, [spec["command"], *spec["args"]])
    init = peer.call("initialize", {"clientInfo": client_info, "capabilities": {},
                                    "protocolVersion": "2025-03-26"})
    assert init["protocolVersion"] == "2025-03-26"
    peer.call("notifications/initialized", {}, True)
    tools = peer.call("tools/list", {})["tools"]
    assert len(tools) == 20
    assert {"list_document_files", "read_document_file", "list_record_files", "read_record_file"} <= {t["name"] for t in tools}

    # No user profile, model turn, or permanent client registration.
    (home / "config.toml").write_text(
        '[mcp_servers.engdesign]\ncommand = ' + json.dumps(exe, ensure_ascii=False)
        + '\nargs = ' + json.dumps(args, ensure_ascii=False) + '\n')
    app = Rpc(stack, ["codex", "app-server"])
    app.call("initialize", {"clientInfo": client_info, "capabilities": {"experimentalApi": True}})
    app.call("initialized", {}, True)
    tid = app.call("thread/start", {"ephemeral": True, "cwd": root})["thread"]["id"]
    status = app.call("mcpServerStatus/list", {"threadId": tid, "serverName": server})
    assert status["data"], status
    print("Codex", status["data"][0]["runtimeStatus"], flush=True)

    def invoke(client, tool, data, failure=False):
        if client is app:
            r = app.call("mcpServer/tool/call", {"threadId": tid, "server": server,
                                                "tool": tool, "arguments": data})
        else:
            r = peer.call("tools/call", {"name": tool, "arguments": data})
        assert bool(r.get("isError")) == failure, r
        if not failure:
            return json.loads(r["content"][0]["text"])

    projects = invoke(app, "list_projects", {})["projects"]
    assert [p["name"] for p in projects] == ["p", "q"]
    scope = dict(project=projects[0]["code"], kind="DO")
    create = dict(scope, name="验收", markdown="# 开始\n甲\n甲", requestId="one")
    assert invoke(app, "list_documents", scope)["iterations"] == ["V1"]
    invoke(peer, "create_document", dict(create, iteration="V2"), True)
    invoke(peer, "create_document", dict(create, kind="ME", iteration="V1"), True)
    create["iteration"] = "V1"
    doc = invoke(app, "create_document", create)
    assert doc["iteration"] == "V1"
    assert invoke(peer, "create_document", create)["replay"]
    read = dict(scope, id=doc["code"])
    patch = dict(read, before="甲", markdown="乙", revision=doc["revision"], requestId="two")
    invoke(peer, "replace_text", patch, True)
    patch.update(before="# 开始", markdown="# 修订")
    edited = invoke(peer, "replace_text", patch)
    invoke(app, "append_document", dict(read, revision=doc["revision"], markdown="!", requestId="three"), True)
    invoke(app, "append_document", dict(read, revision=edited["revision"], markdown="!", requestId="four"))
    assert invoke(peer, "read_document", read)["markdown"] == "# 修订\n甲\n甲!"
    managed_docs = Path(root) / "文档"
    copies = list(managed_docs.rglob("验收.md"))
    assert len(copies) == 1 and copies[0].read_text(encoding="utf-8") == "# 修订\n甲\n甲!"
    assert not list(managed_docs.rglob("验收.engmd")), "MCP writes must preserve Markdown extensions"
    invoke(peer, "read_document", dict(read, project=projects[1]["code"]), True)
    invoke(peer, "read_document", dict(read, kind="ME"), True)
    invoke(peer, "list_documents", dict(scope, project="private"), True)
    assert len(invoke(app, "list_documents", scope)["documents"]) == 1
    assert invoke(app, "read_document", read)["iteration"] == "V1"
    # Standard-format document snapshots must retain relative Markdown images.
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM1sAAAAASUVORK5CYII=")
    image = "12345678-1234-1234-1234-123456789abc.png"
    asset = "almanac-images-" + doc["id"] + "/" + image
    body = "# 修订\n甲\n甲!\n![示意](" + asset + ")"
    db = sqlite3.connect(db_path)
    with db:
        db.execute("INSERT INTO document_assets VALUES (?,?,?)", (doc["id"], image, png))
        db.execute("UPDATE documents SET markdown=? WHERE id=?", (body, doc["id"]))
        db.execute("INSERT INTO document_prototype_files VALUES (?,?,?)", (doc["id"], "assets/site.html", b"<p>demo</p>"))
    db.close()
    listing = invoke(app, "list_document_files", read)["files"]
    assert {f["name"] for f in listing} == {"验收.md", image, "site.html"}
    assert all("path" not in f for f in listing)
    snapshot = invoke(app, "read_document_file", dict(read, fileId="markdown"))
    assert snapshot["mimeType"] == "text/markdown"
    assert Path(snapshot["path"]).read_text(encoding="utf-8") == body
    assert (Path(snapshot["directory"]) / asset).read_bytes() == png
    photo = invoke(peer, "read_document_file", dict(read, fileId="image:"+image))
    assert photo["mimeType"] == "image/png" and Path(photo["path"]).read_bytes() == png
    html = invoke(peer, "read_document_file", dict(read, fileId="prototype:assets/site.html"))
    assert Path(html["path"]).name == "site.html" and Path(html["path"]).read_bytes() == b"<p>demo</p>"
    invoke(peer, "read_document_file", dict(read, fileId="markdown", project=projects[1]["code"]), True)
    invoke(peer, "read_document_file", dict(read, fileId="markdown", kind="ME"), True)
    invoke(peer, "read_document_file", dict(read, fileId="../../private"), True)
    assert invoke(peer, "read_document", read)["markdown"] == body
    del create["iteration"]
    assert invoke(peer, "create_document", dict(create, kind="ME"))["code"].startswith("ME")
    project = scope["project"]
    work = dict(project=project)
    draft = dict(work, title="批量审核", description="用户需要 <批量> 审核")
    analysis = invoke(app, "analyze_requirement", draft)
    assert analysis["gaps"]
    state = invoke(peer, "delivery_report", work)
    assert not state["requirements"]
    draft.update(acceptance="重复提交不重复审批", convert=True, requestId="w1",
                 revision=state["revision"])
    invoke(peer, "create_requirement", draft, True)
    assert not invoke(app, "delivery_report", work)["requirements"]
    invoke(peer, "create_requirement", dict(draft, version="V2"), True)
    state = invoke(app, "create_iteration", dict(work, version="V3", goal="缩短审批耗时",
                                               revision=state["revision"], requestId="w2"))
    invoke(peer, "create_requirement", dict(draft, version="V3"), True)
    draft.update(version="V3", revision=state["revision"])
    state = invoke(app, "create_requirement", draft)
    assert invoke(peer, "create_requirement", draft)["replay"]
    req = state["target"]
    task = state["requirements"][0]["task"]["code"]
    assert task.startswith("TA") and req.startswith("RE")
    # Valid minimal OOXML packages, with standard MIME types and unchanged bytes.
    def office_package(kind):
        word = kind == "word"
        main = "word/document.xml" if word else "xl/workbook.xml"
        mime = ("wordprocessingml.document" if word else "spreadsheetml.sheet")
        types = "application/vnd.openxmlformats-officedocument."
        ns = "http://schemas.openxmlformats.org/"
        members = {
            "[Content_Types].xml": f'<Types xmlns="{ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/{main}" ContentType="{types}{mime}.main+xml"/>' + ("" if word else f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{types}spreadsheetml.worksheet+xml"/>') + "</Types>",
            "_rels/.rels": f'<Relationships xmlns="{ns}package/2006/relationships"><Relationship Id="rId1" Type="{ns}officeDocument/2006/relationships/officeDocument" Target="{main}"/></Relationships>',
        }
        if word:
            members[main] = f'<w:document xmlns:w="{ns}wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Original data</w:t></w:r></w:p></w:body></w:document>'
        else:
            members[main] = f'<workbook xmlns="{ns}spreadsheetml/2006/main" xmlns:r="{ns}officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
            members["xl/_rels/workbook.xml.rels"] = f'<Relationships xmlns="{ns}package/2006/relationships"><Relationship Id="rId1" Type="{ns}officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'
            members["xl/worksheets/sheet1.xml"] = f'<worksheet xmlns="{ns}spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>'
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as z:
            for name, content in members.items():
                z.writestr(name, content)
        return buffer.getvalue()
    def pdf_fixture():
        contents = b"%PDF-1.4\n"
        offsets = []
        objects = [
            b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>",
        ]
        for i, obj in enumerate(objects, 1):
            offsets.append(len(contents))
            contents += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
        xref = len(contents)
        contents += b"xref\n0 4\n0000000000 65535 f \n" + b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets)
        return contents + f"trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    fixtures = [
        ("pdf", "报告.pdf", "报告.pdf", "application/pdf", pdf_fixture()),
        ("word", "报告.docx", "报告.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", office_package("word")),
        ("excel", "数据.xlsx", "数据.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", office_package("excel")),
        ("png", "图像.png", "图像.png", "image/png", png),
        ("text", "notes.txt", "notes.txt", "text/plain", "原始内容".encode()),
        ("zip", "archive.tar.gz", "archive.tar.gz", "application/gzip", b"fixture"),
        ("custom", "模型.engcustom42", "模型.engcustom42", "application/octet-stream", bytes(range(256))),
        ("legacy", "legacy.PDF", "legacy.PDF", "application/pdf", b"%PDF-1.4"),
        ("bare", "README", "README", "application/octet-stream", b"README"),
    ]
    db = sqlite3.connect(db_path)
    with db:
        req_id = db.execute("SELECT entity FROM business_numbers WHERE code=?", (req,)).fetchone()[0]
        task_id = db.execute("SELECT entity FROM business_numbers WHERE code=?", (task,)).fetchone()[0]
        for fid, raw, _, _, payload in fixtures:
            db.execute("INSERT INTO files(id,owner,name,data) VALUES(?,?,?,?)", (fid, req_id, raw, payload))
        db.execute("INSERT INTO files(id,owner,name,data) VALUES(?,?,?,?)", ("task-file", task_id, "task.txt", b"task"))
    db.close()
    listing = invoke(app, "list_record_files", dict(work, record=req))["files"]
    assert {f["name"] for f in listing} == {f[2] for f in fixtures}
    for i, (fid, raw, standard, mime, payload) in enumerate(fixtures):
        client = app if i % 2 == 0 else peer
        copy = invoke(client, "read_record_file", dict(work, record=req, fileId=fid))
        path = Path(copy["path"])
        assert path.name == standard and path.read_bytes() == payload, copy
        assert copy["mimeType"] == mime and copy["size"] == len(payload)
        assert copy["sha256"] == hashlib.sha256(payload).hexdigest()
        assert copy["uri"].startswith("file:") and copy["delivery"] == "local-file"
    assert Path(invoke(peer, "read_record_file", dict(work, record=task, fileId="task-file"))["path"]).read_bytes() == b"task"
    invoke(peer, "read_record_file", dict(work, record=task, fileId="pdf"), True)
    invoke(peer, "read_record_file", dict(project=projects[1]["code"], record=req, fileId="pdf"), True)
    db = sqlite3.connect(db_path)
    assert set(db.execute("SELECT name,data FROM files WHERE owner=?", (req_id,))) == {(f[1], f[4]) for f in fixtures}
    db.close()
    print("MCP standard file formats, original bytes, Markdown images and scope isolation passed", flush=True)
    detail = invoke(peer, "read_requirement", dict(work, requirement=req))
    assert "&lt;批量&gt;" in detail["description"] and "重复提交" in detail["description"]
    invoke(peer, "read_requirement", dict(project=projects[1]["code"], requirement=req), True)
    assert invoke(app, "analyze_requirement", draft)["similar"]
    def update(tool, key, **kwargs):
        return invoke(peer, tool, dict(work, requestId=key, revision=state["revision"], **kwargs))
    state = update("assign_iteration", "w3", requirement=req, version="")
    assert state["requirements"][0]["task"]["code"] == task
    state = update("assign_iteration", "w4", requirement=req, version="V3")
    state = update("convert_requirement", "w5", requirement=req)
    assert state["requirements"][0]["task"]["code"] == task
    invoke(app, "update_iteration_stage", dict(work, version="V3", stage="release",
           revision=state["revision"], requestId="w6"), True)
    state = update("update_task_status", "w7", requirement=req, status="done")
    assert not state["requirements"][0]["closed"]
    state = update("update_requirement_status", "w8", requirement=req, status="done")
    assert not state["requirements"][0]["closed"]
    state = update("update_iteration_stage", "w9", version="V3", stage="release")
    assert state["requirements"][0]["closed"]
    assert state["iterations"]["V3"]["remaining"] == []
    assert state["iterations"]["V3"]["code"].startswith("IT")
    assert invoke(app, "delivery_report", work)["requirements"] == state["requirements"]
    # Maximum allowed payload, rejected oversized payload and cleanup on exit.
    db = sqlite3.connect(db_path)
    with db:
        db.execute("INSERT INTO files(id,owner,name,data) VALUES(?,?,?,zeroblob(?))",
                   ("max-file", req_id, "large.bin", 32*1024*1024))
        db.execute("INSERT INTO files(id,owner,name,data) VALUES(?,?,?,zeroblob(?))",
                   ("too-large", req_id, "too-large.bin", 32*1024*1024+1))
    db.close()
    t = time.perf_counter()
    large = invoke(peer, "read_record_file", dict(work, record=req, fileId="max-file"))
    elapsed = time.perf_counter() - t
    large_path = Path(large["path"])
    assert large_path.stat().st_size == 32*1024*1024 and large_path.suffix == ".bin"
    assert large["sha256"] == hashlib.sha256(bytes(32*1024*1024)).hexdigest()
    invoke(peer, "read_record_file", dict(work, record=req, fileId="too-large"), True)
    print(f"MCP 32 MiB local export: {elapsed:.3f}s; oversized file rejected", flush=True)
    print("Codex and stdio interop passed, including delivery workflow")
# Direct stdio process exits normally, removing its exported snapshots.
assert not large_path.exists()
assert not Path(photo["path"]).exists()
