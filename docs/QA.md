# Workbench QA report

Baseline commit `c33ca22` · Windows · Node 24.15 · Playwright for Python 1.63

## Method

The baseline passed all 58 existing checks. A separate run of the first 24 new regression tests failed 23 cases on that checkout. Chromium measured a 1,504 px header at viewport widths from 320 to 1,440 px and a zero-width canvas at 320 and 390 px. The new suite covers both the local Node server and the static web directory.

The register counts distinct behaviors and UX problems once. Browser variants, viewport sizes and generated inputs do not increase the finding count. Each row gives a reproduction or review point and the expected result after the fix. Some rows are design or code reviews. The register is not a claim that every row has its own automated test.

| Check | How to verify |
| --- | --- |
| B | [Browser acceptance suite](../test/browser.py) with local synthetic responses, including delayed and malformed responses |
| G | [Graph and history checks](../test/ui-stress.js) on all ten templates in the browser suite |
| Q | [Focused regression tests](../test/qa.test.js) |
| S | [Scenario tests](../test/scenarios.test.js) covering storage, templates, retry paths and numeric input |
| R | Review the indicated interaction or code path. Includes visual inspection and cases outside the automated assertions |

Run `npm test` and `npm run check`. For the browser suite, install Python Playwright and its Chromium, Firefox and WebKit engines, then run `npm run test:browser`. To collect screenshots, use `python test/browser.py --screenshots tmp/qa`. The browser suite works with disposable profiles. It starts its own loopback services.

## Navigation, layout and accessibility

| ID | Baseline symptom or trigger | Correction | Check |
| --- | --- | --- | --- |
| 001 | At 1,024 px, Run and Batch extended past the right edge | Adaptive header keeps actions in bounds | B |
| 002 | At phone widths, the fixed sidebars consumed the canvas | Inspector opens over the workspace and starts closed | B |
| 003 | A whole graph scaled to a phone made prompt text impractical to read | Small screens open a readable list with a graph switch | B |
| 004 | Empty telemetry occupied a large share of the initial workspace | Console starts collapsed and opens on execution | B |
| 005 | My Flows, Flow and Templates duplicated overlapping file actions | One searchable library owns files and templates | B |
| 006 | Flow Config and Flow Settings had different names for the same editor | One settings control in the overview | R |
| 007 | URL, key and model were squeezed into partially legible header fields | One connection dialog with full-width inputs | B |
| 008 | Inspector close sometimes deselected and sometimes hid the panel | Separate Back and toggle actions | B |
| 009 | Panel and drawer toggles exposed no expanded state | Both publish their current state to assistive technology | G |
| 010 | Tab could leave the visual modal and reach background controls | A native modal dialog isolates the current task | R |
| 011 | Esc left dialogs open | Esc dismisses idle dialogs and restores focus | B |
| 012 | Pressing P with a dialog button focused added a hidden node | Graph shortcuts are suspended in dialogs | B |
| 013 | Ctrl+P, Ctrl+F and Ctrl+C triggered graph commands | Modified keys are reserved for explicit shortcuts | G |
| 014 | Holding an add shortcut created repeated nodes | Single-key graph tools ignore auto-repeat | G |
| 015 | Clicking most field labels did not focus the corresponding controls | Inputs have associated labels or accessible names | G |
| 016 | External font requests contradicted offline operation | Local system fonts and inline icons work offline | R |
| 017 | Validation depended on blocking alerts, with no persistent state | Overview displays health and Validate opens a scrollable issue list | B |
| 018 | Keyboard help omitted code nodes and several actual bindings | One shortcut reference covers graph tools, selection and history | B |

## Library, import and persistence

| ID | Baseline symptom or trigger | Correction | Check |
| --- | --- | --- | --- |
| 019 | A first visit filled personal storage with every template | Fresh libraries contain only the active draft | B |
| 020 | Editing the initial arithmetic graph mutated the reusable template object | Deep-copy template content before editing | G |
| 021 | Reopening a template overwrote the saved graph with the same ID | Each use creates a new document ID | B |
| 022 | Importing a file carrying an existing ID replaced the user's copy | Imports also get independent identities | B |
| 023 | Opening an already saved flow marked it dirty and prompted to discard changes | Switching checks the actual storage result | R |
| 024 | Reopening an unchanged flow rewrote its modification date | Unchanged content only updates the active pointer | R |
| 025 | Duplicating in the library silently switched the next reload to a different flow than the visible canvas | The editor and active pointer switch together | S |
| 026 | Renaming the active entry in the library was reverted by the next edit | One active rename field changes the live object and saved copy | B |
| 027 | A blank name differed between header, library and export | Trim names and use one untitled fallback | G |
| 028 | New Blank Flow secretly created a sample question | Blank means zero nodes, with a contextual hint | B |
| 029 | Failed writes still displayed Saved | Unsaved state survives a failed write and warns before navigation | B, S |
| 030 | Malformed library JSON was treated as an empty library and overwritten | Preserve the unreadable data and allow export of the open draft | B |
| 031 | A single null entry broke listing all valid flows | Skip invalid entries and report the number skipped | S |
| 032 | Failed deletion returned success | Storage failures surface in the library | S |
| 033 | Current flow and library stored two complete copies that could diverge | Store an ID for current and read legacy snapshots | S |
| 034 | JSON containing an array of nodes or a null node reached rendering | Validate structure before replacing the canvas | S, B |
| 035 | Missing node and branch IDs made older drafts unselectable | Recover map keys and generate missing branch IDs | S |
| 036 | Imported nodes without coordinates piled up at a shared fallback position | Assign distinct grid positions to unplaced nodes | S |
| 037 | Malformed condition collections crashed the editor | Validate nested list shapes before import | S |
| 038 | Export replaced non-ASCII filenames with underscores | Retain Unicode letters and numbers in downloads | B |
| 039 | A failed import closed the library and lost the user's context | Show the error in place and keep the prior flow | B |

## Graph and inspector

| ID | Baseline symptom or trigger | Correction | Check |
| --- | --- | --- | --- |
| 040 | Repeated insertions landed on top of each other | Look for a free position near the viewport center | G |
| 041 | A new prompt sent placeholder instructions as genuine content | Create an empty prompt and flag it during review | G |
| 042 | Fast insertions could reuse timestamp-only node IDs | Use the shared unique ID generator | G |
| 043 | Delete on the start node left a missing start ID | Pick a surviving node or clear the start of an empty flow | B |
| 044 | Removing a fallback destination left an active invalid jump | Remove that reference and restore retry behavior | G |
| 045 | Removing an exhaustion destination left a dead stop route | Remove that reference and reset exhaustion to stop | G |
| 046 | Keyboard deletion and automatic layout were irreversible | Bounded undo and redo restore graph content and storage | G |
| 047 | Duplicating a self-loop sent the copy back to its original | Remap self-references on the duplicate | G |
| 048 | Port dragging disallowed intentional self-loops | Accept drops on the same node's input port | R |
| 049 | Drawing another condition to an existing destination silently failed | Allow parallel branches and separate their paths | B |
| 050 | Inspector Add Branch guessed a destination and showed the first node even when unassigned | Open the new branch with an explicit empty target | B |
| 051 | Editing a branch through the inspector left its source node selected, so Delete removed the node | Selection and inspector refer to the same branch | B |
| 052 | Going back from a branch left a stale edge selection | Return through the shared node selection path | G |
| 053 | A redraw lost selected or active edge styling | Reapply selection and run state after regenerating paths | G |
| 054 | First-match precedence could only be fixed by recreating branches | Display priority and provide Move up | B |
| 055 | The initial arithmetic return path was clipped by Fit | Use rendered bounds for nodes, labels and loop routes | G |
| 056 | Opposite links in the JavaScript test flow shared a caption position | Separate return paths above and below the pair | G |
| 057 | Zoom buttons moved the graph away from its center | Preserve the point under the viewport center | B |
| 058 | Zoom in and out were not inverse operations | Use reciprocal factors | G |
| 059 | Opening the inspector or resizing the window clipped the fitted graph | Observe the actual canvas dimensions and refit | B |
| 060 | Layout counted disabled fallback routes and omitted exhaustion destinations | Follow enabled routes in both cases | R |
| 061 | Dragging relied on mouse events | Pointer events support touch and pen as well | B, R |
| 062 | Losing focus during a drag could leave a draft line or panning state stuck | Clear transient interaction state on cancellation and blur | R |
| 063 | Tiny movements snapped node coordinates even when the edit was not saved | Use a screen-space drag threshold before moving | R |
| 064 | Branches were difficult to hit along the thin line | Add a wider invisible stroke for selection | R |
| 065 | Nodes and SVG branches could only be selected by pointer | Support focus, Enter and Space with accessible names | R |
| 066 | An off-screen node had no direct navigation path | The overview lists all nodes and reveals a chosen node | G |
| 067 | Changing condition type left incompatible options from the previous matcher | Initialize the new matcher with its own defaults | B |
| 068 | Numeric range defaults were displayed without being applied | Store initial range values on entering range mode | B |
| 069 | Grouped conditions appeared as a single unrelated matcher | Show all/any, editable JSON rules and validation before applying | B |
| 070 | An empty regex flags field reverted to case-insensitive matching | Preserve explicitly empty flags through editing and evaluation | Q |
| 071 | Neutral outcomes were styled as failures | Display neutral verdicts separately from failures | R |
| 072 | Reset overrides left node-level system prompts and sampling options active | Clear all supported overrides consistently | G |
| 073 | Saving flow settings silently forced skip-first, cache mode and whitespace options | Preserve and expose these options | B, R |
| 074 | Restore defaults enabled a trial counter the engine disables by default | Derive reset values from the flow factory | B |
| 075 | Invalid execution limits could be saved despite form constraints | Check validity before committing settings | B |
| 076 | The advertised wall-clock limit could not be edited | Add a millisecond limit and show it in the overview | B |
| 077 | Changing settings left obsolete overview values visible | Refresh the overview on save | R |

## Model, runs and results

| ID | Baseline symptom or trigger | Correction | Check |
| --- | --- | --- | --- |
| 078 | The prefilled endpoint hid the server's configured base URL | Load server defaults when there is no saved preference | B |
| 079 | Static hosting attempted a missing root-level API route | Only the Node server advertises the proxy | B |
| 080 | Running immediately after load could race proxy detection | Await configuration before opening a connection or starting a job | R |
| 081 | Invalid URL strings were accepted until the first request failed | Validate the endpoint in the connection form | R |
| 082 | Refresh lost the chosen model and URL | Save connection preferences separately from the in-memory key | B |
| 083 | Model discovery could wait indefinitely | Bound discovery time and abort superseded requests | R |
| 084 | A discovery result could contain duplicate, empty or null options | Filter and deduplicate before presenting a usable picker | B |
| 085 | A successful HTTP response with no answer was scored like empty model output | Surface a response error with the failed step | B, Q |
| 086 | API errors incremented the client error counter twice | Count the terminal failure once | Q |
| 087 | Providers omitting total tokens yielded zero despite reporting both components | Fall back to the component sum | B, Q |
| 088 | Stop waited through a pending request and retries | Propagate cancellation through fetch, retry waits and proxy disconnect | B |
| 089 | A long request could run past the flow deadline | Race pending work against the overall time budget | Q |
| 090 | Editing a live graph could change the benchmark mid-run | Run a snapshot and lock mutation controls | B |
| 091 | Batch could start on top of an active single run | Prevent concurrent launches from the workbench | B |
| 092 | Clear during a run erased the beginning of telemetry | Disable Clear during execution | B |
| 093 | Switching flows left results from another graph in the drawer | Clear the prior report on document changes | R |
| 094 | Code steps inflated the live request count | Count completed model prompts separately | B |
| 095 | The path omitted the final outcome, score contribution and note | Render the terminal step and include it in the path | B |
| 096 | Script branch evaluations used a different field and never appeared in the console | Share the evaluation schema for both node types | Q |
| 097 | Copying a response could raise an unhandled clipboard error | Provide an inline unavailable state | R |
| 098 | Batch skipped graph validation | Apply the same preflight before either run mode | B |
| 099 | Imported scripts could run without the intended review prompt | Ask before executing code or expressions, including batch and code tests | B, R |
| 100 | Batch accepted negative, fractional and out-of-range counts | Validate integer form limits and engine job counts | B, S |
| 101 | Duplicate model lines ran extra jobs and merged statistics | Reject repeated model IDs | B |
| 102 | Closing batch left invisible work running with no stop action | Keep progress visible and provide explicit cancellation | B, S |
| 103 | Batch errors looked like ordinary failed benchmark answers | Report execution errors separately per model | B |
| 104 | A second batch started with the previous progress bar | Reset progress and results before each batch | B |
| 105 | A rejected batch could leave controls permanently disabled | Restore the controls in final cleanup | R |
| 106 | Model names such as `constructor` broke aggregation | Use dictionaries without inherited entries | Q |

## Evaluation correctness and templates

| ID | Baseline symptom or trigger | Correction | Check |
| --- | --- | --- | --- |
| 107 | Spaces and comma-space lists merged distinct numeric answers | Preserve number boundaries | Q, S |
| 108 | Leading decimals, scientific notation and fractions like 0.125 were misread | Parse signed decimal and exponent forms correctly | Q |
| 109 | Lowercasing defeated case-sensitive text matchers | Use the case-preserving normalized answer for those conditions | Q |
| 110 | Mixed-case JSON keys disappeared before lookup | Read structured data with case intact | Q |
| 111 | Regex captures changed case before downstream interpolation | Preserve captured spelling | Q |
| 112 | Negating a group with an invalid child could turn it into a passing condition | Propagate nested errors | Q |
| 113 | Negated unconditional branches and JSON zero values had misleading captions | Preserve negation and zero in descriptions | Q |
| 114 | Audit ignored invalid regular expressions inside groups | Recursively validate nested rules | Q |
| 115 | Empty lists, empty groups and unknown matchers passed audit | Reject incomplete or unsupported rules | Q |
| 116 | Invalid numeric ranges, negative tolerances and impossible lengths passed audit | Check matcher-specific bounds | Q |
| 117 | Invalid expression syntax was only discovered during a run | Compile-check expressions before execution | Q |
| 118 | Stale, disabled jumps hid unreachable nodes in audit | Follow enabled destinations only | Q |
| 119 | Duplicate branch IDs made evaluation and selection ambiguous | Reject collisions before execution or import | Q |
| 120 | A code step ignored the Stop fallback and could omit the exhausted outcome | Use the same routing rules as prompts | Q |
| 121 | Code branches ignored the caller's expression permission | Honor the run option on both node types | Q |
| 122 | Testing asynchronous scripts displayed a promise instead of its result | Use the same awaited evaluator for Test and Run | B |
| 123 | The browser's code timeout could not interrupt synchronous author scripts on the UI thread | Run code nodes in terminable workers | B, R |
| 124 | A step rejected by the step budget still appeared in visits and path | Check remaining steps before recording a visit | Q, S |
| 125 | The one-word truth template accepted contradictory replies | Require an exact answer | S |
| 126 | Strict JSON accepted fenced text and omitted the requested numeric field check | Require raw JSON with both expected fields and types | S |
| 127 | Arithmetic credited a mentioned intermediate number despite a different final answer | Compare the last numeric answer | S |
| 128 | PIN generation and reversal accepted extra digits or prose | Require one four-digit value and its exact reversal | S |
| 129 | Corrected Python went back to the initial generation prompt | Route a valid correction to the test-writing step | S |
| 130 | A single assertion satisfied the three-test Python exercise | Check for three assertion calls and clarify this is a text check | S |
| 131 | The weather exercise credited a tool call for the wrong city | Match the requested Tokyo action | S |
| 132 | The final weather reply could put its required prefix anywhere | Check the prefix and umbrella word separately | S |
| 133 | The dynamic puzzle accepted a negative or fractional number if its first digits matched | Validate the entire positive integer response | S |

## Run summary

- 58 original checks and 47 additional Node tests passed. Generated coverage includes 2,304 retry configurations and 10,000 numeric pairs.
- Chromium, Firefox and WebKit each passed 18 viewport configurations, an end-to-end workbench session and 2,000 scripted history actions. The final runs reported no browser console errors.
- One intermediate Chromium run saw a network reset against the loopback fixture. It did not recur in the subsequent full runs or Chromium repeat. The original reset was not conclusively diagnosed.
- The [desktop](assets/hero.png), [mobile](assets/mobile.png) and [library](assets/flows_library.png) screenshots come from Chromium.

## Boundaries

The acceptance suite uses a deterministic local model service. It does not measure remote provider quality, production CORS settings or physical phone behavior. Code nodes run trusted JavaScript. A browser worker limits blocking and can be terminated, but is not a security sandbox. Headless Node code still runs in-process. Expression conditions also run in-process. Use trusted flows and models only.

Existing saved documents keep their authored rules. To use revised template scoring, create a fresh copy from the library. Local storage has no cross-tab merge protocol. Avoid simultaneously editing the same document in multiple tabs.
