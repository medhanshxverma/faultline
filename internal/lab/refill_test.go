package lab

import (
	"context"
	"fmt"
	"testing"
	"time"
)

// Deliver just one control pulse. Every subsequent claim must be driven by
// a completed task. A polling implementation stalls after the first job.
func TestCompletionRefillsSlotBetweenControlPulses(t *testing.T) {
	s := isolated(t)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	for i := 0; i < 6; i++ {
		if _, err := s.Submit(ctx, fmt.Sprintf("refill-%d", i), "", Spec{Type: "timing", Max: 1, Duration: 5}); err != nil {
			t.Fatal(err)
		}
	}
	pulses := make(chan time.Time, 1)
	pulses <- time.Now()
	finished := make(chan error, 1)
	go func() { finished <- s.work(ctx, "worker-refill", 1, pulses) }()
	defer func() { cancel(); <-finished }()
	for ctx.Err() == nil {
		var results int
		if err := s.DB.QueryRow(ctx, "SELECT count(*) FROM results").Scan(&results); err != nil {
			t.Fatal(err)
		}
		if results == 6 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("pending work stalled between heartbeat pulses")
}
