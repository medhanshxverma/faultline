# Workloads and sources

Each JSON file in `workloads/` is an arrival-ordered array of normalized records. `source_manifest.json` lists providers, use terms, checksums and source-unit decisions. `processed/` holds the sampling and transformation metadata. `scenarios/` contains an optional experiment configuration. The bundled samples support offline replay.

The complete acquisition, field definitions, sampling biases and reproduction steps are in the [data sources guide](../docs/data_sources.md). See [third-party notices](../THIRD_PARTY_NOTICES.md) for attribution.
