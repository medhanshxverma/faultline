package lab

import (
	"context"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"os"
	"path/filepath"
)

func Migrate(ctx context.Context, db *pgxpool.Pool, path string) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(8120340)"); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "CREATE TABLE IF NOT EXISTS schema_versions(name text PRIMARY KEY, checksum text NOT NULL)"); err != nil {
		return err
	}
	files, err := filepath.Glob(filepath.Join(path, "*.sql"))
	if err != nil {
		return err
	}
	if len(files) == 0 {
		return fmt.Errorf("missing migrations at %s", path)
	}
	for _, f := range files {
		p, err := os.ReadFile(f)
		if err != nil {
			return err
		}
		name := filepath.Base(f)
		var seen, same bool
		err = tx.QueryRow(ctx, "SELECT count(*)>0,coalesce(bool_and(checksum=$2),false) FROM schema_versions WHERE name=$1", name, Digest(p)).Scan(&seen, &same)
		if err != nil {
			return err
		}
		if seen {
			if !same {
				return fmt.Errorf("migration changed: %s", name)
			}
			continue
		}
		if _, err = tx.Exec(ctx, string(p)); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO schema_versions VALUES($1,$2)", name, Digest(p)); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}
