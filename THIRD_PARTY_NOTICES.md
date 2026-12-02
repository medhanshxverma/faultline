# Third-party notices

## Microsoft Azure public workload data

Microsoft publishes both source traces under Creative Commons Attribution 4.0 International. This license applies to the Azure-derived samples and their underlying measurements. Faultline selected, reordered and normalized 2021 invocations and generated an event schedule and a duration model from 2019 aggregates. Changes are documented in the data sources guide. Microsoft and the researchers retain their original attribution. [Microsoft license](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/LICENSE) · [CC BY 4.0 terms](https://creativecommons.org/licenses/by/4.0/) · [Transformation details](docs/data_sources.md)

- Yanqi Zhang, Íñigo Goiri, Gohar Irfan Chaudhry, Rodrigo Fonseca, Sameh Elnikety, Christina Delimitrou and Ricardo Bianchini. *Faster and Cheaper Serverless Computing on Harvested Resources*. SOSP, 2021. [Paper](https://www.microsoft.com/en-us/research/publication/faster-and-cheaper-serverless-computing-on-harvested-resources/)
- Mohammad Shahrad, Rodrigo Fonseca, Íñigo Goiri, Gohar Chaudhry, Paul Batum, Jason Cooke, Eduardo Laureano, Colby Tresness, Mark Russinovich and Ricardo Bianchini. *Serverless in the Wild: Characterizing and Optimizing the Serverless Workload at a Large Cloud Provider*. USENIX ATC, 2020. [Paper](https://www.usenix.org/conference/atc20/presentation/shahrad)

## Historical failure research

Los Alamos National Laboratory, *Ultrascale Systems Research Center Data Sources*, release LA-UR-05-7318. The optional interruption scenario scales one aggregate from Bianca Schroeder and Garth A. Gibson, *A Large-Scale Study of Failures in High-Performance Computing Systems*, DSN 2006, Table 2. [LANL data catalog](https://usrc.lanl.gov/data/failure-data.php) · [Author-hosted paper](https://www.pdl.cmu.edu/ftp/associated/dsn06.pdf)

## Cluster-trace research

Alibaba Open Cluster Trace Program, *cluster-trace-v2018*. Faultline reports counts from a bounded local study of batch-task dependency naming. Google ClusterData 2019 is cited as a resource-scheduling extension. [Alibaba collection and usage](https://github.com/alibaba/clusterdata) · [Google release and terms](https://github.com/google/cluster-data/blob/master/ClusterData2019.md)

Software dependencies retain the licenses shipped by their respective maintainers. The fixed module versions and frontend package lock identify the implementations used in the build.

## Software used to run the laboratory

The repository specifies external server and build dependencies. Their licenses remain with those components. Direct dependency versions are recorded in [Go modules](go.mod) and the [frontend package lock](frontend/package-lock.json).

| Component | Why Faultline uses it | Upstream license |
| --- | --- | --- |
| Go, pgx and google/uuid | Concurrent service binaries, PostgreSQL transactions and pools, worker boot and request identities | [Go BSD-style terms](https://go.dev/LICENSE) · [pgx MIT](https://github.com/jackc/pgx/blob/v5.13.0/LICENSE) · [UUID BSD-3-Clause](https://github.com/google/uuid/blob/v1.6.0/LICENSE) |
| PostgreSQL | Durable job state, fenced result transactions and incident history | [PostgreSQL License](https://www.postgresql.org/about/licence/) |
| Docker Compose | Local service orchestration and network isolation | [Apache-2.0](https://github.com/docker/compose/blob/main/LICENSE) |
| OpenTelemetry Go and Collector | Distributed span creation, propagation and export | [Go SDK Apache-2.0](https://github.com/open-telemetry/opentelemetry-go/blob/v1.47.0/LICENSE) · [Collector Apache-2.0](https://github.com/open-telemetry/opentelemetry-collector/blob/main/LICENSE) |
| Prometheus and Jaeger | Metric collection and trace inspection | [Prometheus Apache-2.0](https://github.com/prometheus/prometheus/blob/main/LICENSE) · [Jaeger Apache-2.0](https://github.com/jaegertracing/jaeger/blob/main/LICENSE) |
| Grafana and k6 | Local operational dashboards and controlled API load generation | [Grafana AGPLv3](https://github.com/grafana/grafana/blob/main/LICENSE) · [k6 AGPLv3](https://github.com/grafana/k6/blob/master/LICENSE.md) |
| Toxiproxy | Controlled delay or interruption on the isolated worker database route | [MIT](https://github.com/Shopify/toxiproxy/blob/main/LICENSE) |
| React, React DOM and Scheduler | Interactive live and recorded workspaces | [MIT](https://github.com/facebook/react/blob/main/LICENSE) |
| D3 scales and related modules | Scale and mapping functions for analytical displays | [ISC](https://github.com/d3/d3-scale/blob/main/LICENSE) |
| Lucide React | Interface icons, including Feather-derived artwork | [ISC and Feather MIT notices](https://github.com/lucide-icons/lucide/blob/main/LICENSE) |
| Vite and TypeScript | Build pipeline and compile-time frontend checks | [Vite MIT and bundled notices](https://github.com/vitejs/vite/blob/main/LICENSE) · [TypeScript Apache-2.0](https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt) |
| Playwright | Headless browser validation, screenshots and recordings | [Apache-2.0](https://github.com/microsoft/playwright/blob/main/LICENSE) |

### Notices for the browser bundle

The following texts come from the runtime packages installed from the project lockfile. Keep these notices with a distributed static demo.

#### react, react-dom, scheduler

```text
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### d3-scale, d3-array, d3-format, d3-interpolate, d3-color, d3-time, d3-time-format

```text
Copyright 2010-2026 Mike Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

#### internmap

```text
Copyright 2021 Mike Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

#### lucide-react

```text
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
