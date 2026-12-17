# Personal Cloudflare Worker for LLM Edge Bench

Use this relay when a remote OpenAI-compatible API cannot return readable responses to your browser. For an API on your own computer, choose **Local bridge** in the workbench.

## Set up

1. Open [LLM Edge Bench](https://theomgdev.github.io/llm-edge-bench/). Click **Connect model** or the current model name. Choose a remote provider and **Cloudflare Worker**.
2. Expand **Set up a personal Worker**. Click **Generate & copy token**. Save it in your password manager. Anyone with this token can use your relay and any API key it holds.
3. [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/theomgdev/llm-edge-bench/tree/master/worker). Enter the generated value as the `WORKER_TOKEN` secret. Alternatively, create a Worker, paste the complete [index.js](index.js) in the editor, then configure the secret in Settings and deploy.
4. Use `https://theomgdev.github.io` for `ALLOWED_ORIGIN`. For your own installation use the exact scheme, hostname and port shown in the workbench, without a path or trailing slash.
5. Paste the HTTPS Worker origin into the workbench, e.g. `https://my-relay.example.workers.dev`. Click **Check Worker**. This verifies routing and relay authentication without contacting a model provider.
6. Supply your provider key if required. Use **Find models** or enter a model ID manually. Save the connection. A successful list only tests model discovery. Running the benchmark can incur provider charges.

The browser remembers the route, API address, Worker origin and model. Credentials stay in memory by default. Use **Remember credentials** to select tab storage, device storage or a passphrase-protected vault. Only connect to a Worker you trust. It can read prompts, replies and provider keys.

## Configuration

| Setting | Purpose |
| --- | --- |
| `WORKER_TOKEN` | Required Cloudflare secret. Use a unique random value of at least 24 printable ASCII characters without spaces. |
| `ALLOWED_ORIGIN` | Single workbench origin. Defaults to the hosted site's origin. |
| `API_BASE` | Optional exact HTTPS API base URL, including the version path if required. Restricts this Worker to that one destination. |
| `PROVIDER_KEY` | Optional provider credential stored as a Cloudflare secret. Requires `API_BASE`. Leave API key empty in the browser. |

Without a pinned base, the built-in allowlist covers OpenAI, Gemini, Claude, Groq, OpenRouter and DeepSeek. For a custom provider, pin its API base in Cloudflare. Verify the destination before setting any server-side key.

The Worker accepts JSON at `POST /api/llm` with a maximum request size of 8 MiB. Only model discovery and non-streaming Chat Completions reach the provider. The Worker strips browser headers, rejects redirects, disables caching and does not log payloads. Configure account spending limits and rotate exposed tokens immediately.

See [Cloudflare's secret management guide](https://developers.cloudflare.com/workers/configuration/secrets/) and [deployment button guide](https://developers.cloudflare.com/workers/platform/deploy-buttons/).
