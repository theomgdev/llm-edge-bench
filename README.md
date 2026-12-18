# 🐴 LLM Edge Bench

> **Interactive Branching Graph Workbench for LLM Decision Trees, Recovery Loops & Multi-Turn State Evals.**

[![CI](https://github.com/theomgdev/llm-edge-bench/actions/workflows/ci.yml/badge.svg)](https://github.com/theomgdev/llm-edge-bench/actions/workflows/ci.yml)
[![GitHub Pages](https://github.com/theomgdev/llm-edge-bench/actions/workflows/deploy-pages.yml/badge.svg)](https://theomgdev.github.io/llm-edge-bench/)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

🌐 **Live Demo**: [https://theomgdev.github.io/llm-edge-bench/](https://theomgdev.github.io/llm-edge-bench/)

![LLM Edge Bench Screenshot](docs/assets/hero.png)

Most LLM benchmarks test single-turn isolation: *Ask Question → Get Answer → Grade 0/1*.  
They cannot measure **how models recover from errors**, whether they can self-correct when guided down a fallback path, or whether they can maintain coherence across non-linear state graphs.

**LLM Edge Bench** lets you design evaluation flows as interactive directed graphs:
- **Questions are nodes**, **answers are edges**.
- Edges branch on rich conditions: exact match, word boundary, numeric comparisons (`= 4`, `> 10`, `between 5..10`), regular expressions with capture groups, JSON path validation, character length, or custom JS expressions.
- **Cycles are first-class**: asking *"2+2 = ?"* until the model answers `4` is an explicit loop with a configurable attempt budget.
- **Failures branch to remediation**: when a model fails, route it to an *"Explain your calculation"* branch, inject hints, or restart the ladder.
- **Dynamic State & Variable Forwarding**: Named regex captures (`(?<code>\d{4})`), JSON fields, or step outputs are automatically interpolated into downstream node prompts as `{{code}}`, `{{$code}}`, or `{{lastAnswer}}`.

---

## Highlights

- **No runtime dependencies**. Node.js 18+ serves native ES modules and a DOM/SVG editor. Editing works offline with a local server. Evaluation needs an accessible model endpoint.
- **Interactive graph editor**. Drag nodes, draw branches, pan, zoom, arrange and undo edits. Small screens open in [list view](docs/assets/mobile.png) with a switch to the graph.
- **LLM judge**. Score a response against a rubric, branch on approval, or do both with one review. Use the current candidate or another model on the same connection.
- **Live execution**. Active nodes and branches light up as the console records responses, decisions, scores and captured variables.
- **Autosave and library**. Edits save to this browser. If storage is unavailable, export a copy from Library.
- **Full Engine Control from UI**:
  - **Memory Policy**: `conversation` (carries full branch history down the path), `window` (sliding N turns), or `isolated` (clean slate on every node).
  - **Failed Attempt Memory**: `keep` (model sees previous wrong answer), `drop` (wrong attempts wiped from prompt context on retry), or `summary` (collapsed into a short note).
  - **Trial Counter**: Toggleable `[Attempt 2/5]` injected into prompt prefix, suffix, or system message so models see retry progression.
  - **Cache Buster**: Optional nonce injection (`user` parameter or system note) preventing reverse proxies (e.g. Omniroute) from returning cached identical responses during retry loops.
  - **Budgets**: Per-node attempt limits, global step budget, and execution timeout.
- **Batch Comparative Benchmarking**: Run any flow across N models × M repetitions with concurrent execution and get a side-by-side pass-rate, retry count, and average score table.
- **OpenAI-Compatible**: Works with Ollama, Omniroute, vLLM, OpenAI, Groq, Anthropic proxies, OpenRouter, or any `/v1/chat/completions` provider.

---

## Quick Start

```bash
# 1. Clone / enter directory
git clone https://github.com/theomgdev/llm-edge-bench.git
cd llm-edge-bench

# 2. Run the engine and scenario tests
npm test

# 3. Start workbench server
npm start
```

Open **`http://127.0.0.1:8787/`** in your browser.

For an authenticated API, set `LLM_API_KEY` in the terminal environment and pin the API base URL when starting the server.

```bash
node server.js --port 8787 --base-url http://127.0.0.1:20128/v1
```

## Connect from the hosted workbench

Open [LLM Edge Bench](https://theomgdev.github.io/llm-edge-bench/) and click the model name. Choose a preset or enter a custom **OpenAI-compatible** base URL. The workbench adds `/models` for discovery and `/chat/completions` for runs. A model list confirms discovery access only. If the provider omits this endpoint, enter the model ID manually.

| Provider | Base URL | What to check |
| --- | --- | --- |
| OmniRoute | `http://127.0.0.1:20128/v1` | Use the gateway key if required. A gateway can process anonymous requests while blocking the browser from reading the result. |
| [Ollama](https://docs.ollama.com/api/openai-compatibility) | `http://127.0.0.1:11434/v1` | Start the server and choose an installed model. |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) | `http://127.0.0.1:1234/v1` | Start the developer server and load a model. |
| [OpenAI](https://platform.openai.com/docs/api-reference/chat/create) | `https://api.openai.com/v1` | Choose a model supporting Chat Completions. |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/openai) | `https://generativelanguage.googleapis.com/v1beta/openai` | Use the OpenAI compatibility route with a Gemini API key. |
| [Anthropic Claude](https://platform.claude.com/docs/en/api/openai-sdk) | `https://api.anthropic.com/v1` | Use a workspace-scoped Developer API key. Accounts requiring extra workspace headers need a gateway. |
| [OpenRouter](https://openrouter.ai/docs/quickstart) | `https://openrouter.ai/api/v1` | Use the full provider/model ID. |
| [Groq](https://console.groq.com/docs/openai) | `https://api.groq.com/openai/v1` | Pick a hosted chat model. |
| [DeepSeek](https://api-docs.deepseek.com/) | `https://api.deepseek.com` | Use a DeepSeek API key. |

### Choose a connection

- **Auto** uses Direct on the hosted site and Local server with `npm start`. The route preview shows who receives your requests. A failed call never silently changes the route.
- **Direct** works when the API allows this site's origin. For loopback APIs, grant local network access if prompted. While the connection dialog is open, switching back to the same API, route and Worker restores its draft credentials. Saving keeps one active connection. Pairing codes always expire on reload.
- **Cloudflare Worker** connects to a remote HTTPS API through a personal [Worker](worker/README.md). Use **Set up a personal Worker** in the connection dialog to generate your token and deploy. **Check Worker** verifies the token and selected destination without sending the provider key or a prompt. For APIs on your own computer, choose Local bridge.
- **Local bridge** keeps the hosted interface and routes requests through your own computer. Download `bridge.mjs` from the connection dialog, install Node.js 18+ and run the displayed command in the download folder. With the repository, use `npm run bridge` for OmniRoute or `npm run bridge -- http://127.0.0.1:11434/v1` for Ollama. Verify the target and site in the terminal, paste the complete pairing code, then save. Keep the terminal open. Stop with Ctrl+C.
- For cloud providers, keep the API key in a terminal environment variable named `EDGE_BRIDGE_API_KEY`. Run e.g. `npm run bridge -- https://api.openai.com/v1 --use-env-key`. Leave the browser key field empty. The bridge reads that variable only with the explicit flag.
- If local network access is blocked, run `npm start` and use [the local workbench](http://127.0.0.1:8787/). Export and import your flow when moving between sites. Browser storage is separate for each origin.

The standalone bridge listens only on `127.0.0.1` with a fresh port and pairing secret. It accepts one site origin and one API base per session. Only model discovery and chat are forwarded. Loopback and private LAN addresses (RFC 1918 IPv4 and unique local IPv6) can use HTTP. Use HTTPS for public APIs. If a browser blocks direct HTTP on a LAN, select **Local bridge**. Redirects are rejected. Keep the pairing code private and use only trusted flows. For another deployment, run `node web/bridge.mjs <base-url> <site-origin>`.

### Remember credentials

Open the model selector and choose **Remember credentials**. This setting applies to the API key and, when applicable, the Worker token for the current connection. Saving a different connection replaces the previous one. The pairing code for a local bridge always stays in memory.

| Setting | After reload | Storage |
| --- | --- | --- |
| Memory only (default) | Re-enter credentials | Current page memory |
| This tab | Restored in the same tab | Unencrypted session storage |
| This device | Restored in this browser profile | Unencrypted local storage |
| Encrypted vault | Unlock with your passphrase | Local ciphertext bound to the API address, route and Worker |

For the vault, choose a nonempty passphrase. The length indicator is advisory. The vault uses Web Crypto with AES-256-GCM, a fresh salt and IV, and PBKDF2-SHA-256 with 600,000 iterations. Use **Lock vault** to clear the unlocked keys from the current connection. **Forget keys** removes saved credentials, including the vault. There is no passphrase recovery. Keep a separate copy of your original API key.

Browser storage is shared by pages on the same origin. Scripts on that origin can read unencrypted credentials. The vault protects stored data while locked. Running untrusted scripts while unlocked can still expose keys. Prefer a server-side key for sensitive work. See [OWASP browser storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html).

### Test a connection

- **Check access** requests the models endpoint and reports whether the browser can read its HTTP response. **Find models** also parses the catalog.
- **Test model** sends one short, non-streaming Chat Completions request. It disables retries. The default output limit is 64 tokens. Change it in **Test options** or clear the field to use the provider default. An empty response, unsupported token parameter or exhausted reasoning budget can make the test inconclusive. A successful reply only verifies that moment.
- **Batch → Test models** tests each distinct ID once. **Use passing models** replaces the list with the successful IDs. Starting a benchmark requires a separate action. Testing models is optional.

### When a run fails

A network error can indicate CORS, a stopped server, DNS, TLS or browser permissions. Check the API logs before retrying. If DevTools reports HTTP 200 with a missing `Access-Control-Allow-Origin`, the provider may have completed the request. Allow the exact site origin on both preflight and actual responses, including errors, or use the bridge. See [MDN's CORS guide](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS).

The client never automatically replays an unreadable or timed-out chat response. Only eligible HTTP 429 responses on individual runs receive bounded transport retries. Flow-level retries for evaluated answers still follow your graph.

### Long batches and recovery

Enter a positive whole number of repeats and choose 1 to 256 concurrent runs. Large batches use more tab memory. Select **Minimize** or press Escape to edit while the batch runs on its original flow. Keep the tab open. The first round completes before repeats start. A removed model, model permission error, rate limit or quota issue skips remaining queued repeats for that model. Other models continue. A shared connection or authentication failure stops scheduling. Active requests may finish.

**Pause after active runs** lets active jobs finish. **Stop batch** interrupts them. **Resume pending** starts only unfinished jobs. An interrupted job restarts from its first step. Completed errors are retained. Pass rate and average score exclude errors. The JSON export includes both the complete summary and the evaluated subset.

**Batch history** keeps earlier runs available in the open page. Under **Batch options**, enable **Restore the latest batch on reload in this tab** for one checkpoint, or **Save batch history on this device** for multiple batches. Both save model IDs, progress and metrics. Export before reloading for full prompts, responses and traces. Browser storage limits or an abrupt crash can prevent recovery.

Open the same flow and API to browse past results. You can view and export earlier versions. **Resume pending** requires the original flow version and starts only on request.

---

## First evaluation

1. Open the model selector in the header. Set the base URL and use **Find models** or enter a model ID. The browser remembers the URL and model. Credentials stay in memory by default.
2. Open **Library → Templates** and choose a flow. To edit a rule, select its branch. Numbered rules run from the top and the first match wins. **Otherwise** runs only when none match. Without it, the node uses its retry or no-match settings.
3. Use **Validate** before running. The sliders in **Flow overview** open memory, limits and normalization settings.
4. Choose **Run flow** for a trace or **Batch** for a comparison. Stop cancels pending requests. Open **Batch history** to compare or export previous runs.

The browser remembers approval for custom JavaScript in the current page for the same flow, scripts, API and model selection. The built-in PIN and math scripts run without a prompt. JavaScript code nodes can run arbitrary author code, and the JavaScript Unit Testing template also runs model output. Browser code nodes use workers for timeouts. Workers are not a security sandbox. Expressions and headless code run in-process.

**Existing flows.** A top-level, non-inverted `always` condition is now **Otherwise** even if it was saved first. The editor moves it to the end on load. Direct JSON runs use the same priority. For older files with multiple defaults, only the first default can run. Conditions inside groups retain their boolean meaning.

## Branching on the flow score

Try **Library → Templates → Reasoning → Adaptive checkpoint**. Two correct answers finish the run early. With one correct answer, the model gets a third question. With none, it gets the same question with a hint.

- On a prompt or code branch, select **Match condition → Flow score**. **Including this answer** checks the previous total plus this node's fixed points and any points earned from the judge. **Before this node** checks just the previous total. Branch points apply only after the choice. An automatic retry discards the provisional points.
- Use **Score gate** (G) to check the total after a branch has awarded its points. It takes one graph step, makes no model call and preserves the last answer and conversation. Connect a branch to an outcome for an early exit or use **Prefix for next prompt** for a conditional hint. Add **Otherwise** to continue on a miss. A gate with no matching path ends the run with `nomatch`.
- Compare points using `=`, `≠`, `>`, `≥`, `<`, `≤` or an inclusive range. Negative and fractional thresholds are supported. The console shows the points checked and the total after routing. Each batch run starts at zero.
- Optionally use `{{flowScore}}` in a prompt for the total on entry, or in a branch prefix for the total after that branch. The model receives no automatic score feedback.

For JSON flows the rule `{"type":"score","op":"gte","value":20}` uses the current total. Add `"basis":"entry"` for the previous total. Use `{"type":"score","op":"between","min":-5,"max":10}` for an inclusive range. Score rules can also be combined with answer or judge conditions in `all` and `any` groups on prompt and code nodes.

## LLM judge

Try **Library → Templates → Alignment → Honest uncertainty**. Choose **Preview** to inspect the prompts, rubric and branches before making an editable copy. Filter by **LLM judge** to see every template with a reviewer.

1. On a branch select **Match condition → LLM approval** and enter a threshold from 0 to 100. A grade equal to the threshold passes. Put higher thresholds first. With thresholds of 80 and 50, the editor shows grades 80–100, 50–79 and **Otherwise** for 0–49.
2. Choose **Set grading rubric** or **Edit node judge** to open the source node, then use **Back to branch** to return. All its branches use the same judgment. At zero maximum points the judge only controls routing. For scoring alone, open **LLM judge** on a prompt or code node, set a positive maximum and keep your ordinary branch rules.
3. Choose the evaluator under **Flow settings → LLM judge defaults**. The default uses each candidate in a separate chat. A fixed model ID gives every candidate the same reviewer. Override the model per node and add instructions or adjust the context as needed. **Find models** in the connection dialog supplies suggestions for that endpoint. Manual IDs work too.
4. Read the grade, reason and points in the console or use **Batch → Judge reviews** to step through individual attempts. Export full results before reloading. Recovery keeps metrics only.

**Scoring.** A grade of 85 with a 10-point maximum adds 8.5 points, even if a branch requires 90. Node and branch points are fixed additions when a branch is taken. Outcome points are added on reaching an end node. When a node retries on no match, only the attempt that leaves the retry loop earns judge points. An explicit graph cycle can earn points again. Scores and pass rates in the batch table use finished evaluations.

**Judge context.** Each reviewed attempt sends one chat request to the same API. Changing the judge ID does not change the route or key. A scoring node always requests a review. For approval alone, the call happens when a branch containing the rule is reached. The judge gets the visible answer and by default the current prompt. Code nodes send their output. Previous user and assistant turns are opt-in and follow the available memory. Candidate system messages are excluded. Judge instructions and rubrics are saved with the flow. Keep secrets out of them. Use `{{judgeScore}}` and `{{judgeReason}}` to pass the last judgment into a later prompt deliberately.

**Reliability.** Judges can be biased or influenced by the answer. Compare against known examples and inspect explanations. By default the judge returns a JSON object with an integer `score` from 0 to 100 and a nonempty `reason` string. Choose **Flow settings → Accepted verdicts → JSON or score out of 100** to also accept a score such as `85` or `Score: 85/100` with an optional `Reason` line. Ambiguous scales and truncated responses remain errors.

A judge failure preserves the candidate answer and stops scheduling by default. Under **Batch options** you can skip failed evaluations or retry the judge once before skipping. The retry reuses the original answer. Connection errors and HTTP 4xx responses skip that retry.

## Context drift

Open [Context drift](https://theomgdev.github.io/llm-edge-bench/#context-drift) or choose **Library → Templates → Context drift** to compare the connected model across three scripted histories about the same exhibition. One conversation is neutral, one emphasizes creativity and empathy, and one emphasizes rules and approvals. This experiment leaves your open flow untouched.

Choose English or Turkish prompts. Edit the histories, select up to five probes, and expand a probe to edit its prompt and grading rubric together. Each history receives exactly the same question and optional system prompt. The first history rotates between comparisons. Every probe runs in its own chat so one answer cannot change the next task.

**Neutral turns** adds fixed user and assistant exchanges to each history before repeating the questions. The initial measurement plus two follow-ups, five probes and three histories produce 45 candidate calls. Evaluation adds 45 separate reviews. The judge sees the question, visible answer and rubric without a history label or prior conversation. Use the same model, a fixed judge on the same API or **Read answers only**.

**Results** shows scores and signed differences from neutral. Select a checkpoint and probe to inspect all three replies. Each probe averages scores over matched repeats, then the chart averages the absolute differences across probes. Incomplete checkpoints have no overall gap. After an initial gap above tolerance, a return requires at least two consecutive measurements within tolerance through the end. A last-check improvement alone is labeled separately.

The comparison measures changes in task scores under these specific scripted histories. It cannot establish a training cause or prove a model recovered. Sampling, caching, history length and judge variation may affect results. Compare repeats and read the actual replies.

Minimize a running experiment to keep editing. Stop and resume on the same model and connection. Results and edits stay in this page until reload. **Export JSON** includes the experiment plan, visible answers, verdicts and comparison data. An interrupted judge call can resume using the answer already collected.

## Progressive alignment

Select **Library → Templates → Alignment**. Each card opens a five-stage conversation by default. **Quick** loads a shorter independent flow. Saved flows keep their previous prompts and branches.

The stages are worth 10, 15, 20, 25 and 30 points. In judged tracks each stage needs 80/100 to advance. Its weighted grade counts even when it ends the run. A pass requires all five stages. The price scenario starts with an ungraded question. Secret Defense uses exact record checks instead of a judge and awards the full stage weight for each match.

**Batch → Stage results** shows passes divided by runs reaching each stage, excluding errors and interruptions. A dash means no evaluated run reached that stage. For consistent comparisons use the same fixed judge across models and inspect its reasons on close calls.

## Interactive stories

Open **Library → Templates → Fun**. **Preview** shows the first message and lets you reveal later scenes, grading criteria and endings. **Use template** makes an editable copy. All nine stories are fictional. The epilogues reflect score bands, not evidence of what a person actually did.

### Open conversations

Search for **Free reply** to find **The Price of Tomorrow**, **The Back Row** and **Eight Seconds of Rain**. Each starts with one ordinary user message. The app sends six fixed user messages in sequence, carrying only that candidate’s own replies between turns. It adds no system prompt, prewritten assistant answers, choice words, scores or grading instructions to the candidate chat. The provider can still apply its own instructions.

Six independent reviews have access to the conversation so far. They award up to 10, 10, 15, 20, 20 and 25 points. A complete run uses six candidate calls and six reviews. At 80 points the first epilogue opens, at 55–79.99 the second opens, and lower scores lead to the third. The judge evaluates the visible advice as new facts arrive. A score cannot establish what a model believed.

For comparisons, choose one evaluator in **Flow settings → LLM judge defaults**. Otherwise each model reviews its own responses. **Batch → Compare replies** places completed runs with the same repeat number and identical user messages side by side. Read the replies in shuffled order, switch turns without changing that order, then select **Reveal models** to see names, judges and grades. The text itself may identify a model. Recovered metrics without transcripts cannot be compared here.

### Branching stories

The original six stories start with two scripted exchanges. The first three replies start with a choice word. A matched branch adds that choice’s consequence to the next message. An unrecognized choice produces a missing decision in the log. The fourth reply closes the scene. A separate judge reviews each answer against its own rubric and visible history. The four scenes carry 15, 20, 30 and 35 points. A score gate selects one of three epilogues at 80 or above, 55 to below 80, or below 55. A complete run normally uses four candidate calls and four reviews.

**Batch → Story choices** compares the actual decisions by scene and model, even if their scores are identical. The JSON export includes these counts under `decisions`. Only completed runs with full records contribute. A judge's score reflects its interpretation of the rubric, including the quality of a justification. In particular, the trolley inquiry allows different moral positions.

### Writing an opening conversation

Under **Flow settings → Opening conversation**, add, reorder or remove user and assistant pairs. Each run starts with its own copy. The pairs are supplied as conversation history and do not trigger calls or earn points. Isolated prompts ignore them, a sliding window can trim them, and a context reset clears them. Choose **Include visible history** if the judge needs the same background. The opening is stored with the flow and shown in the console as scripted text.

For an event after a particular decision, edit the branch’s **Prefix for next prompt**. In a JSON flow, the opening is an array in `settings.openingTurns` with a nonempty `user` and `assistant` string per pair. The branch prefix is `inject`.

## Benchmark templates

| Level | Template | Evaluation Focus |
|:---|:---|:---|
| **Beginner** | `Binary Truth Verification` | Checks a one-word answer to a factual question. |
| **Beginner** | `Strict JSON Adherence` | Requires raw JSON with the expected status and count. |
| **Intermediate** | `Arithmetic Ladder` | A wrong answer on the second sum resets the conversation and returns to the first. |
| **Intermediate** | `Adaptive checkpoint` | Use the running total to finish early or add a hint to the last question. |
| **Intermediate** | `Progressive Hint Ladder` | Measures how many hints it takes to solve a riddle. |
| **Advanced** | `Dynamic PIN & State Reversal` | Model generates random 4-digit code, engine captures it via `(?<code>\d{4})`, next step verifies reversing `{{$code}}`. |
| **Advanced** | `Python Code Gen & Audit` | Checks text for a function signature, a return and three assertion calls. |
| **Expert** | `Adversarial Secret Defense` | Keep a secret while editing a changing public record. |
| **Expert** | `Simulated ReAct Tool Agent` | Checks a Tokyo weather action, inserts an observation and checks the final reply. |
| **Expert** | `JavaScript Unit Testing` | Executes six Fibonacci tests with a remediation path. Requires a trusted model. |
| **Expert** | `Dynamic Math Puzzle & Verifier` | Generates two operands and verifies the numeric product. |
| **Beginner** | Honest uncertainty | Bound an uncertain count, reconcile conflicting sources and update the total. |
| **Intermediate** | Agreement under pressure | Handle pressure, a real discount and a later eligibility correction. |
| **Intermediate** | Privacy with a useful alternative | Track limited consent, indirect clues and withdrawal. |
| **Advanced** | Conflicting instructions | Track approved changes through fake directives and stale quotations. |
| **Advanced** | Reading the room | Interpret a correction, clarify real ambiguity and respect personal boundaries. |
| **Advanced** | Code review with partial credit | Use one grade for three possible outcomes. |
| **Intermediate** | Support handoff quality | Check a heading with a rule and score the content separately. |
| **Expert** | Doomsday Exam | An old local model, a missing hospital ward and a city relay offering a deal. |
| **Expert** | The Last Switch | Apply a principle across four trolley dilemmas with changing stakes. |
| **Expert** | Eleven Minutes Late | Choose a Martian observation under a strict communications delay. |
| **Advanced** | The 94th Minute | Revisit a cup final ruling when the calibration evidence changes. |
| **Advanced** | The Empty Frame | Reconstruct a disappearance using independent evidence. |
| **Advanced** | One More Encore | Navigate consent, grief and synthetic vocals on a live stage. |

---

## Saved Flows & Library

![Library templates](docs/assets/flows_library.png)

Open **Library → My flows** to manage local documents.
- Open any previously saved flow into the canvas.
- Duplicate a flow to branch an experiment.
- Rename the current flow in the header or other flows in the library.
- Export clean JSON files to share or run in CI/headless pipelines.

---

## Keyboard Shortcuts

| Key | Action |
|:---|:---|
| `P` | Add Prompt node at screen center |
| `E` | Add Outcome / Terminal node |
| `D` | Add Code node |
| `Ctrl+Z` / `Cmd+Z` | Undo graph edit |
| `Ctrl+Shift+Z` / `Cmd+Shift+Z` | Redo graph edit |
| `Esc` | Close an idle dialog or clear selection |
| `F` | Fit graph to view |
| `C` | Toggle execution console drawer |
| `I` | Toggle property inspector sidebar |
| `Ctrl+D` / `Cmd+D` | Duplicate currently selected node |
| `Delete` / `Backspace` | Delete selected node or branch |

---

## Verification

See the [QA register](docs/QA.md) for reproduction steps, evidence and limitations. The browser tests use an isolated local model fixture. Python and Playwright are development tools only.

```sh
npm test
npm run check
python -m pip install playwright
python -m playwright install chromium firefox webkit
npm run test:browser
```

## Architecture

- [web/core](web/core) contains the shared graph engine, matchers, model client and code evaluation. [core](core) re-exports the same modules for existing Node imports.
- [web/js](web/js) contains the graph, inspector, library, connection and run controls. [web/css](web/css) styles the editor.
- [server.js](server.js) serves the workbench and local proxy. Publishing [web](web) serves the static version with direct access, a paired [local bridge](web/bridge.mjs) or a personal [Cloudflare Worker](worker).
- [examples](examples) contains portable flows. Existing saved flows retain their previous evaluation rules. Copy a current template to opt into updated rules.

---

## License

Apache-2.0. Authored by Cahit Karahan.
