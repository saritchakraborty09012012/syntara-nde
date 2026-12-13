# references/

Read-only third-party checkouts kept for study and comparison. Nothing in this
directory is imported at runtime, shipped in a release, or built by this
repository; the contents are git-ignored so the Syntara tree stays lean.

## deepseek-harness

- Source: <https://github.com/deepseek-ai/deepseek-harness>
- License: MIT
- What: DeepSeek's open-source agent harness ("Everything is a Plugin"),
  TypeScript. Used as a reference for agent-loop, tool and session design.
- Fetch (shallow clone, ~187 MB):

  ```sh
  git clone --depth 1 https://github.com/deepseek-ai/deepseek-harness.git \
      references/deepseek-harness
  ```

Syntara does not vendor this code. Any idea taken from it is re-implemented in
Syntara's own style, and the MIT attribution above is kept for provenance.
