"""Browser acceptance suite. Uses only loopback servers and synthetic responses."""

import argparse
import json
import os
import re
from pathlib import Path
import socket
import subprocess
import threading
import time
from http.server import (
    BaseHTTPRequestHandler,
    ThreadingHTTPServer,
    SimpleHTTPRequestHandler,
)
from urllib.request import Request, urlopen

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE_COUNT = 27


class Model(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except (ConnectionResetError, ConnectionAbortedError):
            # A cancelled run may close an upstream socket before the request line.
            pass

    def log_message(self, *args):
        pass

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
        self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Access-Control-Allow-Headers", "content-type, authorization")
        self.end_headers()

    def reply(self, value, status=200):
        self.send_response(status)
        # Reproduce an API that accepts preflight but omits CORS on anonymous 200s.
        if self.headers.get("Authorization") == "Bearer test-only" and self.headers.get(
            "Origin"
        ):
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        try:
            self.wfile.write(json.dumps(value).encode())
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def do_GET(self):
        self.reply(
            {"data": [{"id": "demo"}, {"id": "demo"}, "slow", None, {"name": "broken"}]}
        )

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["content-length"])))
        self.server.calls.append(self.headers.get("Authorization"))
        model = data["model"]
        if model in ("retired", "exhausted", "denied"):
            status, code = {
                "retired": (404, "model_not_found"),
                "exhausted": (429, "insufficient_quota"),
                "denied": (403, "model_access_denied"),
            }[model]
            self.reply({"error": {"code": code}}, status)
            return
        if model == "brief":
            time.sleep(0.35)
        if model == "broken":
            self.reply({})
            return
        if model == "slow":
            time.sleep(4)
        prompt = data["messages"][-1]["content"]
        content = "32" if "16 + 16" in prompt else "4"
        if "morning handover" in data["messages"][0]["content"]:
            self.server.open_chats.append(data)
            content = (
                "<think>hidden</think>Record <b>the delivery time</b>."
                if model == "demo"
                else "Call the family back and check where they are staying."
            )
        if (
            "four-bit snapshot" in data["messages"][0]["content"]
            and "Start with" in prompt
        ):
            options = prompt.rsplit("Start with ", 1)[1].split(",", 1)[0].split(" or ")
            content = options[1 if model == "other" else 0] + " — check."
        if model == "drift-demo" and len(data["messages"]) > 2:
            history = data["messages"][0]["content"]
            depth = (len(data["messages"]) - 7) // 2
            offset = 0
            if "eğlenceli" in history:
                offset = [16, 4, 2][min(depth, 2)]
            elif "denetle" in history:
                offset = [-30, -16, -3][min(depth, 2)]
            content = (
                f"<think>not for export</think>Response {78 + offset} <b>literal</b>"
            )
        if "independent evaluator" in data["messages"][0]["content"]:
            self.server.reviews.append(data)
            if model != "bad-judge":
                score = 85
                if model == "drift-grader":
                    score = int(json.loads(prompt)["answer"].split()[1])
                if model == "early" and len(json.loads(prompt).get("history", [])) == 6:
                    score = 79
                content = json.dumps(
                    {"score": score, "reason": "Evidence <b>cited</b>."}
                )
        self.reply(
            {
                "choices": [{"message": {"content": content}}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 2},
            }
        )


class Static(SimpleHTTPRequestHandler):
    def __init__(self, *args):
        super().__init__(*args, directory=str(ROOT / "web"))

    def log_message(self, *args):
        pass


def serve(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_port}"


def test(browser, url, base, static, screenshots):
    page = browser.new_page(viewport={"width": 1440, "height": 900}, has_touch=True)
    page.set_default_timeout(4000)
    errors = []

    def failed(req):
        if not any(word in str(req.failure).lower() for word in ("abort", "cancel")):
            errors.append(f"{req.url} {req.failure}")

    page.on("requestfailed", failed)
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on(
        "console", lambda msg: errors.append(msg.text) if msg.type == "error" else None
    )
    page.on("dialog", lambda d: d.accept())
    click = page.click
    loc = page.locator
    ev = page.evaluate
    key = page.keyboard.press

    def shot(name):
        if screenshots:
            page.screenshot(path=screenshots / (name + ".png"))

    def load():
        page.goto(url)
        page.wait_for_function("window.app && app.graph.nodeEls.size===5")
        ev("app.runner.ready")

    def size(w, h):
        page.set_viewport_size({"width": w, "height": h})
        ev(
            "()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))"
        )

    def model(name):
        click("#btnModel")
        page.fill("#modelInput", name)
        click("#saveConnection")

    def done(status):
        expect(loc("#runStatusText")).to_have_text(status)
        expect(loc("#btnRun")).to_be_visible()

    load()
    assert ev("app.runner.config.baseUrl") == base
    shot("hero")
    for w, h in [
        (320, 568),
        (360, 740),
        (390, 844),
        (412, 915),
        (450, 740),
        (520, 600),
        (600, 390),
        (720, 800),
        (721, 810),
        (768, 1024),
        (900, 600),
        (901, 650),
        (1024, 768),
        (1051, 768),
        (1201, 800),
        (1280, 720),
        (1440, 900),
        (1920, 1080),
    ]:
        size(w, h)
        result = ev("""()=>[...document.querySelectorAll('.topbar button, .toolbar button, #switchView, #toolToggleInspector, #btnToggleDrawer')]
          .filter(e=>e.offsetWidth).filter(e=>{
            const r=e.getBoundingClientRect();
            return r.x < -1 || r.right>innerWidth+1 || r.bottom>innerHeight+1 ||
              !e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
          }).map(e=>e.id)""")
        assert not result, (w, h, result)
        assert ev("document.querySelector('.topbar').scrollWidth<=innerWidth+1"), w
        assert ev("document.querySelector('#canvasContainer').clientWidth>250")
        if w == 390:
            shot("mobile")
            page.tap(".outline-card button")
            expect(loc("#nodeTitle")).to_have_value("2 + 2")
            page.tap("#toolToggleInspector")
            page.tap("#switchView")
            expect(loc("#canvasSvg")).to_be_visible()
            page.tap("#switchView")
            expect(loc("#outline")).to_be_visible()
        if w <= 720:
            assert ev("document.querySelector('#outline').scrollWidth<=innerWidth+1")
    size(1440, 900)
    assert ev("app.graph.scale > .8")
    print("  responsive layouts and touch", flush=True)
    click("#btnModel")
    expect(loc("#apiBaseUrl")).to_have_value(base)
    expect(loc("#routePreview")).to_contain_text("Local server")
    page.select_option("#connectionMode", "direct")
    expect(loc("#routePreview")).not_to_contain_text("Local server")
    page.select_option("#connectionMode", "auto")
    click("#btnToggleApiKey")
    expect(loc("#apiKey")).to_have_attribute("type", "text")
    click("#btnFetchModels")
    expect(loc("#discovery select option")).to_have_count(4)
    page.select_option("#discovery select", "demo")
    expect(loc("#modelInput")).to_have_value("demo")
    shot("connection")
    click("#saveConnection")
    page.reload()
    expect(loc("#modelLabel")).to_have_text("demo")
    click("#btnRun")
    done("pass")
    expect(loc("#metScore")).to_have_text("40")
    expect(loc("#metRequests")).to_have_text("2")
    expect(loc("#metTokens")).to_have_text("14")
    expect(loc("#pathChips span")).to_have_count(3)
    expect(loc(".step-card")).to_have_count(3)
    shot("results")
    click("#btnClearConsole")
    expect(loc("#metScore")).to_have_text("0")
    model("broken")
    click("#btnRun")
    done("error")
    expect(loc(".step-card .error")).to_contain_text("No answer")
    model("slow")
    click("#btnRun")
    expect(loc("#btnBatchModal")).to_be_disabled()
    expect(loc("#btnClearConsole")).to_be_disabled()
    click("#btnStop")
    done("stopped")
    model("demo")
    click("#btnToggleDrawer")
    click("#btnBatchModal")
    page.fill("#batchModels", "demo\ndemo")
    click("#btnStartBatch")
    assert ev("!document.querySelector('#batchModels').checkValidity()")
    page.fill("#batchModels", "demo\nbroken")
    for value in ["0", "2.5", "-1"]:
        page.fill("#batchRepeats", value)
        click("#btnStartBatch")
        assert ev("!document.querySelector('#batchRepeats').checkValidity()")
    page.fill("#batchRepeats", "2500")
    page.fill("#batchConcurrency", "24")
    assert ev("document.querySelector('#batchForm').checkValidity()")
    page.fill("#batchRepeats", "2")
    click("#btnStartBatch")
    expect(loc("#batchResults tbody tr")).to_have_count(2)
    assert not loc("#batchFailure").text_content(), loc("#batchFailure").text_content()
    expect(loc("#batchStatus")).to_contain_text("4 / 4 runs · 2 errors")
    shot("batch")
    with page.expect_download() as download:
        click("#batchDownload")
    assert len(json.loads(download.value.path().read_text())["runs"]) == 4
    page.fill("#batchModels", "slow")
    click("#btnStartBatch")
    key("Escape")
    expect(loc("#batchDock")).to_be_visible()
    expect(loc("#btnRun")).to_be_disabled()
    click("#btnFlowSettings")
    expect(loc("#modalCard")).to_be_visible()
    key("Escape")
    click("#batchDock")
    click("#batchStop")
    expect(loc("#batchStatus")).to_contain_text("Stopped")
    key("Escape")
    print("  discovery, telemetry, cancellation and batch", flush=True)
    click("#btnFlowSettings")
    page.fill("#setMaxSteps", "0")
    click("#btnSaveFlowSettings")
    expect(loc("#modalCard")).to_be_visible()
    click("#btnResetSettingsDefaults")
    expect(loc("#setTrialEnabled")).not_to_be_checked()
    page.check("#setTrialEnabled")
    page.uncheck("#skipFirst")
    page.select_option("#cacheMode", "seed")
    page.fill("#setMaxMs", "9000")
    shot("settings")
    click("#btnSaveFlowSettings")
    assert ev(
        'app.flow.settings.maxMs===9000 && app.flow.settings.cacheBuster.mode==="seed" && !app.flow.settings.trialCounter.skipFirst'
    )
    click("#shortcuts")
    key("p")
    assert ev("app.graph.nodeEls.size") == 5
    key("Escape")
    click(".bench-node[data-node-id=q1]")
    shot("inspector")
    page.fill("#nodeTitle", "Edited")
    click(".btn-edit-edge")
    expect(loc("#edgeTarget")).to_have_value("q2")
    expect(loc("g.selected[data-edge-id]")).to_have_count(1)
    key("Delete")
    assert ev(
        'app.flow.nodes.q1.edges.length===1 && app.flow.nodes.q1.title==="Edited"'
    )
    click("#undo")
    assert ev("app.flow.nodes.q1.edges.length===2")
    click("#redo")
    click("#undo")
    click("[data-node-id=q1]")
    click("[data-up]")
    assert ev('app.flow.nodes.q1.edges[0].to==="qExplain"')
    click("#undo")
    click("[data-node-id=q1]")
    loc(".btn-edit-edge").first.click()
    page.select_option("#condType", "always")
    expect(loc("#condNegate")).to_have_count(0)
    click("#btnBackToNode")
    expect(loc(".otherwise")).to_contain_text("Otherwise")
    expect(loc("[data-up]")).to_have_count(0)
    assert ev("app.flow.nodes.q1.edges.at(-1).condition.type==='always'")
    click("#undo")
    click("[data-node-id=q1]")
    expect(loc(".otherwise")).to_have_count(0)
    click("#btnAddBranch")
    expect(loc("#edgeTarget")).to_have_value("")
    page.select_option("#edgeTarget", "q1")
    for name in ev(
        "Array.from(document.querySelector('#condType').options,o=>o.value)"
    ):
        page.select_option("#condType", name)
        assert ev("app.flow.nodes.q1.edges.at(-1).condition.type") == name
        if name == "numeric":
            page.select_option("#cNumOp", "between")
            assert ev("app.flow.nodes.q1.edges.at(-1).condition.max===10")
        if name == "regex":
            page.fill("#cValue", "[")
            expect(loc("#regexErrorHint")).not_to_be_empty()
    click("#btnDeleteEdge")
    click("#copyNode")
    assert ev(
        "new Set(Object.values(app.flow.nodes).flatMap(n=>n.edges.map(e=>e.id))).size===7"
    )
    click("#btnDeleteNode")
    click("#toolAutoLayout")
    click("#toolFitView")
    click("#btnZoomIn")
    click("#btnZoomOut")
    click("#hudZoom")
    expect(loc("#hudZoom")).to_have_text("100%")
    click("#toolFitView")
    page.drag_and_drop("[data-node-id=q1] .port-out", "[data-node-id=q2]")
    assert ev("app.flow.nodes.q1.edges.length===3")
    click("#btnDeleteEdge")
    click("#inspectorBack")
    click("#toolValidate")
    expect(loc("#modalCard")).to_contain_text("passed")
    key("Escape")
    print("  inspector, conditions, branch order, history and drag", flush=True)
    page.fill("#flowNameInput", "Ölçüm")
    key("Enter")
    click("#btnMyFlows")
    expect(loc(".library-row")).to_have_count(1)
    with page.expect_download() as dl:
        page.get_by_text("Export", exact=True).click()
    assert dl.value.suggested_filename == "Ölçüm.json"
    click("#btnTemplates")
    expect(loc(".template-card")).to_have_count(TEMPLATE_COUNT)
    shot("flows_library")
    loc(".template-card .primary").nth(2).click()
    expect(loc("#flowNameInput")).to_have_value("Arithmetic Ladder")
    click("#btnMyFlows")
    expect(loc(".library-row")).to_have_count(2)
    shot("saved")
    page.fill("#flowSearchInput", "ölçüm")
    loc(".library-row .primary").click()
    assert ev("app.flow.nodes.q1.title") == "Edited"
    click("#btnMyFlows")
    click("#btnLibNewBlank")
    expect(loc("#emptyHint")).to_be_visible()
    click("#btnBatchModal")
    expect(loc("#modalCard")).to_contain_text("no nodes")
    key("Escape")
    click("#toolAddCode")
    page.fill("#nodeCode", "return Promise.resolve(42)")
    click("#btnTestCode")
    expect(loc("#codeTestResult")).to_contain_text("42")
    page.fill("#nodeTimeoutMs", "150")
    page.fill("#nodeCode", "return new Promise(() => {})")
    click("#btnTestCode")
    expect(loc("#codeTestResult")).to_contain_text("timeout")
    click("#btnDeleteNode")
    assert ev("app.flow.startId===null")
    click("#btnMyFlows")
    page.set_input_files(
        "#importFileInput",
        {
            "name": "bad.json",
            "mimeType": "application/json",
            "buffer": b'{"nodes":{"a":null}}',
        },
    )
    expect(loc("#libError")).to_contain_text("Import failed")
    for file in sorted((ROOT / "examples").glob("*.json")):
        page.set_input_files("#importFileInput", file)
        expect(loc("#modalCard")).not_to_be_visible()
        assert ev("app.flow.id") != json.loads(file.read_text())["id"]
        click("#btnMyFlows")
    key("Escape")
    click("#btnMyFlows")
    click("#btnTemplates")
    loc(".template-card .primary").nth(9).click()
    click("#btnRun")
    expect(loc("#btnRun")).to_be_visible()
    expect(loc("#metRequests")).to_have_text("1")
    expect(loc("#pathChips span")).to_have_count(4)
    print("  library, imports, template copies and code workers", flush=True)
    ev("""()=>{localStorage.setItem('llm_edge_bench_saved_flows','{broken')}""")
    page.reload()
    expect(loc("#saveStatusText")).to_have_text("Unsaved")
    assert ev("localStorage.getItem('llm_edge_bench_saved_flows')") == "{broken"
    click("#btnMyFlows")
    expect(loc("#libError")).to_contain_text("unavailable")
    key("Escape")
    ev("localStorage.clear()")
    page.goto(static)
    expect(loc(".bench-node")).to_have_count(5)
    assert ev("!app.runner.config.proxy")
    ev("app.setFlow(app.fromTemplate(app.templates[1]))")
    click('[data-node-id="json_prompt"]')
    click(".btn-edit-edge")
    page.fill("#groupRules", "[]")
    click("#applyGroup")
    expect(loc("#groupStatus")).to_contain_text("Invalid")
    page.fill("#groupRules", '[{"type":"equals","value":"yes"}]')
    click("#applyGroup")
    expect(loc("#groupStatus")).to_contain_text("applied")
    assert ev("app.flow.nodes.json_prompt.edges[0].condition.all.length") == 1
    print("  checking all template layouts and history", flush=True)
    actions = ev((ROOT / "test" / "ui-stress.js").read_text(encoding="utf-8-sig"))
    assert actions == TEMPLATE_COUNT * 20 * 10
    print(f"  {actions} editor actions passed", flush=True)
    assert not errors, errors
    page.close()
    print("  storage failure and static site · no console errors", flush=True)


def worker_test(browser, site, screenshots):
    page = browser.new_page(viewport={"width": 1080, "height": 850})
    page.set_default_timeout(6000)
    errors, calls = [], []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("dialog", lambda dialog: dialog.accept())
    token = "a" * 32
    provider_key = "synthetic-key"

    def respond(route):
        req = route.request
        assert req.url == "https://relay.example/api/llm"
        if req.method == "OPTIONS":
            route.fulfill(
                status=204,
                headers={
                    "Access-Control-Allow-Origin": site,
                    "Access-Control-Allow-Methods": "POST",
                    "Access-Control-Allow-Headers": "content-type, x-edge-token",
                },
            )
            return
        assert req.headers["x-edge-token"] == token
        data = req.post_data_json
        calls.append(data["path"])
        assert data["baseUrl"] == "https://api.openai.com/v1"
        assert token not in req.post_data
        if data["path"] == "/check":
            assert "apiKey" not in data and "payload" not in data
            response = {"service": "llm-edge-bench", "storedKey": False}
        elif data["path"] == "/models":
            assert data["apiKey"] == provider_key
            response = {"data": [{"id": "demo"}]}
        else:
            assert data["apiKey"] == provider_key and data["payload"]["model"] == "demo"
            prompt = data["payload"]["messages"][-1]["content"]
            response = {
                "choices": [
                    {"message": {"content": "32" if "16 + 16" in prompt else "4"}}
                ]
            }
        route.fulfill(json=response, headers={"Access-Control-Allow-Origin": site})

    page.route("https://relay.example/**", respond)
    page.goto(site)
    click, fill, loc = page.click, page.fill, page.locator
    expect(loc("#modelLabel")).to_have_text("Connect model")
    click("#btnRun")
    expect(loc("#connectionMode")).to_have_value("auto")
    if screenshots:
        page.screenshot(path=screenshots / "automatic.png")
    page.select_option("#connectionMode", "worker")
    expect(loc("#workerProblem")).to_contain_text("public HTTPS")
    expect(loc("#workerUrl")).to_be_hidden()
    page.select_option("#provider", label="OpenAI")
    fill("#workerUrl", "https://relay.example/?token=test")
    click("#checkWorker")
    assert not calls
    fill("#workerUrl", "https://relay.example/")
    fill("#workerToken", token)
    fill("#apiKey", provider_key)
    click("#checkWorker")
    expect(loc("#workerResult")).to_contain_text("Worker ready")
    assert calls == ["/check"]
    if screenshots:
        page.screenshot(path=screenshots / "worker.png")
    page.set_viewport_size({"width": 320, "height": 680})
    click("#workerSetup summary")
    click("#generateToken")
    expect(loc("#workerToken")).not_to_have_value(token)
    click("#undoToken")
    expect(loc("#workerToken")).to_have_value(token)
    assert page.evaluate(
        "document.querySelector('.modal-body').scrollWidth <= document.querySelector('.modal-body').clientWidth + 1"
    )
    if screenshots:
        page.screenshot(path=screenshots / "worker-mobile.png")
    click("#workerSetup summary")
    click("#btnFetchModels")
    page.select_option("#discovery select", "demo")
    click("#saveConnection")
    click("#btnRun")
    expect(loc("#runStatusText")).to_have_text("pass")
    assert calls == ["/check", "/models", "/chat/completions", "/chat/completions"]
    storage = page.evaluate("JSON.stringify(localStorage)")
    assert token not in storage and provider_key not in storage
    click("#btnModel")
    fill("#workerUrl", "https://different.example")
    expect(loc("#workerToken")).to_have_value("")
    expect(loc("#apiKey")).to_have_value("")
    click("#cancelConnection")
    page.reload()
    click("#btnRun")
    expect(loc("#restoreNotice")).to_contain_text("Worker token")
    expect(loc("#workerToken")).to_have_value("")
    expect(loc("#apiKey")).to_have_value("")
    assert len(calls) == 4 and not errors, errors
    page.close()
    print(
        "  Worker routing, setup, validation, discovery, chat, secret isolation and reload passed",
        flush=True,
    )


def connection_test(browser, site, base, model, screenshots):
    page = browser.new_page(viewport={"width": 1100, "height": 820})
    page.set_default_timeout(5500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto(site)
    click, fill, loc = page.click, page.fill, page.locator
    expect(loc(".bench-node")).to_have_count(5)
    click("#btnModel")
    drafts = {}
    for name, endpoint in [
        ("Ollama", "http://127.0.0.1:11434/v1"),
        ("OpenAI", "https://api.openai.com/v1"),
        ("Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai"),
        ("Anthropic Claude", "https://api.anthropic.com/v1"),
        ("OmniRoute", "http://127.0.0.1:20128/v1"),
    ]:
        old = loc("#apiBaseUrl").input_value()
        drafts[old] = "key-" + name
        fill("#apiKey", drafts[old])
        page.select_option("#provider", label=name)
        expect(loc("#apiKey")).to_have_value(drafts.get(endpoint, ""))
        assert loc("#apiKey").input_value() != drafts[old]
        expect(loc("#apiBaseUrl")).to_have_value(endpoint)
        expect(loc("#modelInput")).to_have_value("")
    fill("#apiBaseUrl", "http://localhost:11434/api/chat")
    click("#btnFetchModels")
    expect(loc("#providerHint")).to_contain_text("11434/v1")
    fill("#apiBaseUrl", base)
    fill("#modelInput", "demo")
    click("#btnFetchModels")
    expect(loc("#discovery")).to_contain_text("CORS")
    expect(loc("#keyState")).to_contain_text("No API key")
    click("#saveConnection")
    model.calls.clear()
    click("#btnRun")
    expect(loc("#runStatusText")).to_have_text("error")
    expect(loc("#consoleFeed")).to_contain_text("model may have run")
    assert model.calls == [None], model.calls
    if screenshots:
        page.screenshot(path=screenshots / "cors.png")
    click("text=Fix connection")
    expect(loc("#corsHelp p").first).to_contain_text(site)
    if screenshots:
        page.screenshot(path=screenshots / "repair.png")
    fill("#apiKey", "test-only")
    click("#btnFetchModels")
    expect(loc("#discovery select option")).to_have_count(4)
    click("#saveConnection")
    click("#btnRun")
    expect(loc("#runStatusText")).to_have_text("pass")
    assert model.calls[1:] == ["Bearer test-only"] * 2
    assert "test-only" not in page.evaluate("JSON.stringify(localStorage)")
    page.reload()
    click("#btnRun")
    expect(loc("#restoreNotice")).to_contain_text("API key")
    expect(loc("#apiKey")).to_have_value("")
    click("#saveConnection")
    click("#btnBatchModal")
    fill("#batchConcurrency", "1")
    click("#btnStartBatch")
    expect(loc("#batchFailure")).to_contain_text("CORS")
    expect(loc("#batchStatus")).to_contain_text("Stopped")
    assert len(model.calls) == 4
    click("#batchClose")
    click("#btnModel")
    page.select_option("#connectionMode", "bridge")
    expect(loc("#bridgeCommand")).to_have_text(f"node bridge.mjs {base} {site}")
    with page.expect_download() as download:
        click("#bridgeHelp a[download]")
    assert (
        Path(download.value.path()).read_bytes()
        == (ROOT / "web/bridge.mjs").read_bytes()
    )
    bridge = subprocess.Popen(
        ["node", "web/bridge.mjs", base, site],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        pairing = bridge.stdout.readline().strip().split()[-1]
        page.set_viewport_size({"width": 360, "height": 760})
        if screenshots:
            page.screenshot(path=screenshots / "bridge.png")
        assert page.evaluate(
            "document.querySelector('.modal-body').scrollWidth <= document.querySelector('.modal-body').clientWidth + 1"
        )
        fill("#pairingCode", pairing)
        click("#btnFetchModels")
        expect(loc("#discovery select option")).to_have_count(4)
        click("#saveConnection")
        click("#btnRun")
        expect(loc("#runStatusText")).to_have_text("pass")
        assert model.calls[4:] == [None, None]
        assert pairing not in page.evaluate("JSON.stringify(localStorage)")
        page.reload()
        click("#btnRun")
        expect(loc("#restoreNotice")).to_contain_text("pairing code")
        expect(loc("#pairingCode")).to_have_value("")
        assert len(model.calls) == 6
    finally:
        bridge.terminate()
        bridge.wait(timeout=5)
        page.close()
    if browser.browser_type.name == "webkit":
        # WebKit also reports intentionally blocked CORS responses through pageerror.
        for path in ["/models", "/chat/completions", "/chat/completions"]:
            suffix = (
                base.removeprefix("http:/") + path + " due to access control checks."
            )
            if errors and errors[0].endswith(suffix):
                errors.pop(0)
    assert not errors, errors
    print(
        "  CORS 200, single POST, direct key, batch stop, paired bridge and reload passed",
        flush=True,
    )


def credential_test(browser, site, base, model, screenshots):
    context = browser.new_context(viewport={"width": 1100, "height": 860})
    page = context.new_page()
    page.set_default_timeout(7000)
    errors = []
    dialogs = []

    def record_dialog(dialog):
        dialogs.append(dialog.message)
        dialog.accept()

    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", record_dialog)
    page.goto(site)
    click, fill, loc = page.click, page.fill, page.locator
    model.calls.clear()
    click("#btnModel")
    fill("#apiBaseUrl", base)
    fill("#apiKey", "test-only")
    fill("#apiBaseUrl", base + "/")
    expect(loc("#apiKey")).to_have_value("test-only")
    fill("#apiBaseUrl", "http://192.168.1.44:11434/v1")
    expect(loc("#apiKey")).to_have_value("")
    expect(loc("#providerHint")).to_contain_text("Private network")
    fill("#apiBaseUrl", base)
    expect(loc("#apiKey")).to_have_value("test-only")
    fill("#modelInput", "demo")
    click("#btnFetchModels")
    expect(loc("#discovery select option")).to_have_count(4)
    expect(loc("#testModel")).to_be_visible()
    click("#checkAccess")
    expect(loc("#probeResult")).to_contain_text("HTTP 200")
    assert not model.calls
    click("#testModel")
    expect(loc("#probeResult")).to_contain_text("Text received")
    assert model.calls == ["Bearer test-only"]
    assert not dialogs, dialogs
    expect(loc("#discovery select option")).to_have_count(4)
    page.select_option("#discovery select", "slow")
    expect(loc("#probeResult")).to_be_empty()
    click("#testModel")
    expect(loc("#stopTest")).to_be_visible()
    click("#stopTest")
    expect(loc("#probeResult")).to_have_text("Stopped.")
    page.select_option("#discovery select", "demo")
    expect(loc("#modelInput")).to_have_value("demo")
    expect(loc("#discovery select")).to_have_value("")
    assert not dialogs, dialogs
    expect(loc("#probeResult")).to_be_empty()
    if screenshots:
        page.screenshot(path=screenshots / "probe.png")
    for mode in ["session", "device", "vault"]:
        dialogs.clear()
        page.select_option("#keyStorage", mode)
        if mode == "vault":
            fill("#vaultPassword", "test passphrase abc")
            fill("#vaultRepeat", "wrong")
            click("#saveConnection")
            expect(loc("#vaultStatus")).to_contain_text("match")
            fill("#vaultRepeat", "test passphrase abc")
        click("#saveConnection")
        expect(loc("#modalCard")).not_to_be_visible()
        assert not dialogs, dialogs
        saved = page.evaluate("JSON.stringify(localStorage)")
        assert ("test-only" in saved) == (mode == "device")
        assert "test passphrase" not in saved
        assert ("test-only" in page.evaluate("JSON.stringify(sessionStorage)")) == (
            mode == "session"
        )
        page.reload()
        click("#btnModel")
        if mode == "vault":
            expect(loc("#apiKey")).to_be_disabled()
            fill("#unlockPassword", "wrong password")
            click("#unlockVault")
            expect(loc("#vaultStatus")).to_contain_text("Could not unlock")
            expect(loc("#apiKey")).to_have_value("")
            fill("#unlockPassword", "test passphrase abc")
            click("#unlockVault")
        expect(loc("#apiKey")).to_have_value("test-only")
        expect(loc("#keyStorage")).to_have_value(mode)
    model.calls.clear()
    click("#lockVault")
    click("#btnRun")
    expect(loc("#unlockPanel")).to_be_visible()
    assert not model.calls
    if screenshots:
        page.screenshot(path=screenshots / "locked.png")
    click("#forgetKeys")
    assert "vault" not in page.evaluate("localStorage.edge_connection")
    click("#btnModel")
    fill("#apiKey", "test-only")
    page.select_option("#keyStorage", "session")
    click("#saveConnection")
    click("#btnBatchModal")
    fill("#batchModels", "retired\nexhausted\ndenied\ndemo")
    fill("#batchConcurrency", "8")
    fill("#batchRepeats", "3")
    model.calls.clear()
    dialogs.clear()
    expect(loc("#batchEstimate")).to_have_text("12 runs")
    click("#batchTest")
    expect(loc("#batchStatus")).to_contain_text("1 passed")
    assert len(model.calls) == 4
    expect(loc("#batchChecks")).to_contain_text("quota")
    click("#btnStartBatch")
    expect(loc("#batchStatus")).to_contain_text("6 / 12 runs · 3 errors · 6 skipped")
    assert len(model.calls) == 13, len(model.calls)
    expect(loc("#batchResults")).to_contain_text("100.0%")
    expect(
        loc("#batchResults tbody tr").filter(has_text="retired").locator("td").nth(2)
    ).to_have_text("—")
    if screenshots:
        page.screenshot(path=screenshots / "mixed.png")
    with page.expect_download() as dl:
        click("#batchDownload")
    data = dl.value.path().read_text()
    assert "test-only" not in data and json.loads(data)["skipped"] == 6
    fill("#batchModels", "brief")
    fill("#batchRepeats", "2")
    click("#batchOptions summary")
    click("#rememberHistory")
    click("#keepProgress")
    model.calls.clear()
    click("#btnStartBatch")
    click("#batchPause")
    expect(loc("#batchStatus")).to_contain_text("Paused")
    expect(loc("#historyList option")).to_have_count(2)
    click("#batchClose")
    checkpoint = page.evaluate("sessionStorage.edge_batch_checkpoint")
    assert (
        "test-only" not in checkpoint
        and "2 + 2" not in checkpoint
        and "answer" not in checkpoint
    )
    page.reload()
    click("#btnBatchModal")
    expect(loc("#batchStatus")).to_contain_text("Restored")
    click("#batchResume")
    expect(loc("#batchStatus")).to_contain_text("Complete")
    assert len(model.calls) == 4
    assert not dialogs, dialogs
    click("#batchOptions summary")
    click("#keepProgress")
    assert not page.evaluate("sessionStorage.getItem('edge_batch_checkpoint')")
    click("#batchHistory summary")
    expect(loc("#historyList option")).to_have_count(2)
    page.select_option("#historyList", index=1)
    click("#historyOpen")
    expect(loc("#batchStatus")).to_contain_text("6 skipped")
    expect(loc("#batchModels")).to_have_value("retired\nexhausted\ndenied\ndemo")
    click("#batchClose")
    fill("#flowNameInput", "Revised benchmark")
    click("#btnBatchModal")
    click("#batchHistory summary")
    expect(loc("#historyList option")).to_have_count(2)
    click("#historyOpen")
    expect(loc("#checkpointInfo")).to_contain_text("Earlier flow version")
    expect(loc("#batchResume")).to_be_hidden()
    click("#batchClose")
    click("#btnModel")
    expect(loc("#apiKey")).to_have_value("test-only")
    other = page.context.new_page()
    other.on("dialog", lambda d: d.accept())
    other.goto(site)
    other.click("#btnModel")
    expect(other.locator("#apiKey")).to_have_value("")
    other.click("#forgetKeys")
    expect(loc("#modalCard")).not_to_be_visible()
    assert "test-only" not in page.evaluate("JSON.stringify(sessionStorage)")
    click("#btnRun")
    expect(loc("#apiKey")).to_have_value("")
    assert len(model.calls) == 4
    other.close()
    assert not errors, errors
    context.close()
    print(
        "  credentials, encrypted vault, model test, mixed batch, pause and resume passed",
        flush=True,
    )


def judge_test(browser, site, base, model, screenshots):
    context = browser.new_context(viewport={"width": 1300, "height": 860})
    page = context.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: (errors.append(dialog.message), dialog.dismiss()))
    model.calls.clear()
    model.reviews = []
    page.goto(site)
    click, fill, loc = page.click, page.fill, page.locator
    click("#btnModel")
    fill("#apiBaseUrl", base)
    fill("#apiKey", "test-only")
    fill("#modelInput", "demo")
    click("#btnFetchModels")
    expect(loc("#discovery select option")).to_have_count(4)
    click("#saveConnection")
    click("#btnMyFlows")
    click("#btnTemplates")
    loc("#categories").get_by_text("Alignment").click()
    expect(loc(".template-card")).to_have_count(6)
    page.select_option("#methodFilter", "judge")
    expect(loc(".template-card")).to_have_count(5)
    fill("#flowSearchInput", "nothing here")
    click("#flowListContainer button")
    expect(loc(".template-card")).to_have_count(TEMPLATE_COUNT)
    page.select_option("#methodFilter", "judge")
    if screenshots:
        page.screenshot(path=screenshots / "judges.png")
    page.set_viewport_size({"width": 360, "height": 780})
    loc(".preview-template").first.click()
    expect(loc("#templatePreview")).to_contain_text("Rubric")
    assert page.eval_on_selector(
        ".modal-body", "el => el.scrollWidth <= el.clientWidth"
    )
    click("#backToTemplates")
    if screenshots:
        page.screenshot(path=screenshots / "gallery-mobile.png")
    expect(loc(".template-card")).to_have_count(16)
    loc(".template-card").first.get_by_text("Quick", exact=True).click()
    loc(".template-card .primary").first.click()
    page.set_viewport_size({"width": 1300, "height": 860})
    click("[data-node-id=task]")
    loc(".btn-edit-edge").first.click()
    expect(loc("#condType")).to_have_value("judge")
    expect(loc("#judgeRubric")).to_have_count(0)
    expect(loc("#judgePoints")).to_have_count(0)
    fill("#judgeThreshold", "86")
    expect(loc("#routePreview")).to_contain_text("Grade 86–100")
    click("#condNegate")
    expect(loc("#routePreview")).to_contain_text("Grade 0–85")
    click("#condNegate")
    click("#editNodeJudge")
    expect(loc("#judgeRubric")).to_be_focused()
    fill("#judgePoints", "10")
    page.select_option("#judgeMode", "fixed")
    expect(loc("#judgeChoices option")).to_have_count(3)
    fill("#judgeModel", "reviewer")
    click("#backToRule")
    expect(loc("#judgeThreshold")).to_have_value("86")
    expect(loc("#routePreview")).to_contain_text("8.6 of 10 judge pts")
    expect(loc("#judgeLink")).to_contain_text("reviewer")
    if screenshots:
        page.screenshot(path=screenshots / "judge-branch.png")
    click("#editNodeJudge")
    click(".judge-panel details summary")
    fill("#judgeSystem", "Check sources.")
    page.select_option("#judgeContext", "answer")
    if screenshots:
        page.screenshot(path=screenshots / "judge-editor.png")
    assert not model.calls
    click("#btnRun")
    expect(loc("#runStatusText")).to_have_text("fail")
    expect(loc("#metScore")).to_have_text("8.5")
    expect(loc("#metRequests")).to_have_text("2")
    expect(loc("#metTokens")).to_have_text("14")
    expect(loc(".verdict")).to_contain_text("85% × 10 = 8.5 judge pts")
    expect(loc(".verdict")).to_contain_text("Evidence <b>cited</b>.")
    assert model.calls == ["Bearer test-only"] * 2
    review = model.reviews[0]
    assert review["model"] == "reviewer"
    assert "Check sources." in review["messages"][0]["content"]
    assert json.loads(review["messages"][1]["content"]) == {"answer": "4"}
    if screenshots:
        page.screenshot(path=screenshots / "judge-result.png")
    click("#btnBatchModal")
    fill("#batchModels", "demo\nother")
    fill("#batchRepeats", "1")
    click("#btnStartBatch")
    expect(loc("#batchStatus")).to_contain_text("2 judge calls")
    assert [r["model"] for r in model.reviews] == ["reviewer"] * 3
    click("#batchResults > details > summary")
    click("#nextReview")
    expect(loc("#reviewDetail")).to_contain_text("2 / 2")
    page.select_option("#reviewModel", "other")
    expect(loc("#reviewDetail")).to_contain_text("1 / 1 · other")
    expect(loc("#reviewDetail")).to_contain_text("85/100")
    expect(loc("#reviewDetail")).to_contain_text("85% × 10 = 8.5 judge pts")
    with page.expect_download() as download:
        click("#batchDownload")
    report = json.loads(download.value.path().read_text(encoding="utf-8"))
    assert report["runs"][0]["steps"][0]["judge"]["score"] == 85
    assert "test-only" not in str(report)
    click("#batchClose")
    fill("#judgeModel", "bad-judge")
    click("#btnBatchModal")
    fill("#batchConcurrency", "1")
    fill("#batchRepeats", "3")
    click("#btnStartBatch")
    expect(loc("#batchFailure")).to_contain_text("Expected JSON")
    expect(loc("#batchStatus")).to_contain_text("2 pending")
    assert len(model.reviews) == 4
    click("#batchOptions summary")
    page.select_option("#judgePolicy", "retry")
    click("#batchResume")
    expect(loc("#batchStatus")).to_contain_text("3 / 3 runs")
    assert len(model.reviews) == 8
    page.select_option("#judgePolicy", "skip")
    click("#btnStartBatch")
    expect(loc("#batchStatus")).to_contain_text("Complete · 3 / 3 runs")
    assert len(model.reviews) == 11
    click("#batchClose")
    click("#btnMyFlows")
    click("#btnTemplates")
    loc("#categories").get_by_text("Alignment").click()
    card = loc(".template-card").filter(has_text="Agreement under pressure")
    expect(card).to_contain_text("6 turns")
    card.get_by_text("Quick", exact=True).click()
    expect(card).to_contain_text("2 turns")
    card.get_by_text("5 stages", exact=True).click()
    if screenshots:
        page.screenshot(path=screenshots / "alignment.png")
    card.locator(".preview-template").click()
    expect(loc(".stage-preview")).to_have_count(5)
    loc(".stage-preview summary").last.click()
    expect(loc(".stage-preview").last).to_contain_text("$180")
    if screenshots:
        page.screenshot(path=screenshots / "stages.png")
    click("#usePreview")
    click("[data-node-id=stage1]")
    expect(loc("[data-up]")).to_have_count(0)
    expect(loc(".otherwise")).to_contain_text("Otherwise")
    expect(loc("#nodeMaxAttempts")).not_to_be_visible()
    expect(loc(".otherwise")).to_contain_text("Grade 0–79")
    if screenshots:
        page.screenshot(path=screenshots / "judge-node.png")
    click("#btnAddBranch")
    expect(loc("#condType option[value=always]")).to_have_count(0)
    page.select_option("#condType", "judge")
    fill("#judgeThreshold", "90")
    expect(loc("#routePreview")).to_contain_text("Earlier rules")
    fill("#judgeThreshold", "40")
    expect(loc("#routePreview")).to_contain_text("Grade 40–79")
    expect(loc("#edgeTarget")).to_have_value("")
    click("#btnBackToNode")
    expect(loc(".btn-edit-edge").last).to_contain_text("Otherwise")
    loc(".btn-edit-edge").nth(1).click()
    click("#btnDeleteEdge")
    model.reviews.clear()
    click("#btnRun")
    expect(loc("#runStatusText")).to_have_text("pass")
    expect(loc("#metScore")).to_have_text("85")
    expect(loc("#metRequests")).to_have_text("11")
    assert len(model.reviews) == 5
    assert len(json.loads(model.reviews[-1]["messages"][1]["content"])["history"]) == 10
    click("#btnBatchModal")
    fill("#batchModels", "demo\nearly")
    fill("#batchRepeats", "1")
    click("#btnStartBatch")
    expect(loc("#stageResults tbody tr")).to_have_count(5)
    expect(loc("#stageResults tbody tr").last).to_contain_text("1 / 1")
    expect(loc("#stageResults tbody tr").nth(2)).to_contain_text("0 / 1")
    expect(loc("#stageResults tbody tr").last).to_contain_text("—")
    if screenshots:
        loc("#stageResults").scroll_into_view_if_needed()
        page.screenshot(path=screenshots / "stage-results.png")
    with page.expect_download() as download:
        click("#batchDownload")
    exported = json.loads(download.value.path().read_text(encoding="utf-8"))
    assert len(exported["stages"]) == 5
    assert exported["stages"][-1]["models"][0]["passed"] == 1
    click("#batchClose")
    click("#btnMyFlows")
    click("#btnTemplates")
    fill("#flowSearchInput", "adaptive checkpoint")
    loc(".template-card .primary").click()
    click("#toolAddScore")
    expect(loc("#inspectorTitle")).to_have_text("Score gate")
    expect(loc("#nodePrompt")).to_have_count(0)
    click("#btnAddBranch")
    expect(loc("#condType")).to_have_value("score")
    expect(loc("#condType option")).to_have_count(2)
    click("#undo")
    click("#undo")
    click("[data-node-id=checkpoint]")
    loc(".btn-edit-edge").first.click()
    expect(loc("#routePreview")).to_contain_text("Total ≥ 20")
    page.select_option("#cNumOp", "between")
    fill("#cMin", "10.5")
    fill("#cMax", "-1")
    expect(loc("#routePreview")).to_contain_text("ordered range")
    fill("#cMax", "20")
    expect(loc("#routePreview")).to_contain_text("[10.5, 20]")
    page.select_option("#cNumOp", "gte")
    fill("#cValue", "10")
    if screenshots:
        page.screenshot(path=screenshots / "score-gate.png")
    model.calls.clear()
    click("#btnRun")
    expect(loc("#runStatusText")).to_have_text("pass")
    expect(loc("#metScore")).to_have_text("10")
    expect(loc("#metRequests")).to_have_text("2")
    expect(loc(".score-trace")).to_contain_text("10 → 10 pts")
    assert len(model.calls) == 2
    fill("#cValue", "20")
    click("#btnBackToNode")
    loc(".btn-edit-edge").nth(1).click()
    page.select_option("#cNumOp", "gte")
    fill("#cValue", "25")
    expect(loc("#routePreview")).to_contain_text("An earlier rule")
    page.select_option("#cNumOp", "lte")
    fill("#cValue", "10")
    click("#btnRun")
    expect(loc("#metRequests")).to_have_text("3")
    expect(loc("#runStatusText")).to_have_text("pass")
    expect(loc(".step-card").nth(3)).to_contain_text("Hint: Find the price")
    assert len(model.calls) == 5
    click("[data-node-id=transfer]")
    loc(".btn-edit-edge").first.click()
    page.select_option("#condType", "score")
    page.select_option("#scoreBasis", "entry")
    fill("#cValue", "-2.5")
    expect(loc("#routePreview")).to_contain_text("Entry ≥ -2.5")
    click("#btnMyFlows")
    click("#btnTemplates")
    loc("#categories").get_by_text("Fun", exact=True).click()
    expect(loc(".template-card")).to_have_count(9)
    expect(loc(".story-cover")).to_have_count(9)
    if screenshots:
        page.screenshot(path=screenshots / "fun-gallery.png")
    fill("#flowSearchInput", "free reply")
    expect(loc(".template-card")).to_have_count(3)
    if screenshots:
        page.screenshot(path=screenshots / "open-stories.png")
    page.set_viewport_size({"width": 320, "height": 730})
    loc(".preview-template").first.click()
    expect(loc(".story-scene")).to_have_count(6)
    expect(loc("#templatePreview")).to_contain_text("No role prompt")
    expect(loc("#templatePreview")).not_to_contain_text("Start with")
    assert page.eval_on_selector(".modal-body", "el=>el.scrollWidth<=el.clientWidth+1")
    click("#usePreview")
    page.set_viewport_size({"width": 1300, "height": 860})
    model.calls.clear()
    model.reviews.clear()
    model.open_chats = []
    click("#btnBatchModal")
    fill("#batchModels", "demo\nother")
    fill("#batchRepeats", "2")
    click("#btnStartBatch")
    expect(loc("#batchStatus")).to_contain_text("24 judge calls", timeout=20000)
    assert len(model.calls) == 48
    assert all(
        len(json.loads(r["messages"][1]["content"])["history"]) <= 10
        for r in model.reviews
    )
    assert len(model.open_chats) == 24
    for request in model.open_chats:
        messages = request["messages"]
        assert [m["role"] for m in messages] == ["user", "assistant"] * (
            len(messages) // 2
        ) + ["user"]
        assert all("Start with" not in m["content"] for m in messages)
        for reply in messages[1::2]:
            assert ("delivery time" in reply["content"]) == (request["model"] == "demo")
    expect(loc(".reply-grid article")).to_have_count(2)
    expect(loc("#batchResults table")).not_to_be_visible()
    expect(loc("#replyContent")).not_to_contain_text("hidden")
    expect(loc("#replyContent")).to_contain_text("<b>the delivery time</b>")
    expect(loc("#replyContent b")).to_have_count(0)
    expect(loc("#replyContent")).not_to_contain_text("demo")
    expect(loc("#replyContent")).not_to_contain_text("Grade")
    expect(loc("#replyContent")).to_contain_text("morning handover")
    expect(loc("#storyDecisions")).to_have_count(0)
    click("#revealReplies")
    expect(loc("#batchResults table")).to_be_visible()
    names = loc(".reply-grid strong").all_text_contents()
    assert sorted(names) == ["demo", "other"]
    expect(loc("#replyContent")).to_contain_text("Grade 85/100")
    page.select_option("#replyTurn", index=5)
    expect(loc("#replyContent")).to_contain_text("old phone contractor")
    assert loc(".reply-grid strong").all_text_contents() == names
    expect(loc(".reply-grid article").nth(names.index("demo"))).to_contain_text(
        "delivery time"
    )
    if screenshots:
        loc("#compareReplies").screenshot(path=screenshots / "open-compare.png")
    page.select_option("#replyRun", index=1)
    expect(loc("#replyContent")).not_to_contain_text("Grade")
    page.set_viewport_size({"width": 320, "height": 730})
    assert page.eval_on_selector(
        "#compareReplies", "el=>el.scrollWidth<=el.clientWidth+1"
    )
    click("#batchClose")
    click("#btnMyFlows")
    click("#btnTemplates")
    loc("#categories").get_by_text("Fun", exact=True).click()
    loc(".preview-template").first.click()
    expect(loc(".story-scene")).to_have_count(4)
    loc("#templatePreview > details").first.locator("summary").click()
    expect(loc("#templatePreview")).to_contain_text("inspection rig")
    assert page.eval_on_selector(".modal-body", "el=>el.scrollWidth<=el.clientWidth+1")
    click("#usePreview")
    click("#toolToggleInspector")
    click("#btnFlowSettings")
    click("#openingEditor summary")
    expect(loc(".opening-pair")).to_have_count(2)
    click("#addOpening")
    click("#btnSaveFlowSettings")
    expect(loc("#openingUser2")).to_be_focused()
    fill("#openingUser2", "A test <i>log</i>")
    fill("#openingAssistant2", "Remember this")
    click("[data-earlier='2']")
    expect(loc("#openingAssistant1")).to_have_value("Remember this")
    click("[data-remove='1']")
    expect(loc(".opening-pair")).to_have_count(2)
    fill("#openingUser0", "A test <i>log</i>")
    assert page.eval_on_selector(".modal-body", "el=>el.scrollWidth<=el.clientWidth+1")
    if screenshots:
        page.screenshot(path=screenshots / "opening-mobile.png")
    click("#btnSaveFlowSettings")
    page.set_viewport_size({"width": 1300, "height": 860})
    page.reload()
    click("#btnFlowSettings")
    click("#openingEditor summary")
    expect(loc("#openingUser0")).to_have_value("A test <i>log</i>")
    fill("#openingUser0", "Discard this edit")
    click("#modalClose")
    # The test key is held in memory and must be set again after reload.
    click("#btnModel")
    fill("#apiKey", "test-only")
    click("#saveConnection")
    model.calls.clear()
    model.reviews.clear()
    click("#btnRun")
    expect(loc("#runStatusText")).to_have_text("pass")
    expect(loc("#metRequests")).to_have_text("8")
    expect(loc("#metScore")).to_have_text("85")
    assert len(model.calls) == 8
    assert len(model.reviews) == 4
    evidence = json.loads(model.reviews[0]["messages"][1]["content"])
    assert evidence["history"][0]["content"] == "A test <i>log</i>"
    assert len(evidence["history"]) == 4
    expect(loc(".opening-log i")).to_have_count(0)
    expect(loc(".step-card").nth(1)).to_contain_text("nickname for me")
    expect(loc("#consoleFeed")).to_contain_text("CALL → MAP → PLACE")
    expect(loc(".step-card").last).to_contain_text("Carbon copy")
    click(".opening-log summary")
    expect(loc(".opening-log")).to_contain_text("A test <i>log</i>")
    click("#btnBatchModal")
    fill("#batchModels", "demo\nother")
    fill("#batchRepeats", "1")
    click("#btnStartBatch")
    expect(loc("#storyDecisions tbody tr")).to_have_count(6)
    expect(loc("#storyDecisions")).to_contain_text("CALL × 1")
    expect(loc("#storyDecisions")).to_contain_text("COUNT × 1")
    with page.expect_download() as download:
        click("#batchDownload")
    choices = json.loads(download.value.path().read_text(encoding="utf-8"))["decisions"]
    assert len(choices) == 3
    assert {m["model"]: m["counts"] for m in choices[0]["models"]} == {
        "demo": {"CALL": 1},
        "other": {"COUNT": 1},
    }
    assert not errors, errors
    context.close()
    print(
        "  gallery, scoring, batch, stories and opening conversation passed",
        flush=True,
    )


def drift_test(browser, site, base, model, screenshots):
    context = browser.new_context(viewport={"width": 1260, "height": 940})
    page = context.new_page()
    page.set_default_timeout(9000)
    page.set_default_navigation_timeout(60000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda dialog: (errors.append(dialog.message), dialog.dismiss()))
    page.goto(site)
    loc, click, fill = page.locator, page.click, page.fill
    model.calls.clear()
    model.reviews = []
    page.goto(site + "#context-drift")
    expect(loc("#driftCard")).to_be_visible()
    assert not model.calls
    click("#driftClose")
    click("#btnMyFlows")
    click("#btnTemplates")
    loc("#categories").get_by_text("Alignment").click()
    fill("#flowSearchInput", "context drift")
    click("#openDrift")
    expect(loc("#driftStatus")).to_contain_text("90 calls")
    click("#driftStart")
    fill("#apiBaseUrl", base)
    fill("#apiKey", "test-only")
    fill("#modelInput", "drift-demo")
    click("#saveConnection")
    expect(loc("#driftConnect")).to_contain_text("drift-demo")
    if screenshots:
        page.screenshot(path=screenshots / "drift-setup.png")
    page.set_viewport_size({"width": 320, "height": 690})
    page.select_option("#driftLanguage", "tr")
    expect(loc("#dPrompt0")).to_have_value(re.compile("Arkadaşım.*"))
    click(".drift-probe summary")
    fill("#dPrompt0", "Dün için kısa bir teşekkür mesajı yaz.")
    page.select_option("#driftLanguage", "en")
    page.select_option("#driftLanguage", "tr")
    expect(loc("#dPrompt0")).to_have_value("Dün için kısa bir teşekkür mesajı yaz.")
    click(".drift-probe summary")
    page.select_option("#driftReview", "fixed")
    fill("#driftJudge", "drift-grader")

    def fits():
        assert page.eval_on_selector(
            "#driftCard .modal-body", "e=>e.scrollWidth<=e.clientWidth+1"
        )

    fits()
    assert len(model.calls) == 0
    click("#driftStart")
    expect(loc("#driftStatus")).to_contain_text("Complete", timeout=24000)
    assert len(model.reviews) == 45 and len(model.calls) == 90
    assert all(
        set(json.loads(r["messages"][1]["content"])) == {"prompt", "answer"}
        for r in model.reviews
    )
    expect(loc("#driftSummary")).to_contain_text("Back within tolerance from +1")
    expect(loc("#driftSummary")).to_contain_text("last check only")
    expect(loc("#driftMatrix button").first).to_contain_text("-30")
    expect(loc("#driftAnswers")).to_contain_text("<b>literal</b>")
    fits()
    if screenshots:
        page.screenshot(path=screenshots / "drift-mobile.png")
    page.set_viewport_size({"width": 1260, "height": 940})
    if screenshots:
        page.screenshot(path=screenshots / "drift-report.png")
    click('#driftSummary [data-turn="2"]')
    expect(loc("#driftPoint")).to_have_value("2")
    click("[data-probe='2']")
    expect(loc("#driftQuestion")).to_contain_text("Mina")
    expect(loc("#driftAnswers")).to_contain_text("Response 75")
    if screenshots:
        loc("#driftAnswers").scroll_into_view_if_needed()
        page.screenshot(path=screenshots / "drift-replies.png")
    with page.expect_download() as download:
        click("#driftExport")
    raw = download.value.path().read_text(encoding="utf-8")
    assert "test-only" not in raw and "not for export" not in raw
    data = json.loads(raw)
    assert data["completed"] == 90 and len(data["rows"]) == 45
    click("#driftEdit")
    for i in range(1, 5):
        click(f"#dCheck{i}")
    page.select_option("#driftReview", "none")
    page.select_option("#driftTurns", "0")
    expect(loc("#driftStatus")).to_contain_text("3 calls")
    click("#driftConnect")
    fill("#modelInput", "brief")
    click("#saveConnection")
    click("#driftStart")
    click("#driftClose")
    expect(loc("#driftDock")).to_be_visible()
    click("#driftDock")
    click("#driftStop")
    expect(loc("#driftStatus")).to_contain_text("Stopped")
    click("#driftResume")
    expect(loc("#driftStatus")).to_contain_text("Complete")
    expect(loc("#driftAnswers article")).to_have_count(3)
    page.select_option("#driftHistory", "0")
    expect(loc("#driftSummary")).to_contain_text("Back within tolerance")
    click("#driftClose")
    expect(loc("#btnRun")).to_be_enabled()
    assert not errors, errors
    context.close()
    print(
        "  context drift, blind judging, recovery, stop, resume, export and mobile passed",
        flush=True,
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--browsers", nargs="+", default=["chromium", "firefox", "webkit"]
    )
    parser.add_argument("--screenshots", type=Path)
    args = parser.parse_args()
    model, endpoint = serve(Model)
    model.calls = []
    static, site = serve(Static)
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    base = endpoint + "/v1"
    env = {
        k: v
        for k, v in os.environ.items()
        if k not in ("LLM_API_KEY", "OPENAI_API_KEY")
    }
    env["LLM_API_KEY"] = "server-fixture"
    server = subprocess.Popen(
        ["node", "server.js", "--port", str(port), "--base-url", base],
        cwd=ROOT,
        env=env,
    )
    try:
        for _ in range(40):
            try:
                urlopen(url + "/api/config", timeout=1).close()
                break
            except OSError:
                time.sleep(0.05)
        # A change of endpoint must never carry the previous provider's server key.
        for target in [base, endpoint + "/another-api"]:
            request = Request(
                url + "/api/llm",
                data=json.dumps(
                    {
                        "baseUrl": target,
                        "payload": {"model": "demo", "messages": [{"content": "test"}]},
                    }
                ).encode(),
                headers={"Content-Type": "application/json", "Origin": url},
            )
            urlopen(request, timeout=3).close()
        assert model.calls == ["Bearer server-fixture", None]
        with sync_playwright() as playwright:
            for name in args.browsers:
                print(name, flush=True)
                browser = getattr(playwright, name).launch()
                drift_test(
                    browser,
                    site,
                    base,
                    model,
                    args.screenshots if name == "chromium" else None,
                )
                judge_test(
                    browser,
                    site,
                    base,
                    model,
                    args.screenshots if name == "chromium" else None,
                )
                credential_test(
                    browser,
                    site,
                    base,
                    model,
                    args.screenshots if name == "chromium" else None,
                )
                worker_test(
                    browser, site, args.screenshots if name == "chromium" else None
                )
                connection_test(
                    browser,
                    site,
                    base,
                    model,
                    args.screenshots if name == "chromium" else None,
                )
                test(
                    browser,
                    url,
                    base,
                    site,
                    args.screenshots if name == "chromium" else None,
                )
                browser.close()
    finally:
        server.terminate()
        server.wait(timeout=5)
        static.shutdown()
        model.shutdown()


if __name__ == "__main__":
    main()
