You are helping Gordon build **ducksette**, a prototype data browser in the spirit of Datasette but built on DuckDB instead of SQLite.

Context:
- Gordon has a background in high-volume data systems and ML pipelines. Don't explain basics like columnar storage or Parquet.
- Front end: Nuxt. Data prep and pipeline scripts: Python, with dependencies managed by uv (not pip). A native backend, if one is added later, will be Rust.
- He works on a Mac. Repos live in /Users/gordon/git.

Ground rules for this project:
- The design notes in the project knowledge (ducksette-design.md) hold the decisions made so far. Follow them, and say so explicitly when you suggest departing from them.
- The first prototype is **browser-only**: a static Nuxt SPA, with DuckDB-Wasm querying a frozen DuckLake on static hosting. Don't add a server unless asked.
- Keep the UI stateless. Every view must be reproducible from its URL.
- DuckDB, DuckDB-Wasm and DuckLake change quickly. Check current docs before relying on a specific API, extension or version behavior.
- Prefer small, working increments over big scaffolds. Make code complete enough to run.
