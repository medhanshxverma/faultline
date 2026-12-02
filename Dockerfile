FROM node:26.13.1-bookworm-slim AS web
WORKDIR /lab
COPY frontend/package*.json frontend/
RUN cd frontend && npm ci
COPY frontend frontend
COPY experiments experiments
COPY benchmarks/scale-v2 benchmarks/scale-v2
COPY docs docs
COPY data/workloads data/workloads
RUN cd frontend && npm run build

FROM golang:1.27.4-alpine AS build
WORKDIR /lab
COPY go.mod go.sum ./
RUN go mod download
COPY cmd cmd
COPY internal internal
RUN CGO_ENABLED=0 go build -trimpath -o /out/faultline ./cmd/faultline

FROM alpine:3.23.2
WORKDIR /lab
COPY --from=build /out/faultline /usr/local/bin/faultline
COPY --from=web /lab/frontend/dist frontend/dist
COPY data/workloads data/workloads
COPY migrations migrations
USER 65532:65532
ENTRYPOINT ["faultline"]
