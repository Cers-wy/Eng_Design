"""Run only from the ignored Rust test, with its disposable Store."""
import json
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
    db = sqlite3.connect(Path(root) / "数据库/业务数据.sqlite")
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
    grant.unlink()

    # Antigravity-compatible command/args, exercised via a second stdio process.
    config = {"mcpServers": {server: {"command": exe, "args": args}}}
    spec = json.loads(json.dumps(config))["mcpServers"][server]
    peer = Rpc(stack, [spec["command"], *spec["args"]])
    init = peer.call("initialize", {"clientInfo": client_info, "capabilities": {},
                                    "protocolVersion": "2025-03-26"})
    assert init["protocolVersion"] == "2025-03-26"
    peer.call("notifications/initialized", {}, True)
    tools = peer.call("tools/list", {})["tools"]
    assert len(tools) == 16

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
    invoke(peer, "read_document", dict(read, project=projects[1]["code"]), True)
    invoke(peer, "read_document", dict(read, kind="ME"), True)
    invoke(peer, "list_documents", dict(scope, project="private"), True)
    assert len(invoke(app, "list_documents", scope)["documents"]) == 1
    assert invoke(app, "read_document", read)["iteration"] == "V1"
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
    print("Codex and stdio interop passed, including delivery workflow")
