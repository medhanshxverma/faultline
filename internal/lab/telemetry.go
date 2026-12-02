package lab

import (
	"context"
	"github.com/jackc/pgx/v5"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdk "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
	"os"
	"strings"
)

func Tracing(ctx context.Context, name string) (func(context.Context) error, error) {
	opts := []sdk.TracerProviderOption{sdk.WithResource(resource.NewSchemaless(attribute.String("service.name", "faultline-"+name)))}
	if os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") != "" {
		exporter, err := otlptracehttp.New(ctx)
		if err != nil {
			return nil, err
		}
		opts = append(opts, sdk.WithBatcher(exporter))
	}
	p := sdk.NewTracerProvider(opts...)
	otel.SetTracerProvider(p)
	otel.SetTextMapPropagator(propagation.TraceContext{})
	return p.Shutdown, nil
}

// SQL statements and bound values can carry payloads. Export just the operation.
type DatabaseTracer struct{}

func (DatabaseTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryStartData) context.Context {
	if !trace.SpanFromContext(ctx).IsRecording() {
		return ctx
	}
	words := strings.Fields(q.SQL)
	op := "query"
	if len(words) > 0 {
		op = strings.ToLower(words[0])
	}
	ctx, span := tracer.Start(ctx, "db."+op, trace.WithSpanKind(trace.SpanKindClient))
	return context.WithValue(ctx, querySpanKey{}, span)
}

type querySpanKey struct{}

func (DatabaseTracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryEndData) {
	if span, ok := ctx.Value(querySpanKey{}).(trace.Span); ok {
		if q.Err != nil {
			span.RecordError(q.Err)
		}
		span.End()
	}
}
