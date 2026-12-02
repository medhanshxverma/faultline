build:
	go build -o bin/faultline ./cmd/faultline
web:
	cd frontend && npm ci && npm run build
test:
	go test -race ./...
	python3 -m unittest discover -s tests -p 'test_*.py'
up:
	python3 scripts/init_env.py
	docker compose up --build -d
observe:
	python3 scripts/init_env.py
	OTEL_EXPORTER_OTLP_ENDPOINT=http://collector:4318 docker compose --profile observe up --build -d
down:
	docker compose --profile observe down
